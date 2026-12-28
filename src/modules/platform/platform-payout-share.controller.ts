import { z } from "zod";

import { normalizePercentage } from "../payouts/payout-shares.js";
import { PayoutError } from "../payouts/payout.types.js";

const reason = z.string().trim().min(1).max(500);
const clientActionId = z.string().min(1).max(128);

const versionCreateBody = z.object({
  rate_percent: z.unknown(),
  reason,
  client_action_id: clientActionId,
}).strict();

const contractApproveBody = z.object({
  approval_reference: z.string().min(1).max(200),
  reason,
  client_action_id: clientActionId,
}).strict();

const activateBody = z.object({
  reason,
  client_action_id: clientActionId,
}).strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new PayoutError(400, "invalid_body_field", "Invalid platform payout share request body.");
  }
  return parsed.data;
}

function parseRate(value: unknown): string {
  if (typeof value === "string") {
    try {
      return normalizePercentage(value);
    } catch (error) {
      if (!(error instanceof PayoutError) || error.reason !== "invalid_percentage") throw error;
    }
  }
  throw new PayoutError(422, "invalid_rate", "Rate must be an exact decimal string from 0 to 100.");
}

export function parsePlatformPayoutShareVersionCreateBody(body: unknown) {
  const { rate_percent, ...fields } = parseBody(versionCreateBody, body);
  return { rate_percent: parseRate(rate_percent), ...fields };
}

export function parsePlatformPayoutShareContractApproveBody(body: unknown) {
  return parseBody(contractApproveBody, body);
}

export function parsePlatformPayoutShareActivateBody(body: unknown) {
  return parseBody(activateBody, body);
}
