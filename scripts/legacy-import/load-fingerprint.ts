import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";

import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { readLocalDatabase, readOnlyTenant, readPrivateJson, resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

/** O que uma carga repetida não pode mudar, com a conta em centavos de cada tabela de dinheiro. */
export const FINGERPRINT_TABLES = {
  financial_titles: "round((amount + paid_amount + abatement_amount) * 100)",
  financial_entries: "round(amount * 100)",
  process_charges: "round(total_amount * 100)",
  impound_manual_settlements: "round(amount * 100)",
  impound_payment_receipts: "gross_cents",
  impound_payment_money_events: "gross_cents",
  impound_payment_ledgers: "amount_cents",
  payout_charges: "round(gross_amount * 100)",
  payout_allocations: "round(amount * 100)",
  payout_settlements: "round(credited_amount * 100)",
  payout_holds: "round(amount * 100)",
  payout_refunds: "round(amount * 100)",
  payout_obligation_receipts: "expected_cents",
  settlements: "round(hammer_amount * 100)",
  settlement_allocations: "round(amount * 100)",
  fiscal_documents: "round(total_amount * 100)",
  fiscal_cte_documents: "round(total_amount * 100)",
  tariffs: "round(unit_price * 100)",
  legacy_record_maps: null,
  historical_records: null,
  historical_attachments: null,
} as const;
export type FingerprintTable = keyof typeof FINGERPRINT_TABLES;

export type TableFingerprint = { readonly rows: string; readonly cents: string; readonly sha256: string };
export type LoadFingerprint = Readonly<Record<FingerprintTable, TableFingerprint>>;
const tables = Object.keys(FINGERPRINT_TABLES) as FingerprintTable[];

/** Lê uma tabela por vez, sempre da organização pedida. Só a marca de última alteração fica fora do hash. */
export async function readLoadFingerprint(tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string): Promise<LoadFingerprint> {
  const result: Partial<Record<FingerprintTable, TableFingerprint>> = {};
  for (const table of tables) {
    const [row] = await tx.$queryRaw<{ rows: string; cents: string; content: string }[]>(Prisma.sql`
      SELECT count(*)::text AS rows,
             coalesce(sum(${Prisma.raw(FINGERPRINT_TABLES[table] ?? "0")}), 0)::bigint::text AS cents,
             coalesce(string_agg(md5((to_jsonb(item) - 'updated_at' - 'updated_by')::text), '' ORDER BY item.id), '') AS content
      FROM ${Prisma.raw(`public.${table}`)} AS item
      WHERE item.tenant_id = ${tenantId}::uuid`);
    result[table] = { rows: row!.rows, cents: row!.cents, sha256: createHash("sha256").update(row!.content).digest("hex") };
  }
  return result as LoadFingerprint;
}

export type LoadDifference = {
  readonly table: FingerprintTable; readonly field: "rows" | "cents" | "content";
  readonly before: string; readonly after: string; readonly reason: string;
};

function isFingerprint(value: unknown): value is LoadFingerprint {
  if (value === null || typeof value !== "object" || Object.keys(value).length !== tables.length) return false;
  return tables.every((table) => {
    const item = (value as Record<string, Partial<TableFingerprint> | undefined>)[table];
    return typeof item === "object" && item !== null && /^\d+$/.test(item.rows ?? "") && /^-?\d+$/.test(item.cents ?? "") &&
      /^[a-f0-9]{64}$/.test(item.sha256 ?? "");
  });
}

/** Lista vazia prova que a segunda carga não criou, não apagou e não alterou nada. */
export function compareLoadFingerprints(before: unknown, after: unknown): readonly LoadDifference[] {
  if (!isFingerprint(before) || !isFingerprint(after)) throw new OperationalEvidenceError("fingerprint_invalid");
  return tables.flatMap((table): LoadDifference[] => {
    const [a, b] = [before[table], after[table]];
    const added = BigInt(b.rows) - BigInt(a.rows);
    const lines: LoadDifference[] = [];
    if (added !== 0n) {
      lines.push({
        table, field: "rows", before: a.rows, after: b.rows,
        reason: added > 0n ? "A segunda carga criou registros: duplicação." : "A segunda carga apagou registros.",
      });
    }
    if (a.cents !== b.cents) lines.push({ table, field: "cents", before: a.cents, after: b.cents, reason: "A segunda carga alterou dinheiro." });
    if (lines.length === 0 && a.sha256 !== b.sha256) {
      lines.push({ table, field: "content", before: a.sha256, after: b.sha256, reason: "Mesma quantidade e mesma soma, com conteúdo alterado." });
    }
    return lines;
  });
}

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const isTenantId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** `--measure` grava o retrato; `--compare` confronta dois retratos. Só lê, e só banco desta máquina. */
export async function runLoadFingerprint(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const [mode, first, second] = args;
  if (args.length !== 3 || (mode !== "--measure" && mode !== "--compare") || first!.startsWith("-") || second!.startsWith("-")) {
    throw new OperationalEvidenceError("fingerprint_usage");
  }
  if (mode === "--compare") {
    const differences = compareLoadFingerprints(await readPrivateJson(first!), await readPrivateJson(second!));
    return { status: differences.length ? "different" : "equal", differences } as const;
  }
  if (env.NODE_ENV === "production") throw new OperationalEvidenceError("evidence_production_forbidden");
  const url = readLocalDatabase(env.DATABASE_URL, "source");
  const request = await readPrivateJson(first!) as { tenantId?: unknown } | null;
  const tenantId = request?.tenantId;
  if (!isTenantId(tenantId)) throw new OperationalEvidenceError("evidence_request_invalid");
  const destination = await resolveReceiptDestination(second!);
  await writeReceipt(destination, await readOnlyTenant(url, tenantId, (tx) => readLoadFingerprint(tx, tenantId)));
  return { status: "measured" } as const;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runLoadFingerprint(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "different" ? 1 : 0;
  } catch (error) {
    const reason = error instanceof OperationalEvidenceError ? error.reason : "fingerprint_failed";
    console.error(reason === "fingerprint_usage"
      ? "Uso: load-fingerprint.ts --measure <pedido.json> <retrato-novo.json> ou --compare <antes.json> <depois.json>" : reason);
    process.exitCode = 2;
  }
}
