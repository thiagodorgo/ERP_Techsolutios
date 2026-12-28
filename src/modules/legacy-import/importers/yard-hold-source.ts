import type { Prisma } from "@prisma/client";

import { normalizeLegacySourceKey } from "../dictionaries/dictionary.js";
import type { LegacySourceRow } from "../legacy-row.transformer.js";

const yardCreationColumns = [
  "pa_id", "pa_empresa", "pa_descricao", "pa_endereco", "pa_end_num",
  "pa_end_comp", "pa_bairro", "pa_cidade", "pa_uf", "pa_apagado",
] as const;

export type YardHoldArchiveSource = {
  readonly source_system: string;
  readonly source_key: string;
  readonly target_yard_legacy_id: string | null;
  readonly payload: Prisma.JsonValue;
};

export function projectYardHoldSource(origin: YardHoldArchiveSource): LegacySourceRow | null {
  const payload = origin.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;

  const id = payload.pa_id;
  if (typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) return null;

  const sourceKey = String(id).trim();
  if (!sourceKey || sourceKey !== origin.source_key) return null;
  if (origin.target_yard_legacy_id !== null
    && normalizeLegacySourceKey(sourceKey) !== normalizeLegacySourceKey(origin.target_yard_legacy_id)) return null;

  const row: Record<string, unknown> = {};
  for (const column of yardCreationColumns) {
    if (Object.hasOwn(payload, column)) row[column] = payload[column];
  }
  return row;
}
