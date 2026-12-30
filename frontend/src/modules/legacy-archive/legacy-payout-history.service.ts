import { apiRequest } from "../../services/api/client";
import type { LegacyPayoutFilters, LegacyPayoutGroup, LegacyPayoutPage, LegacyPayoutPart, LegacyPayoutRole } from "./legacy-payout-history.types";

export const LEGACY_PAYOUTS_PATH = "/legacy-archive/payouts";
export const LEGACY_PAYOUTS_PAGE_SIZE = 25;
/** As três chaves que o servidor exige; sem qualquer uma a tela nem pergunta. */
export const LEGACY_PAYOUT_PERMISSIONS = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"] as const;
export type LegacyPayoutApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export function canReadLegacyPayouts(permissions: readonly string[]): boolean {
  return LEGACY_PAYOUT_PERMISSIONS.every((permission) => permissions.includes(permission));
}

export function buildLegacyPayoutsPath(filters: LegacyPayoutFilters, cursor?: string | null): string {
  const query = new URLSearchParams();
  if (filters.processId) query.set("processId", filters.processId);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.status) query.set("status", filters.status);
  query.set("limit", String(LEGACY_PAYOUTS_PAGE_SIZE));
  if (cursor) query.set("cursor", cursor);
  return `${LEGACY_PAYOUTS_PATH}?${query.toString()}`;
}

export async function fetchLegacyPayouts(context: LegacyPayoutApiContext, filters: LegacyPayoutFilters, cursor?: string | null): Promise<LegacyPayoutPage> {
  return adaptLegacyPayoutPage(await apiRequest<unknown>(buildLegacyPayoutsPath(filters, cursor), context));
}

// Leitura fechada: só os campos previstos passam. Resposta fora do contrato é erro, nunca linha a menos nem valor zero.
export class LegacyPayoutContractError extends Error {
  constructor() { super("Resposta do repasse antigo fora do contrato."); }
}
function fail(): never { throw new LegacyPayoutContractError(); }
type Raw = Record<string, unknown>;
function record(value: unknown): Raw { return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : fail(); }
function text(value: unknown): string { return typeof value === "string" && value.trim() !== "" ? value : fail(); }
function optional(value: unknown): string | null { return value === null ? null : text(value); }
function cents(value: unknown): number | null { return value === null ? null : typeof value === "number" && Number.isSafeInteger(value) ? value : fail(); }
function role(value: unknown): LegacyPayoutRole { return value === "yard" || value === "manager" || value === "unknown" ? value : fail(); }

export function adaptLegacyPayoutPage(input: unknown): LegacyPayoutPage {
  const raw = record(input);
  const meta = record(raw.meta);
  if (!Array.isArray(raw.data) || typeof meta.total !== "number" || !Number.isInteger(meta.total) || meta.total < 0) return fail();
  return { groups: raw.data.map(adaptGroup), total: meta.total, nextCursor: optional(meta.nextCursor) };
}

function adaptGroup(input: unknown): LegacyPayoutGroup {
  const raw = record(input);
  if (!Array.isArray(raw.parts) || typeof raw.incomplete !== "boolean") return fail();
  return {
    id: text(raw.id), processId: optional(raw.processId), legacyChargeLabel: text(raw.legacyChargeLabel), date: optional(raw.date), status: optional(raw.status),
    amountCents: cents(raw.amountCents), taxCents: cents(raw.taxCents), municipalTaxCents: cents(raw.municipalTaxCents),
    parts: raw.parts.map(adaptPart), incomplete: raw.incomplete, warning: text(raw.warning),
  };
}

function adaptPart(input: unknown): LegacyPayoutPart {
  const raw = record(input);
  return {
    role: role(raw.role), status: optional(raw.status), amountCents: cents(raw.amountCents), balanceCents: cents(raw.balanceCents), feeCents: cents(raw.feeCents),
    taxCents: cents(raw.taxCents), municipalTaxCents: cents(raw.municipalTaxCents), issuedAt: optional(raw.issuedAt), dueAt: optional(raw.dueAt), paidAt: optional(raw.paidAt),
  };
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
/** O valor gravado, só escrito em reais. Ausente fica "—", nunca zero. */
export function legacyMoney(value: number | null): string { return value === null ? "—" : BRL.format(value / 100); }

/** "2019-05-07" → "07/05/2019", sem fuso: é a data como está escrita. */
export function legacyDay(value: string | null): string {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
}

export const ROLE_LABEL: Readonly<Record<LegacyPayoutRole, string>> = { yard: "Pátio", manager: "Gestor", unknown: "Não informado" };
