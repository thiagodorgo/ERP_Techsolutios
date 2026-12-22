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
    }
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
  return {
    kind: "process",
    sourceKey: decision.sourceKey,
    yardId: shared.yardId,
    branchId: shared.branchId,
    profileId: shared.profileId,
    originAuthority: shared.authority,
    status: decision.impoundStatus!,
    enteredAt: decision.entry.instantUtc,
    declaredEnteredAt: decision.entry.instantUtc,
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
  };
}

export function planM01Projection(
  records: readonly LegacyM01ProjectionRecord[],
  context: LegacyM01ProjectionContext,
): readonly M01ProjectionStep[] {
  const decisionContext: M01DecisionContext = { ...context, ceiling: context.cutoverDate };
  return records.map((record) => {
    const decision = decideM01VehicleRow(
      {
        sourceKey: record.sourceKey,
        status: record.ve_status,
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
      case "hold":
        return planHold(decision, decision.reason);
    }
  });
}
