import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { acquireScopedTransactionLock } from "../src/database/financial-period-lock.js";
import { cutoverLockKey } from "../src/modules/legacy-import/cutover-write-gate.js";
import { createPrismaCutoverNoticeMailbox } from "../src/modules/legacy-import/cutover-notice-mailbox.prisma.js";

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const t0 = "2027-01-01T03:42:15.271Z";

test("T-caixa-db: recepção durável, sem consumo congelado e consumo único após abrir", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const batchId = randomUUID();
  try {
    const tenant = await client.tenant.create({ data: { id: tenantId, name: `Caixa cutover ${randomUUID()}`, slug: `caixa-cutover-${randomUUID()}` } });
    const other = await client.tenant.create({ data: { id: otherTenantId, name: `Caixa cutover outra ${randomUUID()}`, slug: `caixa-cutover-outra-${randomUUID()}` } });
    assert.equal(tenant.id, tenantId);
    assert.equal(other.id, otherTenantId);
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO public.legacy_import_batches
          (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
        VALUES (${batchId}::uuid, ${tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive')
      `;
      await tx.$executeRaw`
        INSERT INTO public.legacy_cutover_states
          (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
           contract_version, transformer_version, is_current, t0, operational_mode, policy_version)
        VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
                ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
                ${identity.transformer_version}, true, ${t0}, 'FROZEN_FOR_LOAD', 2)
      `;
    });

    const mailbox = createPrismaCutoverNoticeMailbox(client);
    const now = new Date("2026-12-29T20:00:00Z");
    const notice = {
      tenantId,
      origin: "stripe",
      externalId: "evt_caixa_1",
      kind: "payment" as const,
      envelopeRef: "webhook_evt_1",
    };

    const first = await mailbox.receive(notice, now);
    assert.equal(first.status, "stored");
    const duplicate = await mailbox.receive(notice, new Date("2026-12-29T20:01:00Z"));
    assert.equal(duplicate.status, "duplicate");

    // Congelado: guarda sem consumir.
    let applied = 0;
    const blocked = await mailbox.consume(tenantId, async () => { applied++; });
    assert.equal(blocked.status, "blocked");
    assert.equal(applied, 0);

    const otherNotice = { ...notice, tenantId: otherTenantId, externalId: "evt_outra_org" };
    assert.equal((await mailbox.receive(otherNotice, now)).status, "stored");

    // Abre: consome uma vez só, só a organização alvo, preservando a outra.
    await withTenantRls(client, tenantId, async (tx) => {
      await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "exclusive");
      await tx.$executeRaw`
        UPDATE public.legacy_cutover_states
        SET phase = 'AFTER_OPEN', operational_mode = 'OPEN'
        WHERE tenant_id = ${tenantId}::uuid AND is_current
      `;
    });
    const effect = {
      tenant_id: tenantId, action: "legacy_cutover.notice_test",
      entity: "legacy_cutover_notice", entity_id: batchId,
    };
    await assert.rejects(mailbox.consume(tenantId, async (tx) => {
      await tx.auditLog.create({ data: effect });
      throw new Error("effect_failed");
    }), /effect_failed/);
    const countEffects = () => withTenantRls(client, tenantId, (tx) => tx.auditLog.count({ where: effect }));
    assert.equal(await countEffects(), 0);
    const apply = async (tx: Prisma.TransactionClient) => {
      await tx.auditLog.create({ data: effect });
    };
    const consumed = await mailbox.consume(tenantId, apply);
    assert.equal(consumed.status, "consumed");
    if (consumed.status === "consumed") assert.equal(consumed.notices.length, 1);
    const again = await mailbox.consume(tenantId, apply);
    assert.equal(again.status, "consumed");
    if (again.status === "consumed") assert.equal(again.notices.length, 0);
    assert.equal(await countEffects(), 1);
    const otherConsume = await mailbox.consume(otherTenantId, async () => { applied++; });
    assert.equal(otherConsume.status, "blocked", "outra organização segue congelada");
    assert.equal(applied, 0);

    // A duplicata permanece reconhecida mesmo depois de consumir (dedup durável).
    assert.equal((await mailbox.receive(notice, now)).status, "duplicate");
  } finally {
    await client.$disconnect();
  }
});