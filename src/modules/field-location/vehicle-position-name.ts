export type VehicleTechnician = { readonly userId: string; readonly name: string; readonly active: boolean };
export type VehicleWorkHours = { readonly days: readonly number[]; readonly start: string; readonly end: string };
export type VehicleCalls =
  | { readonly kind: "single"; readonly technician: VehicleTechnician }
  | { readonly kind: "none" | "ambiguous" | "history_ambiguous" };

const localClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function isVehicleWorkHours(value: unknown): value is VehicleWorkHours {
  if (!value || typeof value !== "object") return false;
  const hours = value as Partial<VehicleWorkHours>;
  return Array.isArray(hours.days) && hours.days.length > 0 && hours.days.length <= 7
    && hours.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    && new Set(hours.days).size === hours.days.length
    && typeof hours.start === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(hours.start)
    && typeof hours.end === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(hours.end)
    && hours.start !== hours.end;
}

export function isWithinWorkHours(workHours: VehicleWorkHours, now: Date): boolean {
  if (!isVehicleWorkHours(workHours) || !Number.isFinite(now.getTime())) return false;
  const parts = localClock.formatToParts(now);
  const part = (key: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === key)?.value ?? "";
  const day = weekdays.indexOf(part("weekday"));
  const minute = Number(part("hour")) * 60 + Number(part("minute"));
  const start = minutesOf(workHours.start);
  const end = minutesOf(workHours.end);
  if (start < end) return workHours.days.includes(day) && minute >= start && minute < end;
  return (minute >= start && workHours.days.includes(day)) || (minute < end && workHours.days.includes((day + 6) % 7));
}

export function vehicleTechnicianName(calls: VehicleCalls, fixed: VehicleTechnician | null, workHours: VehicleWorkHours | null, now: Date): { userId: string; name: string } | null {
  if (calls.kind === "ambiguous" || calls.kind === "history_ambiguous") return null;
  const publicName = (tech: VehicleTechnician | null) => tech?.active ? { userId: tech.userId, name: tech.name } : null;
  if (calls.kind === "single") return publicName(calls.technician);
  if (!workHours || !isWithinWorkHours(workHours, now)) return null;
  return publicName(fixed);
}
