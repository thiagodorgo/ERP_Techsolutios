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
    const [{ PrismaPg }, { PrismaClient }, resolverMod, typesMod] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@prisma/client"),
      import("../src/modules/attachments/attachment-entity-resolver.js"),
      import("../src/modules/attachments/attachment.types.js"),
    ]);

    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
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

      const branchA = await client.branch.create({
        data: { tenant_id: tenantA.id, name: "Filial A", code: `A404-${suffix}` },
      });
      const branchB = await client.branch.create({
        data: { tenant_id: tenantB.id, name: "Filial B", code: `B404-${suffix}` },
      });
      const userA = await client.user.create({
        data: {
          tenant_id: tenantA.id,
          branch_id: branchA.id,
          name: "Agente A",
          email: `agente-a-404-${suffix}@example.com`,
        },
      });
      const userB = await client.user.create({
        data: {
          tenant_id: tenantB.id,
          branch_id: branchB.id,
          name: "Agente B",
          email: `agente-b-404-${suffix}@example.com`,
        },
      });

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
      await client.user.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await client.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await client.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      await client.$disconnect();
    }
  });
}