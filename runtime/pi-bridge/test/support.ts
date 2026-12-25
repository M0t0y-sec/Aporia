import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createPiBridge } from "../src/app";
import { createLogger, type LogLevel } from "../src/logger";

type JsonObject = Record<string, unknown>;

interface Waiter {
  predicate: (message: JsonObject) => boolean;
  resolve: (message: JsonObject) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface BridgeTestClientOptions {
  logLevel?: LogLevel | "silent";
}

export class BridgeTestClient {
  readonly messages: JsonObject[] = [];
  rawStdout = "";
  rawStderr = "";
  private readonly stdoutDecoder = new StringDecoder("utf8");
  private readonly input = new PassThrough();
  private readonly output = new PassThrough();
  private stdoutBuffer = "";
  private readonly waiters = new Set<Waiter>();
  private readonly exitPromise: Promise<ExitInfo>;
  private exitInfo: ExitInfo | undefined;
  private disposed = false;

  constructor(options: BridgeTestClientOptions = {}) {
    const logger = createLogger(options.logLevel ?? "silent", (line) => {
      this.rawStderr += line;
    });
    const bridge = createPiBridge(this.input, this.output, { logger });
    this.output.on("data", (chunk: Buffer) => {
      const text = this.stdoutDecoder.write(chunk);
      this.rawStdout += text;
      this.stdoutBuffer += text;
      let newline = this.stdoutBuffer.indexOf("\n");
      while (newline !== -1) {
        const line = this.stdoutBuffer.slice(0, newline);
        this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
        if (line.length > 0) {
          this.acceptLine(line);
        }
        newline = this.stdoutBuffer.indexOf("\n");
      }
    });
    this.exitPromise = bridge.run().then(
      () => {
        this.rawStdout += this.stdoutDecoder.end();
        this.exitInfo = { code: 0, signal: null };
        for (const waiter of this.waiters) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error(`bridge exited before matching frame; stderr=${this.rawStderr}`));
        }
        this.waiters.clear();
        return this.exitInfo;
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : "bridge run failed";
        throw new Error(`${message}; stderr=${this.rawStderr}`);
      },
    );
    void this.exitPromise.catch(() => undefined);
  }

  send(frame: JsonObject): void {
    this.input.write(`${JSON.stringify(frame)}\n`);
  }

  sendRaw(line: string): void {
    this.input.write(`${line}\n`);
  }

  waitFor(predicate: (message: JsonObject) => boolean, timeoutMs = 4000): Promise<JsonObject> {
    const existing = this.messages.find(predicate);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    if (this.exitInfo !== undefined) {
      return Promise.reject(new Error(`bridge already exited; stderr=${this.rawStderr}`));
    }
    return new Promise<JsonObject>((resolvePromise, rejectPromise) => {
      const waiter: Waiter = {
        predicate,
        resolve: (message) => {
          clearTimeout(waiter.timer);
          this.waiters.delete(waiter);
          resolvePromise(message);
        },
        reject: (error) => {
          clearTimeout(waiter.timer);
          this.waiters.delete(waiter);
          rejectPromise(error);
        },
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          rejectPromise(new Error(`timed out waiting for protocol frame; stderr=${this.rawStderr}`));
        }, timeoutMs),
      };
      this.waiters.add(waiter);
    });
  }

  async endInput(): Promise<void> {
    this.input.end();
  }

  async waitForExit(timeoutMs = 3000): Promise<ExitInfo> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.exitPromise,
        new Promise<ExitInfo>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("timed out waiting for bridge exit")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.exitInfo === undefined) {
      this.input.end();
      try {
        await this.waitForExit(1000);
      } catch {
        this.input.destroy();
        this.output.destroy();
      }
    }
  }

  private acceptLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.failWaiters(new Error(`stdout contained non-JSON output: ${line}`));
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.failWaiters(new Error(`stdout contained a non-object protocol frame: ${line}`));
      return;
    }
    const message = parsed as JsonObject;
    this.messages.push(message);
    for (const waiter of [...this.waiters]) {
      if (waiter.predicate(message)) {
        waiter.resolve(message);
      }
    }
  }

  private failWaiters(error: Error): void {
    for (const waiter of [...this.waiters]) {
      waiter.reject(error);
    }
  }
}

export async function startBridgeClient(
  options: BridgeTestClientOptions = {},
): Promise<BridgeTestClient> {
  return new BridgeTestClient(options);
}

export function responseForId(id: string): (message: JsonObject) => boolean {
  return (message) => message.method === undefined && message.id === id;
}
