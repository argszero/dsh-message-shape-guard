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
  append: (...args: readonly never[]) => unknown
}

/** What installing the shadow did. */
export type InstallOutcome = 'patched' | 'already' | 'refused'

/** Own-property marker, so a second install by this plugin does not double-wrap. */
const SHADOW = Symbol.for('@argszero/dsh-message-shape-guard/shadow')

/** The rewrite applied to one payload before the append proceeds. */
export type Rewrite = (type: string, data: unknown) => unknown

/** How to tell whether the host is already wrapped. */
function isShadowed(host: AppendHost): boolean {
  return Object.hasOwn(host, SHADOW)
}

/**
 * Install the shadow on one session.
 * @param host - the live session object.
 * @param rewrite - called for every append payload; returns the payload to store.
 * @returns `patched` when the wrapper is in force, `already` when this plugin
 *   wrapped it before, `refused` when the property could not be installed.
 */
export function shadowAppend(host: AppendHost, rewrite: Rewrite): InstallOutcome {
  if (isShadowed(host)) return 'already'
  const previous = host.append as unknown as (...args: unknown[]) => unknown
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    const [first, second, ...rest] = args
    if (Array.isArray(first)) {
      const rewritten = first.map((input: unknown) => {
        if (typeof input !== 'object' || input === null) return input
        const record = input as Record<string, unknown>
        const type = record['type']
        if (typeof type !== 'string') return input
        return { ...record, data: rewrite(type, record['data']) }
      })
      return previous.call(this, rewritten)
    }
    if (typeof first !== 'string') return previous.apply(this, args)
    return previous.call(this, first, rewrite(first, second), ...rest)
  }
  try {
    Object.defineProperty(host, 'append', {
      value: wrapped,
      writable: true,
      configurable: true,
      enumerable: false,
    })
    Object.defineProperty(host, SHADOW, {
      value: previous,
      writable: true,
      configurable: true,
      enumerable: false,
    })
  } catch {
    return 'refused'
  }
  return host.append === (wrapped as unknown as AppendHost['append']) ? 'patched' : 'refused'
}

/**
 * Remove the shadow, restoring the `append` the session had before.
 * @param host - a session this plugin may have wrapped.
 * @returns whether a shadow was removed.
 */
export function unshadowAppend(host: AppendHost): boolean {
  if (!isShadowed(host)) return false
  const previous = (host as unknown as Record<symbol, unknown>)[SHADOW]
  try {
    delete (host as unknown as Record<symbol, unknown>)[SHADOW]
    if (typeof previous === 'function') {
      Object.defineProperty(host, 'append', {
        value: previous,
        writable: true,
        configurable: true,
        enumerable: false,
      })
    } else {
      delete (host as unknown as Record<string, unknown>)['append']
    }
  } catch {
    return false
  }
  return true
}
