/**
 * Seam: the one acceptance boundary of the durable log.
 *
 * `Session.append` is the single function every durable row passes through,
 * whatever produced it — the agent loop, an inbox splice, a tool result, another
 * plugin's own record. A plugin cannot replace it on the prototype (`Session` is
 * a type-only export of `@deepseek-ai/dsh-session`; the value lives in
 * `@deepseek-ai/dsh-session-store`), but `append` is a prototype method, so an
 * own property in front of it intercepts every call made through the instance,
 * including the loop's.
 *
 * The install is CONFIRMED by reading the property back. A refusal to write is
 * not always a throw: an assignment to a frozen object in sloppy mode does
 * nothing and returns, so a guard that believed it had installed would report
 * success while rewriting nothing. This is the same install-and-confirm shape
 * `@argszero/dsh-late-bound-secret` and `@argszero/dsh-cancel-cause-guard` ship
 * on this same method.
 *
 * ## Composition with another plugin shadowing the same method
 *
 * The wrapper calls the `append` it FOUND rather than the prototype method, so
 * two guards installed on one session compose in either order: the second wraps
 * the first and both run. Capturing `Session.prototype.append` instead would
 * silently disable whichever guard installed first.
 *
 * @module @argszero/dsh-message-shape-guard/shadow
 */
/** The shape this module needs from a session: one callable `append`. */
export interface AppendHost {
    append: (...args: readonly never[]) => unknown;
}
/** What installing the shadow did. */
export type InstallOutcome = 'patched' | 'already' | 'refused';
/** The rewrite applied to one payload before the append proceeds. */
export type Rewrite = (type: string, data: unknown) => unknown;
/**
 * Install the shadow on one session.
 * @param host - the live session object.
 * @param rewrite - called for every append payload; returns the payload to store.
 * @returns `patched` when the wrapper is in force, `already` when this plugin
 *   wrapped it before, `refused` when the property could not be installed.
 */
export declare function shadowAppend(host: AppendHost, rewrite: Rewrite): InstallOutcome;
/**
 * Remove the shadow, restoring the `append` the session had before.
 * @param host - a session this plugin may have wrapped.
 * @returns whether a shadow was removed.
 */
export declare function unshadowAppend(host: AppendHost): boolean;
