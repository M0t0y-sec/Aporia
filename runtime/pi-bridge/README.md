# Aporia pi-bridge

`pi-bridge` is the TypeScript model runtime subprocess for Aporia v0.1. It uses
newline-delimited JSON-RPC 2.0 on `stdin` and `stdout`, with diagnostics written
only to `stderr`.

## Run

From the package directory, install the locked development dependencies and run the checks.

```powershell
bun install --frozen-lockfile
bun run typecheck
bun test
```

The strict TypeScript check covers both `src/` and `test/`. Bun runs the tests using its support for `node:test` and `node:assert/strict`. Start the stdio subprocess with `bun run src/main.ts`.

The process handles these host requests:

- `run_worker_loop` emits worker events and calls the host back through a
  `tool_call` JSON-RPC request.
- `complete_structured` returns deterministic mock data for a focused JSON
  Schema subset (`type`, `const`, `enum`, `default`, object properties and
  required fields, array items and length bounds, string length bounds, and
  numeric bounds). Unsupported assertion keywords fail with `model_error`
  instead of returning unverified data.
- `cancel` aborts an active request by `run_id`, `epoch`, and `request_id`.
- `tool_call` received from the host is rejected with `tool_error` because tool
  authorization and execution belong to Go.

## Protocol behavior

- Input is read continuously while request handlers run. Tool callback
  responses are correlated through a per-process pending request map.
- Writes go through a single ordered writer queue. `stdout` never receives log
  lines.
- Request deadlines are relative millisecond durations. Every deadline path
  cancels pending tool callbacks and finishes with the outer JSON-RPC error
  `{"code":"deadline_exceeded","message":"bridge deadline elapsed","retryable":false}`.
- Tool and worker outputs use `artifact_hash`, `byte_size`, and a preview capped
  at 4096 UTF-8 bytes. Non-contract raw fields in tool results are rejected.
- Closing `stdin` aborts pending callbacks, drains already-received requests for
  a short window, clears timers, and lets the process exit.

## Mock usage

Mock model usage is a deterministic local estimate based on UTF-8 byte length
divided by four. It is not provider billing data and always reports
`cached_input_tokens: 0`, with all estimated input tokens in
`uncached_input_tokens`. If Go supplies `usage` on a tool callback result, those
explicit fields are aggregated into the worker total; the bridge does not infer
cache hits from host tool usage.

Set `APORIA_PI_BRIDGE_LOG` to `debug`, `info`, `warn`, `error`, or `silent` to
control `stderr` diagnostics.
