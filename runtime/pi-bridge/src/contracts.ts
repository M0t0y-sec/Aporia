export const PROTOCOL_VERSION = "aporia.v0.1" as const;

export const ERROR_CODES = [
  "protocol_error",
  "model_error",
  "tool_error",
  "cancelled",
  "deadline_exceeded",
  "internal_error",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
export type TerminalStatus = "completed" | "failed" | "cancelled" | "deadline_exceeded";
export type ToolResultStatus = "ok" | "error" | "cancelled" | "deadline_exceeded";
export type StructuredRole = "planner" | "extractor" | "supervisor" | "refuter";

export interface Cancellation {
  requested: boolean;
  reason?: string;
}

export interface ProtocolContext {
  protocol_version: typeof PROTOCOL_VERSION;
  request_id: string;
  run_id: string;
  epoch: number;
  deadline_ms: number;
  cancel: Cancellation;
}

export interface Usage {
  input_tokens: number;
  cached_input_tokens: number;
  uncached_input_tokens: number;
  output_tokens: number;
}

export interface ProtocolError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export interface Terminal {
  status: TerminalStatus;
  reason?: string;
}

export interface ArtifactRef {
  artifact_hash: string;
  byte_size: number;
  preview: string;
  media_type?: string;
  line_count?: number;
  redaction_state?: "raw" | "redacted";
}

export interface ToolResult {
  status: ToolResultStatus;
  artifacts: ArtifactRef[];
  summary?: string;
  error?: ProtocolError;
  usage?: Usage;
}

export interface ToolCallParams {
  context: ProtocolContext;
  tool_name: string;
  arguments: Record<string, unknown>;
  attempt?: number;
}

export type ProviderProtocol = "openai" | "anthropic";

export interface ProviderConfig {
  protocol: ProviderProtocol;
  base_url: string;
  model: string;
  api_keys?: string[];
  max_tokens?: number;
  timeout_ms?: number;
  retry_base_ms?: number;
  max_retries?: number;
  prefix_cache_enabled?: boolean;
  max_tokens_field?: "" | "max_tokens" | "max_completion_tokens";
  include_stream_usage?: boolean;
}

export interface RunWorkerParams {
  context: ProtocolContext;
  prompt: string;
  system_prompt?: string;
  tools: string[];
  model?: string;
  session_id?: string;
  provider?: ProviderConfig;
}

export interface CompleteStructuredParams {
  context: ProtocolContext;
  role: StructuredRole;
  input: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  model?: string;
  provider?: ProviderConfig;
}

export interface RunWorkerResult {
  terminal: Terminal;
  artifacts: ArtifactRef[];
  usage: Usage;
  summary?: string;
}

export interface StructuredResult {
  terminal: Terminal;
  data: Record<string, unknown>;
  usage: Usage;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string;
  method: string;
  params: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: string;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: string | null;
  error: ProtocolError;
}

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccessResponse
  | JsonRpcErrorResponse;

const REQUEST_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ARTIFACT_HASH_PATTERN = /^[a-f0-9]{64}$/;

export class BridgeError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    retryable = false,
    details?: Record<string, unknown>,
  ) {
    super(message);
    Object.defineProperty(this, "name", {
      value: "BridgeError",
      enumerable: false,
      configurable: true,
    });
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function clipCodePoints(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return Array.from(value).slice(0, maxLength).join("");
}

export function clipUtf8(value: string, maxBytes: number, maxCodePoints = maxBytes): string {
  let result = "";
  let bytes = 0;
  let codePoints = 0;
  for (const character of value) {
    if (codePoints >= maxCodePoints) {
      break;
    }
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > maxBytes) {
      break;
    }
    result += character;
    bytes += characterBytes;
    codePoints += 1;
  }
  return result;
}

function fail(label: string, message: string): never {
  throw new BridgeError("protocol_error", `${label}: ${message}`);
}

function assertRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!isRecord(value)) {
    fail(label, "must be an object");
  }
}

function assertAllowedKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!(key in value)) {
      fail(label, `missing required field ${key}`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(label, `unexpected field ${key}`);
    }
  }
}

function assertString(value: unknown, label: string, minimum = 0, maximum?: number): asserts value is string {
  if (typeof value !== "string") {
    fail(label, "must be a string");
  }
  const length = codePointLength(value);
  if (length < minimum) {
    fail(label, `must contain at least ${minimum} code point(s)`);
  }
  if (maximum !== undefined && length > maximum) {
    fail(label, `must contain at most ${maximum} code points`);
  }
}

function assertPatternString(value: unknown, label: string): asserts value is string {
  assertString(value, label, 1, 128);
  if (!REQUEST_ID_PATTERN.test(value)) {
    fail(label, "contains invalid characters");
  }
}

function assertNonNegativeInteger(value: unknown, label: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    fail(label, "must be a non-negative safe integer");
  }
}

function assertPositiveInteger(value: unknown, label: string): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    fail(label, "must be a positive safe integer");
  }
}

function assertBoolean(value: unknown, label: string): asserts value is boolean {
  if (typeof value !== "boolean") {
    fail(label, "must be a boolean");
  }
}

export function validateContext(value: unknown, label = "context"): ProtocolContext {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["protocol_version", "request_id", "run_id", "epoch", "deadline_ms", "cancel"],
    [],
    label,
  );
  if (value.protocol_version !== PROTOCOL_VERSION) {
    fail(`${label}.protocol_version`, `must equal ${PROTOCOL_VERSION}`);
  }
  assertPatternString(value.request_id, `${label}.request_id`);
  assertPatternString(value.run_id, `${label}.run_id`);
  assertNonNegativeInteger(value.epoch, `${label}.epoch`);
  assertNonNegativeInteger(value.deadline_ms, `${label}.deadline_ms`);
  validateCancellation(value.cancel, `${label}.cancel`);
  return value as unknown as ProtocolContext;
}

export function validateCancellation(value: unknown, label = "cancel"): Cancellation {
  assertRecord(value, label);
  assertAllowedKeys(value, ["requested"], ["reason"], label);
  assertBoolean(value.requested, `${label}.requested`);
  if ("reason" in value) {
    assertString(value.reason, `${label}.reason`, 0, 512);
  }
  return value as unknown as Cancellation;
}

export function validateUsage(value: unknown, label = "usage"): Usage {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["input_tokens", "cached_input_tokens", "uncached_input_tokens", "output_tokens"],
    [],
    label,
  );
  assertNonNegativeInteger(value.input_tokens, `${label}.input_tokens`);
  assertNonNegativeInteger(value.cached_input_tokens, `${label}.cached_input_tokens`);
  assertNonNegativeInteger(value.uncached_input_tokens, `${label}.uncached_input_tokens`);
  assertNonNegativeInteger(value.output_tokens, `${label}.output_tokens`);
  return value as unknown as Usage;
}

export function validateArtifactRef(value: unknown, label = "artifact"): ArtifactRef {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["artifact_hash", "byte_size", "preview"],
    ["media_type", "line_count", "redaction_state"],
    label,
  );
  assertString(value.artifact_hash, `${label}.artifact_hash`, 64, 64);
  if (!ARTIFACT_HASH_PATTERN.test(value.artifact_hash)) {
    fail(`${label}.artifact_hash`, "must be 64 lowercase hexadecimal characters");
  }
  assertNonNegativeInteger(value.byte_size, `${label}.byte_size`);
  assertString(value.preview, `${label}.preview`, 0, 4096);
  if (utf8ByteLength(value.preview) > 4096) {
    fail(`${label}.preview`, "must be at most 4096 UTF-8 bytes");
  }
  if ("media_type" in value) {
    assertString(value.media_type, `${label}.media_type`, 0, 128);
  }
  if ("line_count" in value) {
    assertNonNegativeInteger(value.line_count, `${label}.line_count`);
  }
  if (
    "redaction_state" in value
    && value.redaction_state !== "raw"
    && value.redaction_state !== "redacted"
  ) {
    fail(`${label}.redaction_state`, "must be raw or redacted");
  }
  return value as unknown as ArtifactRef;
}

export function validateProtocolError(value: unknown, label = "error"): ProtocolError {
  assertRecord(value, label);
  assertAllowedKeys(value, ["code", "message", "retryable"], ["details"], label);
  if (!ERROR_CODES.includes(value.code as ErrorCode)) {
    fail(`${label}.code`, "is not a supported error code");
  }
  assertString(value.message, `${label}.message`, 1, 2048);
  assertBoolean(value.retryable, `${label}.retryable`);
  if ("details" in value) {
    assertRecord(value.details, `${label}.details`);
    if (Object.keys(value.details).length > 32) {
      fail(`${label}.details`, "must contain at most 32 fields");
    }
  }
  return value as unknown as ProtocolError;
}

export function validateTerminal(value: unknown, label = "terminal"): Terminal {
  assertRecord(value, label);
  assertAllowedKeys(value, ["status"], ["reason"], label);
  const statuses: TerminalStatus[] = [
    "completed",
    "failed",
    "cancelled",
    "deadline_exceeded",
  ];
  if (!statuses.includes(value.status as TerminalStatus)) {
    fail(`${label}.status`, "is not a supported terminal status");
  }
  if ("reason" in value) {
    assertString(value.reason, `${label}.reason`, 0, 1024);
  }
  return value as unknown as Terminal;
}

export function validateToolResult(value: unknown, label = "tool_result"): ToolResult {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["status", "artifacts"],
    ["summary", "error", "usage"],
    label,
  );
  const statuses: ToolResultStatus[] = ["ok", "error", "cancelled", "deadline_exceeded"];
  if (!statuses.includes(value.status as ToolResultStatus)) {
    fail(`${label}.status`, "is not a supported tool result status");
  }
  if (!Array.isArray(value.artifacts) || value.artifacts.length > 128) {
    fail(`${label}.artifacts`, "must be an array with at most 128 items");
  }
  value.artifacts.forEach((artifact, index) => {
    validateArtifactRef(artifact, `${label}.artifacts[${index}]`);
  });
  if ("summary" in value) {
    assertString(value.summary, `${label}.summary`, 0, 4096);
  }
  if ("error" in value) {
    validateProtocolError(value.error, `${label}.error`);
  }
  if ("usage" in value) {
    validateUsage(value.usage, `${label}.usage`);
  }
  return value as unknown as ToolResult;
}

export function validateRunWorkerResult(value: unknown, label = "result"): RunWorkerResult {
  assertRecord(value, label);
  assertAllowedKeys(value, ["terminal", "artifacts", "usage"], ["summary"], label);
  validateTerminal(value.terminal, `${label}.terminal`);
  if (!Array.isArray(value.artifacts) || value.artifacts.length > 128) {
    fail(`${label}.artifacts`, "must be an array with at most 128 items");
  }
  value.artifacts.forEach((artifact, index) => {
    validateArtifactRef(artifact, `${label}.artifacts[${index}]`);
  });
  if ("summary" in value) {
    assertString(value.summary, `${label}.summary`, 0, 4096);
  }
  validateUsage(value.usage, `${label}.usage`);
  return value as unknown as RunWorkerResult;
}

export function validateStructuredResult(value: unknown, label = "result"): StructuredResult {
  assertRecord(value, label);
  assertAllowedKeys(value, ["terminal", "data", "usage"], [], label);
  validateTerminal(value.terminal, `${label}.terminal`);
  assertRecord(value.data, `${label}.data`);
  if (Object.keys(value.data).length > 256) {
    fail(`${label}.data`, "must contain at most 256 top-level fields");
  }
  validateUsage(value.usage, `${label}.usage`);
  return value as unknown as StructuredResult;
}

export function validateToolCallParams(value: unknown, label = "params"): ToolCallParams {
  assertRecord(value, label);
  assertAllowedKeys(value, ["context", "tool_name", "arguments"], ["attempt"], label);
  validateContext(value.context, `${label}.context`);
  assertString(value.tool_name, `${label}.tool_name`, 1, 128);
  assertRecord(value.arguments, `${label}.arguments`);
  if ("attempt" in value) {
    assertPositiveInteger(value.attempt, `${label}.attempt`);
  }
  return value as unknown as ToolCallParams;
}

export function validateProviderConfig(value: unknown, label = "provider"): ProviderConfig {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["protocol", "base_url", "model"],
    [
      "api_keys",
      "max_tokens",
      "timeout_ms",
      "retry_base_ms",
      "max_retries",
      "prefix_cache_enabled",
      "max_tokens_field",
      "include_stream_usage",
    ],
    label,
  );
  if (value.protocol !== "openai" && value.protocol !== "anthropic") {
    fail(`${label}.protocol`, "must be openai or anthropic");
  }
  assertString(value.base_url, `${label}.base_url`, 1, 1024);
  assertString(value.model, `${label}.model`, 1, 256);
  if ("api_keys" in value) {
    if (!Array.isArray(value.api_keys) || value.api_keys.length > 16) {
      fail(`${label}.api_keys`, "must be an array with at most 16 items");
    }
    value.api_keys.forEach((key, index) => {
      assertString(key, `${label}.api_keys[${index}]`, 0, 1024);
    });
  }
  if ("max_tokens" in value) {
    assertPositiveInteger(value.max_tokens, `${label}.max_tokens`);
  }
  if ("timeout_ms" in value) {
    assertPositiveInteger(value.timeout_ms, `${label}.timeout_ms`);
  }
  if ("retry_base_ms" in value) {
    assertPositiveInteger(value.retry_base_ms, `${label}.retry_base_ms`);
  }
  if ("max_retries" in value) {
    assertNonNegativeInteger(value.max_retries, `${label}.max_retries`);
  }
  if ("prefix_cache_enabled" in value) {
    assertBoolean(value.prefix_cache_enabled, `${label}.prefix_cache_enabled`);
  }
  if ("max_tokens_field" in value) {
    if (
      value.max_tokens_field !== ""
      && value.max_tokens_field !== "max_tokens"
      && value.max_tokens_field !== "max_completion_tokens"
    ) {
      fail(`${label}.max_tokens_field`, "must be '', max_tokens, or max_completion_tokens");
    }
  }
  if ("include_stream_usage" in value) {
    assertBoolean(value.include_stream_usage, `${label}.include_stream_usage`);
  }
  return value as unknown as ProviderConfig;
}

export function validateRunWorkerParams(value: unknown, label = "params"): RunWorkerParams {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["context", "prompt", "tools"],
    ["system_prompt", "model", "session_id", "provider"],
    label,
  );
  validateContext(value.context, `${label}.context`);
  assertString(value.prompt, `${label}.prompt`, 1, 131072);
  if ("system_prompt" in value) {
    assertString(value.system_prompt, `${label}.system_prompt`, 0, 32768);
  }
  if (!Array.isArray(value.tools) || value.tools.length > 256) {
    fail(`${label}.tools`, "must be an array with at most 256 items");
  }
  value.tools.forEach((tool, index) => {
    assertString(tool, `${label}.tools[${index}]`, 1, 128);
  });
  if ("model" in value) {
    assertString(value.model, `${label}.model`, 0, 256);
  }
  if ("session_id" in value) {
    assertString(value.session_id, `${label}.session_id`, 0, 256);
  }
  if ("provider" in value) {
    validateProviderConfig(value.provider, `${label}.provider`);
  }
  return value as unknown as RunWorkerParams;
}

export function validateCompleteStructuredParams(
  value: unknown,
  label = "params",
): CompleteStructuredParams {
  assertRecord(value, label);
  assertAllowedKeys(
    value,
    ["context", "role", "input", "output_schema"],
    ["model", "provider"],
    label,
  );
  validateContext(value.context, `${label}.context`);
  const roles: StructuredRole[] = ["planner", "extractor", "supervisor", "refuter"];
  if (!roles.includes(value.role as StructuredRole)) {
    fail(`${label}.role`, "is not a supported structured role");
  }
  assertRecord(value.input, `${label}.input`);
  assertRecord(value.output_schema, `${label}.output_schema`);
  if (Object.keys(value.output_schema).length > 128) {
    fail(`${label}.output_schema`, "must contain at most 128 fields");
  }
  if ("model" in value) {
    assertString(value.model, `${label}.model`, 0, 256);
  }
  if ("provider" in value) {
    validateProviderConfig(value.provider, `${label}.provider`);
  }
  return value as unknown as CompleteStructuredParams;
}

export function validateCancelParams(value: unknown, label = "params"): { context: ProtocolContext } {
  assertRecord(value, label);
  assertAllowedKeys(value, ["context"], [], label);
  validateContext(value.context, `${label}.context`);
  return value as unknown as { context: ProtocolContext };
}

export function normalizeError(error: unknown): ProtocolError {
  if (error instanceof BridgeError) {
    const safeMessage = clipCodePoints(error.message || "bridge error", 2048);
    const safe: ProtocolError = {
      code: error.code,
      message: safeMessage.length > 0 ? safeMessage : "bridge error",
      retryable: error.retryable,
    };
    if (error.details !== undefined) {
      const details = Object.fromEntries(Object.entries(error.details).slice(0, 32));
      safe.details = details;
    }
    return safe;
  }
  return {
    code: "internal_error",
    message: "unexpected bridge failure",
    retryable: false,
  };
}

export function errorCodeFromUnknown(error: unknown): ErrorCode {
  if (error instanceof BridgeError) {
    return error.code;
  }
  if (isRecord(error) && ERROR_CODES.includes(error.code as ErrorCode)) {
    return error.code as ErrorCode;
  }
  return "internal_error";
}
