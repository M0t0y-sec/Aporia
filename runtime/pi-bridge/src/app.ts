import type { Writable } from "node:stream";
import type { PiBackend } from "./backend";
import { JsonRpcBridge } from "./bridge";
import {
  validateCompleteStructuredParams,
  validateRunWorkerParams,
  validateRunWorkerResult,
  validateStructuredResult,
  validateToolCallParams,
  validateToolResult,
  type ToolCallParams,
  type ToolResult,
} from "./contracts";
import type { BridgeLogger } from "./logger";
import { createLogger } from "./logger";
import { MockPiBackend } from "./mock-backend";
import { ProviderPiBackend } from "./provider-backend";

export interface CreateBridgeOptions {
  backend?: PiBackend;
  logger?: BridgeLogger;
}

export function createPiBridge(
  input: AsyncIterable<string | Uint8Array>,
  output: Writable,
  options: CreateBridgeOptions = {},
): JsonRpcBridge {
  const backend = options.backend ?? new MockPiBackend();
  const logger = options.logger ?? createLogger();
  const bridge = new JsonRpcBridge(input, output, logger);

  bridge.registerRequest(
    "run_worker_loop",
    validateRunWorkerParams,
    validateRunWorkerResult,
    (params, operations) => {
      const selected = params.provider === undefined
        ? backend
        : new ProviderPiBackend(params.provider, { logger });
      return selected.runWorkerLoop(params, operations);
    },
  );
  bridge.registerRequest(
    "complete_structured",
    validateCompleteStructuredParams,
    validateStructuredResult,
    (params, operations) => {
      const selected = params.provider === undefined
        ? backend
        : new ProviderPiBackend(params.provider, { logger });
      return selected.completeStructured(params, operations);
    },
  );
  bridge.registerRequest<ToolCallParams, ToolResult>(
    "tool_call",
    validateToolCallParams,
    validateToolResult,
    async (_params, operations): Promise<ToolResult> => {
      if (operations.signal.aborted) {
        return { status: "cancelled", artifacts: [] };
      }
      return {
        status: "error",
        artifacts: [],
        summary: "tool_call is a host-executed callback",
        error: {
          code: "tool_error",
          message: "tool_call callbacks are initiated by the bridge and executed by the host",
          retryable: false,
        },
      };
    },
  );
  return bridge;
}
