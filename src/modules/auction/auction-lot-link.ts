import { createHash, createHmac } from "node:crypto";

import { CompactEncrypt, compactDecrypt } from "jose";

const LINK_AUDIENCE = "erp-auctioneer-link";
export const LOT_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

type LinkKind = "DOWNLOAD" | "CONFIRM";
type LinkPayload = { tid: string; lid: string; n: string; k: LinkKind; aud: string; exp_ms: number };

function deriveKey(): Uint8Array {
  const configured = process.env.PORTAL_AUCTIONEER_LINK_SECRET?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error("auctioneer_link_secret_unavailable");
  }
  const secret = configured ?? "dev-only-auctioneer-link-secret-change-me";
  return createHash("sha256").update(secret, "utf8").digest();
}

export async function issueLotLink(input: {
  readonly tenantId: string;
  readonly tokenId: string;
  readonly kind: LinkKind;
  readonly now: Date;
}): Promise<{ envelope: string; nonceHash: string; expiresAt: Date }> {
  const nonce = createHmac("sha256", deriveKey()).update(input.tokenId).digest("base64url");
  const expiresAt = new Date(input.now.getTime() + LOT_LINK_TTL_MS);
  const payload: LinkPayload = {
    tid: input.tenantId,
    lid: input.tokenId,
    n: nonce,
    k: input.kind,
    aud: LINK_AUDIENCE,
    exp_ms: expiresAt.getTime(),
  };
  const envelope = await new CompactEncrypt(Buffer.from(JSON.stringify(payload), "utf8"))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .encrypt(deriveKey());
  return { envelope, nonceHash: createHash("sha256").update(nonce).digest("hex"), expiresAt };
}

export async function openLotLink(
  envelope: string,
  now: Date,
): Promise<{ tenantId: string; tokenId: string; nonceHash: string; kind: LinkKind } | null> {
  try {
    const { plaintext, protectedHeader } = await compactDecrypt(envelope, deriveKey());
    if (protectedHeader.alg !== "dir" || protectedHeader.enc !== "A256GCM") return null;
    const payload = JSON.parse(Buffer.from(plaintext).toString("utf8")) as Partial<LinkPayload>;
    if (
      payload.aud !== LINK_AUDIENCE ||
      typeof payload.tid !== "string" ||
      typeof payload.lid !== "string" ||
      typeof payload.n !== "string" ||
      (payload.k !== "DOWNLOAD" && payload.k !== "CONFIRM") ||
      typeof payload.exp_ms !== "number" ||
      now.getTime() >= payload.exp_ms
    ) return null;
    return {
      tenantId: payload.tid,
      tokenId: payload.lid,
      nonceHash: createHash("sha256").update(payload.n).digest("hex"),
      kind: payload.k,
    };
  } catch {
    return null;
  }
}


// The outbox holds only a separately encrypted copy of the bearer links.
export async function protectRetryLinks(input: { tenantId: string; attemptId: string; base: string; download: string; confirm: string }): Promise<string> {
  const key = createHmac("sha256", deriveKey()).update("auction-lot-retry-links-v1").digest();
  return new CompactEncrypt(Buffer.from(JSON.stringify(input), "utf8"))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .encrypt(key);
}

export async function unprotectRetryLinks(envelope: string, tenantId: string, attemptId: string): Promise<{ base: string; download: string; confirm: string }> {
  const key = createHmac("sha256", deriveKey()).update("auction-lot-retry-links-v1").digest();
  const { plaintext, protectedHeader } = await compactDecrypt(envelope, key);
  if (protectedHeader.alg !== "dir" || protectedHeader.enc !== "A256GCM") throw new Error("lot_retry_links_invalid");
  const value: unknown = JSON.parse(Buffer.from(plaintext).toString("utf8"));
  if (!value || typeof value !== "object") throw new Error("lot_retry_links_invalid");
  const data = value as Record<string, unknown>;
  if (data.tenantId !== tenantId || data.attemptId !== attemptId || typeof data.base !== "string" || typeof data.download !== "string" || typeof data.confirm !== "string") {
    throw new Error("lot_retry_links_invalid");
  }
  return { base: data.base, download: data.download, confirm: data.confirm };
}
