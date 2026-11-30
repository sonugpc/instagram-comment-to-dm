/**
 * Fail fast in production: refuse to boot with missing/invalid configuration
 * instead of failing on the first webhook.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { validateCoreEnv } = await import("@/lib/env");
  validateCoreEnv();
}
