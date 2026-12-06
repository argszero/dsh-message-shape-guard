/**
 * Message-shape guard: stop a half-formed message from becoming durable.
 *
 * ## The defect
 *
 * dsh has two vocabularies of "valid message". The write path
 * (`validateSessionEventData`) never asks whether a message carries an identity;
 * the restore path (`assertMessageEventShape`) requires one. A producer that is
 * wrong once — a plugin passing `{content, source}` to `agent.followup()`, which
 * is exactly what the `packages/core/agent` README shows — appends an event the
 * log accepts and the model request cannot use. Every later turn then fails with
 * `422 ... missing field role` at the same `messages[N]`, the session refuses to
 * reopen after a restart, and nothing in either error names the plugin.
 *
 * ## What this plugin does
 *
 * It shadows `Session.append` on each live session and judges every payload
 * against the rule restore already enforces. A payload carrying an omitted
 * identity is filled; one that is wrong or structurally unusable is refused (in
 * `reject` mode) or passed through and counted (in `observe` mode). `repair` is
 * the default because the harm being prevented is a dead session, and a filled
 * identity is by construction a row the read path accepts — the guard's
 * acceptance predicate IS the read predicate.
 *
 * ## What it cannot do
 *
 * It cannot repair a session that is already poisoned: the bad row is durable,
 * and opening the log is where the read path throws. It covers sessions created
 * after it mounts, plus whatever the store already holds when it mounts — a
 * session created and written inside the same synchronous step as the mount is
 * outside it. It does not touch the returned event: an append it repaired still
 * returns what the session committed.
 *
 * @module @argszero/dsh-message-shape-guard
 */

import { normalizeConfig, type ConfigInput, type GuardMode, type Settings } from './config.ts'
import { inspectPayload, type Defect } from './shape.ts'
import { shadowAppend, unshadowAppend, type AppendHost } from './shadow.ts'

/** The service key this plugin provides. */
export const SERVICE = Symbol.for('@argszero/dsh-message-shape-guard')

/** Probe name for the loader. */
export const name = 'message-shape-guard'

/** No service is required: the guard attaches to sessions as they are announced. */
export const inject: readonly string[] = []

/** What one producer did wrong, as the guard saw it. */
export interface Incident {
  /** The event type whose payload was rejected or repaired. */
  readonly type: string
  /** The field the restore path would have rejected. */
  readonly defect: Defect
  /** Whether the guard filled it or refused it. */
  readonly action: 'filled' | 'refused' | 'observed'
  /** How many defects this payload carried. */
  readonly defects: number
}

/** The read-only view a diagnostic consumer gets. */
export interface Snapshot {
  readonly mode: GuardMode
  readonly report: boolean
  readonly sessionsShadowed: number
  readonly installRefused: number
  readonly filled: number
  readonly refused: number
  readonly observed: number
  readonly byDefect: Readonly<Record<string, number>>
  readonly lastIncidents: readonly Incident[]
  readonly blindSpots: readonly string[]
}

/** The service this plugin provides. */
export interface MessageShapeGuardService {
  snapshot(): Snapshot
}

/** The members of the plugin context this module uses. */
interface GuardContext {
  on(event: string, listener: (...args: readonly never[]) => unknown): unknown
  logger: {
    info(message: string): void
    warn(message: string): void
    debug(message: string): void
  }
  provide?(key: symbol, value: unknown): void
  get?(key: string): unknown
  effect?(callback: () => unknown): unknown
}

/** How many incidents `snapshot()` keeps. */
const INCIDENT_RING = 20

/** What this plugin cannot reach. */
const BLIND_SPOTS: readonly string[] = [
  'a session already poisoned: the bad row is durable and opening the log is where the read path throws',
  'a session created and appended to inside the same synchronous step as the mount, before the shadow installs',
  'a payload written by a path that does not go through Session.append',
  'content: the guard never invents a block, so a message with no content array is refused rather than filled',
  'source: the guard never invents an attribution, so a message with no source.kind is refused rather than filled',
]

/**
 * Mount the guard.
 * @param ctx - the plugin context.
 * @param input - caller configuration, normalized without a schema.
 */
export function apply(ctx: GuardContext, input?: ConfigInput): void {
  const { settings, rejected } = normalizeConfig(input)
  const incidents: Incident[] = []
  let sessionsShadowed = 0
  let installRefused = 0
  let filled = 0
  let refused = 0
  let observed = 0
  const byDefect: Record<string, number> = {}

  const say = (level: 'info' | 'warn' | 'debug', message: string): void => {
    if (!settings.report) return
    if (level === 'warn') ctx.logger.warn(`message-shape-guard: ${message}`)
    else if (level === 'info') ctx.logger.info(`message-shape-guard: ${message}`)
    else ctx.logger.debug(`message-shape-guard: ${message}`)
  }

  const record = (incident: Incident): void => {
    byDefect[incident.defect] = (byDefect[incident.defect] ?? 0) + 1
    if (incident.action === 'filled') filled += 1
    else if (incident.action === 'refused') refused += 1
    else observed += 1
    incidents.push(incident)
    if (incidents.length > INCIDENT_RING) incidents.shift()
    const what = incident.defects === 1 ? '1 defect' : `${incident.defects} defects`
    const verb = incident.action === 'filled'
      ? 'filled the omitted identity'
      : incident.action === 'refused'
        ? 'refused the append'
        : 'passed it through unchanged'
    say('warn', `${incident.type}: ${incident.defect} — ${verb} (${what})`)
  }

  const rewrite = (type: string, data: unknown): unknown => {
    const verdict = inspectPayload(type, data)
    if (verdict.kind === 'ok') return data
    if (verdict.kind === 'reject') {
      record({ type, defect: verdict.defect, action: 'refused', defects: 1 })
      if (settings.mode === 'observe') return data
      throw new Error(
        `message-shape-guard refused an append to ${type}: ${verdict.reason}. `
        + 'The restore path would reject this row, so it would make the session unopenable; '
        + 'pass `mode: "repair"` to fill an omitted identity, or build the message with '
        + 'createUserMessage() / createAssistantMessage() from @deepseek-ai/dsh-llm.',
      )
    }
    record({ type, defect: verdict.filled[0] ?? 'id', action: 'filled', defects: verdict.filled.length })
    if (settings.mode === 'observe') return data
    if (settings.mode === 'reject') {
      record({ type, defect: verdict.filled[0] ?? 'id', action: 'refused', defects: verdict.filled.length })
      throw new Error(
        `message-shape-guard refused an append to ${type}: the message omits `
        + `${verdict.filled.join(' and ')}. Build it with createUserMessage() / `
        + 'createAssistantMessage() from @deepseek-ai/dsh-llm, or pass `mode: "repair"`.',
      )
    }
    return verdict.repair()
  }

  const attach = (session: unknown): void => {
    if (typeof session !== 'object' || session === null) return
    const host = session as AppendHost
    if (typeof host.append !== 'function') return
    let outcome: string
    try {
      outcome = shadowAppend(host, rewrite)
    } catch (error) {
      installRefused += 1
      say('warn', `could not install on one session: ${String(error)}`)
      return
    }
    if (outcome === 'patched') sessionsShadowed += 1
    else if (outcome === 'refused') {
      installRefused += 1
      say('warn', 'a session refused the shadow; the guard is not covering it')
    }
  }

  const detach = (session: unknown): void => {
    if (typeof session !== 'object' || session === null) return
    if (unshadowAppend(session as AppendHost) && sessionsShadowed > 0) sessionsShadowed -= 1
  }

  // Sessions announced after the mount.
  ctx.on('session/created', ((session: unknown) => {
    attach(session)
  }) as never)
  ctx.on('session/disposed', ((session: unknown) => {
    detach(session)
  }) as never)

  // Sessions the store already holds when the guard mounts. Cordis resolves a
  // service through `ctx.get`, and a store that exposes `list()` lets the guard
  // cover a session that predates the mount instead of documenting it away.
  try {
    const store = ctx.get?.('sessions')
    const list = (store as { list?: () => unknown } | undefined)?.list
    if (typeof list === 'function') {
      for (const session of (store as { list: () => readonly unknown[] }).list()) attach(session)
    }
  } catch (error) {
    say('debug', `no existing sessions swept: ${String(error)}`)
  }

  const service: MessageShapeGuardService = {
    snapshot: (): Snapshot => ({
      mode: settings.mode,
      report: settings.report,
      sessionsShadowed,
      installRefused,
      filled,
      refused,
      observed,
      byDefect: { ...byDefect },
      lastIncidents: incidents.slice(),
      blindSpots: BLIND_SPOTS,
    }),
  }
  try {
    ctx.provide?.(SERVICE, service)
  } catch {
    // A host without `provide` still gets the shadow; only the snapshot is lost.
  }

  for (const entry of rejected) {
    say('warn', `ignored config.${entry.key} (${String(entry.value)}): ${entry.reason}`)
  }
  say('info', `mounted in ${settings.mode} mode (shadowing Session.append)`)
}

/**
 * The object a loader entry mounts.
 * Deliberately no `Config` key — see the note in `config.ts`.
 */
export default { name, inject, apply }
