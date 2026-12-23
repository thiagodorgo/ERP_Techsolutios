import {
  DISPATCH_RESULTS,
  NotificationDispatchError,
  type DispatchResult,
} from "./impound.notification-dispatch.types.js";
import {
  parseNotificationChannel,
  parseOptionalDateTime,
  parseRequiredUuid,
  optionalString,
} from "./impound.notifications.validators.js";

export { parseNotificationChannel, parseRequiredUuid };

export function parseOptionalUuid(
  value: unknown,
  field: string,
): string | undefined {
  return value === undefined || value === null || value === ""
    ? undefined
    : parseRequiredUuid(value, field);
}

export function parseSentAt(value: unknown, now = new Date()): Date {
  const date = parseOptionalDateTime(value, "sentAt") ?? now;
  if (date.getTime() > now.getTime())
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "future_date",
      "sentAt cannot be in the future.",
    );
  return date;
}

export function parseReturnedAt(value: unknown, now = new Date()): Date {
  const date = parseOptionalDateTime(value, "returnedAt");
  if (!date)
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "required_field",
      "returnedAt is required.",
    );
  if (date.getTime() > now.getTime())
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "future_date",
      "returnedAt cannot be in the future.",
    );
  return date;
}

export function parseDispatchResult(value: unknown): DispatchResult {
  const result = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(DISPATCH_RESULTS as readonly string[]).includes(result))
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "invalid_result",
      "result is invalid.",
    );
  return result as DispatchResult;
}

export function parseArNumber(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized =
    typeof value === "string" ? value.replace(/\s+/g, "").toUpperCase() : "";
  if (!/^[A-Z0-9]{1,40}$/.test(normalized))
    throw new NotificationDispatchError(
      400,
      "NOTIFICATION_INVALID",
      "invalid_ar_number",
      "arNumber must contain 1 to 40 letters or digits.",
    );
  return normalized;
}

export function parseLabel(value: unknown): string | undefined {
  return optionalString(value, 120);
}
export function parseNote(value: unknown): string | undefined {
  return optionalString(value, 500);
}

export function saoPauloDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
