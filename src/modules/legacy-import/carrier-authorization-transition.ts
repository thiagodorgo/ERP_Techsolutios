// Parte pura da transição: não abre banco nem autoriza gravações. O chamador deve medir a organização,
// o acesso e o de-para antes de chamar; a aplicação e a auditoria pertencem à ferramenta de operação.
import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { isAuthorizationExpired } from "../provider-vehicles/provider-vehicle-authorization-day.js";
import {
  consolidateLegacyProviderVehicleAuthorizations,
  normalizeLegacyPlate,
  planLegacyProviderVehicleAuthorizations,
  type LegacyM09Row,
  type PlannedProviderVehicleAuthorization,
} from "./importers/m09.js";

export type CarrierTransitionRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly plate: string;
  readonly isActive: boolean;
  readonly authorizedUntil: Date | null;
  readonly fromLegacy: boolean;
  // Contagem de todos os reboques ativos desta placa na organização, inclusive os que já têm validade.
  readonly activeWithSamePlate: number;
};
export type CarrierTransitionGroup = "RECUPERAR" | "NEGADO_NO_VELHO" | "DECISAO";
export type ClassifiedCarrier = CarrierTransitionRow & {
  readonly group: CarrierTransitionGroup;
  readonly recoverUntil: Date | null;
};
export type CarrierLegacyInput = {
  readonly authorizations: readonly LegacyM09Row[];
  // Só linhas cuja empresa foi ligada a uma filial comprovadamente da organização medida.
  readonly branchBySourceKey: ReadonlyMap<string, string>;
};
export type CarrierDecision = {
  readonly tenantId: string;
  readonly vehicleId: string;
  readonly plate: string;
  readonly decision: "NEGAR" | "AUTORIZAR";
  readonly reason: string;
  readonly decidedBy: string;
};

export function classifyCarrierTransition(rows: readonly CarrierTransitionRow[], legacy: CarrierLegacyInput, now: Date): {
  readonly rows: readonly ClassifiedCarrier[];
  readonly goodWithoutVehicle: readonly { readonly plate: string; readonly authorizedUntil: Date }[];
} {
  if (!Number.isFinite(now.getTime())) throw new Error("transition_invalid_clock");
  if (new Set(rows.map((row) => row.tenantId)).size > 1) throw new Error("transition_multiple_tenants");
  if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("transition_duplicate_vehicle");
  for (const row of rows) {
    if (!normalizeLegacyPlate(row.plate) || !Number.isSafeInteger(row.activeWithSamePlate) || row.activeWithSamePlate < (row.isActive ? 1 : 0)) {
      throw new Error("transition_invalid_vehicle");
    }
    if (row.authorizedUntil !== null && !Number.isFinite(row.authorizedUntil.getTime())) throw new Error("transition_invalid_vehicle_date");
  }

  const plan = planLegacyProviderVehicleAuthorizations(legacy.authorizations);
  const consolidated = new Map(consolidateLegacyProviderVehicleAuthorizations(plan.authorizations, legacy.branchBySourceKey)
    .map((item) => [item.plate, item]));
  const heldKeys = new Set(plan.held.map((item) => item.sourceKey));
  const invalidPlates = new Set<string>();
  for (const raw of legacy.authorizations) {
    if (!heldKeys.has(String(raw.va_id ?? "").trim())) continue;
    const plate = normalizeLegacyPlate(raw.va_placa_reboque);
    // Uma linha ilegível sem placa não pode ser relacionada com segurança a nenhum reboque.
    if (!plate) throw new Error("transition_unidentifiable_legacy_row");
    invalidPlates.add(plate);
  }
  const byPlate = new Map<string, PlannedProviderVehicleAuthorization[]>();
  for (const item of plan.authorizations) byPlate.set(item.plate, [...(byPlate.get(item.plate) ?? []), item]);
  const getGroup = (row: CarrierTransitionRow): CarrierTransitionGroup => {
    if (row.activeWithSamePlate > 1) return "DECISAO";
    const plate = normalizeLegacyPlate(row.plate)!;
    const items = byPlate.get(plate) ?? [];
    const decision = consolidated.get(plate);
    if (invalidPlates.has(plate) || items.some((item) => !item.companyCode || !legacy.branchBySourceKey.get(item.sourceKey)) ||
        items.some((item) => !item.revoked && item.authorizedUntil === null) || decision?.branchConflict) {
      return "DECISAO";
    }
    const until = decision?.authorizedUntil ?? null;
    if (row.fromLegacy && until && !isAuthorizationExpired(until, now, BUSINESS_TIMEZONE)) return "RECUPERAR";
    if (row.fromLegacy) return "NEGADO_NO_VELHO";
    return "DECISAO";
  };
  const result = rows.filter((row) => row.isActive && row.authorizedUntil === null).map((row) => {
    const group = getGroup(row);
    const recoverUntil = group === "RECUPERAR" ? consolidated.get(normalizeLegacyPlate(row.plate)!)!.authorizedUntil : null;
    return { ...row, group, recoverUntil };
  });
  const activePlates = new Set(rows.filter((row) => row.isActive).map((row) => normalizeLegacyPlate(row.plate)!));
  const goodWithoutVehicle: { plate: string; authorizedUntil: Date }[] = [];
  for (const plate of consolidated.keys()) {
    if (activePlates.has(plate)) continue;
    const hypothetical: CarrierTransitionRow = { id: "", tenantId: "", plate, isActive: true, authorizedUntil: null, fromLegacy: true, activeWithSamePlate: 1 };
    const until = consolidated.get(plate)!.authorizedUntil;
    if (getGroup(hypothetical) === "RECUPERAR" && until) goodWithoutVehicle.push({ plate, authorizedUntil: until });
  }
  return { rows: result, goodWithoutVehicle };
}

export function evaluateCarrierLock(rows: readonly ClassifiedCarrier[], decisions: readonly CarrierDecision[]): {
  readonly status: "PASSA" | "PENDENTE";
  readonly pending: readonly ClassifiedCarrier[];
} {
  const evaluateRow = (row: ClassifiedCarrier): "PENDENTE" | "DECIDIDO" => {
    if (!row.isActive || row.authorizedUntil !== null || row.group === "NEGADO_NO_VELHO") return "DECIDIDO";
    // Duplicatas ou referências a outra organização/placa não são decisões confiáveis.
    const matches = decisions.filter((entry) => entry.vehicleId === row.id);
    const decision = matches.length === 1 ? matches[0] : undefined;
    if (!decision) return "PENDENTE";
    return decision.tenantId !== row.tenantId || decision.plate !== row.plate || decision.decision !== "NEGAR" ||
      !decision.reason.trim() || !decision.decidedBy.trim() ? "PENDENTE" : "DECIDIDO";
  };
  const pending = rows.filter((row) => evaluateRow(row) === "PENDENTE");
  return { status: pending.length ? "PENDENTE" : "PASSA", pending };
}

export type LockMoment = "antes" | "migrado" | "depois";
export type LockState = {
  readonly bancoConfirmado: boolean;
  readonly visaoTotal: boolean;
  readonly temTabela: boolean;
  readonly temMigracao: boolean;
  readonly reboques: number;
  readonly semData: number;
};

export function evaluateLockState(momento: LockMoment, estado: LockState): "NAO_MEDIU" | "PASSA" | "AVALIAR_LISTA" {
  if (!estado.bancoConfirmado) return "NAO_MEDIU";
  if (!estado.visaoTotal || estado.temTabela !== estado.temMigracao) return "NAO_MEDIU";
  if (!Number.isSafeInteger(estado.reboques) || !Number.isSafeInteger(estado.semData) ||
      estado.reboques < 0 || estado.semData < 0 || estado.semData > estado.reboques) return "NAO_MEDIU";
  if (!estado.temTabela && estado.reboques !== 0) return "NAO_MEDIU";
  if (!estado.temTabela) return momento === "antes" ? "PASSA" : "NAO_MEDIU";
  if (momento === "depois" && estado.reboques === 0) return "NAO_MEDIU";
  return estado.semData === 0 ? "PASSA" : "AVALIAR_LISTA";
}
