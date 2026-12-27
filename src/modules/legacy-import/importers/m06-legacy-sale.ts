import type { Prisma } from "@prisma/client";

// B-LEG-M06-08 — gravação da venda que já existia no sistema antigo. Fica FORA do grafo do importador: a carga só conhece a
// porta `LegacySaleWriter` (B-LEG-M14-05 C2/C4) e quem compõe passa `applyLegacySaleTx`.
import { auctionDailyStop } from "../../auction/auction-daily-stop.js";
import { dateOnly } from "../../auction/auction-settled-withdrawal-prisma.js";
import { PrismaImpoundRepository } from "../../impound/impound-prisma.repository.js";
import { composeM01SourceInstant, M01_SOURCE_TIME_ZONE, parseM01LegacyDate } from "../contracts/m01-load-contract.js";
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

// E2.4 (plano-B-LEILAO-ENVIO-E-RETORNO.md) — o dia civil do leilão antigo (`auctionedOn`) fica SEPARADO do
// instante contábil do congelamento (`frozenAt`). Com data válida, a trava cai no fim do dia do leilão no fuso do
// PÁTIO DE DESTINO (régua da L0, `auctionDailyStop`, DST-safe — a L0 lê `yards.timezone` pelo contexto de
// cobrança); sem data, o congelamento da virada continua, só como trava (no fuso da origem — instante contábil da
// virada, independente do pátio), e o livro fica com a data da venda em branco: a virada nunca parece data de leilão.
export function buildLegacySaleDraft(
  record: LegacyM01ProjectionRecord,
  cutoverDate: string,
  yardTimeZone: string = M01_SOURCE_TIME_ZONE,
) {
  const date = parseM01LegacyDate(record.ve_leilao_data, cutoverDate);
  const auctionedOn = date.kind === "valid" ? date.civilDate : null;
  return {
    sourceKey: record.sourceKey,
    auctionedOn,
    frozenAt: auctionedOn !== null
      ? auctionDailyStop({ auctionOn: auctionedOn, timezone: yardTimeZone })
      : new Date(composeM01SourceInstant(cutoverDate, null).instantUtc),
    soldAmount: parseLegacySaleAmount(record.ve_valor_pago),
  };
}

// G1 (j1datavendaantiga-2712) — o fuso do PÁTIO DE DESTINO pela mesma fonte da L0: o de-para do legado
// (patios → Yard, o mesmo que alimenta o yardMap da carga em `readLegacyYardBranchLinks`) acha o pátio do
// `ve_patio` da linha e `yards.timezone` rege o fim do dia. Sem de-para ou sem pátio, o fuso da origem vale —
// a mesma reserva da L0 (`COALESCE(entry_y.timezone, 'America/Sao_Paulo')` no contexto de cobrança).
async function resolveDestinationYardTimeZone(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceSystem: string,
  record: LegacyM01ProjectionRecord,
): Promise<string> {
  const yardKey = typeof record.ve_patio === "string" ? record.ve_patio.trim() : "";
  if (yardKey === "") return M01_SOURCE_TIME_ZONE;
  const map = await tx.legacyRecordMap.findFirst({
    where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: yardKey, target_model: "Yard" },
    orderBy: { created_at: "asc" }, // o primeiro de-para vence (regra de readLegacyYardBranchLinks)
    select: { target_id: true },
  });
  if (map === null) return M01_SOURCE_TIME_ZONE;
  const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: map.target_id }, select: { timezone: true } });
  return yard?.timezone ?? M01_SOURCE_TIME_ZONE;
}

type SaleDraft = ReturnType<typeof buildLegacySaleDraft>;

export function buildLegacySaleData(draft: SaleDraft, tenantId: string, processId: string, actorUserId: string) {
  return {
    tenant_id: tenantId,
    process_id: processId,
    round_number: 1,
    outcome: "SOLD",
    origin: "LEGACY_IMPORT",
    recorded_by: actorUserId,
    winner_ref: "não informado no sistema antigo",
    sold_amount: draft.soldAmount,
    // Data VERDADEIRA do leilão antigo (dia civil, mesma conversão de auction-prisma.repository.ts:810);
    // nula quando o sistema antigo não informa a data (a trava da virada não é data de leilão).
    auctioned_on: draft.auctionedOn !== null ? dateOnly(draft.auctionedOn) : null,
  };
}

export async function applyLegacySaleTx(
  tx: Prisma.TransactionClient,
  context: Parameters<LegacySaleWriter>[1],
  createProcess: Parameters<LegacySaleWriter>[2],
  review: Parameters<LegacySaleWriter>[3],
): Promise<string> {
  const { tenantId, actorUserId, sourceSystem, cutoverDate } = context;
  const yardTimeZone = await resolveDestinationYardTimeZone(tx, tenantId, sourceSystem, context.record);
  const draft = buildLegacySaleDraft(context.record, cutoverDate, yardTimeZone);
  // E2.4 + G1: fim do dia do leilão no fuso do PÁTIO DE DESTINO quando há data antiga válida; sem data, a
  // trava contábil da virada (fuso da origem).
  const frozenAt = draft.frozenAt;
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
  // E2.4 item 4: a conferência desta pendência passa a pedir TAMBÉM a data do leilão (confirmar `auctioned_on`
  // quando veio do antigo; quando nulo, a data não foi informada no sistema antigo e a trava da virada é só
  // contábil). O texto/roteiro da conferência vive na composição da carga, fora desta fatia.
  await review("venda_importada_conferir");
  return processId;
}
