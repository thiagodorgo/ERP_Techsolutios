// B-LEG-M02-15b-fix (PR-1, R6/E1) — chave de IDENTIDADE da peça no armazenamento.
// Uma peça M02 = UM objeto físico. A chave deriva só das seis colunas da identidade da linha em
// `historical_attachments` (nunca de lote, de nome de arquivo, de `manifest_ref` nem do checksum dos bytes):
// o mesmo lote repetido, ou outro lote com a mesma peça, cai na MESMA chave; duas peças diferentes com bytes
// iguais continuam duas chaves. O checksum é prova separada. Nenhum dado legado aparece literalmente na chave.

import { createHash } from "node:crypto";

// B-LEG-M14-01C (F3, Emenda B `D-DONO-1612-M14-01C-VARIANTE` opção B): valores fechados em código.
// Sem CHECK de banco para `variant` (limite da decisão); o validador abaixo + mutação literal prendem a allowlist.
export const LEGACY_MEDIA_VARIANTS = ["original", "derivative"] as const;
export type LegacyMediaVariant = (typeof LEGACY_MEDIA_VARIANTS)[number];

export function isLegacyMediaVariant(value: unknown): value is LegacyMediaVariant {
  return typeof value === "string" && (LEGACY_MEDIA_VARIANTS as readonly string[]).includes(value);
}

export type LegacyAttachmentObjectOrigin = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly sourceColumn: string;
  readonly pieceRole: string;
  readonly variant?: LegacyMediaVariant | null;
};

export const LEGACY_ATTACHMENT_OBJECT_KEY_VERSION = "v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/legacy-m02\/v1\/[0-9a-f]{64}$/i;

export class LegacyAttachmentObjectKeyError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_attachment_object_key_invalid:${reason}`);
    this.name = "LegacyAttachmentObjectKeyError";
  }
}

/** Serialização canônica: versão + (comprimento:valor) das seis colunas, nesta ordem fixa. */
export function serializeLegacyAttachmentOrigin(origin: LegacyAttachmentObjectOrigin): string {
  const fields: readonly [string, string][] = [
    ["tenant_id", origin.tenantId],
    ["source_system", origin.sourceSystem],
    ["source_table", origin.sourceTable],
    ["source_key", origin.sourceKey],
    ["source_column", origin.sourceColumn],
    ["piece_role", origin.pieceRole],
  ];
  const parts: string[] = [LEGACY_ATTACHMENT_OBJECT_KEY_VERSION];
  for (const [name, value] of fields) {
    if (typeof value !== "string" || value.trim() === "") throw new LegacyAttachmentObjectKeyError(`${name}_required`);
    parts.push(`${Buffer.byteLength(value, "utf8")}:${value}`);
  }
  if (origin.variant) {
    if (!isLegacyMediaVariant(origin.variant)) throw new LegacyAttachmentObjectKeyError("variant_invalid");
    parts.push(`${Buffer.byteLength(origin.variant, "utf8")}:${origin.variant}`);
  }
  return parts.join("\n");
}

/** `<tenant-id>/legacy-m02/v1/<sha256-hex>` — tenant primeiro (lido pelo acervo e pelo CHECK da tabela). */
export function legacyAttachmentObjectKey(origin: LegacyAttachmentObjectOrigin): string {
  if (!UUID.test(origin.tenantId)) throw new LegacyAttachmentObjectKeyError("tenant_id_invalid");
  const digest = createHash("sha256").update(serializeLegacyAttachmentOrigin(origin), "utf8").digest("hex");
  return `${origin.tenantId.toLowerCase()}/legacy-m02/${LEGACY_ATTACHMENT_OBJECT_KEY_VERSION}/${digest}`;
}

export function isLegacyAttachmentObjectKey(key: string): boolean {
  return KEY_SHAPE.test(key);
}

/** O tenant de uma chave lógica (primeiro segmento). Lança se a chave não tem a forma da identidade. */
export function legacyAttachmentObjectKeyTenant(key: string): string {
  if (!isLegacyAttachmentObjectKey(key)) throw new LegacyAttachmentObjectKeyError("key_shape_invalid");
  return key.slice(0, key.indexOf("/")).toLowerCase();
}
