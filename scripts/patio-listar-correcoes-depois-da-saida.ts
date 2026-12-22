import path from "node:path";
import { fileURLToPath } from "node:url";

import { Prisma } from "@prisma/client";

import { ENTRY_CORRECTION_DAILY_REVERSAL_TEXT } from "../src/modules/charging/charge.repository.js";
import { withTenantRls } from "../src/database/rls.js";
import { IMPOUND_STATUSES, OPEN_PROCESS_STATUSES, type ImpoundStatus } from "../src/modules/impound/impound.types.js";

// B-CORRECAO-DEPOIS-DA-SAIDA (F3) — lista as cobranças que a correção da data de entrada criou ou estornou por engano com a
// passagem JÁ ENCERRADA, para o dono decidir caso a caso. SÓ LEITURA: a transação é READ ONLY e nada é apagado, estornado
// nem marcado. Sem nome, documento, telefone ou endereço; guarde a saída fora do repositório.
//
//   CORE_SAAS_PERSISTENCE=prisma npx tsx scripts/patio-listar-correcoes-depois-da-saida.ts --organizacao <id>

export const CORRECTION_GROUPS = {
  created_open: "diária criada e em aberto",
  created_paid: "diária criada e já paga",
  created_undone: "diária criada e depois anulada",
  reversed_open: "diária em aberto estornada (cobrou-se a menos)",
  reversed_paid: "diária paga estornada (crédito não devolvido)",
} as const;
export type CorrectionGroup = keyof typeof CORRECTION_GROUPS;

export type CorrectionLine = {
  readonly chargeId: string;
  readonly group: CorrectionGroup;
  readonly refDate: string | null;
  readonly amountCents: number;
};
export type CorrectionAfterExit = {
  readonly processId: string;
  readonly plate: string | null;
  readonly statusAtCorrection: ImpoundStatus;
  readonly correctedAt: Date;
  readonly correctedBy: string | null;
  readonly auctionSettledAfter: boolean;
  readonly lines: readonly CorrectionLine[];
};

type EventRow = {
  process_id: string;
  seq: number;
  type: string;
  occurred_at: Date;
  actor_id: string | null;
  to_status: string | null;
  from_status: string | null;
  outcome: string | null;
  reason: string | null;
  charging_effect: string | null;
  changes_entry: boolean;
  charge_id: string | null;
};
type ChargeRow = {
  id: string;
  kind: string;
  description: string | null;
  ref_date: string | null;
  total: string;
  settled: boolean;
  net_cents: number;
  target_ref_date: string | null;
  target_paid_before: boolean;
};
type ProcessRow = { id: string; plate: string | null; status: string; last_settlement_at: Date | null };

export type CorrectionRow = { readonly statusAtCorrection: ImpoundStatus };

export function isClosedAtCorrection(row: CorrectionRow): boolean {
  return !OPEN_PROCESS_STATUSES.has(row.statusAtCorrection);
}

const asStatus = (value: string | null): ImpoundStatus | undefined =>
  IMPOUND_STATUSES.find((status) => status === value);

// Mudança de situação que o evento registra. A saída comum grava RELEASE e o leilão pago grava AUCTION_CLOSED, sem
// STATUS_CHANGE; o leilão DESERTO grava o mesmo AUCTION_CLOSED sem encerrar a passagem.
type StatusChange = { readonly from?: ImpoundStatus; readonly to: ImpoundStatus };
const STATUS_BY_EVENT: Readonly<Record<string, StatusChange>> = {
  RELEASE: { from: "RELEASE_IN_PROGRESS", to: "RELEASED" },
  AUCTION_PREP: { from: "AUCTION_ELIGIBLE", to: "AUCTION_PREP" },
  AUCTION_SOLD: { from: "LOTTED", to: "AUCTIONED" },
  AUCTION_CLOSED: { from: "AUCTIONED", to: "AUCTION_CLOSED" },
};
function statusChange(event: EventRow): StatusChange | undefined {
  if (event.type === "STATUS_CHANGE") {
    const to = asStatus(event.to_status);
    return to && { from: asStatus(event.from_status), to };
  }
  return event.outcome === "DESERTED" ? undefined : STATUS_BY_EVENT[event.type];
}

// A situação na época: a que o último evento anterior deixou. Sem nenhum (importado do sistema antigo), a de onde partiu a
// primeira mudança posterior; sem mudança nenhuma, a de hoje.
function statusAt(events: readonly EventRow[], index: number, current: ImpoundStatus): ImpoundStatus {
  for (let i = index - 1; i >= 0; i -= 1) {
    const change = statusChange(events[i]!);
    if (change) return change.to;
  }
  for (const later of events.slice(index + 1)) {
    const change = statusChange(later);
    if (change) return change.from ?? current;
  }
  return current;
}

const cents = (value: string): number => Math.round(Number(value) * 100);

function lineOf(charge: ChargeRow | undefined): CorrectionLine | undefined {
  if (!charge) return undefined;
  if (charge.kind === "DAILY") {
    const group: CorrectionGroup = charge.settled ? "created_paid" : charge.net_cents > 0 ? "created_open" : "created_undone";
    return { chargeId: charge.id, group, refDate: charge.ref_date, amountCents: group === "created_undone" ? 0 : cents(charge.total) };
  }
  if (charge.kind === "ADJUSTMENT" && charge.description === ENTRY_CORRECTION_DAILY_REVERSAL_TEXT) {
    return {
      chargeId: charge.id, group: charge.target_paid_before ? "reversed_paid" : "reversed_open",
      refDate: charge.target_ref_date, amountCents: Math.abs(cents(charge.total)),
    };
  }
  return undefined;
}

export async function listEntryCorrectionsAfterExit(tenantId: string): Promise<readonly CorrectionAfterExit[]> {
  if (!tenantId) throw new Error("informe a organização");
  const { prisma } = await import("../src/database/prisma.js");
  return withTenantRls(prisma, tenantId, async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const corrected = Prisma.sql`SELECT process_id FROM custody_events
      WHERE tenant_id = ${tenantId}::uuid AND type = 'ADJUSTMENT' AND payload->>'reason' = 'entry_date_corrected'`;
    const processes = await tx.$queryRaw<ProcessRow[]>`
      SELECT ip.id, ip.vehicle_plate AS plate, ip.status, max(s.created_at) AS last_settlement_at
      FROM impound_processes ip
      LEFT JOIN settlements s ON s.tenant_id = ip.tenant_id AND s.process_id = ip.id
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id IN (${corrected})
      GROUP BY ip.id, ip.vehicle_plate, ip.status, ip.created_at ORDER BY ip.created_at, ip.id`;
    const events = await tx.$queryRaw<EventRow[]>`
      SELECT process_id, seq, type, occurred_at, actor_id, payload->>'to' AS to_status, payload->>'from' AS from_status,
             payload->>'outcome' AS outcome, payload->>'reason' AS reason, payload->>'chargingEffect' AS charging_effect,
             COALESCE(payload->'fields' @> '["enteredAt"]'::jsonb, false) AS changes_entry, payload->>'chargeId' AS charge_id
      FROM custody_events
      WHERE tenant_id = ${tenantId}::uuid AND process_id IN (${corrected}) ORDER BY process_id, seq`;
    const charges = await tx.$queryRaw<ChargeRow[]>`
      SELECT pc.id, pc.kind, pc.description, pc.ref_date::text AS ref_date, pc.total_amount::text AS total,
             pc.settled_at IS NOT NULL AS settled, target.ref_date::text AS target_ref_date,
             COALESCE(target.settled_at < pc.created_at, false) AS target_paid_before,
             (round((pc.total_amount + COALESCE((SELECT sum(adj.total_amount) FROM process_charges adj
                WHERE adj.tenant_id = pc.tenant_id AND adj.adjustment_of_charge_id = pc.id), 0)) * 100))::int AS net_cents
      FROM process_charges pc
      LEFT JOIN process_charges target ON target.tenant_id = pc.tenant_id AND target.id = pc.adjustment_of_charge_id
      WHERE pc.tenant_id = ${tenantId}::uuid AND pc.process_id IN (${corrected})`;

    const chargeById = new Map(charges.map((charge) => [charge.id, charge]));
    const found: CorrectionAfterExit[] = [];
    for (const process of processes) {
      const chain = events.filter((event) => event.process_id === process.id);
      const current = asStatus(process.status) ?? "IN_REMOVAL";
      for (const [index, event] of chain.entries()) {
        if (event.reason !== "entry_date_corrected" || !event.changes_entry || event.charging_effect === "none") continue;
        const row = { statusAtCorrection: statusAt(chain, index, current) };
        if (!isClosedAtCorrection(row)) continue; // LIST_ONLY_AFTER_EXIT
        // Os lançamentos da correção nascem na mesma transação, em sequência contínua. Passagem que nunca teve diária (a
        // importada sem data de entrada) só ganhou diárias por causa da correção, mesmo as que a varredura lançou depois.
        const firstDailies = !chain.slice(0, index).some((before) => before.charge_id && chargeById.get(before.charge_id)?.kind === "DAILY");
        const lines: CorrectionLine[] = [];
        for (const next of chain.slice(index + 1)) {
          if (next.reason === "entry_date_corrected" && next.changes_entry) break;
          const line = next.charge_id ? lineOf(chargeById.get(next.charge_id)) : undefined;
          if (line) lines.push(line);
          else if (!firstDailies) break;
        }
        if (lines.length === 0) continue;
        found.push({
          processId: process.id, plate: process.plate, statusAtCorrection: row.statusAtCorrection,
          correctedAt: event.occurred_at, correctedBy: event.actor_id,
          auctionSettledAfter: process.last_settlement_at !== null && process.last_settlement_at > event.occurred_at,
          lines,
        });
      }
    }
    return found;
  });
}

export function groupTotals(found: readonly CorrectionAfterExit[]): Record<CorrectionGroup, { count: number; cents: number }> {
  const lines = found.flatMap((item) => item.lines);
  return Object.fromEntries((Object.keys(CORRECTION_GROUPS) as CorrectionGroup[]).map((group) => {
    const own = lines.filter((line) => line.group === group);
    return [group, { count: own.length, cents: own.reduce((sum, line) => sum + line.amountCents, 0) }];
  })) as Record<CorrectionGroup, { count: number; cents: number }>;
}

const money = (value: number): string => (value / 100).toFixed(2);

async function main(): Promise<number> {
  const index = process.argv.indexOf("--organizacao");
  const tenantId = index < 0 ? undefined : process.argv[index + 1];
  if (process.env.CORE_SAAS_PERSISTENCE !== "prisma" || !tenantId) {
    console.error("uso: CORE_SAAS_PERSISTENCE=prisma npx tsx scripts/patio-listar-correcoes-depois-da-saida.ts --organizacao <id>");
    return 2;
  }
  const found = await listEntryCorrectionsAfterExit(tenantId);
  console.log(`organização: ${tenantId}`);
  for (const item of found) {
    console.log(`- processo ${item.processId} placa ${item.plate ?? "sem placa"} situação na época ${item.statusAtCorrection}`
      + ` corrigido em ${item.correctedAt.toISOString()} por ${item.correctedBy ?? "sistema"}`
      + ` liquidação do leilão depois: ${item.auctionSettledAfter ? "sim" : "não"}`);
    for (const line of item.lines) console.log(`    ${line.refDate ?? "sem dia"} ${money(line.amountCents)} ${CORRECTION_GROUPS[line.group]}`);
  }
  for (const [group, total] of Object.entries(groupTotals(found))) {
    console.log(`total ${CORRECTION_GROUPS[group as CorrectionGroup]}: ${total.count} (${money(total.cents)})`);
  }
  console.log(`correções encontradas: ${found.length}. Nada foi gravado.`);
  return 0;
}

// O teste importa as funções: só roda quando chamado direto.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => { console.error(error); process.exitCode = 1; });
}
