import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaImpoundPaymentRepository, RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } from "../src/modules/impound-payments/impound-payment.service.js";
import { YardPaymentConnectionPort } from "../src/modules/provider-connections/yard-payment-connection.port.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createPrismaProviderResolverReader } from "../src/modules/provider-connections/provider-resolver-prisma.reader.js";
import { resolveProviderForYard } from "../src/modules/provider-connections/provider-resolver.js";

test("F4a leitor Prisma aplica tipo e ambiente, preserva a atribuição e exige credencial viva", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "O teste exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(connectionString);
  t.after(() => db.$disconnect());

  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actorId = randomUUID();
  const assignedId = randomUUID();
  const defaultId = randomUUID();
  const productionId = randomUUID();
  const credentialId = randomUUID();
  const key = { key: randomBytes(32), version: 1 };
  const keys = { current: () => key, previous: () => null };
  const rollback = new Error("Reverter apenas a semente do teste");

  await assert.rejects(withTenantRls(db, tenantId, async (tx) => {
    await tx.tenant.create({
      data: { id: tenantId, name: "Organização teste", slug: tenantId, status: "active" },
    });
    const branch = await tx.branch.create({
      data: { tenant_id: tenantId, code: "F01", name: "Filial", kind: "FILIAL" },
    });
    await tx.yard.create({
      data: { id: yardId, tenant_id: tenantId, branch_id: branch.id, name: "Pátio teste", address: "Rua de teste", active: true },
    });
    await tx.yardArea.create({
      data: { tenant_id: tenantId, yard_id: yardId, kind: "BLOCK", name: "Quadra" },
    });
    const base = { tenant_id: tenantId, kind: "payment", provider: "stripe", status: "active", created_by: actorId };
    await tx.providerConnection.createMany({ data: [
      { ...base, id: assignedId, label: "Atribuição", environment: "sandbox" },
      { ...base, id: defaultId, label: "Padrão", environment: "sandbox", is_default: true },
      { ...base, id: productionId, label: "Produção", environment: "production", is_default: true },
    ] });
    const assignment = await tx.yardProviderAssignment.create({ data: {
      tenant_id: tenantId, yard_id: yardId, kind: "payment", environment: "sandbox",
      connection_id: assignedId, assigned_by: actorId, reason: "Semente do teste",
    } });
    const credentialKind = "api_token";
    const sealed = sealProviderCredential("credencial-ficticia-para-teste", key, {
      tenantId, connectionId: assignedId, kind: credentialKind, rowId: credentialId,
    });
    await tx.providerConnectionCredential.create({ data: {
      id: credentialId, tenant_id: tenantId, connection_id: assignedId, kind: credentialKind,
      ciphertext: new Uint8Array(sealed.ciphertext), iv: new Uint8Array(sealed.iv),
      auth_tag: new Uint8Array(sealed.authTag), key_version: sealed.keyVersion, created_by: actorId,
    } });

    const request = { tenantId, yardId, kind: "payment", environment: "sandbox" } as const;
    const reader = createPrismaProviderResolverReader(tx, keys, request);
    assert.equal((await reader.findDefaultConnection())?.id, defaultId);
    const resolved = await resolveProviderForYard(reader, request, () => true);
    assert.deepEqual(resolved, {
      connectionId: assignedId, provider: "stripe", environment: "sandbox", source: "yard",
    });
    assert.deepEqual(await new YardPaymentConnectionPort(db, keys).resolveInTransaction(tx, tenantId, yardId), {
      ok: true,
      account: { scope: "organization", ownerTenantId: tenantId, connectionId: assignedId },
      provider: "stripe",
      source: "yard",
      methods: ["pix", "credit_card"],
    });
    const production = createPrismaProviderResolverReader(tx, keys, { ...request, environment: "production" });
    assert.equal(await production.findAssignedConnection(yardId), null);
    assert.equal((await production.findDefaultConnection())?.id, productionId);
    const invoice = createPrismaProviderResolverReader(tx, keys, { ...request, kind: "invoice" });
    assert.equal(await invoice.findAssignedConnection(yardId), null);
    assert.equal(await invoice.findDefaultConnection(), null);

    await tx.$executeRaw`SAVEPOINT payment_history`;
    await t.test("T-F4A-09 a origem e a conexão da cobrança sobrevivem à troca de atribuição", async () => {
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil teste", scope: "PUBLIC_AGREEMENT" } });
      const now = new Date();
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yardId, profile_id: profile.id, origin_authority: "Autoridade",
        vehicle_unidentified: true, unidentified_reason: "Em identificação", status: "ACTIVE_CUSTODY",
        entered_at: now, regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
      } });
      const repository = new PrismaImpoundPaymentRepository(tx);
      const account = { scope: "organization", connectionId: resolved.connectionId } as const;
      const stamp = { tenantId, provider: resolved.provider, providerSource: resolved.source, account };
      const intent = await repository.insertIntent({
        ...stamp, processId: process.id, amountCents: 35000, currency: "BRL", methods: ["pix"],
        payerName: "Pagador", payerDocument: "00000000000", occurredAt: now, expiresAt: new Date(now.getTime() + 60000),
      });
      await repository.insertRef({ ...stamp, intentId: intent.id, watch: "open" });

      await tx.yardProviderAssignment.update({ where: { id: assignment.id }, data: { ended_at: now, ended_by: actorId } });
      await tx.yardProviderAssignment.create({ data: {
        tenant_id: tenantId, yard_id: yardId, kind: "payment", environment: "sandbox",
        connection_id: defaultId, assigned_by: actorId, reason: "Troca de teste",
      } });
      assert.equal((await reader.findAssignedConnection(yardId))?.id, defaultId);
      await tx.providerConnection.update({
        where: { id: assignedId },
        data: { status: "retired", retired_at: now },
      });

      // Keep the service and the credential lookup on the seeded transaction so the fixture can roll back.
      const client = { $transaction: (work: (executor: typeof tx) => unknown) => work(tx) } as unknown as typeof db;
      const service = new ImpoundPaymentService(
        new RlsPrismaImpoundPaymentRepository(client), undefined, undefined, undefined,
        ORGANIZATION_SCOPE_READER, { get: async () => ({ yardId }) },
      );
      const [historical] = await service.list({ tenantId, userId: actorId, roles: ["manager"], permissions: [] }, process.id);
      assert.ok(historical);
      assert.deepEqual(
        { id: historical.id, account: historical.account, provider: historical.provider, source: historical.providerSource },
        { id: intent.id, account, provider: "stripe", source: "yard" },
      );
      const recorded = await new YardPaymentConnectionPort(client, keys).readRecordedStripeConnection(historical);
      assert.equal(recorded?.environment, "sandbox");

      const select = { payment_connection_id: true, provider: true, provider_source: true } as const;
      const expected = { payment_connection_id: assignedId, provider: "stripe", provider_source: "yard" };
      assert.deepEqual(await tx.impoundPaymentRef.findUnique({ where: { intent_id: intent.id }, select }), expected);
    });
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT payment_history`;

    await tx.providerConnectionCredential.update({
      where: { id: credentialId }, data: { revoked_at: new Date() },
    });
    await assert.rejects(resolveProviderForYard(reader, request, () => true), {
      status: 422, code: "credential_unreadable",
    });
    throw rollback;
  }), (error) => error === rollback);
});
