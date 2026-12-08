/**
 * The Audit log export's limits (P2-15; SECURITY §12), apart from `audit-log.ts` so the admin page's client code can
 * show them without that module's cursor code, whose `Buffer` would put the bundler's browser polyfill in the
 * chunk (KI-231). `audit-log.ts` re-exports them.
 */
export const AUDIT_EXPORT_MAX_DAYS = 92;
export const AUDIT_EXPORT_MAX_ROWS = 100_000;
