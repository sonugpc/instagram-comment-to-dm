import { createHash } from "node:crypto";

export function hashPublishingToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
