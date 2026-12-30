import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { responseForId, startBridgeClient, type BridgeTestClient } from "./support";

const ARTIFACT_HASH = "a".repeat(64);

const BASE_CONTEXT = {
  protocol_version: "aporia.v0.1",
  run_id: "run-provider-001",
  epoch: 0,
  deadline_ms: 20000,
  cancel: { requested: false },
};

function requestContext(requestId: string): Record<string, unknown> {
  return { ...BASE_CONTEXT, request_id: requestId };
}

function requestFrame(
  method: string,
  requestId: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: requestId,
    method,
    params: {
      context: requestContext(requestId),
      ...extra,
    },
  };
}

interface MockRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: Record<string, unknown>;
}

interface MockReply {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  stream?: string[];
}

interface MockServer {
  url: string;
  requests: MockRequest[];
  close: () => Promise<void>;
}

async function startServer(
  handler: (req: MockRequest, index: number) => MockReply,
): Promise<MockServer> {
  const requests: MockRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      try {
        const value: unknown = JSON.parse(rawBody);
        if (value !== null && typeof value === "object" && !Array.isArray(value)) {
          parsed = value as Record<string, unknown>;
        }
      } catch {
        // Keep an empty object for non-JSON bodies.
      }
      const mockRequest: MockRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: rawBody,
        json: parsed,
      };
      const index = requests.length;
      requests.push(mockRequest);
      let reply: MockReply;
      try {
        reply = handler(mockRequest, index);
      } catch (error) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(error) }));
        return;
      }
      res.writeHead(reply.status ?? 200, reply.headers ?? { "content-type": "application/json" });
      if (reply.stream !== undefined) {
        for (const chunk of reply.stream) res.write(chunk);
        res.end();
      } else {
        res.end(reply.body ?? "");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined || error === null ? resolve() : reject(error)));
    }),
  };
}

function sseChunks(events: string[]): string[] {
  return events.map((event) => `${event}\n\n`);
}

async function withClient(run: (client: BridgeTestClient) => Promise<void>): Promise<void> {
  const client = await startBridgeClient();
  try {
    await run(client);
  } finally {
    await client.dispose();
  }
}

function openAISSE(content: string, finishReason: string, usage?: Record<string, unknown>): string[] {
  const chunks: string[] = [];
  if (content.length > 0) {
    chunks.push(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  }
  chunks.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`);
  if (usage !== undefined) {
    chunks.push(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  }
  chunks.push("data: [DONE]\n\n");
  return chunks;
}

describe("provider backend", () => {
  test("openai-compatible streaming worker performs multi-turn tool calls and reports real usage", async () => {
    const server = await startServer((_req, index) => {
      if (index === 0) {
        const chunks = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Inspecting target. " } }] })}\n\n`,
          `data: ${JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "http_request", arguments: "{\"method\":\"GET\"," },
                }],
              },
            }],
          })}\n\n`,
          `data: ${JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  function: { arguments: "\"url\":\"http://127.0.0.1:18080/health\"}" },
                }],
              },
            }],
          })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
          `data: ${JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } },
          })}\n\n`,
          "data: [DONE]\n\n",
        ];
        return { headers: { "content-type": "text/event-stream" }, stream: chunks };
      }
      return {
        headers: { "content-type": "text/event-stream" },
        stream: openAISSE("Done.", "stop", {
          prompt_tokens: 200,
          completion_tokens: 10,
          prompt_tokens_details: { cached_tokens: 100 },
        }),
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-openai-1", {
          prompt: "Inspect the authorized target.",
          system_prompt: "Stable prefix: authorized research only.",
          tools: ["http_request"],
          model: "local-test-model",
          session_id: "sess-1",
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "local-test-model",
            api_keys: ["key-one"],
            max_tokens: 256,
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 1,
          },
        }));

        const toolCall = await client.waitFor((message) => message.method === "tool_call");
        const toolParams = toolCall.params as Record<string, unknown>;
        assert.equal(toolParams.tool_name, "http_request");
        assert.deepEqual(toolParams.arguments, {
          method: "GET",
          url: "http://127.0.0.1:18080/health",
        });
        const toolId = String(toolCall.id);
        client.send({
          jsonrpc: "2.0",
          id: toolId,
          result: {
            status: "ok",
            summary: "HTTP 200 stored.",
            artifacts: [{
              artifact_hash: ARTIFACT_HASH,
              byte_size: 512,
              preview: "HTTP 200",
              media_type: "application/http",
              redaction_state: "redacted",
            }],
          },
        });

        const final = await client.waitFor(responseForId("rpc-openai-1"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.terminal, { status: "completed" });
        assert.equal(result.summary, "Done.");
        assert.equal((result.artifacts as unknown[]).length, 1);
        assert.deepEqual(result.usage, {
          input_tokens: 300,
          cached_input_tokens: 140,
          uncached_input_tokens: 160,
          output_tokens: 30,
        });

        const deltas = client.messages
          .filter((message) => message.method === "worker_delta")
          .map((message) => (message.params as Record<string, unknown>).delta);
        assert.deepEqual(deltas, ["Inspecting target. ", "Done."]);
        const started = client.messages.filter((message) => message.method === "tool_call_started");
        assert.equal(started.length, 1);
        const toolResults = client.messages.filter((message) => message.method === "tool_result");
        assert.equal(toolResults.length, 1);

        assert.equal(server.requests.length, 2);
        const first = server.requests[0]!;
        assert.equal(first.url, "/v1/chat/completions");
        assert.equal(first.headers.authorization, "Bearer key-one");
        assert.equal(first.json.model, "local-test-model");
        assert.equal(first.json.stream, true);
        assert.deepEqual(first.json.stream_options, { include_usage: true });
        const firstMessages = first.json.messages as Record<string, unknown>[];
        assert.equal(firstMessages[0]!.role, "system");
        assert.equal(firstMessages[0]!.content, "Stable prefix: authorized research only.");
        assert.equal(firstMessages[1]!.role, "user");
        assert.equal(firstMessages[1]!.content, "Inspect the authorized target.");
        const tools = first.json.tools as Record<string, unknown>[];
        const firstTool = tools[0]!.function as Record<string, unknown>;
        assert.equal(firstTool.name, "http_request");

        const second = server.requests[1]!;
        const secondMessages = second.json.messages as Record<string, unknown>[];
        const assistant = secondMessages.find((message) => message.role === "assistant");
        assert.ok(assistant !== undefined);
        const assistantCalls = assistant.tool_calls as Record<string, unknown>[];
        assert.equal(assistantCalls[0]!.id, "call_1");
        const toolMessage = secondMessages.find((message) => message.role === "tool");
        assert.ok(toolMessage !== undefined);
        assert.equal(toolMessage.tool_call_id, "call_1");
        assert.ok(String(toolMessage.content).includes("HTTP 200 stored."));
        assert.ok(String(toolMessage.content).includes(ARTIFACT_HASH));

        for (const line of client.rawStdout.trim().split(/\r?\n/)) {
          assert.doesNotThrow(() => JSON.parse(line) as unknown);
        }
      });
    } finally {
      await server.close();
    }
  });

  test("anthropic-compatible streaming worker performs tool_use round trips and usage", async () => {
    const server = await startServer((_req, index) => {
      if (index === 0) {
        return {
          headers: { "content-type": "text/event-stream" },
          stream: sseChunks([
            `event: message_start\ndata: ${JSON.stringify({
              type: "message_start",
              message: { usage: { input_tokens: 50, cache_read_input_tokens: 20, output_tokens: 1 } },
            })}`,
            `event: content_block_start\ndata: ${JSON.stringify({
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "" },
            })}`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "Submitting finding." },
            })}`,
            `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
            `event: content_block_start\ndata: ${JSON.stringify({
              type: "content_block_start",
              index: 1,
              content_block: { type: "tool_use", id: "toolu_1", name: "submit_finding", input: {} },
            })}`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: "{\"title\":\"Auth Bypass\"," },
            })}`,
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json: "\"summary\":\"unauth access\",\"severity\":\"high\"}" },
            })}`,
            `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 1 })}`,
            `event: message_delta\ndata: ${JSON.stringify({
              type: "message_delta",
              delta: { stop_reason: "tool_use" },
              usage: { output_tokens: 5 },
            })}`,
            `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
          ]),
        };
      }
      return {
        headers: { "content-type": "text/event-stream" },
        stream: sseChunks([
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: { usage: { input_tokens: 60, cache_read_input_tokens: 30, output_tokens: 1 } },
          })}`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "All done" },
          })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 7 },
          })}`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-anthropic-1", {
          prompt: "Audit the local lab target.",
          system_prompt: "Stable anthropic prefix.",
          tools: ["submit_finding"],
          provider: {
            protocol: "anthropic",
            base_url: server.url,
            model: "claude-local-test",
            api_keys: ["anthropic-key"],
            max_tokens: 128,
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 1,
          },
        }));

        const toolCall = await client.waitFor((message) => message.method === "tool_call");
        const toolParams = toolCall.params as Record<string, unknown>;
        assert.equal(toolParams.tool_name, "submit_finding");
        assert.deepEqual(toolParams.arguments, { title: "Auth Bypass", summary: "unauth access", severity: "high" });
        client.send({
          jsonrpc: "2.0",
          id: String(toolCall.id),
          result: { status: "ok", summary: "finding recorded", artifacts: [] },
        });

        const final = await client.waitFor(responseForId("rpc-anthropic-1"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.terminal, { status: "completed" });
        assert.equal(result.summary, "All done");
        assert.deepEqual(result.usage, {
          input_tokens: 160,
          cached_input_tokens: 50,
          uncached_input_tokens: 110,
          output_tokens: 12,
        });

        const deltas = client.messages
          .filter((message) => message.method === "worker_delta")
          .map((message) => (message.params as Record<string, unknown>).delta);
        assert.deepEqual(deltas, ["Submitting finding.", "All done"]);

        assert.equal(server.requests.length, 2);
        const first = server.requests[0]!;
        assert.equal(first.url, "/v1/messages");
        assert.equal(first.headers["x-api-key"], "anthropic-key");
        assert.equal(first.headers["anthropic-version"], "2023-06-01");
        assert.equal(first.json.system, "Stable anthropic prefix.");
        const tools = first.json.tools as Record<string, unknown>[];
        assert.equal(tools[0]!.name, "submit_finding");
        assert.ok(tools[0]!.input_schema !== undefined);

        const second = server.requests[1]!;
        const messages = second.json.messages as Record<string, unknown>[];
        assert.equal(messages[0]!.role, "user");
        assert.equal(messages[1]!.role, "assistant");
        assert.equal(messages[2]!.role, "user");
        const toolResultContent = messages[2]!.content as Record<string, unknown>[];
        assert.equal(toolResultContent[0]!.type, "tool_result");
        assert.equal(toolResultContent[0]!.tool_use_id, "toolu_1");
        assert.ok(String(toolResultContent[0]!.content).includes("finding recorded"));
      });
    } finally {
      await server.close();
    }
  });

  test("complete_structured validates JSON strictly against the output schema", async () => {
    const server = await startServer((_req, index) => {
      if (index === 0) {
        return {
          body: JSON.stringify({
            choices: [{ message: { role: "assistant", content: "{\"commands\":[\"whoami\"]}" } }],
            usage: { prompt_tokens: 30, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 10 } },
          }),
        };
      }
      if (index === 1) {
        return {
          body: JSON.stringify({
            choices: [{ message: { role: "assistant", content: "{\"commands\":\"not-an-array\"}" } }],
            usage: { prompt_tokens: 30, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 10 } },
          }),
        };
      }
      return {
        body: JSON.stringify({
          choices: [{ message: { role: "assistant", content: "not json at all" } }],
          usage: { prompt_tokens: 30, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 10 } },
        }),
      };
    });
    try {
      await withClient(async (client) => {
        const outputSchema = {
          type: "object",
          required: ["commands"],
          properties: { commands: { type: "array", items: { type: "string" } } },
        };
        const provider = {
          protocol: "openai",
          base_url: `${server.url}/v1`,
          model: "local-test-model",
          api_keys: ["key-one"],
          timeout_ms: 5000,
          retry_base_ms: 1,
          max_retries: 0,
        };
        client.send(requestFrame("complete_structured", "rpc-structured-1", {
          role: "planner",
          input: { facts: [{ id: "fact-1", kind: "service" }] },
          output_schema: outputSchema,
          model: "local-test-model",
          provider,
        }));
        const valid = await client.waitFor(responseForId("rpc-structured-1"));
        const validResult = valid.result as Record<string, unknown>;
        assert.deepEqual(validResult.terminal, { status: "completed" });
        assert.deepEqual(validResult.data, { commands: ["whoami"] });
        assert.deepEqual(validResult.usage, {
          input_tokens: 30,
          cached_input_tokens: 10,
          uncached_input_tokens: 20,
          output_tokens: 9,
        });
        const firstRequest = server.requests[0]!;
        assert.equal(firstRequest.json.stream, false);
        assert.deepEqual(firstRequest.json.response_format, { type: "json_object" });
        const firstMessages = firstRequest.json.messages as Record<string, unknown>[];
        assert.equal(firstMessages[0]!.role, "system");
        assert.ok(String(firstMessages[0]!.content).includes("planner"));

        client.send(requestFrame("complete_structured", "rpc-structured-2", {
          role: "extractor",
          input: {},
          output_schema: outputSchema,
          provider,
        }));
        const mismatch = await client.waitFor(responseForId("rpc-structured-2"));
        const mismatchError = mismatch.error as Record<string, unknown>;
        assert.equal(mismatchError.code, "model_error");

        client.send(requestFrame("complete_structured", "rpc-structured-3", {
          role: "extractor",
          input: {},
          output_schema: outputSchema,
          provider,
        }));
        const invalidJSON = await client.waitFor(responseForId("rpc-structured-3"));
        const invalidError = invalidJSON.error as Record<string, unknown>;
        assert.equal(invalidError.code, "model_error");
      });
    } finally {
      await server.close();
    }
  });

  test("anthropic complete_structured returns schema-validated data", async () => {
    const server = await startServer(() => ({
      body: JSON.stringify({
        content: [{ type: "text", text: "{\"commands\":[\"id\"]}" }],
        usage: { input_tokens: 12, cache_read_input_tokens: 4, output_tokens: 3 },
        stop_reason: "end_turn",
      }),
    }));
    try {
      await withClient(async (client) => {
        client.send(requestFrame("complete_structured", "rpc-anthropic-structured", {
          role: "supervisor",
          input: { note: "check" },
          output_schema: {
            type: "object",
            required: ["commands"],
            properties: { commands: { type: "array", items: { type: "string" } } },
          },
          provider: {
            protocol: "anthropic",
            base_url: server.url,
            model: "claude-local-test",
            api_keys: ["anthropic-key"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-anthropic-structured"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.data, { commands: ["id"] });
        assert.deepEqual(result.usage, {
          input_tokens: 16,
          cached_input_tokens: 4,
          uncached_input_tokens: 12,
          output_tokens: 3,
        });
        assert.equal(server.requests[0]!.url, "/v1/messages");
        assert.equal(server.requests[0]!.headers["x-api-key"], "anthropic-key");
      });
    } finally {
      await server.close();
    }
  });

  test("429/503 Retry-After backoff and multi-key failover recover a streamed request", async () => {
    const authHeaders: string[] = [];
    const server = await startServer((req, index): MockReply => {
      authHeaders.push(String(req.headers.authorization ?? ""));
      if (index === 0) return { status: 401, body: "{\"error\":\"unauthorized\"}" };
      if (index === 1) {
        return { status: 429, headers: { "content-type": "application/json", "retry-after": "0" }, body: "{}" };
      }
      if (index === 2) {
        return { status: 503, headers: { "content-type": "application/json", "retry-after": "0" }, body: "{}" };
      }
      return {
        headers: { "content-type": "text/event-stream" },
        stream: openAISSE("Recovered.", "stop", {
          prompt_tokens: 10,
          completion_tokens: 2,
          prompt_tokens_details: { cached_tokens: 0 },
        }),
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-retry-1", {
          prompt: "Say recovered.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "local-test-model",
            api_keys: ["key-one", "key-two"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 4,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-retry-1"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.terminal, { status: "completed" });
        assert.equal(result.summary, "Recovered.");
        assert.equal(server.requests.length, 4);
        assert.deepEqual(authHeaders, [
          "Bearer key-one",
          "Bearer key-two",
          "Bearer key-one",
          "Bearer key-two",
        ]);
        assert.deepEqual(result.usage, {
          input_tokens: 10,
          cached_input_tokens: 0,
          uncached_input_tokens: 10,
          output_tokens: 2,
        });
      });
    } finally {
      await server.close();
    }
  });

  test("single-key 401 fails fast without burning extra retries and keeps stdout JSON-RPC only", async () => {
    const server = await startServer((): MockReply => ({
      status: 401,
      headers: { "content-type": "application/json" },
      body: "{\"error\":\"unauthorized\"}",
    }));
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-401-fast", {
          prompt: "Ping.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "local-test-model",
            api_keys: ["only-bad-key"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 4,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-401-fast"));
        const error = final.error as Record<string, unknown>;
        assert.equal(error.code, "model_error");
        assert.equal(server.requests.length, 1);
      });
    } finally {
      await server.close();
    }
  });

  test("multi-key 401 fails over across keys before failing", async () => {
    const seenAuth: string[] = [];
    const server = await startServer((req): MockReply => {
      seenAuth.push(String(req.headers.authorization ?? ""));
      return {
        status: 401,
        headers: { "content-type": "application/json" },
        body: "{\"error\":\"unauthorized\"}",
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-401-pool", {
          prompt: "Ping.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "local-test-model",
            api_keys: ["bad-1", "bad-2"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 5,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-401-pool"));
        const error = final.error as Record<string, unknown>;
        assert.equal(error.code, "model_error");
        assert.deepEqual(seenAuth, ["Bearer bad-1", "Bearer bad-2"]);
      });
    } finally {
      await server.close();
    }
  });

  test("stream_options HTTP 400 triggers fallback retry without stream_options and supports max_completion_tokens", async () => {
    const server = await startServer((req, index): MockReply => {
      if (index === 0) {
        assert.equal(req.json.max_completion_tokens, 256);
        assert.equal(req.json.max_tokens, undefined);
        assert.deepEqual(req.json.stream_options, { include_usage: true });
        return {
          status: 400,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ error: { message: "stream_options is not supported with Bearer sk-secret-should-redact" } }),
        };
      }
      assert.equal(req.json.stream_options, undefined);
      assert.equal(req.json.max_completion_tokens, 256);
      return {
        headers: { "content-type": "text/event-stream" },
        stream: openAISSE("Fallback ok.", "stop", {
          prompt_tokens: 12,
          completion_tokens: 3,
          prompt_tokens_details: { cached_tokens: 2 },
        }),
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-stream-fallback", {
          prompt: "Check fallback.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "compat-model",
            api_keys: ["compat-key"],
            max_tokens: 256,
            max_tokens_field: "max_completion_tokens",
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-stream-fallback"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.terminal, { status: "completed" });
        assert.equal(result.summary, "Fallback ok.");
        assert.equal(server.requests.length, 2);
      });
    } finally {
      await server.close();
    }
  });

  test("upstream HTTP 400 error message includes sanitized detail without leaking secrets", async () => {
    const server = await startServer((): MockReply => ({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: "invalid model request using Bearer sk-super-secret-value-12345" }),
    }));
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-sanitized-err", {
          prompt: "Ping.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "bad-model",
            api_keys: ["k1"],
            include_stream_usage: false,
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        const final = await client.waitFor(responseForId("rpc-sanitized-err"));
        const err = final.error as Record<string, unknown>;
        const msg = String(err.message ?? "");
        assert.ok(msg.includes("invalid model request"), `expected detail in: ${msg}`);
        assert.ok(!msg.includes("sk-super-secret-value-12345"), `secret leaked in: ${msg}`);
        assert.ok(msg.includes("[REDACTED]"), `expected redaction marker in: ${msg}`);
      });
    } finally {
      await server.close();
    }
  });

  test("openai reasoning_content emits thinking channel and per-round usage notifications", async () => {
    const server = await startServer((_req, index): MockReply => {
      if (index === 0) {
        return {
          headers: { "content-type": "text/event-stream" },
          stream: sseChunks([
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "Analyzing login form." } }] })}`,
            `data: ${JSON.stringify({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "record_fact", arguments: "{\"kind\":\"endpoint\",\"title\":\"/login\"}" } }],
                },
              }],
            })}`,
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: { prompt_tokens: 20, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 5 } },
            })}`,
            "data: [DONE]",
          ]),
        };
      }
      return {
        headers: { "content-type": "text/event-stream" },
        stream: sseChunks([
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: "Wrapping up." } }] })}`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Done." } }] })}`,
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 30, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 15 } },
          })}`,
          "data: [DONE]",
        ]),
      };
    });
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-reasoning-1", {
          prompt: "Probe target.",
          tools: ["record_fact"],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "deepseek-reasoner-mock",
            api_keys: ["k"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        const toolCall = await client.waitFor((m) => m.method === "tool_call");
        // Per-round usage must already have arrived BEFORE the second round!
        const firstRoundUsage = client.messages.filter((m) => m.method === "usage");
        assert.equal(firstRoundUsage.length, 1);
        client.send({
          jsonrpc: "2.0",
          id: String(toolCall.id),
          result: { status: "ok", summary: "fact saved", artifacts: [] },
        });
        const final = await client.waitFor(responseForId("rpc-reasoning-1"));
        const result = final.result as Record<string, unknown>;
        assert.deepEqual(result.usage, {
          input_tokens: 50,
          cached_input_tokens: 20,
          uncached_input_tokens: 30,
          output_tokens: 14,
        });
        const deltas = client.messages
          .filter((m) => m.method === "worker_delta")
          .map((m) => m.params as Record<string, unknown>);
        assert.deepEqual(
          deltas.map((d) => [d.channel, d.delta]),
          [
            ["thinking", "Analyzing login form."],
            ["thinking", "Wrapping up."],
            ["content", "Done."],
          ],
        );
        const totalUsages = client.messages.filter((m) => m.method === "usage");
        assert.equal(totalUsages.length, 2);
      });
    } finally {
      await server.close();
    }
  });

  test("anthropic thinking_delta emits thinking channel", async () => {
    const server = await startServer((): MockReply => ({
      headers: { "content-type": "text/event-stream" },
      stream: sseChunks([
        `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking headers." } })}`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "OK" } })}`,
        `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } })}`,
        `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
      ]),
    }));
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-anth-think", {
          prompt: "Think.",
          tools: [],
          provider: {
            protocol: "anthropic",
            base_url: server.url,
            model: "claude-think",
            api_keys: ["k"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        await client.waitFor(responseForId("rpc-anth-think"));
        const deltas = client.messages
          .filter((m) => m.method === "worker_delta")
          .map((m) => m.params as Record<string, unknown>);
        assert.deepEqual(
          deltas.map((d) => [d.channel, d.delta]),
          [
            ["thinking", "Checking headers."],
            ["content", "OK"],
          ],
        );
      });
    } finally {
      await server.close();
    }
  });

  test("coalesces rapid small thinking and content deltas while preserving text and channel order", async () => {
    const thinkingChunks = Array.from({ length: 60 }, (_, i) => `${String(i % 10)}t`);
    const contentChunks = Array.from({ length: 60 }, (_, i) => `${String(i % 10)}c`);
    const server = await startServer((): MockReply => ({
      headers: { "content-type": "text/event-stream" },
      stream: sseChunks([
        ...thinkingChunks.map((delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: delta } }] })}`),
        ...contentChunks.map((delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: delta } }] })}`),
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } },
        })}`,
        "data: [DONE]",
      ]),
    }));
    try {
      await withClient(async (client) => {
        client.send(requestFrame("run_worker_loop", "rpc-coalesce-1", {
          prompt: "Stream many tiny tokens.",
          tools: [],
          provider: {
            protocol: "openai",
            base_url: `${server.url}/v1`,
            model: "local-coalesce-model",
            api_keys: ["k"],
            timeout_ms: 5000,
            retry_base_ms: 1,
            max_retries: 0,
          },
        }));
        await client.waitFor(responseForId("rpc-coalesce-1"));
        const deltas = client.messages
          .filter((m) => m.method === "worker_delta")
          .map((m) => m.params as Record<string, unknown>);
        assert.ok(deltas.length < 20, `expected coalesced deltas < 20, got ${deltas.length}`);
        const thinkingText = deltas.filter((d) => d.channel === "thinking").map((d) => String(d.delta)).join("");
        const contentText = deltas.filter((d) => d.channel === "content").map((d) => String(d.delta)).join("");
        assert.equal(thinkingText, thinkingChunks.join(""));
        assert.equal(contentText, contentChunks.join(""));
        let sawContent = false;
        for (const d of deltas) {
          if (d.channel === "content") sawContent = true;
          if (d.channel === "thinking") assert.equal(sawContent, false, "thinking delta arrived after content delta");
        }
      });
    } finally {
      await server.close();
    }
  });
});
