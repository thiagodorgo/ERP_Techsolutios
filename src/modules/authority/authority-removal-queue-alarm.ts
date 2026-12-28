import type { Prisma } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { AuthorityRemovalQueueError } from "./authority-removal-queue.types.js";

export type AuthorityRemovalAlarmCursor = {
  readonly since: string;
  readonly page?: {
    readonly through: string;
    readonly createdAt: string;
    readonly id: string;
  };
};

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isInstant(value: string | undefined): value is string {
  if (value?.length !== 27 || !INSTANT.test(value)) return false;
  const millis = `${value.slice(0, 23)}Z`;
  const date = new Date(millis);
  return Number.isFinite(date.getTime()) && date.toISOString() === millis && !value.startsWith("0000");
}

export function parseRemovalAlarmCursor(value: unknown): AuthorityRemovalAlarmCursor | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.length <= 122) {
    const parts = value.split("~");
    const [version, since, through, createdAt, id] = parts;
    if (version === "1" && isInstant(since)) {
      if (parts.length === 2) return { since };
      if (parts.length === 5 && isInstant(through) && isInstant(createdAt) &&
        createdAt >= since && createdAt < through && id?.length === 36 && UUID.test(id)) {
        return { since, page: { through, createdAt, id } };
      }
    }
  }
  throw new AuthorityRemovalQueueError(400, "AUTHORITY_REMOVAL_INVALID", "alarm_cursor_invalid", "alarmCursor is invalid.");
}

export function encodeRemovalAlarmCursor({ since, page }: AuthorityRemovalAlarmCursor): string {
  return ["1", since, ...(page ? [page.through, page.createdAt, page.id] : [])].join("~");
}

// A fronteira só avança depois do commit das criações que já receberam created_at.
export function lockRemovalAlarmCreation(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  return acquireScopedTransactionLock(tx, `authority_removal_alarm:${tenantId.toLowerCase()}`, mode);
}
