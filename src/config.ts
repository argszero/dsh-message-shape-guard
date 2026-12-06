/**
 * Configuration, normalized without a schema.
 *
 * The guard deliberately exports no `Config` key. A package that exports one as
 * a plain defaults object dies before `apply` runs (a loader reads `Config` as a
 * standard-schema and a bare object has no `~standard`), and exporting a schema
 * instead would put every admitted dsh line through a zod version question for
 * three string values. Normalizing in `apply` keeps the package installable on
 * any line and never throws on a bad value — a guard that refuses to mount
 * leaves the very hole it exists to close.
 *
 * @module @argszero/dsh-message-shape-guard/config
 */

/** What the guard does with a payload the restore path would reject. */
export type GuardMode =
  /** Fill the omitted identity so the row is storable, and log what was filled. */
  | 'repair'
  /** Refuse the append, so the producer's own call site raises. */
  | 'reject'
  /** Change nothing; count and log what would have happened. */
  | 'observe'

/** The modes accepted in configuration. */
export const MODES: readonly GuardMode[] = ['repair', 'reject', 'observe']

/** Normalized settings. */
export interface Settings {
  readonly mode: GuardMode
  /** Whether to write a log line for each event the guard acted on. */
  readonly report: boolean
}

/** What a mounting caller may pass. */
export interface ConfigInput {
  readonly mode?: string
  readonly report?: boolean
}

/** Why one configured value was replaced. */
export interface Rejected {
  readonly key: string
  readonly value: unknown
  readonly reason: string
}

/** Normalization result. */
export interface Normalized {
  readonly settings: Settings
  readonly rejected: readonly Rejected[]
}

/** The settings used when a caller passes nothing. */
export const DEFAULT_MODE: GuardMode = 'repair'

/**
 * Normalize caller configuration, never throwing.
 * @param input - whatever the loader passed.
 * @returns the settings plus every value that was replaced.
 */
export function normalizeConfig(input: unknown): Normalized {
  const rejected: Rejected[] = []
  const record = typeof input === 'object' && input !== null
    ? input as Record<string, unknown>
    : {}
  const rawMode = record['mode']
  let mode = DEFAULT_MODE
  if (rawMode !== undefined) {
    if (typeof rawMode === 'string' && (MODES as readonly string[]).includes(rawMode)) {
      mode = rawMode as GuardMode
    } else {
      rejected.push({
        key: 'mode',
        value: rawMode,
        reason: `expected one of ${MODES.join(', ')}; using "${DEFAULT_MODE}"`,
      })
    }
  }
  const rawReport = record['report']
  let report = true
  if (rawReport !== undefined) {
    if (typeof rawReport === 'boolean') report = rawReport
    else rejected.push({ key: 'report', value: rawReport, reason: 'expected a boolean; using true' })
  }
  return { settings: { mode, report }, rejected }
}
