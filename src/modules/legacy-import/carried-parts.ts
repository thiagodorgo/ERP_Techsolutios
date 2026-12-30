import { createHash } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { GEOGRAPHIC_SOURCE_TABLES } from "./importers/geographic.js";
import { LEGACY_M10_MONEY_COLUMNS } from "./importers/m10.import.js";
import { legacyReconciliationIntegrity } from "./reconciliation.engine.js";
import type { LegacyCarriedParts, LegacyReconciliationSnapshot } from "./reconciliation.types.js";

type Scope = { readonly tenantId: string; readonly importBatchId: string };
type CarriedPart = keyof LegacyCarriedParts;

const PAGE = 5000;
async function readPages<T extends { readonly id: string }>(page: (after: { id?: { gt: string } }) => Promise<readonly T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let after: { id?: { gt: string } } = {}; ;) {
    const next = await page(after);
    rows.push(...next);
    if (next.length < PAGE) return rows;
    after = { id: { gt: next.at(-1)!.id } };
  }
}

/** Resumo que não depende da ordem em que o banco devolve as linhas. */
function digest(rows: readonly unknown[]): string {
  const hash = createHash("sha256");
  for (const row of rows.map((value) => legacyReconciliationIntegrity(value)).sort()) hash.update(row, "utf8");
  return hash.digest("hex");
}

/**
 * Peças de mídia do lote: identidade de cada uma e, das que foram levadas, o hash e o tamanho gravados. Nenhum arquivo
 * é baixado. Peça criada ou recebida a partir da abertura é operação: conta como era na abertura.
 */
async function readMedia(tx: Prisma.TransactionClient, scope: Scope, opening?: Date) {
  const rows = await readPages((after) => tx.historicalAttachment.findMany({
    where: {
      tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, ...(opening ? { created_at: { lt: opening } } : {}), ...after,
    },
    select: {
      id: true, source_system: true, source_table: true, source_key: true, source_column: true, piece_role: true, variant: true,
      status: true, checksum_sha256: true, size_bytes: true, integrity_verified_at: true,
    },
    orderBy: { id: "asc" }, take: PAGE,
  }));
  let objects = 0;
  const pieces = rows.map((row) => {
    const carried = row.status === "stored" && !(opening && row.integrity_verified_at && row.integrity_verified_at >= opening);
    if (carried) objects++;
    return [
      row.source_system, row.source_table, row.source_key, row.source_column, row.piece_role, row.variant,
      carried ? [row.checksum_sha256, row.size_bytes?.toString() ?? null] : null,
    ];
  });
  return { references: rows.length, objects, sha256: digest(pieces) };
}

/**
 * Endereços do lote: linhas antigas guardadas, ligação de cada uma com o código do ERP e pendências abertas pela carga.
 * Nome, UF e atendimento do código da própria organização são editáveis no cadastro e não entram.
 */
async function readGeography(tx: Prisma.TransactionClient, { tenantId, importBatchId }: Scope) {
  const tables = Object.keys(GEOGRAPHIC_SOURCE_TABLES);
  const batch = { tenant_id: tenantId, import_batch_id: importBatchId };
  const records = await readPages((after) => tx.historicalRecord.findMany({
    where: { ...batch, source_table: { in: tables }, ...after },
    select: { id: true, source_table: true, source_key: true, payload: true }, orderBy: { id: "asc" }, take: PAGE,
  }));
  const maps = await readPages((after) => tx.legacyRecordMap.findMany({
    where: { ...batch, target_model: "GeographicCode", ...after },
    select: { id: true, source_table: true, source_key: true, target_id: true }, orderBy: { id: "asc" }, take: PAGE,
  }));
  const targets = [...new Set(maps.map(({ target_id }) => target_id))];
  const codes = new Map<string, unknown>();
  for (let start = 0; start < targets.length; start += PAGE) {
    // O catálogo nacional não tem organização; o código atendido é da própria. De outra organização, nunca.
    const rows = await tx.geographicCode.findMany({
      where: { id: { in: targets.slice(start, start + PAGE) }, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
      select: { id: true, tenant_id: true, kind: true, code: true, version: true, name: true, uf: true },
    });
    for (const { id, tenant_id, kind, code, version, name, uf } of rows) {
      codes.set(id, tenant_id === null ? [kind, code, version, name, uf] : [kind, code, version]);
    }
  }
  const issues = await tx.legacyImportIssue.findMany({
    where: { ...batch, source_table: { in: tables } },
    select: { source_table: true, source_key_ref: true, issue_code: true, severity: true, reason: true },
  });
  return {
    records: records.length, maps: maps.length, issues: issues.length,
    sha256: digest([
      ...records.map(({ source_table, source_key, payload }) => ["registro", source_table, source_key, payload]),
      ...maps.map(({ source_table, source_key, target_id }) => ["ligacao", source_table, source_key, codes.get(target_id) ?? null]),
      ...issues.map((row) => ["pendencia", row.source_table, row.source_key_ref, row.issue_code, row.severity, row.reason]),
    ]),
  };
}

/** Linhas de dinheiro marcadas como teste: ficam no arquivo, visíveis e fora dos totais. */
async function readTestRows(tx: Prisma.TransactionClient, { tenantId, importBatchId }: Scope) {
  const rows = await readPages((after) => tx.historicalRecord.findMany({
    where: {
      tenant_id: tenantId, import_batch_id: importBatchId, record_class: "test", source_table: { in: Object.keys(LEGACY_M10_MONEY_COLUMNS) }, ...after,
    },
    select: { id: true, source_table: true, source_key: true, payload: true }, orderBy: { id: "asc" }, take: PAGE,
  }));
  return { count: rows.length, sha256: digest(rows.map(({ source_table, source_key, payload }) => [source_table, source_key, payload])) };
}

/** As partes do retrato que só o banco sabe resumir. */
export function carriedPartsOf(snapshot: Pick<LegacyReconciliationSnapshot, "media" | "geography" | "money">): readonly CarriedPart[] {
  return [
    ...(snapshot.media.length ? ["media" as const] : []),
    ...(snapshot.geography !== undefined ? ["geography" as const] : []),
    ...(snapshot.money.some(({ recordClass }) => recordClass === "test") ? ["testRows" as const] : []),
  ];
}

/** Resumo do que a carga levou, lido do banco. A carga o grava no relatório; a volta o lê de novo pela mesma conta. */
export async function readCarriedParts(
  tx: Prisma.TransactionClient, scope: Scope, parts: readonly CarriedPart[], opening?: Date,
): Promise<LegacyCarriedParts> {
  return {
    ...(parts.includes("media") ? { media: await readMedia(tx, scope, opening) } : {}),
    ...(parts.includes("geography") ? { geography: await readGeography(tx, scope) } : {}),
    ...(parts.includes("testRows") ? { testRows: await readTestRows(tx, scope) } : {}),
  };
}
