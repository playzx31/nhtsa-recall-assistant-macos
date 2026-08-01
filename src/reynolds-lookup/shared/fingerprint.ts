import { createHash } from "node:crypto";

export function visualFingerprint(image: Buffer): string {
  return createHash("sha256").update(image).digest("hex");
}
