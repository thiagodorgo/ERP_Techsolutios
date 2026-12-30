import type { Prisma } from "@prisma/client";

import { m04PrivateSourceTable } from "./importers/m04.import.js";
import { M03_BILL_COLUMNS, type M03BillsInput, type M03MoneyRow } from "./importers/m03.reconciliation.js";
import { LEGACY_M10_MONEY_COLUMNS } from "./importers/m10.import.js";

/** O que o retrato usa de cada linha guardada. O banco devolve só estas colunas: o dado de pessoa não sai dele. */
const MONEY_COLUMNS = {
  m10_pagamentos: ["pag_id", "pag_processo", "pag_conta", "pag_mes", "pag_beneficiario", ...LEGACY_M10_MONEY_COLUMNS.m10_pagamentos!],
  m10_estornos: ["est_id", "est_processo", "est_conta", "est_mes", "est_beneficiario", ...LEGACY_M10_MONEY_COLUMNS.m10_estornos!],
} as const satisfies Record<M03MoneyRow["table"], readonly string[]>;
const PAGE = 5000;
const FIRST = "00000000-0000-0000-0000-000000000000";

type Stored = { readonly id: string; readonly source_key: string; readonly payload: Readonly<Record<string, unknown>> | null };
export type M03Archive = { readonly money: readonly M03MoneyRow[]; readonly bills: M03BillsInput["target"] };

/** As linhas de dinheiro como o lote as guardou. Só leitura: organização, lote e tabela em toda consulta. */
export async function readM03Archive(
  tx: Prisma.TransactionClient, { tenantId, batchId }: { readonly tenantId: string; readonly batchId: string },
): Promise<M03Archive> {
  const read = async (sourceTable: string, columns: readonly string[]) => {
    const rows: { key: string; payload: Readonly<Record<string, unknown>> }[] = [];
    for (let after = FIRST; ;) {
      const page = await tx.$queryRaw<Stored[]>`
        SELECT "id"::text AS "id", "source_key",
          (SELECT jsonb_object_agg(name, "payload" -> name) FROM unnest(${[...columns]}::text[]) AS name) AS "payload"
        FROM "historical_records"
        WHERE "tenant_id" = ${tenantId}::uuid AND "import_batch_id" = ${batchId}::uuid AND "source_table" = ${sourceTable}
          AND "id" > ${after}::uuid
        ORDER BY "historical_records"."id" LIMIT ${PAGE}`;
      for (const { source_key: key, payload } of page) {
        // A primeira coluna é a chave da linha: sem ela, o conteúdo guardado não é o que a carga gravou.
        if (typeof payload?.[columns[0]!] !== "string" || !String(payload[columns[0]!]).trim()) throw new Error("legacy_archived_payload_invalid");
        rows.push({ key, payload });
      }
      if (page.length < PAGE) return rows;
      after = page.at(-1)!.id;
    }
  };
  const money: M03MoneyRow[] = [];
  for (const table of ["m10_pagamentos", "m10_estornos"] as const) {
    for (const { key, payload } of await read(table, MONEY_COLUMNS[table])) {
      if (String(payload[MONEY_COLUMNS[table][0]!]).trim() !== key) throw new Error("legacy_archived_payload_invalid");
      money.push({ table, payload });
    }
  }
  const bills = await read(m04PrivateSourceTable("contas"), M03_BILL_COLUMNS);
  return { money, bills: bills.map(({ key, payload }) => ({ archiveKey: key, row: payload })) };
}
