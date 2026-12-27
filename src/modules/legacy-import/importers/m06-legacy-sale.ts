import type { Prisma } from "@prisma/client";

// B-LEG-M06-08 — gravação da venda que já existia no sistema antigo. Fica FORA do grafo do importador: a carga só conhece a
// porta `LegacySaleWriter` (B-LEG-M14-05 C2/C4) e quem compõe passa `applyLegacySaleTx`.
import { PrismaImpoundRepository } from "../../impound/impound-prisma.repository.js";
import { composeM01SourceInstant, parseM01LegacyDate } from "../contracts/m01-load-contract.js";
import { decimalToCents } from "../legacy-row.transformer.js";
import type { LegacySaleWriter } from "./m01-projection.import.js";
import type { LegacyM01ProjectionRecord } from "./m01-projection.js";

function parseLegacySaleAmount(value: unknown): string | null {
  if (value == null || String(value).trim() === "") return null;
  let cents: bigint;
  try {
    cents = BigInt(decimalToCents(value, "veiculos.ve_valor_pago")!);
  } catch {
    return null;
  }
  if (cents <= 0n || cents > 999999999999n) return null;
  // D-DONO-2312-LEILAO-MINIMO-100. O valor original permanece no acervo.
  if (cents < 10000n) return "100.00";
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export function buildLegacySaleDraft(record: LegacyM01ProjectionRecord, cutoverDate: string) {
  const date = parseM01LegacyDate(record.ve_leilao_data, cutoverDate);
  return {
    sourceKey: record.sourceKey,
    soldAt: date.kind === "valid" ? new Date(composeM01SourceInstant(date.civilDate, null).instantUtc) : null,
    soldAmount: parseLegacySaleAmount(record.ve_valor_pago),
  };
}

type SaleDraft = ReturnType<typeof buildLegacySaleDraft>;

function buildLegacySaleData(draft: SaleDraft, tenantId: string, processId: string, actorUserId: string) {
  return {
    tenant_id: tenantId,
    process_id: processId,
    round_number: 1,
    outcome: "SOLD",
    origin: "LEGACY_IMPORT",
    recorded_by: actorUserId,
    winner_ref: "não informado no sistema antigo",
    sold_amount: draft.soldAmount,
  };
}

export async function applyLegacySaleTx(
  tx: Prisma.TransactionClient,
  context: Parameters<LegacySaleWriter>[1],
  createProcess: Parameters<LegacySaleWriter>[2],
  review: Parameters<LegacySaleWriter>[3],
): Promise<string> {
  const { tenantId, actorUserId, sourceSystem, cutoverDate } = context;
  const draft = buildLegacySaleDraft(context.record, cutoverDate);
  const cutoverAt = new Date(composeM01SourceInstant(cutoverDate, null).instantUtc);
  const frozenAt = draft.soldAt ?? cutoverAt;
  const processId = await createProcess(frozenAt, async (id) => {
    await tx.auctionAttempt.create({ data: buildLegacySaleData(draft, tenantId, id, actorUserId) });
  });
  const { outcome } = await new PrismaImpoundRepository(tx).appendLegacyImportEventOnce({
    tenantId,
    processId,
    sourceSystem,
    episodeSourceKey: draft.sourceKey,
    vehicleSourceKey: draft.sourceKey,
    legacyEventType: "SALE",
    occurredAt: frozenAt,
    actorId: actorUserId,
  });
  if (outcome !== "created") throw new Error("legacy_sale_event_already_linked");
  await review("venda_importada_conferir");
  return processId;
}
