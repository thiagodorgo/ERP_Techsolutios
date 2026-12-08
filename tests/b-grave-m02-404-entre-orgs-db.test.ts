import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AttachmentActorContext } from "../src/modules/attachments/attachment.types.js";

// B-GRAVE-M02-404-ENTRE-ORGS (T-08) — PARIDADE memória x Prisma. O modo Prisma (produção) já
// respondia 404 uniforme; este teste prende esse contrato no resolvedor REAL de user_term_identity
// para que a memória não volte a divergir (e para que o Prisma não regrida).

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

const connectionString = process.env.DATABASE_URL;

const TEST_NAME =
  "B-GRAVE-M02-404: descriptor real user_term_identity no modo Prisma responde 404 uniforme (paridade memoria x Prisma)";

if (!connectionString) {
  test(TEST_NAME, {
    skip: "Set DATABASE_URL and run migrations to execute Prisma repository tests.",
  });
} else {
  test(TEST_NAME, async () => {
    const [pgConnMod, resolverMod, typesMod, rlsMod] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/modules/attachments/attachment-entity-resolver.js"),
      import("../src/modules/attachments/attachment.types.js"),
      import("../src/database/rls.js"),
    ]);

    // Cliente pela FÁBRICA do repositório (pg-connection.ts, #554), nunca pelo construtor do adapter
    // diretamente: a fábrica impõe a sessão em UTC e é o que a catraca G3 de
    // `tests/db-fuso-utc-pontos-de-conexao.test.ts` exige de todo ponto de conexão.
    const client = pgConnMod.createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];

    try {
      const tenantA = await client.tenant.create({
        data: { name: `Org A ${suffix}`, slug: `org-a-404-${suffix}` },
      });
      const tenantB = await client.tenant.create({
        data: { name: `Org B ${suffix}`, slug: `org-b-404-${suffix}` },
      });
      tenantIds.push(tenantA.id, tenantB.id);

      // `branches` e `users` têm FORCE ROW LEVEL SECURITY: a fixture escreve DENTRO do contexto da
      // organização (`withTenantRls`), como o produto faz. Assim o teste vale sob papel NOSUPERUSER
      // NOBYPASSRLS — com superusuário a política seria mascarada e a paridade não provaria nada.
      const seedOrgUser = (tenantId: string, label: string, code: string, email: string) =>
        rlsMod.withTenantRls(client, tenantId, async (tx) => {
          const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: label, code } });
          return tx.user.create({
            data: { tenant_id: tenantId, branch_id: branch.id, name: label, email },
          });
        });
      const userA = await seedOrgUser(tenantA.id, "Filial A", `A404-${suffix}`, `agente-a-404-${suffix}@example.com`);
      const userB = await seedOrgUser(tenantB.id, "Filial B", `B404-${suffix}`, `agente-b-404-${suffix}@example.com`);

      resolverMod.resetAttachmentEntityResolverForTests();
      const descriptor = resolverMod
        .createDefaultAttachmentEntityResolver()
        .descriptorFor(typesMod.USER_TERM_IDENTITY_ENTITY_TYPE);
      assert.ok(descriptor, "o descriptor real de user_term_identity tem de existir");
      assert.equal(descriptor.permRead, "release:process");

      const actorA: AttachmentActorContext = {
        tenantId: tenantA.id,
        userId: userA.id,
        roles: ["manager"],
        permissions: ["release:process"],
      };

      // Usuário de OUTRA organização ≡ id sem cadastro: os dois resolvem como ausência de posse.
      assert.equal(await descriptor.get(actorA, userB.id), undefined);
      assert.equal(await descriptor.get(actorA, randomUUID()), undefined);
      // Caminho positivo intacto: o usuário da própria organização continua resolvendo.
      assert.deepEqual(await descriptor.get(actorA, userA.id), { id: userA.id });
    } finally {
      for (const tenantId of tenantIds) {
        await rlsMod.withTenantRls(client, tenantId, async (tx) => {
          await tx.user.deleteMany({ where: { tenant_id: tenantId } });
          await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
        });
      }
      await client.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      await client.$disconnect();
    }
  });
}