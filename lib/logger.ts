/**
 * Minimal structured logger. One JSON line per event so log drains
 * (Datadog, Axiom, CloudWatch…) can index fields. Never pass message text,
 * tokens or other personal data in `fields`.
 */
type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const configured = (process.env.LOG_LEVEL ?? "info") as Level;
  return ORDER[configured] ?? ORDER.info;
}

function emit(level: Level, scope: string, message: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < threshold()) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...fields,
  });
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

export function createLogger(scope: string) {
  return {
    debug: (m: string, f?: Record<string, unknown>) => emit("debug", scope, m, f),
    info: (m: string, f?: Record<string, unknown>) => emit("info", scope, m, f),
    warn: (m: string, f?: Record<string, unknown>) => emit("warn", scope, m, f),
    error: (m: string, f?: Record<string, unknown>) => emit("error", scope, m, f),
  };
}
