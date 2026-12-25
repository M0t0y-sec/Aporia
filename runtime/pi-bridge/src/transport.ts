import type { Writable } from "node:stream";
import type { BridgeLogger } from "./logger";

export class JsonLineWriter {
  private tail: Promise<void> = Promise.resolve();
  private failed: Error | undefined;

  constructor(
    private readonly writable: Writable,
    private readonly logger: BridgeLogger,
  ) {}

  write(frame: unknown): Promise<void> {
    let line: string;
    try {
      line = `${JSON.stringify(frame)}\n`;
    } catch (error) {
      const serializedError = error instanceof Error ? error : new Error("unknown serialization error");
      this.logger.error("failed to serialize protocol frame", { reason: serializedError.message });
      return Promise.reject(serializedError);
    }

    const delivery = this.tail.then(() => new Promise<void>((resolve, reject) => {
      if (this.failed !== undefined) {
        reject(this.failed);
        return;
      }
      try {
        this.writable.write(line, (error?: Error | null) => {
          if (error !== null && error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error("stdout write failed"));
      }
    }));

    this.tail = delivery.catch((error: unknown) => {
      const normalized = error instanceof Error ? error : new Error("stdout write failed");
      this.failed = normalized;
      this.logger.error("protocol writer stopped", { reason: normalized.message });
    });
    return delivery;
  }

  async flush(): Promise<void> {
    await this.tail;
  }
}

export interface FramedLine {
  text: string;
  oversized: boolean;
}

export class LineFramer {
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  private buffer = "";
  private discardingOversizedLine = false;

  constructor(private readonly maxCharacters = 4 * 1024 * 1024) {}

  push(chunk: string | Uint8Array): FramedLine[] {
    let decoded = typeof chunk === "string"
      ? chunk
      : this.decoder.decode(chunk, { stream: true });
    if (this.discardingOversizedLine) {
      const newlineIndex = decoded.indexOf("\n");
      if (newlineIndex === -1) {
        return [];
      }
      this.discardingOversizedLine = false;
      decoded = decoded.slice(newlineIndex + 1);
    }
    this.buffer += decoded;
    const frames: FramedLine[] = [];
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      if (this.discardingOversizedLine) {
        this.discardingOversizedLine = false;
      } else if (line.length > 0) {
        frames.push({ text: line, oversized: line.length > this.maxCharacters });
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
    if (!this.discardingOversizedLine && this.buffer.length > this.maxCharacters) {
      this.buffer = "";
      this.discardingOversizedLine = true;
      frames.push({ text: "", oversized: true });
    }
    return frames;
  }

  finish(): FramedLine[] {
    const remainder = this.buffer + this.decoder.decode();
    this.buffer = "";
    if (this.discardingOversizedLine) {
      this.discardingOversizedLine = false;
      return [];
    }
    const line = remainder.endsWith("\r") ? remainder.slice(0, -1) : remainder;
    if (line.length === 0) {
      return [];
    }
    return [{ text: line, oversized: line.length > this.maxCharacters }];
  }
}
