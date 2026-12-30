import type { Prisma } from "@prisma/client";

import type { M03MirrorRow, M03MoneyRow } from "./importers/m03.reconciliation.js";
import { LEGACY_M10_MONEY_COLUMNS } from "./importers/m10.import.js";

/** O que o retrato usa de cada linha guardada. O resto do conteúdo, com dado de pessoa, não sai desta leitura. */
const MONEY_COLUMNS = {
  m10_pagamentos: ["pag_id", "pag_processo", "pag_conta", "pag_mes", "pag_beneficiario", ...LEGACY_M10_MONEY_COLUMNS.m10_pagamentos!],
  m10_estornos: ["est_id", "est_processo", "est_conta", "est_mes", "est_beneficiario", ...LEGACY_M10_MONEY_COLUMNS.m10_estornos!],
} as const satisfies Record<M03MoneyRow["table"], readonly string[]>;
const MIRROR_VALUE = { conta_corrente: "cc_valor", contas: "ct_valor" } as const satisfies Record<M03MirrorRow["table"], string>;
const PAGE = 5000;

export type M03Archive = { readonly money: readonly M03MoneyRow[]; readonly mirrors: readonly Omit<M03MirrorRow, "settles">[] };

/** As linhas de dinheiro do M03 como o lote as guardou. Só leitura: organização, lote e tabela em toda consulta. */
export async function readM03Archive(
  tx: Prisma.TransactionClient, { tenantId, batchId }: { readonly tenantId: string; readonly batchId: string },
): Promise<M03Archive> {
  const read = async <T>(sourceTable: string, pick: (key: string, payload: Record<string, unknown>) => T) => {
    const rows: T[] = [];
    for (let after: string | undefined; ;) {
      const page = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId, source_table: sourceTable, ...(after ? { id: { gt: after } } : {}) },
        select: { id: true, source_key: true, payload: true }, orderBy: { id: "asc" }, take: PAGE,
      });
      for (const { source_key, payload } of page) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("legacy_archived_payload_invalid");
        rows.push(pick(source_key, payload));
      }
      if (page.length < PAGE) return rows;
      after = page.at(-1)!.id;
    }
  };
  const money: M03MoneyRow[] = [];
  for (const table of ["m10_pagamentos", "m10_estornos"] as const) {
    money.push(...await read(table, (key, payload) => {
      if (String(payload[MONEY_COLUMNS[table][0]!] ?? "").trim() !== key) throw new Error("legacy_archived_payload_invalid");
      return { table, payload: Object.fromEntries(MONEY_COLUMNS[table].filter((column) => column in payload).map((column) => [column, payload[column]])) };
    }));
  }
  const mirrors: Omit<M03MirrorRow, "settles">[] = [];
  for (const table of ["conta_corrente", "contas"] as const) {
    // Valor ausente segue vazio: a conferência o recusa, nunca o lê como zero.
    mirrors.push(...await read(table, (key, payload) => ({ table, key, value: String(payload[MIRROR_VALUE[table]] ?? "") })));
  }
  return { money, mirrors };
}
