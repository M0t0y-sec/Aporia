import { createHash } from "node:crypto";
import type { ArtifactRef } from "./contracts";
import { clipCodePoints, clipUtf8 } from "./contracts";

export const MAX_ARTIFACT_PREVIEW_BYTES = 4096;

export interface ArtifactMetadata {
  media_type?: string;
  redaction_state?: "raw" | "redacted";
}

export function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  let lines = 1;
  for (const character of text) {
    if (character === "\n") {
      lines += 1;
    }
  }
  return lines;
}

export function previewText(
  text: string,
  maxBytes = MAX_ARTIFACT_PREVIEW_BYTES,
  maxCodePoints = maxBytes,
): string {
  return clipUtf8(text, maxBytes, Math.min(maxCodePoints, maxBytes));
}

export function buildArtifactRef(
  content: string | Uint8Array,
  metadata: ArtifactMetadata = {},
): ArtifactRef {
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
  const text = typeof content === "string"
    ? content
    : new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const artifact: ArtifactRef = {
    artifact_hash: createHash("sha256").update(bytes).digest("hex"),
    byte_size: bytes.byteLength,
    preview: previewText(text),
    line_count: countLines(text),
    redaction_state: metadata.redaction_state ?? "raw",
  };
  if (metadata.media_type !== undefined) {
    artifact.media_type = clipCodePoints(metadata.media_type, 128);
  }
  return artifact;
}
