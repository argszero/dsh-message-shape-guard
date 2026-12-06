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
export declare const MESSAGE_ROLE_BY_TYPE: {
    readonly 'system/message': "system";
    readonly 'developer/message': "developer";
    readonly 'user/message': "user";
    readonly 'assistant/message': "assistant";
    readonly 'tool/result': "tool";
};
/** The role one message-carrying event type requires. */
export type MessageRole = (typeof MESSAGE_ROLE_BY_TYPE)[keyof typeof MESSAGE_ROLE_BY_TYPE];
/** An event type whose payload carries a message identity. */
export type MessageEventType = keyof typeof MESSAGE_ROLE_BY_TYPE;
/** One field the restore path would reject. */
export type Defect = 'message' | 'id' | 'role' | 'source' | 'content' | 'inserted';
/** The decision for one event payload. */
export type Verdict = {
    readonly kind: 'ok';
} | {
    readonly kind: 'reject';
    readonly defect: Defect;
    readonly reason: string;
} | {
    readonly kind: 'repair';
    readonly filled: readonly Defect[];
    /** Built only when the caller asks for it, so `observe` allocates nothing. */
    readonly repair: () => unknown;
};
/** Whether this event type carries an identified message. */
export declare function isMessageEventType(type: unknown): type is MessageEventType;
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
export declare function inspectPayload(type: string, data: unknown): Verdict;
