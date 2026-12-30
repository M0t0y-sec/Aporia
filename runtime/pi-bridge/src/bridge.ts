import {
  BridgeError,
  errorCodeFromUnknown,
  isRecord,
  normalizeError,
  validateCancelParams,
  validateProtocolError,
  validateTerminal,
  validateToolCallParams,
  validateToolResult,
  validateUsage,
  type JsonRpcErrorResponse,
  type JsonRpcNotification,
  type JsonRpcSuccessResponse,
  type ProtocolError,
  type ProtocolContext,
  type Terminal,
  type ToolResult,
  type Usage,
} from "./contracts";
import type { BridgeLogger } from "./logger";
import { JsonLineWriter, LineFramer } from "./transport";

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_TOOL_ARGUMENT_BYTES = 16 * 1024;
const EOF_DRAIN_TIMEOUT_MS = 250;
const DEADLINE_ERROR_MESSAGE = "bridge deadline elapsed";

export interface NotificationPayloads {
  worker_delta: { delta: string; channel?: "thinking" | "content" };
  tool_call_started: { tool_name: string };
  tool_result: { result: ToolResult };
  usage: { usage: Usage };
  terminal: { terminal: Terminal };
  bridge_error: { error: ReturnType<typeof normalizeError> };
}

export interface ToolCallbackRequest {
  tool_name: string;
  arguments: Record<string, unknown>;
  attempt?: number;
}

export interface RequestOperations {
  readonly context: ProtocolContext;
  readonly signal: AbortSignal;
  emit<Method extends keyof NotificationPayloads>(
    method: Method,
    payload: NotificationPayloads[Method],
  ): Promise<void>;
  callTool(request: ToolCallbackRequest): Promise<ToolResult>;
  remainingMs(): number;
}

export type RequestValidator<T> = (value: unknown, label?: string) => T;
export type RequestHandler<TParams, TResult> = (
  params: TParams,
  operations: RequestOperations,
) => Promise<TResult>;

export interface RegisteredRequestHandler<TParams, TResult> {
  validateParams: RequestValidator<TParams>;
  validateResult: RequestValidator<TResult>;
  handle: RequestHandler<TParams, TResult>;
}

interface ActiveRequest {
  key: string;
  requestId: string;
  context: ProtocolContext;
  controller: AbortController;
  deadlineAt: number;
  timer?: ReturnType<typeof setTimeout>;
  settled: boolean;
}

interface PendingRequest {
  abortListener: () => void;
  reject: (error: BridgeError) => void;
  resolve: (value: unknown) => void;
}

function contextKey(context: ProtocolContext): string {
  return `${context.run_id}\u0000${context.epoch}\u0000${context.request_id}`;
}

function abortReasonToError(signal: AbortSignal): BridgeError {
  if (signal.reason instanceof BridgeError) {
    return signal.reason;
  }
  return new BridgeError("cancelled", "request cancelled");
}

function deadlineError(): BridgeError {
  return new BridgeError("deadline_exceeded", DEADLINE_ERROR_MESSAGE, false);
}

function deadlineProtocolError(): ProtocolError {
  return {
    code: "deadline_exceeded",
    message: DEADLINE_ERROR_MESSAGE,
    retryable: false,
  };
}

function hasDeadlineOutcome(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value.status === "deadline_exceeded") {
    return true;
  }
  if (isRecord(value.terminal) && value.terminal.status === "deadline_exceeded") {
    return true;
  }
  return isRecord(value.result) && value.result.status === "deadline_exceeded";
}

export class JsonRpcBridge {
  private readonly handlers = new Map<string, RegisteredRequestHandler<unknown, unknown>>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly active = new Map<string, ActiveRequest>();
  private readonly frameTasks = new Set<Promise<void>>();
  private readonly writer: JsonLineWriter;
  private outgoingSequence = 0;
  private closed = false;
  private inputClosed = false;
  private shutdownError: BridgeError | undefined;

  get pendingCallbackCount(): number {
    return this.pending.size;
  }

  constructor(
    private readonly input: AsyncIterable<string | Uint8Array>,
    output: import("node:stream").Writable,
    private readonly logger: BridgeLogger,
  ) {
    this.writer = new JsonLineWriter(output, logger);
  }

  registerRequest<TParams, TResult>(
    method: string,
    validateParams: RequestValidator<TParams>,
    validateResult: RequestValidator<TResult>,
    handle: RequestHandler<TParams, TResult>,
  ): void {
    if (this.handlers.has(method)) {
      throw new Error(`request handler already registered for ${method}`);
    }
    this.handlers.set(method, {
      validateParams: validateParams as RequestValidator<unknown>,
      validateResult: validateResult as RequestValidator<unknown>,
      handle: handle as RequestHandler<unknown, unknown>,
    });
  }

  async run(): Promise<void> {
    const framer = new LineFramer();
    try {
      for await (const chunk of this.input) {
        for (const frame of framer.push(chunk)) {
          this.scheduleFrame(frame);
        }
      }
      for (const frame of framer.finish()) {
        this.scheduleFrame(frame);
      }
    } catch (error) {
      this.logger.error("input reader failed", { code: errorCodeFromUnknown(error) });
    } finally {
      await this.finishInput();
    }
  }

  private scheduleFrame(frame: { text: string; oversized: boolean }): void {
    const task = this.consumeFrame(frame);
    this.frameTasks.add(task);
    void task.then(
      () => {
        this.frameTasks.delete(task);
      },
      (error: unknown) => {
        this.frameTasks.delete(task);
        this.logger.error("protocol frame task failed", { code: errorCodeFromUnknown(error) });
      },
    );
  }

  private async finishInput(): Promise<void> {
    this.inputClosed = true;
    const reason = this.shutdownError ?? new BridgeError("cancelled", "stdin closed", false);
    for (const pending of [...this.pending.values()]) {
      this.failPending(pending, reason);
    }
    for (const active of this.active.values()) {
      active.controller.abort(reason);
    }
    if (this.frameTasks.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...this.frameTasks]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, EOF_DRAIN_TIMEOUT_MS);
        }),
      ]);
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
    this.shutdown(reason);
  }

  private shutdown(reason: BridgeError): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.shutdownError = reason;
    for (const pending of [...this.pending.values()]) {
      this.failPending(pending, reason);
    }
    for (const active of [...this.active.values()]) {
      active.settled = true;
      if (active.timer !== undefined) {
        clearTimeout(active.timer);
      }
      active.controller.abort(reason);
    }
    this.active.clear();
  }

  private async consumeFrame(frame: { text: string; oversized: boolean }): Promise<void> {
    if (frame.oversized) {
      await this.writeError(null, new BridgeError("protocol_error", "protocol frame exceeds size limit"));
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(frame.text);
    } catch {
      this.logger.warn("rejected malformed JSON frame");
      await this.writeError(null, new BridgeError("protocol_error", "invalid JSON frame"));
      return;
    }
    if (!isRecord(message)) {
      await this.writeError(null, new BridgeError("protocol_error", "protocol frame must be a JSON object"));
      return;
    }
    if (message.jsonrpc !== "2.0") {
      const id = typeof message.id === "string" ? message.id : null;
      await this.writeError(id, new BridgeError("protocol_error", "jsonrpc must equal 2.0"));
      return;
    }

    try {
      if (typeof message.method === "string") {
        if (!("id" in message)) {
          this.logger.debug("ignored inbound notification", { method: message.method });
          return;
        }
        if (typeof message.id !== "string") {
          await this.writeError(null, new BridgeError("protocol_error", "request id must be a string"));
          return;
        }
        await this.dispatchRequest(message.id, message.method, message.params);
        return;
      }
      if ("id" in message) {
        await this.dispatchResponse(message);
        return;
      }
      await this.writeError(null, new BridgeError("protocol_error", "frame is neither a request nor a response"));
    } catch (error) {
      const id = typeof message.id === "string" ? message.id : null;
      this.logger.error("unhandled protocol dispatch failure", { code: errorCodeFromUnknown(error) });
      await this.writeError(id, new BridgeError("internal_error", "unexpected protocol dispatch failure"));
    }
  }

  private async dispatchRequest(requestId: string, method: string, rawParams: unknown): Promise<void> {
    if (method === "cancel") {
      await this.handleCancel(requestId, rawParams);
      return;
    }
    const handler = this.handlers.get(method);
    if (handler === undefined) {
      await this.writeError(requestId, new BridgeError("protocol_error", `unsupported method ${method}`));
      return;
    }

    let params: unknown;
    try {
      params = handler.validateParams(rawParams, "params");
    } catch (error) {
      await this.writeError(requestId, normalizeError(error));
      return;
    }
    if (!isRecord(params) || !isRecord(params.context)) {
      await this.writeError(requestId, new BridgeError("protocol_error", "params.context is required"));
      return;
    }
    const context = params.context as unknown as ProtocolContext;
    if (context.request_id !== requestId) {
      await this.writeError(
        requestId,
        new BridgeError("protocol_error", "context.request_id must match JSON-RPC id"),
      );
      return;
    }
    const key = contextKey(context);
    if (this.active.has(key)) {
      await this.writeError(requestId, new BridgeError("protocol_error", "request is already active"));
      return;
    }

    const startedAt = Date.now();
    const deadlineAt = startedAt + context.deadline_ms;
    const active: ActiveRequest = {
      key,
      requestId,
      context,
      controller: new AbortController(),
      deadlineAt,
      settled: false,
    };
    this.active.set(key, active);

    if (context.cancel.requested) {
      active.controller.abort(
        new BridgeError("cancelled", context.cancel.reason ?? "request marked cancelled by host"),
      );
    } else if (context.deadline_ms <= 0) {
      await this.failActive(active, deadlineError());
      return;
    }
    this.scheduleDeadline(active);

    const operations = this.createOperations(active);
    let result: unknown;
    try {
      result = await handler.handle(params, operations);
    } catch (error) {
      if (!active.settled) {
        const failure = errorCodeFromUnknown(error) === "deadline_exceeded"
          ? deadlineError()
          : normalizeError(error);
        await this.failActive(active, failure);
      }
      return;
    }
    if (active.settled || this.active.get(key) !== active) {
      return;
    }

    let validatedResult: unknown;
    try {
      validatedResult = handler.validateResult(result, "result");
    } catch (error) {
      this.logger.error("request handler returned an invalid result", {
        method,
        reason: error instanceof Error ? error.message : "validation failed",
      });
      await this.failActive(
        active,
        new BridgeError("internal_error", "request handler produced an invalid result"),
      );
      return;
    }
    if (hasDeadlineOutcome(validatedResult)) {
      await this.failActive(active, deadlineError());
      return;
    }
    await this.succeedActive(active, validatedResult);
  }

  private createOperations(active: ActiveRequest): RequestOperations {
    return {
      context: active.context,
      signal: active.controller.signal,
      remainingMs: () => Math.max(0, active.deadlineAt - Date.now()),
      emit: async (method, payload) => {
        if (this.closed || active.settled || this.active.get(active.key) !== active) {
          return;
        }
        if (Date.now() >= active.deadlineAt) {
          await this.failActive(active, deadlineError());
          return;
        }
        this.validateNotificationPayload(method, payload);
        const params = {
          context: active.context,
          ...payload,
        };
        if (hasDeadlineOutcome(params)) {
          await this.failActive(active, deadlineError());
          return;
        }
        const notification: JsonRpcNotification = {
          jsonrpc: "2.0",
          method,
          params,
        };
        await this.writer.write(notification);
      },
      callTool: async (request) => {
        if (this.inputClosed) {
          throw new BridgeError("cancelled", "stdin closed");
        }
        if (active.controller.signal.aborted) {
          throw abortReasonToError(active.controller.signal);
        }
        if (active.settled || this.active.get(active.key) !== active) {
          throw new BridgeError("cancelled", "request is no longer active");
        }
        if (Date.now() >= active.deadlineAt) {
          await this.failActive(active, deadlineError());
          throw deadlineError();
        }
        const callbackId = this.allocateRequestId("tool");
        const params = validateToolCallParams({
          context: {
            protocol_version: active.context.protocol_version,
            request_id: callbackId,
            run_id: active.context.run_id,
            epoch: active.context.epoch,
            deadline_ms: Math.max(0, active.deadlineAt - Date.now()),
            cancel: { requested: false },
          },
          tool_name: request.tool_name,
          arguments: request.arguments,
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        });
        const parameterBytes = Buffer.byteLength(JSON.stringify(params), "utf8");
        if (parameterBytes > MAX_TOOL_ARGUMENT_BYTES) {
          throw new BridgeError("protocol_error", "tool callback arguments exceed the IPC limit");
        }
        const result = await this.requestWithId(
          callbackId,
          "tool_call",
          params,
          validateToolResult,
          active.controller.signal,
        );
        const toolResult = result as ToolResult;
        if (toolResult.status === "deadline_exceeded" || Date.now() >= active.deadlineAt) {
          await this.failActive(active, deadlineError());
          throw deadlineError();
        }
        return toolResult;
      },
    };
  }

  private validateNotificationPayload(method: string, payload: unknown): void {
    if (!isRecord(payload)) {
      throw new BridgeError("protocol_error", "notification payload must be an object");
    }
    const field = <Key extends string>(key: Key): unknown => {
      if (!(key in payload)) {
        throw new BridgeError("protocol_error", `notification payload missing ${key}`);
      }
      return payload[key];
    };
    switch (method) {
      case "worker_delta": {
        const delta = field("delta");
        if (typeof delta !== "string" || Array.from(delta).length > 16_384) {
          throw new BridgeError("protocol_error", "worker_delta.delta must be at most 16384 code points");
        }
        if ("channel" in payload && payload.channel !== undefined && payload.channel !== "thinking" && payload.channel !== "content") {
          throw new BridgeError("protocol_error", "worker_delta.channel must be thinking or content");
        }
        return;
      }
      case "tool_call_started": {
        const toolName = field("tool_name");
        if (typeof toolName !== "string" || toolName.length < 1 || Array.from(toolName).length > 128) {
          throw new BridgeError("protocol_error", "tool_call_started.tool_name is invalid");
        }
        return;
      }
      case "tool_result":
        validateToolResult(field("result"), "tool_result.result");
        return;
      case "usage":
        validateUsage(field("usage"), "usage.usage");
        return;
      case "terminal":
        validateTerminal(field("terminal"), "terminal.terminal");
        return;
      case "bridge_error":
        validateProtocolError(field("error"), "bridge_error.error");
        return;
      default:
        throw new BridgeError("protocol_error", `unsupported notification method ${method}`);
    }
  }

  private allocateRequestId(prefix: string): string {
    let candidate = "";
    do {
      this.outgoingSequence += 1;
      candidate = `${prefix}-${String(this.outgoingSequence).padStart(8, "0")}`;
    } while (this.pending.has(candidate));
    return candidate;
  }

  private requestWithId<TResult>(
    id: string,
    method: string,
    params: unknown,
    validateResult: RequestValidator<TResult>,
    signal: AbortSignal,
  ): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      if (this.closed || this.inputClosed) {
        reject(this.shutdownError ?? new BridgeError("cancelled", "bridge is closed"));
        return;
      }
      if (signal.aborted) {
        reject(abortReasonToError(signal));
        return;
      }

      let settled = false;
      const cleanup = (): void => {
        signal.removeEventListener("abort", pending.abortListener);
      };
      const rejectPending = (error: BridgeError): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.pending.delete(id);
        cleanup();
        reject(error);
      };
      const pending: PendingRequest = {
        abortListener: () => rejectPending(abortReasonToError(signal)),
        reject: rejectPending,
        resolve: (value: unknown): void => {
          if (settled) {
            return;
          }
          let validated: unknown;
          try {
            validated = validateResult(value, "result");
          } catch (error) {
            const normalized = normalizeError(error);
            rejectPending(
              new BridgeError(
                normalized.code,
                normalized.message,
                normalized.retryable,
                normalized.details,
              ),
            );
            return;
          }
          settled = true;
          this.pending.delete(id);
          cleanup();
          resolve(validated as TResult);
        },
      };
      this.pending.set(id, pending);
      signal.addEventListener("abort", pending.abortListener, { once: true });

      void this.writer.write({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }).catch((error: unknown) => {
        rejectPending(new BridgeError("internal_error", "failed to write outgoing request", false, {
          reason: error instanceof Error ? error.message : "write failed",
        }));
      });
    });
  }

  private async dispatchResponse(message: Record<string, unknown>): Promise<void> {
    if (typeof message.id !== "string") {
      await this.writeError(null, new BridgeError("protocol_error", "response id must be a string"));
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending === undefined) {
      this.logger.debug("ignored response for unknown request id", { request_id: message.id });
      return;
    }
    if ("error" in message) {
      try {
        const error = validateProtocolError(message.error, "error");
        pending.reject(new BridgeError(error.code, error.message, error.retryable, error.details));
      } catch {
        pending.reject(new BridgeError("protocol_error", "host returned a malformed error response"));
      }
      return;
    }
    if (!("result" in message)) {
      pending.reject(new BridgeError("protocol_error", "host response has neither result nor error"));
      return;
    }
    pending.resolve(message.result);
  }

  private async handleCancel(requestId: string, rawParams: unknown): Promise<void> {
    let params: { context: ProtocolContext };
    try {
      params = validateCancelParams(rawParams, "params");
    } catch (error) {
      await this.writeError(requestId, normalizeError(error));
      return;
    }
    const { context } = params;
    let target = this.active.get(contextKey(context));
    if (target === undefined && context.cancel.requested) {
      const candidates = [...this.active.values()].filter(
        (entry) => entry.context.run_id === context.run_id && entry.context.epoch === context.epoch,
      );
      if (candidates.length === 1) {
        target = candidates[0];
      }
    }
    if (target !== undefined && context.cancel.requested) {
      target.controller.abort(
        new BridgeError("cancelled", context.cancel.reason ?? "cancelled by host"),
      );
      await this.writeResult(requestId, { status: "cancelled", artifacts: [] });
      return;
    }
    await this.writeResult(requestId, { status: "ok", artifacts: [] });
  }

  private scheduleDeadline(active: ActiveRequest): void {
    const check = (): void => {
      if (active.settled || this.active.get(active.key) !== active) {
        return;
      }
      const remaining = active.deadlineAt - Date.now();
      if (remaining <= 0) {
        void this.failActive(active, deadlineError());
        return;
      }
      active.timer = setTimeout(check, Math.min(remaining, MAX_TIMER_DELAY_MS));
    };
    const remaining = Math.max(0, active.deadlineAt - Date.now());
    active.timer = setTimeout(check, Math.min(remaining, MAX_TIMER_DELAY_MS));
  }

  private finishActive(active: ActiveRequest): void {
    active.settled = true;
    if (active.timer !== undefined) {
      clearTimeout(active.timer);
    }
    if (this.active.get(active.key) === active) {
      this.active.delete(active.key);
    }
  }

  private async succeedActive(active: ActiveRequest, result: unknown): Promise<void> {
    if (active.settled) {
      return;
    }
    if (Date.now() >= active.deadlineAt) {
      await this.failActive(active, deadlineError());
      return;
    }
    this.finishActive(active);
    await this.writeResult(active.requestId, result);
  }

  private async failActive(active: ActiveRequest, error: BridgeError | ReturnType<typeof normalizeError>): Promise<void> {
    if (active.settled) {
      return;
    }
    this.finishActive(active);
    const normalized = error instanceof BridgeError ? normalizeError(error) : error;
    const canonical = normalized.code === "deadline_exceeded"
      ? deadlineProtocolError()
      : normalized;
    const abortError = new BridgeError(
      canonical.code,
      canonical.message,
      canonical.retryable,
      canonical.details,
    );
    active.controller.abort(abortError);
    await this.writeError(active.requestId, canonical);
  }

  private failPending(pending: PendingRequest, error: BridgeError): void {
    pending.reject(error);
  }

  private writeResult(id: string, result: unknown): Promise<void> {
    const response: JsonRpcSuccessResponse = {
      jsonrpc: "2.0",
      id,
      result,
    };
    return this.writer.write(response).catch((error: unknown) => {
      this.logger.error("failed to write response frame", {
        request_id: id,
        code: errorCodeFromUnknown(error),
      });
    });
  }

  private writeError(
    id: string | null,
    error: BridgeError | ReturnType<typeof normalizeError>,
  ): Promise<void> {
    const response: JsonRpcErrorResponse = {
      jsonrpc: "2.0",
      id,
      error: error instanceof BridgeError ? normalizeError(error) : error,
    };
    return this.writer.write(response).catch((writeError: unknown) => {
      this.logger.error("failed to write error frame", {
        request_id: id,
        code: errorCodeFromUnknown(writeError),
      });
    });
  }
}
