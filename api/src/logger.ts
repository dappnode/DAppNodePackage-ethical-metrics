const levels = ["debug", "info", "warn", "error"] as const;
type Level = (typeof levels)[number];

const configured = levels.indexOf((process.env.LOG_LEVEL || "info") as Level);
const threshold = configured === -1 ? levels.indexOf("info") : configured;

function log(level: Level, message: string, error?: unknown): void {
  if (levels.indexOf(level) < threshold) return;
  const line = `[${level.toUpperCase()}] ${message}`;
  if (error === undefined) console[level](line);
  else console[level](line, error);
}

export const logger = {
  debug: (message: string) => log("debug", message),
  info: (message: string) => log("info", message),
  warn: (message: string) => log("warn", message),
  error: (message: string, error?: unknown) => log("error", message, error),
};
