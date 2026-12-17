// B-LEG-M02-15b-fix (PR-1, R6/E1) — T-R6-U1: a chave de identidade da peça. Sem banco.
// Vetores fixos, ordem estável, tenant primeiro (cabe no CHECK historical_attachments_storage_key_tenant_chk),
// nenhum dado legado em claro, bytes e lote fora da chave.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  isLegacyAttachmentObjectKey,
  isLegacyMediaVariant,
  LEGACY_MEDIA_VARIANTS,
  legacyAttachmentObjectKey,
  legacyAttachmentObjectKeyTenant,
  serializeLegacyAttachmentOrigin,
  type LegacyAttachmentObjectOrigin,
} from "../src/modules/legacy-import/media/legacy-media-object-key.js";

const TENANT = "11111111-2222-4333-8444-555555555555";
const ORIGIN: LegacyAttachmentObjectOrigin = {
  tenantId: TENANT,
  sourceSystem: "legacy-synthetic",
  sourceTable: "vistoriacarro",
  sourceKey: "veiculo-0001",
  sourceColumn: "vi_foto1",
  pieceRole: "photo",
};

test("T-R6-U1: key is <tenant>/legacy-m02/v1/<sha256 of the canonical 6-field serialization>", () => {
  const serialized = "v1\n36:" + TENANT + "\n16:legacy-synthetic\n13:vistoriacarro\n12:veiculo-0001\n8:vi_foto1\n5:photo";
  assert.equal(serializeLegacyAttachmentOrigin(ORIGIN), serialized);
  const digest = createHash("sha256").update(serialized, "utf8").digest("hex");
  assert.equal(legacyAttachmentObjectKey(ORIGIN), `${TENANT}/legacy-m02/v1/${digest}`);
  assert.equal(isLegacyAttachmentObjectKey(legacyAttachmentObjectKey(ORIGIN)), true);
  assert.equal(legacyAttachmentObjectKeyTenant(legacyAttachmentObjectKey(ORIGIN)), TENANT);
});

test("T-R6-U1: key is stable for the same origin and distinct when any one of the six fields changes", () => {
  const base = legacyAttachmentObjectKey(ORIGIN);
  assert.equal(legacyAttachmentObjectKey({ ...ORIGIN }), base, "mesma origem, mesma chave");
  const variants: Array<Partial<LegacyAttachmentObjectOrigin>> = [
    { tenantId: "11111111-2222-4333-8444-555555555556" },
    { sourceSystem: "legacy-synthetic-2" },
    { sourceTable: "vistoriamoto" },
    { sourceKey: "veiculo-0002" },
    { sourceColumn: "vi_foto2" },
    { pieceRole: "signature" },
  ];
  const keys = new Set([base]);
  for (const variant of variants) keys.add(legacyAttachmentObjectKey({ ...ORIGIN, ...variant }));
  assert.equal(keys.size, 1 + variants.length, "cada campo muda a chave");
});

test("T-R6-U1: length-prefixed serialization rules out field-boundary collisions", () => {
  const a = legacyAttachmentObjectKey({ ...ORIGIN, sourceTable: "ab", sourceKey: "c" });
  const b = legacyAttachmentObjectKey({ ...ORIGIN, sourceTable: "a", sourceKey: "bc" });
  assert.notEqual(a, b);
  const sep = legacyAttachmentObjectKey({ ...ORIGIN, sourceKey: "x\n8:vi_foto1" });
  assert.notEqual(sep, legacyAttachmentObjectKey({ ...ORIGIN, sourceKey: "x" }));
});

test("T-R6-U1: no legacy data appears in the key; tenant comes first (storage_key tenant CHECK shape)", () => {
  const key = legacyAttachmentObjectKey(ORIGIN);
  for (const secret of ["veiculo-0001", "vi_foto1", "vistoriacarro", "legacy-synthetic", "photo"]) {
    assert.equal(key.includes(secret), false, `a chave não carrega ${secret}`);
  }
  assert.ok(key.startsWith(`${TENANT}/`), "tenant é o primeiro segmento");
  // Forma que satisfaz `(^|/)<tenant>/` do CHECK da tabela.
  assert.match(key, new RegExp(`(^|/)${TENANT}/`));
  assert.equal(key.split("/").length, 4, "tenant/legacy-m02/v1/<hex> = 4 segmentos");
});

test("T-R6-U1: bytes, batch and manifest do not take part in the identity; invalid input fails closed", () => {
  assert.equal(legacyAttachmentObjectKey(ORIGIN), legacyAttachmentObjectKey({ ...ORIGIN, ...({ importBatchId: "outro", checksum: "x" } as object) }));
  assert.throws(() => legacyAttachmentObjectKey({ ...ORIGIN, tenantId: "nao-e-uuid" }), /tenant_id_invalid/);
  for (const field of ["sourceSystem", "sourceTable", "sourceKey", "sourceColumn", "pieceRole"] as const) {
    assert.throws(() => legacyAttachmentObjectKey({ ...ORIGIN, [field]: "  " }), /_required/, `${field} vazio recusa`);
  }
  assert.equal(isLegacyAttachmentObjectKey("abc"), false);
  assert.equal(isLegacyAttachmentObjectKey(`${TENANT}/legacy-m02/v1/${"g".repeat(64)}`), false);
  assert.throws(() => legacyAttachmentObjectKeyTenant("abc"), /key_shape_invalid/);
});

// B-LEG-M14-01C F3 (Emenda B) — T-20 · CA-20: `variant` qualifica a chave; ausente/NULL permanecem byte-idênticos à
// chave legada de 6 campos (a foto legada não troca de chave; só original × derivada da MESMA origem diferem).
test("T-20 · CA-20: variant qualifies the key; NULL/absent stay byte-identical to the legacy 6-field key", () => {
  const base = legacyAttachmentObjectKey(ORIGIN);
  const serializedBase = serializeLegacyAttachmentOrigin(ORIGIN);
  assert.equal(legacyAttachmentObjectKey({ ...ORIGIN, variant: null }), base, "variant NULL gera a MESMA chave legada");
  assert.equal(serializeLegacyAttachmentOrigin({ ...ORIGIN, variant: null }), serializedBase, "serialização idêntica com variant NULL");
  assert.deepEqual(LEGACY_MEDIA_VARIANTS, ["original", "derivative"], "o domínio de variante é fechado em código");
  const original = legacyAttachmentObjectKey({ ...ORIGIN, variant: "original" });
  const derivative = legacyAttachmentObjectKey({ ...ORIGIN, variant: "derivative" });
  assert.notEqual(original, base, "variante original ≠ chave legada");
  assert.notEqual(derivative, base, "variante derivative ≠ chave legada");
  assert.notEqual(original, derivative, "original ≠ derivative");
  assert.equal(
    serializeLegacyAttachmentOrigin({ ...ORIGIN, variant: "derivative" }),
    serializedBase + "\n10:derivative",
    "variante é anexada como último campo com prefixo de comprimento",
  );
});

test("T-20 · CA-20: closed-domain validator rejects anything else; invalid variant fails closed under the key", () => {
  assert.equal(isLegacyMediaVariant("original"), true);
  assert.equal(isLegacyMediaVariant("derivative"), true);
  assert.equal(isLegacyMediaVariant("other"), false);
  assert.equal(isLegacyMediaVariant(""), false);
  assert.equal(isLegacyMediaVariant(123), false);
  assert.equal(isLegacyMediaVariant(null), false);
  assert.equal(isLegacyMediaVariant(undefined), false);
  assert.throws(() => legacyAttachmentObjectKey({ ...ORIGIN, variant: "other" as never }), /variant_invalid/);
  assert.throws(() => serializeLegacyAttachmentOrigin({ ...ORIGIN, variant: "other" as never }), /variant_invalid/);
});
