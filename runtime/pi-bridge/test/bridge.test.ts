import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { buildArtifactRef, previewText } from "../src/artifacts";
import type { ProtocolContext, ProtocolError, RunWorkerResult, Terminal, ToolResult, Usage } from "../src/contracts";
import { matchesSchema } from "../src/schema-mock";
import { responseForId, startBridgeClient, type BridgeTestClient } from "./support";

const CONTEXT = {
  protocol_version: "aporia.v0.1",
  request_id: "",
  run_id: "run-demo-001",
  epoch: 1,
  deadline_ms: 30000,
  cancel: { requested: false },
};

function requestContext(requestId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...CONTEXT,
    request_id: requestId,
    ...overrides,
  };
}

function request(
  method: string,
  context: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: context.request_id,
    method,
    params: {
      context,
      ...extra,
    },
  };
}

async function withClient(run: (client: BridgeTestClient) => Promise<void>): Promise<void> {
  const client = await startBridgeClient();
  try {
    await run(client);
  } finally {
    await client.dispose();
  }
}

describe("artifact boundary helpers", () => {
  test("clip previews to 4096 UTF-8 bytes and emit only a content-addressed reference", () => {
    const content = `${"é".repeat(3000)}\nsecret-tail`;
    const artifact = buildArtifactRef(content, {
      media_type: "text/plain",
      redaction_state: "redacted",
    });
    const expectedHash = createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");

    assert.equal(artifact.artifact_hash, expectedHash);
    assert.equal(artifact.byte_size, Buffer.byteLength(content, "utf8"));
    assert.ok(Buffer.byteLength(artifact.preview, "utf8") <= 4096);
    assert.ok(!artifact.preview.includes("secret-tail"));
    assert.equal(artifact.preview, previewText(content));
    assert.equal(artifact.media_type, "text/plain");
    assert.equal(artifact.redaction_state, "redacted");
    assert.equal(artifact.line_count, 2);
  });
});

describe("complete_structured", () => {
  test("synthesizes deterministic schema-compliant data", async () => {
    await withClient(async (client) => {
      const requestId = "structured-1";
      const context = requestContext(requestId);
      const outputSchema = {
        type: "object",
        required: ["decision", "items"],
        additionalProperties: false,
        properties: {
          decision: { type: "string", enum: ["allow"] },
          items: {
            type: "array",
            minItems: 2,
            maxItems: 3,
            items: { type: "integer", minimum: 1 },
          },
          audited: { type: "boolean" },
        },
      };
      client.send(request("complete_structured", context, {
        role: "planner",
        input: { facts: [{ id: "fact-1" }] },
        output_schema: outputSchema,
        model: "mock/deterministic",
      }));

      const response = await client.waitFor(responseForId(requestId));
      assert.equal(response.jsonrpc, "2.0");
      assert.equal(response.error, undefined);
      const result = response.result as Record<string, unknown>;
      assert.deepEqual(result.terminal, { status: "completed" });
      assert.equal(matchesSchema(result.data, outputSchema), true);
      assert.deepEqual(result.data, {
        decision: "allow",
        items: [1, 1],
        audited: false,
      });
      const usage = result.usage as Usage;
      assert.equal(usage.cached_input_tokens, 0);
      assert.equal(usage.uncached_input_tokens, usage.input_tokens);
      assert.equal(client.rawStderr, "");
    });
  });

  test("returns a contract error for an unsatisfiable output schema", async () => {
    await withClient(async (client) => {
      const requestId = "structured-bad";
      const context = requestContext(requestId);
      client.send(request("complete_structured", context, {
        role: "extractor",
        input: {},
        output_schema: { type: "string", minLength: 10_000_000 },
      }));
      const response = await client.waitFor(responseForId(requestId));
      assert.equal(response.result, undefined);
      const error = response.error as ProtocolError;
      assert.equal(error.code, "model_error");
      assert.equal(error.retryable, false);
    });
  });

  test("rejects unsupported schema keywords instead of emitting unverified data", async () => {
    await withClient(async (client) => {
      const requestId = "structured-unsupported";
      client.send(request("complete_structured", requestContext(requestId), {
        role: "planner",
        input: {},
        output_schema: {
          type: "object",
          oneOf: [{ required: ["left"] }, { required: ["right"] }],
        },
      }));
      const response = await client.waitFor(responseForId(requestId));
      assert.equal(response.result, undefined);
      const error = response.error as ProtocolError;
      assert.equal(error.code, "model_error");
      assert.equal(error.retryable, false);
    });
  });
});

describe("run_worker_loop and full-duplex tool callbacks", () => {
  test("keeps reading requests while a tool callback is pending and forwards only artifact refs", async () => {
    await withClient(async (client) => {
      const workerId = "worker-1";
      const workerContext = requestContext(workerId);
      const artifact = {
        artifact_hash: "a".repeat(64),
        byte_size: 4096,
        preview: "safe preview",
        media_type: "application/json",
        line_count: 1,
        redaction_state: "redacted",
      };
      client.send(request("run_worker_loop", workerContext, {
        prompt: "Inspect the authorized fixture.",
        tools: ["http_request", "shell_read"],
        model: "mock/deterministic",
        session_id: "session-demo-001",
      }));

      const toolRequest = await client.waitFor((message) => message.method === "tool_call");
      const toolId = toolRequest.id as string;
      const toolParams = toolRequest.params as Record<string, unknown>;
      assert.equal(toolParams.tool_name, "http_request");
      assert.deepEqual(toolParams.arguments, {
        method: "GET",
        url: "https://fixture.invalid/health",
      });
      const callbackContext = toolParams.context as ProtocolContext;
      assert.equal(callbackContext.protocol_version, "aporia.v0.1");
      assert.equal(callbackContext.request_id, toolId);
      assert.equal(callbackContext.run_id, workerContext.run_id);
      assert.equal(callbackContext.epoch, workerContext.epoch);

      const parallelId = "structured-during-callback";
      client.send(request("complete_structured", requestContext(parallelId), {
        role: "supervisor",
        input: {},
        output_schema: { type: "object", properties: { verdict: { type: "string" } } },
      }));
      const parallelResponse = await client.waitFor(responseForId(parallelId));
      assert.deepEqual((parallelResponse.result as Record<string, unknown>).terminal, {
        status: "completed",
      });

      const toolResult = {
        status: "ok",
        summary: "HTTP response stored as an artifact.",
        artifacts: [artifact],
        usage: {
          input_tokens: 4,
          cached_input_tokens: 3,
          uncached_input_tokens: 1,
          output_tokens: 2,
        },
      };
      client.send({
        jsonrpc: "2.0",
        id: toolId,
        result: toolResult,
      });

      const workerResponse = await client.waitFor(responseForId(workerId));
      const workerResult = workerResponse.result as Record<string, unknown>;
      assert.deepEqual(workerResult.terminal, { status: "completed" });
      assert.deepEqual(workerResult.artifacts, [artifact]);
      const workerUsage = workerResult.usage as Usage;
      assert.ok(workerUsage.input_tokens >= 4);
      assert.ok(workerUsage.output_tokens >= 2);
      assert.equal(
        workerUsage.cached_input_tokens + workerUsage.uncached_input_tokens,
        workerUsage.input_tokens,
      );

      const workerMessages = client.messages
        .filter((message) => message.method !== undefined)
        .filter((message) => {
          const params = message.params as Record<string, unknown>;
          return (params.context as Record<string, unknown>).request_id === workerId;
        });
      assert.deepEqual(workerMessages.map((message) => message.method), [
        "worker_delta",
        "tool_call_started",
        "tool_result",
        "usage",
        "terminal",
      ]);
      const toolResultEvent = workerMessages.find((message) => message.method === "tool_result");
      assert.deepEqual((toolResultEvent?.params as Record<string, unknown>).result, toolResult);
      assert.equal(client.messages.every((message) => message.jsonrpc === "2.0"), true);
      assert.doesNotMatch(client.rawStdout, /HTTP\/1\.1 200 OK/u);
    });
  });

  test("reports zero cache hits for mock token estimates", async () => {
    await withClient(async (client) => {
      const workerId = "worker-usage";
      client.send(request("run_worker_loop", requestContext(workerId), {
        prompt: "Inspect the fixture.",
        tools: [],
      }));
      const response = await client.waitFor(responseForId(workerId));
      const result = response.result as Record<string, unknown>;
      const usage = result.usage as Usage;
      assert.deepEqual(result.terminal, { status: "completed" });
      assert.equal(usage.cached_input_tokens, 0);
      assert.equal(usage.uncached_input_tokens, usage.input_tokens);
    });
  });

  test("rejects a non-contract raw tool response without leaking it to stdout", async () => {
    await withClient(async (client) => {
      const workerId = "worker-raw";
      client.send(request("run_worker_loop", requestContext(workerId), {
        prompt: "Check output bounds.",
        tools: ["http_request"],
      }));
      const toolRequest = await client.waitFor((message) => message.method === "tool_call");
      client.send({
        jsonrpc: "2.0",
        id: toolRequest.id,
        result: {
          status: "ok",
          artifacts: [],
          content: "RAW_TOOL_OUTPUT_MUST_NOT_CROSS_IPC",
        },
      });
      const response = await client.waitFor(responseForId(workerId));
      const workerResult = response.result as Record<string, unknown>;
      assert.equal((workerResult.terminal as Terminal).status, "failed");
      assert.deepEqual(workerResult.artifacts, []);
      assert.ok(!client.rawStdout.includes("RAW_TOOL_OUTPUT_MUST_NOT_CROSS_IPC"));
    });
  });

  test("correlates concurrent callbacks by id and accepts out-of-order responses", async () => {
    await withClient(async (client) => {
      const contextA = requestContext("worker-a", { run_id: "run-a" });
      const contextB = requestContext("worker-b", { run_id: "run-b" });
      client.send(request("run_worker_loop", contextA, {
        prompt: "Inspect fixture A.",
        tools: ["http_request"],
      }));
      client.send(request("run_worker_loop", contextB, {
        prompt: "Inspect fixture B.",
        tools: ["http_request"],
      }));
      const secondCallback = await client.waitFor(
        (message) => message.method === "tool_call"
          && client.messages.filter((entry) => entry.method === "tool_call").length === 2,
      );
      assert.equal(secondCallback.method, "tool_call");
      const toolRequests = client.messages.filter((message) => message.method === "tool_call");
      assert.equal(new Set(toolRequests.map((message) => message.id)).size, 2);

      const aRequest = toolRequests.find((message) =>
        ((message.params as Record<string, unknown>).context as Record<string, unknown>).run_id === "run-a"
      );
      const bRequest = toolRequests.find((message) =>
        ((message.params as Record<string, unknown>).context as Record<string, unknown>).run_id === "run-b"
      );
      assert.notEqual(aRequest, undefined);
      assert.notEqual(bRequest, undefined);

      const artifactB = {
        artifact_hash: "b".repeat(64),
        byte_size: 10,
        preview: "B",
      };
      const artifactA = {
        artifact_hash: "c".repeat(64),
        byte_size: 20,
        preview: "A",
      };
      client.send({
        jsonrpc: "2.0",
        id: bRequest?.id,
        result: { status: "ok", artifacts: [artifactB] },
      });
      client.send({
        jsonrpc: "2.0",
        id: aRequest?.id,
        result: { status: "ok", artifacts: [artifactA] },
      });

      const responseA = await client.waitFor(responseForId("worker-a"));
      const responseB = await client.waitFor(responseForId("worker-b"));
      assert.deepEqual((responseA.result as Record<string, unknown>).artifacts, [artifactA]);
      assert.deepEqual((responseB.result as Record<string, unknown>).artifacts, [artifactB]);
    });
  });

  test("refuses an inbound tool_call request because the host executes tools", async () => {
    await withClient(async (client) => {
      const requestId = "inbound-tool-1";
      client.send({
        jsonrpc: "2.0",
        id: requestId,
        method: "tool_call",
        params: {
          context: requestContext(requestId),
          tool_name: "http_request",
          arguments: { method: "GET", url: "https://fixture.invalid/health" },
          attempt: 1,
        },
      });
      const response = await client.waitFor(responseForId(requestId));
      const rejected = response.result as ToolResult;
      assert.equal(rejected.status, "error");
      assert.deepEqual(rejected.artifacts, []);
      assert.equal(rejected.error?.code, "tool_error");
      assert.equal(rejected.error?.retryable, false);
    });
  });

  test("cancels an in-flight callback and returns terminal cancellation", async () => {
    await withClient(async (client) => {
      const workerId = "worker-cancel";
      const workerContext = requestContext(workerId);
      client.send(request("run_worker_loop", workerContext, {
        prompt: "Inspect the fixture.",
        tools: ["http_request"],
      }));
      await client.waitFor((message) => message.method === "tool_call");

      const cancelId = "cancel-1";
      client.send({
        jsonrpc: "2.0",
        id: cancelId,
        method: "cancel",
        params: {
          context: {
            ...workerContext,
            cancel: { requested: true, reason: "operator stopped the run" },
          },
        },
      });
      const cancelResponse = await client.waitFor(responseForId(cancelId));
      assert.deepEqual(cancelResponse.result, { status: "cancelled", artifacts: [] });

      const workerResponse = await client.waitFor(responseForId(workerId));
      const terminal = (workerResponse.result as RunWorkerResult).terminal;
      assert.equal(terminal.status, "cancelled");
      assert.equal(terminal.reason, "operator stopped the run");
    });
  });

  test("enforces request deadlines even while a tool callback is pending", async () => {
    await withClient(async (client) => {
      const workerId = "worker-deadline";
      client.send(request("run_worker_loop", requestContext(workerId, { deadline_ms: 80 }), {
        prompt: "Inspect the fixture.",
        tools: ["http_request"],
      }));
      await client.waitFor((message) => message.method === "tool_call");
      const response = await client.waitFor(responseForId(workerId), 2000);
      assert.equal(response.result, undefined);
      assert.deepEqual(response.error, {
        code: "deadline_exceeded",
        message: "bridge deadline elapsed",
        retryable: false,
      });
      const terminalEvents = client.messages.filter((message) => {
        if (message.method !== "terminal") {
          return false;
        }
        const params = message.params as Record<string, unknown>;
        return (params.context as Record<string, unknown>).request_id === workerId;
      });
      assert.deepEqual(terminalEvents, []);
    });
  });

  test("maps a callback deadline result to the same outer deadline error", async () => {
    await withClient(async (client) => {
      const workerId = "worker-deadline-result";
      client.send(request("run_worker_loop", requestContext(workerId, { deadline_ms: 1000 }), {
        prompt: "Inspect the fixture.",
        tools: ["http_request"],
      }));
      const toolRequest = await client.waitFor((message) => message.method === "tool_call");
      client.send({
        jsonrpc: "2.0",
        id: toolRequest.id,
        result: {
          status: "deadline_exceeded",
          artifacts: [],
          summary: "host callback timed out",
        },
      });
      const response = await client.waitFor(responseForId(workerId));
      assert.equal(response.result, undefined);
      assert.deepEqual(response.error, {
        code: "deadline_exceeded",
        message: "bridge deadline elapsed",
        retryable: false,
      });
      const terminalEvents = client.messages.filter((message) => {
        if (message.method !== "terminal") {
          return false;
        }
        const params = message.params as Record<string, unknown>;
        return (params.context as Record<string, unknown>).request_id === workerId;
      });
      assert.deepEqual(terminalEvents, []);
    });
  });
});

describe("framing and lifecycle", () => {
  test("reports malformed frames with JSON-RPC errors and continues serving", async () => {
    await withClient(async (client) => {
      client.sendRaw("{not-json");
      const parseError = await client.waitFor((message) => message.id === null && "error" in message);
      assert.deepEqual(parseError.error, {
        code: "protocol_error",
        message: "invalid JSON frame",
        retryable: false,
      });

      const requestId = "after-parse-error";
      client.send(request("complete_structured", requestContext(requestId), {
        role: "refuter",
        input: {},
        output_schema: { type: "object" },
      }));
      const response = await client.waitFor(responseForId(requestId));
      assert.deepEqual((response.result as Record<string, unknown>).terminal, {
        status: "completed",
      });
    });
  });

  test("returns deadline_exceeded immediately when deadline_ms is zero", async () => {
    await withClient(async (client) => {
      const requestId = "zero-deadline";
      client.send(request("complete_structured", requestContext(requestId, { deadline_ms: 0 }), {
        role: "planner",
        input: {},
        output_schema: { type: "object" },
      }));
      const response = await client.waitFor(responseForId(requestId));
      assert.deepEqual(response.error, {
        code: "deadline_exceeded",
        message: "bridge deadline elapsed",
        retryable: false,
      });
    });
  });

  test("keeps diagnostics on stderr and stdout limited to JSON-RPC frames", async () => {
    const client = await startBridgeClient({ logLevel: "debug" });
    try {
      client.send({
        jsonrpc: "2.0",
        method: "ignored_notification",
        params: {},
      });
      const requestId = "stdout-audit";
      client.send(request("complete_structured", requestContext(requestId), {
        role: "planner",
        input: {},
        output_schema: { type: "object" },
      }));
      const response = await client.waitFor(responseForId(requestId));
      assert.notEqual(response.result, undefined);
      assert.ok(client.rawStderr.includes("ignored inbound notification"));

      const lines = client.rawStdout.trim().split(/\r?\n/u);
      assert.ok(lines.length > 0);
      for (const line of lines) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        assert.equal(parsed.jsonrpc, "2.0");
      }
      assert.ok(!client.rawStdout.includes("ignored inbound notification"));
    } finally {
      await client.dispose();
    }
  });

  test("exits cleanly on stdin EOF while cancelling a pending callback", async () => {
    const client = await startBridgeClient();
    try {
      client.send(request("run_worker_loop", requestContext("worker-eof"), {
        prompt: "Wait for a callback.",
        tools: ["http_request"],
      }));
      await client.waitFor((message) => message.method === "tool_call");
      await client.endInput();
      const exit = await client.waitForExit(2000);
      assert.deepEqual(exit, { code: 0, signal: null });
      const response = client.messages.find((message) => message.id === "worker-eof" && !message.method);
      assert.ok(response);
      assert.equal((response.result as RunWorkerResult).terminal.status, "cancelled");
    } finally {
      await client.dispose();
    }
  });

  test("drains a complete request that was already read before stdin EOF", async () => {
    const client = await startBridgeClient();
    try {
      const requestId = "request-before-eof";
      client.send(request("complete_structured", requestContext(requestId), {
        role: "planner",
        input: {},
        output_schema: { type: "object", properties: { ready: { const: true } } },
      }));
      await client.endInput();
      const exit = await client.waitForExit(2000);
      assert.deepEqual(exit, { code: 0, signal: null });
      const response = client.messages.find((message) => message.id === requestId);
      assert.notEqual(response, undefined);
      assert.deepEqual((response?.result as Record<string, unknown>).data, { ready: true });
    } finally {
      await client.dispose();
    }
  });
});
