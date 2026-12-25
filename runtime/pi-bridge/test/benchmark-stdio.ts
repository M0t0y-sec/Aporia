// Fixed subprocess for the offline protocol fixtures. Stdout carries only RPC.
import { createPiBridge } from "../src/app";
import { MockPiBackend } from "../src/mock-backend";
import { createLogger } from "../src/logger";
import { Writable } from "node:stream";

let pendingAtDeadline: number | undefined;
const output = new Writable({
  write(chunk: Buffer, _encoding, done) {
    const frame = JSON.parse(chunk.toString("utf8")) as { error?: { code: string } };
    if (frame.error?.code === "deadline_exceeded") {
      pendingAtDeadline = bridge.pendingCallbackCount;
    }
    process.stdout.write(chunk, done);
  },
});
const bridge = createPiBridge(process.stdin, output, {
  backend: new MockPiBackend(),
  logger: createLogger("silent"),
});
await bridge.run();
process.stderr.write(JSON.stringify({
  pending_callbacks: bridge.pendingCallbackCount,
  pending_at_deadline: pendingAtDeadline,
}) + "\n");
