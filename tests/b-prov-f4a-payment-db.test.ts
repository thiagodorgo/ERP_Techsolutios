import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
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
    await tx.yardProviderAssignment.create({ data: {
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
    assert.deepEqual(await resolveProviderForYard(reader, request, () => true), {
      connectionId: assignedId, provider: "stripe", environment: "sandbox", source: "yard",
    });
    const production = createPrismaProviderResolverReader(tx, keys, { ...request, environment: "production" });
    assert.equal(await production.findAssignedConnection(yardId), null);
    assert.equal((await production.findDefaultConnection())?.id, productionId);
    const invoice = createPrismaProviderResolverReader(tx, keys, { ...request, kind: "invoice" });
    assert.equal(await invoice.findAssignedConnection(yardId), null);
    assert.equal(await invoice.findDefaultConnection(), null);

    await tx.providerConnectionCredential.update({
      where: { id: credentialId }, data: { revoked_at: new Date() },
    });
    await assert.rejects(resolveProviderForYard(reader, request, () => true), {
      status: 422, code: "credential_unreadable",
    });
    throw rollback;
  }), (error) => error === rollback);
});
