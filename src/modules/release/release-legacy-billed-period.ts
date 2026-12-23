import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../legacy-archive/legacy-archive-promotion.types.js";
import { ReleaseError } from "./release.types.js";

export type LegacyBilledPeriodStatus = "not_applicable" | "pending" | "confirmed" | "divergent";

export type LegacyBilledPeriodResult = {
  readonly applies: boolean;
  readonly status: LegacyBilledPeriodStatus;
  readonly checkedAt: Date | null;
  readonly legacyBilledThrough: Date | null;
  // Resposta sobre as OUTRAS cobranças do antigo (reboque, taxas). Ausente quando não há registro; nunca sai no contrato.
  readonly otherCharges?: string | null;
};

export type ReleaseLegacyBilledPeriodPort = (
  tenantId: string,
  processId: string,
) => Promise<LegacyBilledPeriodResult>;

type LegacyBilledPeriodDecisionInput = {
  readonly legacyMapped: boolean;
  readonly promotedFromArchive: boolean;
  readonly latest: {
    readonly status: string;
    readonly checkedAt: Date;
    readonly legacyBilledThrough: Date | null;
    readonly otherCharges: string | null;
  } | null;
};

export function decideLegacyBilledPeriod(input: LegacyBilledPeriodDecisionInput): LegacyBilledPeriodResult {
  const legacyOrigin = input.legacyMapped || input.promotedFromArchive;
  if (!legacyOrigin) {
    return { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null };
  }
  if (input.latest === null) {
    return { applies: true, status: "pending", checkedAt: null, legacyBilledThrough: null };
  }
  // "Conferido" sem a resposta sobre as outras cobranças do antigo conta como pendente (falha fechada).
  const answered = input.latest.otherCharges !== null;
  const status = (input.latest.status === "confirmed" && answered) || input.latest.status === "divergent"
    ? input.latest.status
    : "pending";
  return {
    applies: true,
    status,
    checkedAt: input.latest.checkedAt,
    legacyBilledThrough: input.latest.legacyBilledThrough,
    otherCharges: input.latest.otherCharges,
  };
}

// O antigo cobrou e recebeu TUDO o que o veículo devia: a liberação pode sair sem cobrança nova no ERP. "Nada cobrado"
// (sem data) e "há outras cobranças em aberto" continuam exigindo cobrança lançada; diária esperada também.
export function isLegacyPaidInFull(result: LegacyBilledPeriodResult, expectedDailyCount: number): boolean {
  return result.applies
    && result.status === "confirmed"
    && result.legacyBilledThrough !== null
    && result.otherCharges === "none"
    && expectedDailyCount === 0;
}

// Base da diária de um processo do antigo: hold = parada até "conferido" com resposta; through = último dia cobrado.
export type LegacyChargeBasis = { readonly hold: boolean; readonly through: string | null };

export function decideLegacyChargeBasis(
  legacyMapped: number,
  latest: LegacyBilledPeriodDecisionInput["latest"],
): LegacyChargeBasis | null {
  // Comum ou SÓ promovido do arquivo (P2 aberta): a diária corre como hoje.
  if (legacyMapped === 0) return null; // LEGACY_BASIS_ORIGIN
  const result = decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest });
  const hold = result.status !== "confirmed";
  // Coluna DATE: a data sai como texto, sem fuso.
  return { hold, through: hold ? null : result.legacyBilledThrough?.toISOString().slice(0, 10) ?? null };
}

export async function readLegacyChargeBasisTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyChargeBasis | null> {
  const legacyMapped = await countLegacyMapTx(tx, tenantId, processId);
  return decideLegacyChargeBasis(legacyMapped, legacyMapped === 0 ? null : await readLatestCheckTx(tx, tenantId, processId));
}

// Alguém já respondeu aqui sobre as outras cobranças do antigo? A carga F11b chama isto e PULA o processo respondido
// (P-F11B-RESPEITA-CONFERENCIA). Vale qualquer registro com resposta: o que foi lançado continua no livro mesmo que o
// registro seguinte seja "divergente".
export async function legacyOtherChargesAnsweredTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<boolean> {
  const answered = await tx.legacyBilledPeriodCheck.count({
    where: { tenant_id: tenantId, impound_process_id: processId, other_charges: { not: null } },
  });
  return answered > 0;
}

function countLegacyMapTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<number> {
  return tx.legacyRecordMap.count({
    where: {
      tenant_id: tenantId,
      source_system: "patio_legacy",
      source_table: "veiculos",
      target_model: "ImpoundProcess",
      target_id: processId,
    },
  });
}

async function readLatestCheckTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyBilledPeriodDecisionInput["latest"]> {
  const latest = await tx.legacyBilledPeriodCheck.findFirst({
    where: { tenant_id: tenantId, impound_process_id: processId },
    orderBy: { seq: "desc" },
  });
  return latest ? {
    status: latest.status,
    checkedAt: latest.checked_at,
    legacyBilledThrough: latest.legacy_billed_through,
    otherCharges: latest.other_charges,
  } : null;
}

export async function readLegacyBilledPeriodTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyBilledPeriodResult> {
  const [legacyMapped, promotedFromArchive, latest] = await Promise.all([
    countLegacyMapTx(tx, tenantId, processId),
    tx.historicalLink.count({
      where: {
        tenant_id: tenantId,
        target_entity_id: processId,
        target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
        relation: PROMOTION_LINK_RELATION,
      },
    }),
    readLatestCheckTx(tx, tenantId, processId),
  ]);
  return decideLegacyBilledPeriod({
    legacyMapped: legacyMapped > 0,
    promotedFromArchive: promotedFromArchive > 0,
    latest,
  });
}

export async function assertLegacyBilledPeriodConfirmedTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  _gesture: "start" | "consume",
): Promise<LegacyBilledPeriodResult> {
  let result: LegacyBilledPeriodResult;
  try {
    result = await readLegacyBilledPeriodTx(tx, tenantId, processId);
  } catch {
    throw unavailableError();
  }
  if (result.applies && result.status !== "confirmed") {
    throw unconfirmedError();
  }
  return result;
}

export function createPrismaLegacyBilledPeriodReader(client: PrismaClient): ReleaseLegacyBilledPeriodPort {
  return (tenantId, processId) => withTenantRls(
    client,
    tenantId,
    (tx) => readLegacyBilledPeriodTx(tx, tenantId, processId),
  ).catch(() => { throw unavailableError(); });
}

export function unavailableError(): ReleaseError {
  return new ReleaseError(
    503,
    "RELEASE_LEGACY_CHECK_UNAVAILABLE",
    "legacy_billed_period_unavailable",
    "Legacy billed period confirmation is unavailable.",
  );
}

export function unconfirmedError(): ReleaseError {
  return new ReleaseError(
    409,
    "RELEASE_GUARD_FAILED",
    "legacy_billed_period_unconfirmed",
    "The legacy billed period must be confirmed before release.",
  );
}
