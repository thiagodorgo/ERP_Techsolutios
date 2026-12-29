import { createHmac, timingSafeEqual } from "node:crypto";

type StripeNotice = {
  id?: unknown;
  livemode?: unknown;
  account?: unknown;
  data?: { object?: { id?: unknown; metadata?: { external_reference?: unknown } } };
};

export function verifyStripeConnectionWebhook(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
  environment: "sandbox" | "production",
  now: Date,
) {
  if (!signature) return null;
  const parts = signature.split(",").map((part) => part.trim());
  const timestamps = parts.filter((part) => part.startsWith("t="));
  const timestamp = timestamps[0]?.slice(2);
  if (timestamps.length !== 1 || !timestamp || !/^\d+$/.test(timestamp)) return null;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > 300) return null;

  const digest = createHmac("sha256", secret).update(timestamp).update(".").update(rawBody).digest();
  if (!parts.some((part) => /^v1=[0-9a-f]{64}$/.test(part) &&
      timingSafeEqual(digest, Buffer.from(part.slice(3), "hex")))) return null;

  let event: StripeNotice;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return null;
  }
  if (!event || typeof event.id !== "string" || !/^evt_[A-Za-z0-9]+$/.test(event.id) || event.id.length > 255 ||
      event.livemode !== (environment === "production") || event.account != null) return null;
  const object = event.data?.object;
  return {
    eventId: event.id,
    chargeId: typeof object?.id === "string" ? object.id : undefined,
    externalReference: typeof object?.metadata?.external_reference === "string" ? object.metadata.external_reference : undefined,
  };
}
