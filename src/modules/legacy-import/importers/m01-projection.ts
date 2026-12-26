import {
  composeM01SourceInstant,
  decideM01VehicleRow,
  m01LegacyWallTimeExists,
  parseM01LegacyDate,
  parseM01LegacyTime,
  type M01DecisionContext,
  type M01VehicleDecision,
} from "../contracts/m01-load-contract.js";
import type { LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { M01_EXCLUDED_SIGNALS, type M01ExcludedSignal } from "../legacy-import.types.js";
import { LEGACY_M02_TABLE_SPECS } from "./m02.js";
import { identifyM01Vehicle, type M01VehicleIdentity } from "./m01-vehicle-identity.js";

export type LegacyM01ProjectionRecord = Readonly<Record<string, unknown>> & {
  readonly sourceKey: string;
  readonly ve_origem?: string | null;
};

export type LegacyM01ProjectionContext = Omit<M01DecisionContext, "ceiling"> & {
  readonly profileByYardMap: ReadonlyMap<string, string>;
  readonly originAuthorityMap: ReadonlyMap<string, string>;
  readonly cutoverDate: string;
};

export type M01ProjectionStep =
  | {
      readonly kind: "process";
      readonly sourceKey: string;
      readonly yardId: string;
      readonly branchId: string;
      readonly profileId: string;
      readonly originAuthority: string;
      readonly status: string;
      readonly enteredAt: string | null;
      readonly declaredEnteredAt: string | null;
      readonly identity: M01VehicleIdentity;
      /** Avisos para conferência: o processo nasce do mesmo jeito. */
      readonly notices: readonly string[];
    }
  | { readonly kind: "excluded"; readonly sourceKey: string }
  | {
      readonly kind: "hold";
      readonly sourceKey: string;
      readonly issueCode: LegacyImportIssueCode;
      readonly reason: string;
    };

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized === "" ? null : normalized;
};

const orphan = (sourceKey: string, reason: string): M01ProjectionStep => ({
  kind: "hold",
  sourceKey,
  issueCode: "ORPHAN_PARENT",
  reason,
});

function planHold(decision: M01VehicleDecision, reason: string): M01ProjectionStep {
  return {
    kind: "hold",
    sourceKey: decision.sourceKey,
    issueCode: decision.kind === "hold" ? decision.issueCode : "ORPHAN_PARENT",
    reason,
  };
}

function resolveShared(
  decision: M01VehicleDecision,
  record: LegacyM01ProjectionRecord,
  context: LegacyM01ProjectionContext,
):
  | { readonly yardId: string; readonly branchId: string; readonly profileId: string; readonly authority: string }
  | M01ProjectionStep {
  const yardKey = text(record.ve_patio);
  if (yardKey === null) return orphan(decision.sourceKey, "patio_nao_mapeado");
  const yardId = context.yardMap.get(yardKey);
  if (!yardId) return orphan(decision.sourceKey, "patio_nao_mapeado");
  const profileId = context.profileByYardMap.get(yardKey);
  if (!profileId) return orphan(decision.sourceKey, "perfil_nao_mapeado");
  const companyKey = text(record.ve_empresa);
  const branchId = companyKey === null ? undefined : context.branchMap.get(companyKey);
  if (!branchId) return orphan(decision.sourceKey, "filial_nao_mapeada");
  if (typeof record.ve_origem !== "string") return orphan(decision.sourceKey, "origem_nao_mapeada");
  const authority = context.originAuthorityMap.get(record.ve_origem);
  if (!authority?.trim()) return orphan(decision.sourceKey, "origem_nao_mapeada");
  return { yardId, branchId, profileId, authority: authority.trim() };
}

function planWorkProcess(
  decision: Extract<M01VehicleDecision, { readonly kind: "work" }>,
  record: LegacyM01ProjectionRecord,
  context: LegacyM01ProjectionContext,
): M01ProjectionStep {
  if (decision.materialization === "blocked_dependency") {
    return planHold(decision, `dependencia_bloqueada:${decision.dependency ?? "desconhecida"}`);
  }
  const shared = resolveShared(decision, record, context);
  if ("kind" in shared) return shared;
  const identity = identifyM01Vehicle(record);
  const transitThreshold = new Date(`${context.cutoverDate}T00:00:00Z`);
  transitThreshold.setUTCFullYear(transitThreshold.getUTCFullYear() - 1);
  const oldTransit = decision.impoundStatus === "IN_REMOVAL" && decision.entry.civilDate < transitThreshold.toISOString().slice(0, 10);
  return {
    kind: "process",
    sourceKey: decision.sourceKey,
    yardId: shared.yardId,
    branchId: shared.branchId,
    profileId: shared.profileId,
    originAuthority: shared.authority,
    status: decision.impoundStatus!,
    enteredAt: decision.impoundStatus === "IN_REMOVAL" ? null : decision.entry.instantUtc,
    declaredEnteredAt: decision.entry.instantUtc,
    identity,
    notices: [...(identity.plateOutOfFormat ? ["placa_fora_do_formato"] : []), ...(["7", "9", "12", "15", "16"].includes(decision.statusCode) ? [`situacao_antiga_${decision.statusCode}`] : []), ...(oldTransit ? ["em_transito_antigo"] : [])],
  };
}

function planHistoryProcess(
  decision: Extract<M01VehicleDecision, { readonly kind: "history" }>,
  record: LegacyM01ProjectionRecord,
  context: LegacyM01ProjectionContext,
): M01ProjectionStep {
  const shared = resolveShared(decision, record, context);
  if ("kind" in shared) return shared;
  let declaredEnteredAt: string | null = null;
  if (decision.periodState === "historical") {
    const date = parseM01LegacyDate(record.ve_data_entrada, context.cutoverDate);
    if (date.kind === "valid") {
      const parsedTime = parseM01LegacyTime(record.ve_hora_entrada);
      const time = parsedTime !== null && m01LegacyWallTimeExists(date.civilDate, parsedTime) ? parsedTime : null;
      declaredEnteredAt = composeM01SourceInstant(date.civilDate, time).instantUtc;
    }
  }
  return {
    kind: "process",
    sourceKey: decision.sourceKey,
    yardId: shared.yardId,
    branchId: shared.branchId,
    profileId: shared.profileId,
    originAuthority: shared.authority,
    status: "CLOSED",
    enteredAt: null,
    declaredEnteredAt,
    identity: identifyM01Vehicle(record),
    notices: [],
  };
}

export function planM01Projection(
  records: readonly LegacyM01ProjectionRecord[],
  context: LegacyM01ProjectionContext,
): readonly M01ProjectionStep[] {
  const decisionContext: M01DecisionContext = { ...context, ceiling: context.cutoverDate };
  const steps = records.map((record): M01ProjectionStep => {
    const decision = decideM01VehicleRow(
      {
        sourceKey: record.sourceKey,
        status: record.ve_status,
        deletionMark: record.ve_apagado,
        confirmed: record.ve_confirmado,
        entryDate: record.ve_data_entrada,
        entryTime: record.ve_hora_entrada,
        exitDate: record.ve_data_saida,
        yardKey: record.ve_patio,
        companyKey: record.ve_empresa,
      },
      decisionContext,
    );
    switch (decision.kind) {
      case "work":
        return planWorkProcess(decision, record, context);
      case "history":
        return planHistoryProcess(decision, record, context);
      case "excluded":
        return { kind: "excluded", sourceKey: decision.sourceKey };
      case "hold":
        return planHold(decision, decision.reason);
    }
  });
  const exitsByPlate = new Map<string, { index: number; date: string }[]>();
  records.forEach((record, index) => {
    if (record.ve_apagado === "S") return;
    const identity = identifyM01Vehicle(record);
    const exit = parseM01LegacyDate(record.ve_data_saida, context.cutoverDate);
    if (!identity.plate || identity.plateOutOfFormat || exit.kind !== "valid") return;
    const exits = exitsByPlate.get(identity.plate) ?? [];
    exits.push({ index, date: exit.civilDate });
    exitsByPlate.set(identity.plate, exits);
  });
  return withRepeatedPlateNotices(steps).map((step, index) => {
    if (step.kind !== "process" || step.status === "CLOSED" || !step.identity.plate || step.identity.plateOutOfFormat) return step;
    const entry = parseM01LegacyDate(records[index]!.ve_data_entrada, context.cutoverDate);
    if (entry.kind !== "valid") return step;
    const possible = (exitsByPlate.get(step.identity.plate) ?? []).some((exit) => exit.index !== index && exit.date >= entry.civilDate);
    return possible ? { ...step, notices: [...step.notices, "possivel_saida_registrada"] } : step;
  });
}

/** Placa válida repetida entre vivos: cada veículo tem o seu processo; nada é unido, todos ganham o aviso. */
function withRepeatedPlateNotices(steps: readonly M01ProjectionStep[]): readonly M01ProjectionStep[] {
  const livePlate = (step: M01ProjectionStep): string | null =>
    step.kind === "process" && step.status !== "CLOSED" && !step.identity.plateOutOfFormat ? step.identity.plate : null;
  const counts = new Map<string, number>();
  for (const step of steps) {
    const plate = livePlate(step);
    if (plate !== null) counts.set(plate, (counts.get(plate) ?? 0) + 1);
  }
  return steps.map((step) => {
    const plate = livePlate(step);
    if (step.kind !== "process" || plate === null || counts.get(plate)! < 2) return step;
    return { ...step, notices: [...step.notices, "placa_repetida_no_patio"] };
  });
}

export function assertM01ExcludedSignals(value: unknown): asserts value is ReadonlyMap<string, readonly M01ExcludedSignal[]> {
  if (!(value instanceof Map)) throw new Error("legacy_m01_excluded_signals_missing");
}

export type M01ExcludedSignalTables = {
  /** `veiculos` inteira: só os marcados `S` entram no levantamento. */
  readonly vehicles: readonly LegacySourceRecord[];
  /** `contas` */
  readonly receivables: readonly LegacySourceRecord[];
  /** `conta_corrente` */
  readonly currentAccount: readonly LegacySourceRecord[];
  /** `documentos_fiscais` */
  readonly fiscalDocuments: readonly LegacySourceRecord[];
  /** `veiculos_itens` */
  readonly vehicleItems: readonly LegacySourceRecord[];
  /** As tabelas de vistoria do catálogo do M02. */
  readonly inspections: readonly { readonly name: string; readonly rows: readonly LegacySourceRecord[] }[];
};
type LegacySourceRecord = Readonly<Record<string, unknown>>;

const PAID_GATEWAY_STATUSES = new Set(["Autorizado", "Pagamento Autorizado"]);
const PENDING_GATEWAY_STATUSES = new Set(["Pendente", "Pagamento Pendente"]);

/** Data de pagamento do veículo antigo preenchida (o antigo grava `0000-00-00` como vazio). */
export function hasM01PaymentDate(record: LegacySourceRecord): boolean {
  const value = text(record.ve_data_pagto);
  return value !== null && !value.startsWith("0000");
}

/**
 * Levanta o que há preso a cada veículo excluído no sistema antigo. Todo excluído ganha uma entrada, vazia quando não
 * há nada: é o que permite à carga recusar um levantamento pela metade. A exclusão antiga marcou também os itens, então
 * item travado conta mesmo excluído; conta cancelada ou apagada e conta a pagar não são dinheiro do cliente.
 */
export function collectM01ExcludedSignals(tables: M01ExcludedSignalTables): ReadonlyMap<string, readonly M01ExcludedSignal[]> {
  const found = new Map<string, Set<M01ExcludedSignal>>();
  const add = (vehicleKey: unknown, signal: M01ExcludedSignal): void => {
    const key = text(vehicleKey);
    if (key !== null) found.get(key)?.add(signal);
  };
  const positive = (value: unknown): boolean => Number(text(value) ?? 0) > 0;
  for (const row of tables.vehicles) {
    const key = text(row.ve_id);
    if (row.ve_apagado !== "S" || key === null) continue;
    found.set(key, new Set());
    if (hasM01PaymentDate(row)) add(key, "dinheiro_recebido");
    if (positive(row.ve_qnt_foto_reparo) || positive(row.ve_qnt_foto_docto)) add(key, "foto_ou_vistoria");
  }
  for (const row of tables.receivables) {
    if (row.ct_receber_pagar !== "R" || row.ct_canc === "S" || row.ct_apagado === "S") continue;
    add(row.ct_docto, row.ct_quitado === "S" ? "dinheiro_recebido" : "cobranca_aberta");
  }
  for (const row of tables.currentAccount) {
    const status = text(row.cc_status_nome) ?? "";
    if (row.cc_pago === "S" || PAID_GATEWAY_STATUSES.has(status)) add(row.cc_docto, "dinheiro_recebido");
    else if (PENDING_GATEWAY_STATUSES.has(status)) add(row.cc_docto, "cobranca_aberta");
  }
  for (const row of tables.fiscalDocuments) {
    if (row.df_status === "Confirmada" && row.df_apagado !== "S") add(row.df_id_veic, "dinheiro_recebido");
  }
  for (const row of tables.vehicleItems) if (row.vei_travado === "S") add(row.vei_id_veic, "item_travado");
  const vehicleColumnByTable = new Map(LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec.vehicleColumn]));
  for (const table of tables.inspections) {
    const column = vehicleColumnByTable.get(table.name);
    if (column === undefined) throw new Error(`legacy_m01_excluded_signals_table_unknown:${table.name}`);
    for (const row of table.rows) add(row[column], "foto_ou_vistoria");
  }
  return new Map([...found].map(([key, signals]) => [key, M01_EXCLUDED_SIGNALS.filter((signal) => signals.has(signal))]));
}
