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
import { type ConfigInput, type GuardMode } from './config.ts';
import { type Defect } from './shape.ts';
/** The service key this plugin provides. */
export declare const SERVICE: unique symbol;
/** Probe name for the loader. */
export declare const name = "message-shape-guard";
/** No service is required: the guard attaches to sessions as they are announced. */
export declare const inject: readonly string[];
/** What one producer did wrong, as the guard saw it. */
export interface Incident {
    /** The event type whose payload was rejected or repaired. */
    readonly type: string;
    /** The field the restore path would have rejected. */
    readonly defect: Defect;
    /** Whether the guard filled it or refused it. */
    readonly action: 'filled' | 'refused' | 'observed';
    /** How many defects this payload carried. */
    readonly defects: number;
}
/** The read-only view a diagnostic consumer gets. */
export interface Snapshot {
    readonly mode: GuardMode;
    readonly report: boolean;
    readonly sessionsShadowed: number;
    readonly installRefused: number;
    readonly filled: number;
    readonly refused: number;
    readonly observed: number;
    readonly byDefect: Readonly<Record<string, number>>;
    readonly lastIncidents: readonly Incident[];
    readonly blindSpots: readonly string[];
}
/** The service this plugin provides. */
export interface MessageShapeGuardService {
    snapshot(): Snapshot;
}
/** The members of the plugin context this module uses. */
interface GuardContext {
    on(event: string, listener: (...args: readonly never[]) => unknown): unknown;
    logger: {
        info(message: string): void;
        warn(message: string): void;
        debug(message: string): void;
    };
    provide?(key: symbol, value: unknown): void;
    get?(key: string): unknown;
    effect?(callback: () => unknown): unknown;
}
/**
 * Mount the guard.
 * @param ctx - the plugin context.
 * @param input - caller configuration, normalized without a schema.
 */
export declare function apply(ctx: GuardContext, input?: ConfigInput): void;
/**
 * The object a loader entry mounts.
 * Deliberately no `Config` key — see the note in `config.ts`.
 */
declare const _default: {
    name: string;
    inject: readonly string[];
    apply: typeof apply;
};
export default _default;
