export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogWriter = (line: string) => void;

export interface BridgeLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

const LEVEL_WEIGHT: Record<LogLevel | "silent", number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function compactFields(fields: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (fields === undefined) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(fields).slice(0, 16));
}

export function createLogger(
  threshold: LogLevel | "silent" = "error",
  write: LogWriter = (line) => {
    process.stderr.write(line);
  },
): BridgeLogger {
  const emit = (level: LogLevel, message: string, fields?: Record<string, unknown>): void => {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[threshold]) {
      return;
    }
    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      component: "pi-bridge",
      message,
    };
    const safeFields = compactFields(fields);
    if (safeFields !== undefined) {
      record.fields = safeFields;
    }
    try {
      write(`${JSON.stringify(record)}\n`);
    } catch {
      // A broken diagnostic stream must not break the protocol stream.
    }
  };
  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

export function resolveLogThreshold(value: string | undefined): LogLevel | "silent" {
  if (value === "debug" || value === "info" || value === "warn" || value === "error" || value === "silent") {
    return value;
  }
  return "error";
}
