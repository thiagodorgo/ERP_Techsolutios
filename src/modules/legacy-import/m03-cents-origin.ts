import { Prisma } from "@prisma/client";

import { LEGACY_HISTORICAL_RECORD_TARGET_MODEL } from "./legacy-import.types.js";

/** Tabelas do acervo com dinheiro da carga M03 que outra tela relê, e a coluna que é a chave da linha de origem. */
const SOURCE_KEYS = { veiculos_itens: "vei_id", conta_corrente: "cc_id" } as const;

/**
 * A carga M03 guarda dinheiro em CENTAVOS inteiros (CENT_FIELDS em importers/m03.ts); o acervo direto guarda a escrita
 * em reais. A unidade sai da prova da carga (de-para 1:1 num lote M03), nunca da aparência do número: "1000" existe nas
 * duas. Mesma regra de `m03_item` em monthly-authority.projection.ts. `alias` é o de historical_records na consulta.
 */
export function m03AmountInCentsSql(alias: "i" | "item" | "core", table: keyof typeof SOURCE_KEYS): Prisma.Sql {
  const hr = Prisma.raw(`"${alias}"`);
  return Prisma.sql`EXISTS (
        SELECT 1
        FROM legacy_record_maps origin_map
        JOIN legacy_import_batches origin_batch
          ON origin_batch.tenant_id = origin_map.tenant_id AND origin_batch.id = origin_map.import_batch_id
        WHERE origin_map.tenant_id = ${hr}.tenant_id AND origin_map.source_system = ${hr}.source_system
          AND ${hr}.source_table = ${table} AND origin_map.source_table = ${table}
          AND origin_map.source_key = ${hr}.payload->>${SOURCE_KEYS[table]}::text
          AND origin_map.target_model = ${LEGACY_HISTORICAL_RECORD_TARGET_MODEL}
          AND origin_map.target_id = ${hr}.id AND origin_map.relation_type = '1:1'
          AND jsonb_typeof(origin_batch.checkpoint #> ARRAY['m03', 'byTable', ${table}::text]) = 'object'
          AND NULLIF(origin_batch.checkpoint #>> '{m03,identity}', '') IS NOT NULL
      )`;
}
