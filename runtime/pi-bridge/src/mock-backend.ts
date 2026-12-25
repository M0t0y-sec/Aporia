import type { PiBackend } from "./backend";
import type { RequestOperations } from "./bridge";
import {
  BridgeError,
  clipCodePoints,
  normalizeError,
  type ArtifactRef,
  type CompleteStructuredParams,
  type RunWorkerParams,
  type RunWorkerResult,
  type StructuredResult,
  type Terminal,
  type ToolResult,
  type Usage,
} from "./contracts";
import { synthesizeStructuredData } from "./schema-mock";

const MOCK_SUMMARY = "Deterministic mock backend completed the request.";

function estimateMockUsage(inputText: string, outputText: string): Usage {
  const inputTokens = Math.min(1_000_000, Math.ceil(Buffer.byteLength(inputText, "utf8") / 4));
  const outputTokens = Math.min(1_000_000, Math.ceil(Buffer.byteLength(outputText, "utf8") / 4));
  return {
    input_tokens: inputTokens,
    cached_input_tokens: 0,
    uncached_input_tokens: inputTokens,
    output_tokens: outputTokens,
  };
}

function addUsage(left: Usage, right: Usage): Usage {
  return {
    input_tokens: left.input_tokens + right.input_tokens,
    cached_input_tokens: left.cached_input_tokens + right.cached_input_tokens,
    uncached_input_tokens: left.uncached_input_tokens + right.uncached_input_tokens,
    output_tokens: left.output_tokens + right.output_tokens,
  };
}

function mergeArtifacts(
  current: ArtifactRef[],
  incoming: ArtifactRef[],
): ArtifactRef[] {
  const seen = new Set(current.map((artifact) => artifact.artifact_hash));
  const merged = [...current];
  for (const artifact of incoming) {
    if (!seen.has(artifact.artifact_hash) && merged.length < 128) {
      seen.add(artifact.artifact_hash);
      merged.push(artifact);
    }
  }
  return merged;
}

function terminalForToolResult(result: ToolResult): Terminal {
  const reason = clipCodePoints(
    result.summary ?? result.error?.message ?? "tool callback did not complete",
    1024,
  );
  switch (result.status) {
    case "ok":
      return { status: "completed" };
    case "cancelled":
      return { status: "cancelled", reason };
    case "deadline_exceeded":
      return { status: "deadline_exceeded", reason };
    case "error":
      return { status: "failed", reason };
  }
}

function toolResultFromCallbackError(error: unknown): ToolResult {
  const normalized = normalizeError(error);
  const status = normalized.code === "cancelled"
    ? "cancelled"
    : normalized.code === "deadline_exceeded"
      ? "deadline_exceeded"
      : "error";
  return {
    status,
    artifacts: [],
    error: normalized,
    summary: "tool callback did not complete",
  };
}

function mockDelta(prompt: string): string {
  if (/fixture/iu.test(prompt)) {
    return "I will inspect the fixture.";
  }
  return "I will inspect the authorized task.";
}

function mockToolArguments(toolName: string, prompt: string): Record<string, unknown> {
  if (toolName === "http_request") {
    return {
      method: "GET",
      url: "https://fixture.invalid/health",
    };
  }
  if (toolName === "shell_read") {
    return { path: "fixture.txt" };
  }
  return { input: clipCodePoints(prompt, 1024) };
}

function abortTerminal(operations: RequestOperations): Terminal {
  if (operations.signal.reason instanceof BridgeError) {
    const code = operations.signal.reason.code;
    const reason = clipCodePoints(operations.signal.reason.message, 1024);
    if (code === "deadline_exceeded") {
      return { status: "deadline_exceeded", reason };
    }
    return { status: "cancelled", reason };
  }
  return { status: "cancelled", reason: "request cancelled" };
}

export class MockPiBackend implements PiBackend {
  async completeStructured(
    params: CompleteStructuredParams,
    operations: RequestOperations,
  ): Promise<StructuredResult> {
    const inputText = JSON.stringify({
      role: params.role,
      input: params.input,
      output_schema: params.output_schema,
    });
    if (operations.signal.aborted) {
      return {
        terminal: abortTerminal(operations),
        data: {},
        usage: estimateMockUsage(inputText, ""),
      };
    }
    const data = synthesizeStructuredData(params.output_schema);
    if (operations.signal.aborted) {
      return {
        terminal: abortTerminal(operations),
        data: {},
        usage: estimateMockUsage(inputText, ""),
      };
    }
    return {
      terminal: { status: "completed" },
      data,
      usage: estimateMockUsage(inputText, JSON.stringify(data)),
    };
  }

  async runWorkerLoop(
    params: RunWorkerParams,
    operations: RequestOperations,
  ): Promise<RunWorkerResult> {
    let usage = estimateMockUsage(
      JSON.stringify({ prompt: params.prompt, tools: params.tools }),
      "",
    );
    let artifacts: ArtifactRef[] = [];
    let lastSummary: string | undefined;

    const finish = async (terminal: Terminal, summary?: string): Promise<RunWorkerResult> => {
      await operations.emit("usage", { usage });
      await operations.emit("terminal", { terminal });
      const result: RunWorkerResult = {
        terminal,
        artifacts,
        usage,
      };
      const chosenSummary = summary ?? lastSummary;
      if (chosenSummary !== undefined) {
        result.summary = clipCodePoints(chosenSummary, 4096);
      }
      return result;
    };

    if (operations.signal.aborted) {
      return finish(abortTerminal(operations));
    }

    const delta = mockDelta(params.prompt);
    await operations.emit("worker_delta", { delta });
    usage = addUsage(usage, estimateMockUsage("", delta));
    if (operations.signal.aborted) {
      return finish(abortTerminal(operations));
    }

    const toolName = params.tools[0];
    if (toolName === undefined) {
      return finish({ status: "completed" }, MOCK_SUMMARY);
    }

    await operations.emit("tool_call_started", { tool_name: toolName });
    let toolResult: ToolResult;
    try {
      toolResult = await operations.callTool({
        tool_name: toolName,
        arguments: mockToolArguments(toolName, params.prompt),
        attempt: 1,
      });
    } catch (error) {
      if (operations.signal.aborted) {
        return finish(abortTerminal(operations));
      }
      toolResult = toolResultFromCallbackError(error);
    }

    artifacts = mergeArtifacts(artifacts, toolResult.artifacts);
    if (toolResult.usage !== undefined) {
      usage = addUsage(usage, toolResult.usage);
    }
    if (toolResult.summary !== undefined) {
      lastSummary = toolResult.summary;
    }
    await operations.emit("tool_result", { result: toolResult });
    if (operations.signal.aborted) {
      return finish(abortTerminal(operations));
    }
    return finish(terminalForToolResult(toolResult), toolResult.summary ?? MOCK_SUMMARY);
  }
}
