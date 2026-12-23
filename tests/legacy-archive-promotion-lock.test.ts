import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("B-LEG-M14-03P P17: a exclusão serializa por organização e registro, não por aprovação", async () => {
  process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:65432/erp_test?schema=public";
  const { legacyArchivePromotionLockKey } = await import(
    "../src/modules/legacy-archive/legacy-archive-promotion.repository.js"
  );
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const recordA = randomUUID();
  const recordB = randomUUID();

  assert.equal(
    legacyArchivePromotionLockKey(tenantA, recordA),
    legacyArchivePromotionLockKey(tenantA, recordA),
    "aprovações distintas do mesmo registro disputam a mesma chave",
  );
  assert.notEqual(
    legacyArchivePromotionLockKey(tenantA, recordA),
    legacyArchivePromotionLockKey(tenantA, recordB),
    "registros distintos continuam independentes",
  );
  assert.notEqual(
    legacyArchivePromotionLockKey(tenantA, recordA),
    legacyArchivePromotionLockKey(tenantB, recordA),
    "organizações distintas não compartilham a trava",
  );
  const repositorySource = await readFile(
    new URL("../src/modules/legacy-archive/legacy-archive-promotion.repository.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    repositorySource,
    /acquireNamedLockExclusive\([\s\S]*legacyArchivePromotionLockKey\(tenantId, input\.historicalRecordId\)/,
    "executePromotion usa a chave do recurso antes da leitura",
  );
});
