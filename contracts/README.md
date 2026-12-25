# Aporia v0.1 shared contracts

The schemas directory is the cross-language source of truth. Go and TypeScript implementations must validate the same fixtures before changing a field. Every line on bridge stdout is one JSON object. Diagnostics go to stderr only.

## HTTP health status

`GET /api/v1/health` declares its wire mode explicitly. A replay response identifies the benchmark archive and reports its run count and trace integrity. A live status document reports component states and can identify its source as `control_plane`. Both shapes use an allowlist of public fields. The live example represents a degraded service for schema testing. [Shared health contract](schemas/control-plane-api.schema.json)

The console displays a valid replay response as a read-only archive. Its legacy reader also accepts the original four component fields. Invalid or mixed-mode replies select the local fixture display.

## RPC boundary

- run_worker_loop starts a tool-capable Pi loop.
- The TS bridge sends tool_call requests back to Go while that call is pending. Go answers with status, a short summary, and artifact references. Raw large output never crosses the pipe.
- complete_structured is the no-tools path for planner, extractor, supervisor, and refuter calls.
- worker_delta, tool_call_started, usage, terminal, and bridge_error are server events. Every event carries protocol version, request/run IDs, epoch, deadline, and cancellation state.

## Artifact rule

An artifact envelope is metadata only. artifact_hash is a lowercase SHA-256, byte_size is the raw byte count, and preview is capped at 4096 characters by schema and must be capped at 4096 UTF-8 bytes by both implementations. Consumers fetch slices by hash and offset through the Go host instead of sending raw output through JSON-RPC.

## Lifecycle and error rules

Requests are correlated by id and context.request_id. Tool retries must be idempotent by event_id in the host layer. EOF, protocol violations, model failures, tool failures, cancellation, and deadlines map to explicit terminal/error codes. A missing or malformed context is a protocol error. run_worker_loop and complete_structured share the same four-column usage ledger.

The initial transport is stdin/stdout JSON-RPC with independent reader/writer loops. The host owns process-tree termination. The bridge treats stdin EOF as a shutdown signal and exits without writing a protocol line after the pipe is closed.

## Synthetic benchmark contracts

`schemas/evidence.schema.json` defines a typed Finding/Evidence envelope with polymorphic references for inert fixture, HTTP-pair, CLI, code-flow, crash-dump and browser-trace evidence. It records a reproduction mode and verification level, while the benchmark fixture remains `observed`; a model-proposed `verified` value is not accepted by the test gate unless retest and refuter fields satisfy the separate deterministic rule.

`schemas/replay.schema.json` defines a redacted trace envelope. Events carry increasing sequence numbers, run/epoch identity, payload hash/byte count, optional artifact references, timing and token usage. Raw prompt/tool payloads are not required in a replay event.

`schemas/benchmark.schema.json`, `benchmark-case.schema.json` and `benchmark-suite.schema.json` define metrics and a fixed 12-case smoke suite. Every case explicitly sets `synthetic_only: true`, `network_access: false` and `command_execution: false`. These are data contracts and validation fixtures only. They do not implement a benchmark runner, replay engine, target executor or CLI workflow.
