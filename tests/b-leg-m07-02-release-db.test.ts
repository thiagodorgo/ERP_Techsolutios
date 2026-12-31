import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { readNfseReleasePending } from "../src/modules/fiscal/nfse-release-pending.js";
import { PrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { releaseVersionToken } from "../src/modules/release/release-version.js";

test("T-10A/B · PostgreSQL projeta o ato real, separa evento divergente e preserva notas gravadas", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do job backend-postgres");
  const client = createPrismaClient(url);
  const rollback = new Error("rollback da fixture");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const now = new Date();
      const { id: tenantId } = await tx.tenant.create({
        data: { name: "Pendência fiscal da restituição", slug: `nfse-release-${randomUUID()}` },
      });
      await setTenantRlsContext(tx, tenantId);
      const { id: profileId } = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" },
      });
      const { id: yardId } = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio", address: "Rua A", city_ibge_code: "3550308" },
      });
      const { id: otherYardId } = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Outro pátio", address: "Rua B", city_ibge_code: "3550308" },
      });
      const { id: userId } = await tx.user.create({
        data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid`, status: "active" },
      });
      const makeProcess = async (status: string, yard = yardId) => (await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO impound_processes (
          tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, frozen_at, custody_seq_head, custody_hash_head
        ) VALUES (
          ${tenantId}::uuid, ${profileId}::uuid, ${yard}::uuid, 'Autoridade', true, 'Sem placa',
          ${status}, ${now}, ${now}, 0, NULL
        ) RETURNING id
      `)[0].id;
      const charge = (processId: string, total: string, kind = "ADDITIONAL", settled = true) =>
        tx.processCharge.create({
          data: {
            tenant_id: tenantId, process_id: processId, kind, description: "Serviço",
            quantity: "1.00", unit_amount: total, total_amount: total, settled_at: settled ? now : null,
          },
        });
      const scope = { tenantId, yardIds: [yardId] };
      const read = () => readNfseReleasePending(tx, scope, now);

      const common = await makeProcess("RELEASE_IN_PROGRESS");
      const release = await tx.impoundRelease.create({
        data: {
          tenant_id: tenantId, process_id: common, status: "AUTHORIZED",
          authority_approved_at: now, authority_approved_by: userId,
          recipient_name: "Tomador sintético", recipient_phone: "11987654321", recipient_street: "Rua A",
        },
      });
      const first = await charge(common, "150.01");
      const second = await charge(common, "50.00");
      // Acréscimo pago junto com o primeiro serviço (o carimbo dele fica vazio) e outro lançado depois do pagamento.
      const adjustment = (total: string, createdAt: Date) => tx.processCharge.create({
        data: {
          tenant_id: tenantId, process_id: common, kind: "ADJUSTMENT", description: "Acréscimo", quantity: "1.00",
          unit_amount: total, total_amount: total, adjustment_of_charge_id: first.id, created_at: createdAt,
        },
      });
      const increase = await adjustment("30.00", first.created_at);
      await adjustment("7.00", new Date(first.updated_at.getTime() + 60_000));
      assert.deepEqual(await read(), { pending: [], inconclusive: [] });

      const consumed = await new PrismaReleaseRepository(tx).consumeReleaseAtomic({
        tenantId, processId: common, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS",
        expectedVersion: releaseVersionToken({ id: release.id, contentVersion: release.content_version }),
        actorId: userId, occurredAt: now, settledTotal: "200.01", overAccruedDailyIds: [],
        eventPayload: { event: "RELEASE", releaseId: release.id },
        chargeBasis: { enteredAt: now, frozenAt: now, expectedDailyCount: 0 },
      });
      assert.equal(consumed.release.status, "COMPLETED");
      assert.equal(await tx.custodyEvent.count({ where: { tenant_id: tenantId, process_id: common, type: "RELEASE" } }), 1);

      await charge(common, "0.00", "ADJUSTMENT");
      await charge(common, "1.00", "ADDITIONAL", false);
      const judicial = await makeProcess("RELEASED_BY_COURT");
      await charge(judicial, "10.00");
      const withoutAct = await makeProcess("RELEASED");
      await charge(withoutAct, "10.00");

      async function seedCompleted(status: string, kind: string, yard: string, event: "match" | "missing-id" | "none") {
        const processId = await makeProcess(status, yard);
        const { id: releaseId } = await tx.impoundRelease.create({
          data: {
            tenant_id: tenantId, process_id: processId, kind, status: "COMPLETED",
            released_at: now, settled_total: "10.00",
          },
        });
        await charge(processId, "10.00");
        if (event !== "none") {
          await tx.custodyEvent.create({
            data: {
              tenant_id: tenantId, process_id: processId, seq: 1, type: "RELEASE",
              payload: event === "match" ? { releaseId } : {}, occurred_at: now,
              prev_hash: "0".repeat(64), hash: "1".repeat(64),
            },
          });
        }
        return { processId, yardId: yard, releaseId };
      }

      await seedCompleted("RELEASED_FOR_REPAIR", "FOR_REPAIR", yardId, "match");
      await seedCompleted("ACTIVE_CUSTODY", "STANDARD", yardId, "match");
      await seedCompleted("RELEASED", "STANDARD", yardId, "none");
      await seedCompleted("RELEASED", "STANDARD", otherYardId, "match");
      const inconclusive = await seedCompleted("RELEASED", "STANDARD", yardId, "missing-id");
      // Após estorno com retorno ao pátio, a passagem original permanece RELEASED/COMPLETED.
      const revoked = await seedCompleted("RELEASED", "STANDARD", yardId, "match");
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const unit = await tx.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Unidade da autoridade" } });
      const credential = await tx.authorityCredential.create({
        data: {
          tenant_id: tenantId, username: "autoridade-teste", authority_name: "Autoridade de teste",
          password_hash: "fixture-sem-login", authority_unit_id: unit.id,
        },
      });
      const decision = await tx.releaseAuthorityDecision.create({
        data: {
          tenant_id: tenantId, release_id: revoked.releaseId, credential_id: credential.id,
          decision: "APPROVED", reference: "OFICIO-SINTETICO", decided_at: now,
        },
      });
      await tx.releaseAuthorityReversal.create({
        data: {
          tenant_id: tenantId, release_id: revoked.releaseId, reverses_decision_id: decision.id,
          actor_user_id: userId, client_action_id: randomUUID(), request_hash: "0".repeat(64),
          reason: "Retorno por estorno", decided_at: now,
        },
      });
      const balance = async () => ({
        documents: await tx.fiscalDocument.count({ where: { tenant_id: tenantId } }),
        events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenantId } }),
        series: await tx.fiscalDpsSequence.count({ where: { tenant_id: tenantId } }),
      });
      assert.deepEqual(await balance(), { documents: 0, events: 0, series: 0 });
      const projected = await read();
      assert.deepEqual(projected.inconclusive, [inconclusive]);
      assert.deepEqual(
        projected.pending.map((line) => [line.chargeId, line.amountCents]).sort(),
        [[first.id, 15001n], [second.id, 5000n], [increase.id, 3000n]].sort(),
      );
      assert.ok(projected.pending.every((line) => line.processId === common && line.releaseId === release.id));
      assert.deepEqual(await read(), projected);
      assert.deepEqual(await readNfseReleasePending(tx, { ...scope, yardIds: [] }, now), { pending: [], inconclusive: [] });
      assert.deepEqual(await readNfseReleasePending(tx, { ...scope, processIds: [withoutAct] }, now), { pending: [], inconclusive: [] });
      assert.deepEqual(await balance(), { documents: 0, events: 0, series: 0 });

      const document = await seedArchivedDocument(tx, { tenantId, yardId, userId, processId: common, chargeId: first.id, now });
      const afterDocument = await read();
      assert.deepEqual(afterDocument.pending.map((line) => line.chargeId).sort(), [second.id, increase.id].sort());
      assert.deepEqual(afterDocument.inconclusive, [inconclusive]);
      assert.deepEqual(await tx.fiscalDocument.findUnique({ where: { id: document.id } }), document);
      assert.deepEqual(await balance(), { documents: 1, events: 0, series: 0 });
      throw rollback;
    }, { timeout: 30_000 }), (error) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});

async function seedArchivedDocument(
  tx: Prisma.TransactionClient,
  { tenantId, yardId, userId, processId, chargeId, now }:
    { tenantId: string; yardId: string; userId: string; processId: string; chargeId: string; now: Date },
) {
  const classification = await tx.fiscalServiceClassification.create({
    data: {
      tenant_id: tenantId, service_code: "06.04", description: "Serviço", created_by: userId, updated_by: userId,
    },
  });
  const taxRule = await tx.fiscalTaxRule.create({
    data: {
      tenant_id: tenantId, yard_id: yardId, scope_type: "YARD", tax_level: "MUNICIPAL",
      tax_code: "ISS", rate_percent: 5, regime: "1", created_by: userId,
    },
  });
  const issuer = await tx.tenantFiscalSetting.create({
    data: {
      tenant_id: tenantId, scope_type: "TENANT", issuer_document: "12345678000190",
      issuer_municipality_code: "3550308", credential_secret_ref: "secret://fiscal/teste", created_by: userId,
    },
  });
  return tx.fiscalDocument.create({
    data: {
      tenant_id: tenantId, process_id: processId, charge_id: chargeId, yard_id: yardId,
      status: "REJECTED", dispatch_state: "REJECTED", archived_at: now, total_amount: "150.01",
      recipient_role: "OWNER", recipient_snapshot: {}, service_snapshot: {}, classification_id: classification.id,
      tax_rule_id: taxRule.id, issuer_setting_id: issuer.id, actor_id: userId, created_by: userId, updated_by: userId,
      client_action_id: randomUUID(), payload_digest: "0".repeat(64),
    },
  });
}
