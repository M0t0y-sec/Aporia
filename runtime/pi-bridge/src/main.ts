#!/usr/bin/env bun
import { createPiBridge } from "./app";
import { createLogger, resolveLogThreshold } from "./logger";

async function main(): Promise<void> {
  const logger = createLogger(resolveLogThreshold(process.env.APORIA_PI_BRIDGE_LOG));
  const bridge = createPiBridge(process.stdin, process.stdout, { logger });

  process.stdout.on("error", (error) => {
    logger.error("stdout stream error", { reason: error.message });
  });
  process.stdin.on("error", (error) => {
    logger.error("stdin stream error", { reason: error.message });
  });

  await bridge.run();
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unexpected bridge failure";
  process.stderr.write(`${JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "error",
    component: "pi-bridge",
    message,
  })}\n`);
  process.exitCode = 1;
});
