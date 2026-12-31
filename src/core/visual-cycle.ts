/**
 * Visual frame-hash stall and A-B-A-B oscillation detector for GUI/computer tool turns.
 * Catches screen loops even when click coordinates vary slightly each step.
 * Pure core domain module (zero adapter imports).
 */
import { createHash } from "node:crypto";
import { isJsonObject, isText, type WireValue } from "../shared/wire.ts";

export type VisualLoopKind = "stall" | "oscillation";

export interface VisualCycleSignal {
  readonly kind: VisualLoopKind;
  readonly advisory: string;
}

/** Extract a deterministic digest from visual `image_url` parts in a tool observation, if any. */
export function extractVisualFrameDigest(observation: WireValue): string | null {
  if (!Array.isArray(observation)) return null;
  const urls: string[] = [];
  for (const part of observation) {
    if (!isJsonObject(part) || part.type !== "image_url") continue;
    const imageUrl = part.image_url;
    if (isJsonObject(imageUrl) && isText(imageUrl.url) && imageUrl.url.length > 0) {
      urls.push(imageUrl.url);
    }
  }
  if (!urls.length) return null;
  const hash = createHash("sha256");
  for (const url of urls) hash.update(url).update("\0");
  return hash.digest("hex");
}

export class VisualCycleTracker {
  private readonly digests: string[] = [];
  private readonly maxHistory: number;

  constructor(maxHistory = 16) {
    this.maxHistory = Math.max(4, maxHistory);
  }

  reset(): void {
    this.digests.length = 0;
  }

  observe(observation: WireValue): VisualCycleSignal | null {
    const digest = extractVisualFrameDigest(observation);
    if (!digest) return null;
    this.digests.push(digest);
    if (this.digests.length > this.maxHistory) this.digests.shift();

    const n = this.digests.length;
    if (n >= 3 && this.digests[n - 1] === this.digests[n - 2] && this.digests[n - 2] === this.digests[n - 3]) {
      return {
        kind: "stall",
        advisory:
          "[visual loop guard] The last 3 visual observations are pixel-identical. " +
          "Your previous GUI action did not change the screen; inspect focus, scroll position, " +
          "or choose a different control/keyboard shortcut instead of repeating clicks.",
      };
    }
    if (
      n >= 4
      && this.digests[n - 1] === this.digests[n - 3]
      && this.digests[n - 2] === this.digests[n - 4]
      && this.digests[n - 1] !== this.digests[n - 2]
    ) {
      return {
        kind: "oscillation",
        advisory:
          "[visual loop guard] Detected an A-B-A-B screen oscillation across the last 4 frames. " +
          "Stop toggling between the same two UI states; verify the target control or workflow step before acting again.",
      };
    }
    return null;
  }
}
