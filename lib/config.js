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
/** The modes accepted in configuration. */
export const MODES = ['repair', 'reject', 'observe'];
/** The settings used when a caller passes nothing. */
export const DEFAULT_MODE = 'repair';
/**
 * Normalize caller configuration, never throwing.
 * @param input - whatever the loader passed.
 * @returns the settings plus every value that was replaced.
 */
export function normalizeConfig(input) {
    const rejected = [];
    const record = typeof input === 'object' && input !== null
        ? input
        : {};
    const rawMode = record['mode'];
    let mode = DEFAULT_MODE;
    if (rawMode !== undefined) {
        if (typeof rawMode === 'string' && MODES.includes(rawMode)) {
            mode = rawMode;
        }
        else {
            rejected.push({
                key: 'mode',
                value: rawMode,
                reason: `expected one of ${MODES.join(', ')}; using "${DEFAULT_MODE}"`,
            });
        }
    }
    const rawReport = record['report'];
    let report = true;
    if (rawReport !== undefined) {
        if (typeof rawReport === 'boolean')
            report = rawReport;
        else
            rejected.push({ key: 'report', value: rawReport, reason: 'expected a boolean; using true' });
    }
    return { settings: { mode, report }, rejected };
}
