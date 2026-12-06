/**
 * The rule the RESTORE path enforces, restated as a pure decision.
 *
 * ## The asymmetry this restates
 *
 * A session log has two vocabularies of "valid message" and they disagree. The
 * write side (`validateSessionEventData`, `packages/core/session/src/surface.ts`)
 * checks what a *replay* needs: developer/tool-change consistency, `headerSeq`
 * presence, request-header shape. It never asks whether the message has an
 * identity. The read side (`assertMessageEventShape`,
 * `packages/core/session/src/validation.ts`) requires a non-empty string `id`, a
 * `role` equal to the one the event type implies, a `source` with a non-empty
 * `kind`, and an array `content`.
 *
 * Measured on `@deepseek-ai/dsh-session@0.2.3-alpha.4`: a `user/message` whose
 * data is `{content, source}` — exactly the object the README example passes to
 * `agent.followup()` — passes `validateSessionEventData` and is rejected by
 * `adoptSessionEvent` with "session event at seq 0 lacks an identified message".
 * Every append is accepted, so the rejection surfaces later: at the provider as
 * a 422 naming only `messages[N]`, and at the next cold load as a session that
 * refuses to open.
 *
 * ## What may be filled and what may not
 *
 * The guard fills only what a producer omitted and the event already determines:
 * a missing identity (`id`) and a missing `role`, which the event type states
 * redundantly. It never invents `source` — writing an attribution nobody
 * asserted would make the log lie about who spoke — and it never invents
 * `content`. A value that is PRESENT and wrong is a producer's statement, not an
 * omission, so it is rejected rather than overwritten. The line is: fill an
 * absence, never overwrite an assertion.
 *
 * @module @argszero/dsh-message-shape-guard/shape
 */

/** Roles the restore path requires for each message-carrying event type. */
export const MESSAGE_ROLE_BY_TYPE = {
  'system/message': 'system',
  'developer/message': 'developer',
  'user/message': 'user',
  'assistant/message': 'assistant',
  'tool/result': 'tool',
} as const

/** The role one message-carrying event type requires. */
export type MessageRole = (typeof MESSAGE_ROLE_BY_TYPE)[keyof typeof MESSAGE_ROLE_BY_TYPE]

/** An event type whose payload carries a message identity. */
export type MessageEventType = keyof typeof MESSAGE_ROLE_BY_TYPE

/** One field the restore path would reject. */
export type Defect = 'message' | 'id' | 'role' | 'source' | 'content' | 'inserted'

/** The decision for one event payload. */
export type Verdict =
  | { readonly kind: 'ok' }
  | { readonly kind: 'reject'; readonly defect: Defect; readonly reason: string }
  | {
    readonly kind: 'repair'
    readonly filled: readonly Defect[]
    /** Built only when the caller asks for it, so `observe` allocates nothing. */
    readonly repair: () => unknown
  }

/** Whether `value` is a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether this event type carries an identified message. */
export function isMessageEventType(type: unknown): type is MessageEventType {
  return typeof type === 'string' && Object.hasOwn(MESSAGE_ROLE_BY_TYPE, type)
}

/** A fresh identity, shaped like the one the shipped constructors mint. */
function freshId(): string {
  return globalThis.crypto.randomUUID()
}

/**
 * Inspect one message object against the restore rule.
 * @param message - the candidate message.
 * @param expectedRole - the role the carrying event type implies.
 * @param subject - what to call the message in a rejection reason.
 * @param rebuild - how to place a repaired message back into its event payload.
 * @returns the decision for this message.
 */
function inspectMessage(
  message: unknown,
  expectedRole: MessageRole,
  subject: string,
  rebuild: (message: Record<string, unknown>) => unknown,
): Verdict {
  if (!isRecord(message)) {
    return { kind: 'reject', defect: 'message', reason: `${subject} carries no message object` }
  }
  const filled: Defect[] = []
  const id = message['id']
  if (id === undefined || id === '') filled.push('id')
  else if (typeof id !== 'string') {
    return { kind: 'reject', defect: 'id', reason: `${subject} message id is not a string` }
  }
  const role = message['role']
  if (role === undefined) filled.push('role')
  else if (role !== expectedRole) {
    return {
      kind: 'reject',
      defect: 'role',
      reason: `${subject} message declares role "${String(role)}" and this event type requires "${expectedRole}"`,
    }
  }
  const source = message['source']
  if (!isRecord(source) || typeof source['kind'] !== 'string' || source['kind'] === '') {
    return { kind: 'reject', defect: 'source', reason: `${subject} message has no source.kind` }
  }
  if (!Array.isArray(message['content'])) {
    return { kind: 'reject', defect: 'content', reason: `${subject} message content is not an array` }
  }
  if (filled.length === 0) return { kind: 'ok' }
  return {
    kind: 'repair',
    filled,
    repair: () => rebuild({
      ...message,
      ...(filled.includes('id') ? { id: freshId() } : {}),
      ...(filled.includes('role') ? { role: expectedRole } : {}),
    }),
  }
}

/**
 * Inspect one append payload against the rule the restore path enforces.
 *
 * Covers every message-carrying event type and the inbox splice, whose
 * `inserted` array holds `UserMessage` objects that become `user/message` events
 * when a turn claims them — the object a plugin passed to `agent.followup()`
 * enters the log through that splice first.
 * @param type - the session event type being appended.
 * @param data - the payload being appended.
 * @returns the decision for this payload.
 */
export function inspectPayload(type: string, data: unknown): Verdict {
  if (type === 'agent/inbox/spliced') {
    if (!isRecord(data)) return { kind: 'ok' }
    const inserted = data['inserted']
    if (!Array.isArray(inserted) || inserted.length === 0) return { kind: 'ok' }
    for (const [index, message] of inserted.entries()) {
      const verdict = inspectMessage(
        message,
        'user',
        `agent/inbox/spliced inserted[${index}]`,
        repaired => repaired,
      )
      if (verdict.kind === 'ok') continue
      if (verdict.kind === 'reject') return verdict
      return {
        kind: 'repair',
        filled: verdict.filled,
        repair: () => {
          const next = inserted.map((candidate: unknown, position: number) => {
            if (position !== index) return candidate
            const elementVerdict = inspectMessage(candidate, 'user', 'inbox', repaired => repaired)
            return elementVerdict.kind === 'repair' ? elementVerdict.repair() : candidate
          })
          return { ...data, inserted: next }
        },
      }
    }
    return { kind: 'ok' }
  }
  if (!isMessageEventType(type)) return { kind: 'ok' }
  const expectedRole = MESSAGE_ROLE_BY_TYPE[type]
  if (type === 'user/message') {
    return inspectMessage(data, expectedRole, type, repaired => repaired)
  }
  if (!isRecord(data)) {
    return { kind: 'reject', defect: 'message', reason: `${type} payload is not an object` }
  }
  return inspectMessage(data['message'], expectedRole, type, repaired => ({ ...data, message: repaired }))
}
