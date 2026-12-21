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
  const status = input.latest.status === "confirmed" || input.latest.status === "divergent"
    ? input.latest.status
    : "pending";
  return {
    applies: true,
    status,
    checkedAt: input.latest.checkedAt,
    legacyBilledThrough: input.latest.legacyBilledThrough,
  };
}

export async function readLegacyBilledPeriodTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<LegacyBilledPeriodResult> {
  const [legacyMapped, promotedFromArchive, latest] = await Promise.all([
    tx.legacyRecordMap.count({
      where: {
        tenant_id: tenantId,
        source_system: "patio_legacy",
        source_table: "veiculos",
        target_model: "ImpoundProcess",
        target_id: processId,
      },
    }),
    tx.historicalLink.count({
      where: {
        tenant_id: tenantId,
        target_entity_id: processId,
        target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
        relation: PROMOTION_LINK_RELATION,
      },
    }),
    tx.legacyBilledPeriodCheck.findFirst({
      where: { tenant_id: tenantId, impound_process_id: processId },
      orderBy: { seq: "desc" },
    }),
  ]);
  return decideLegacyBilledPeriod({
    legacyMapped: legacyMapped > 0,
    promotedFromArchive: promotedFromArchive > 0,
    latest: latest ? {
      status: latest.status,
      checkedAt: latest.checked_at,
      legacyBilledThrough: latest.legacy_billed_through,
    } : null,
  });
}

export async function assertLegacyBilledPeriodConfirmedTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  _gesture: "start" | "consume",
): Promise<void> {
  let result: LegacyBilledPeriodResult;
  try {
    result = await readLegacyBilledPeriodTx(tx, tenantId, processId);
  } catch {
    throw unavailableError();
  }
  if (result.applies && result.status !== "confirmed") {
    throw unconfirmedError();
  }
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
