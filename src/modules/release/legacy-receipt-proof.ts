import { Prisma } from "@prisma/client";

// CA-13 — a prova de pagamento do sistema antigo nunca diminui sozinha. A recarga troca o resumo vigente e guarda o
// anterior em `historical_record_versions`. Aqui se lê o conjunto: o resumo vigente e as versões que a conferência
// atual ainda não considerou. Só uma decisão nova da pessoa (`evidence_version_seen`) tira uma versão da conta.

export type LegacyReceipt = { readonly billedThrough: string; readonly settledAmount: string };

export type LegacyReceiptProof = {
  readonly current: LegacyReceipt | null;
  /** Recibos de versões anteriores ainda não consideradas por uma conferência. */
  readonly unresolved: readonly LegacyReceipt[];
  readonly lastVersion: bigint | null;
};

type LegacyReceiptProofRow = {
  readonly process_id: string;
  readonly seen: bigint | null;
  readonly seq: bigint | null; // nulo = resumo vigente
  readonly receipt: unknown;
};

/** Recibo em zero não prova pagamento. Valor positivo menor que R$ 1 prova do mesmo jeito. */
function parseLegacyReceipt(raw: unknown): LegacyReceipt | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { settledAmount, billedThrough } = raw as Record<string, unknown>;
  if (typeof settledAmount !== "string" || settledAmount === "0.00" || !/^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(settledAmount)) return null;
  if (typeof billedThrough !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(billedThrough)) return null;
  const time = Date.parse(`${billedThrough}T00:00:00.000Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== billedThrough) return null;
  return { billedThrough, settledAmount };
}

const cents = (receipt: LegacyReceipt | null): bigint => (receipt ? BigInt(receipt.settledAmount.replace(".", "")) : 0n);

function compareReceipts(left: LegacyReceipt | null, right: LegacyReceipt | null): number {
  const [a, b] = [left?.billedThrough ?? "", right?.billedThrough ?? ""];
  if (a !== b) return a > b ? 1 : -1;
  return cents(left) === cents(right) ? 0 : cents(left) > cents(right) ? 1 : -1;
}

const largest = (receipts: readonly LegacyReceipt[]): LegacyReceipt | null =>
  receipts.reduce<LegacyReceipt | null>((best, receipt) => (compareReceipts(receipt, best) > 0 ? receipt : best), null);

/** Último dia comprovadamente pago, contando o que uma recarga menor deixou de trazer. */
export function legacyReceiptFloor(proof: LegacyReceiptProof | undefined): string | null {
  if (!proof) return null;
  return largest([...(proof.current ? [proof.current] : []), ...proof.unresolved])?.billedThrough ?? null; // LEGACY_RECEIPT_FLOOR
}

/** A prova anterior que supera o resumo vigente em dias ou em valor; nula quando não há diferença a conferir. */
export function largerLegacyReceipt(proof: LegacyReceiptProof): LegacyReceipt | null {
  const through = proof.current?.billedThrough ?? "";
  return largest(proof.unresolved.filter((receipt) => receipt.billedThrough > through || cents(receipt) > cents(proof.current)));
}

/** Dia que a prova anterior garantia e que este registro deixaria de reconhecer. */
export function dropsLegacyPaidDays(proof: LegacyReceiptProof, through: string | null): boolean {
  const larger = largerLegacyReceipt(proof);
  return larger !== null && larger.billedThrough > (proof.current?.billedThrough ?? "") && larger.billedThrough > (through ?? "");
}

export function foldLegacyReceiptProofs(rows: readonly LegacyReceiptProofRow[]): ReadonlyMap<string, LegacyReceiptProof> {
  const proofs = new Map<string, LegacyReceiptProof>();
  for (const row of rows) {
    const proof = proofs.get(row.process_id) ?? { current: null, unresolved: [], lastVersion: null };
    const receipt = parseLegacyReceipt(row.receipt);
    if (row.seq === null) {
      proofs.set(row.process_id, { ...proof, current: compareReceipts(receipt, proof.current) > 0 ? receipt : proof.current });
      continue;
    }
    const pending = receipt !== null && row.seq > (row.seen ?? 0n); // LEGACY_RECEIPT_SEEN
    proofs.set(row.process_id, {
      ...proof,
      unresolved: pending ? [...proof.unresolved, receipt] : proof.unresolved,
      lastVersion: proof.lastVersion === null || row.seq > proof.lastVersion ? row.seq : proof.lastVersion,
    });
  }
  return proofs;
}

export async function readLegacyReceiptProofsTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processIds: readonly string[],
): Promise<ReadonlyMap<string, LegacyReceiptProof>> {
  if (processIds.length === 0) return new Map();
  const rows = await legacyReceiptProofRows(tenantId, processIds,
    (strings, ...values) => tx.$queryRaw<LegacyReceiptProofRow[]>(strings, ...values));
  return foldLegacyReceiptProofs(rows);
}

// Fragmento compartilhado: o estoque incorpora a mesma prova na consulta em lote.
export function legacyReceiptProofRowsSql(tenantId: string, processIds: readonly string[] | Prisma.Sql): Prisma.Sql {
  return legacyReceiptProofRows(tenantId, processIds, Prisma.sql);
}

function legacyReceiptProofRows<Result>(
  tenantId: string,
  processIds: readonly string[] | Prisma.Sql,
  query: (strings: TemplateStringsArray, ...values: unknown[]) => Result,
): Result {
  const ids = Array.isArray(processIds) ? [...processIds] : processIds;
  return query`
    WITH evidence AS (
      SELECT ip.id AS process_id, ip.tenant_id, hr.id AS record_id, hr.payload -> 'batchReceipt' AS receipt, latest.seen
      FROM impound_processes ip
      JOIN legacy_record_maps lrm ON lrm.tenant_id = ip.tenant_id AND lrm.source_system = 'patio_legacy'
        AND lrm.source_table = 'veiculos' AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = ip.id
      JOIN historical_records hr ON hr.tenant_id = ip.tenant_id AND hr.source_system = 'patio_legacy'
        AND hr.source_table = 'conferencia_evidencia' AND hr.source_key = lrm.source_key
        AND hr.payload_schema_version = 'conferencia_evidencia@1'
      LEFT JOIN LATERAL (
        SELECT lbc.evidence_version_seen AS seen FROM legacy_billed_period_checks lbc
        WHERE lbc.tenant_id = ip.tenant_id AND lbc.impound_process_id = ip.id
        ORDER BY lbc.seq DESC LIMIT 1
      ) latest ON true
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ANY(${ids}::uuid[])
    )
    SELECT process_id, seen, NULL::bigint AS seq, receipt FROM evidence
    UNION ALL
    SELECT evidence.process_id, evidence.seen, version.seq, version.payload -> 'batchReceipt'
    FROM evidence
    JOIN historical_record_versions version ON version.tenant_id = evidence.tenant_id
      AND version.historical_record_id = evidence.record_id
      AND version.payload_schema_version = 'conferencia_evidencia@1'
  `;
}

const NO_PROOF: LegacyReceiptProof = { current: null, unresolved: [], lastVersion: null };

export async function readLegacyReceiptProofTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<LegacyReceiptProof> {
  return (await readLegacyReceiptProofsTx(tx, tenantId, [processId])).get(processId) ?? NO_PROOF;
}
