// T-15: banco descartável próprio para corromper só a premissa de unicidade, sem tocar a tabela compartilhada do CI.
import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (!connectionString) {
  test("dois grupos exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar o teste." });
} else {
  const [{ createPrismaClient }, { withTenantRls }, { PrismaAuctionRepository }, { resolveSecondPerson }] = await Promise.all([
    import("../src/database/pg-connection.js"), import("../src/database/rls.js"), import("../src/modules/auction/auction-prisma.repository.js"), import("../src/modules/auction/auction.repository.js"),
  ]);
  test("segregacao gestor: dois grupos no mesmo dia recusa", async () => {
    const name = `f4_double_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const url = new URL(connectionString); url.pathname = `/${name}`;
    const rootClient = createPrismaClient(connectionString);
    let db: ReturnType<typeof createPrismaClient> | undefined;
    try {
      await rootClient.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe", timeout: 900_000 });
      execFileSync(process.execPath, ["--import", "tsx", "prisma/seed.ts"], { cwd: root, env: { ...process.env, DATABASE_URL: url.toString(), NODE_ENV: "test" }, stdio: "pipe", timeout: 900_000 });
      db = createPrismaClient(url.toString());
      const platform = await db.tenant.upsert({ where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" } });
      const tenant = await db.tenant.create({ data: { name: "Organização", slug: `f4-${randomUUID()}` } });
      const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `${randomUUID()}@example.invalid`, status: "active" } });
      const identity = randomUUID();
      await db.$executeRaw`INSERT INTO auth_identities (id) VALUES (${identity}::uuid)`;
      await db.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via) VALUES (${identity}::uuid, ${tenant.id}::uuid, ${user.id}::uuid, 'backfill')`;
      const groups = await Promise.all([db.economicGroup.create({ data: { name: `Grupo 1 ${randomUUID()}` } }), db.economicGroup.create({ data: { name: `Grupo 2 ${randomUUID()}` } })]);
      // A guarda de exclusão normalmente impede a corrupção: removida apenas nesta base descartável.
      await db.$executeRawUnsafe(`ALTER TABLE economic_group_members DROP CONSTRAINT economic_group_members_no_overlap`);
      // A rota é executada nesta mesma base descartável, depois de preparar os dados necessários.
      for (const group of groups) {
        await db.economicGroupMember.create({ data: { tenant_id: tenant.id, group_id: group.id, valid_from: new Date("2020-01-01T00:00:00Z") } });
        await db.$executeRaw`INSERT INTO economic_group_managers (tenant_id, group_id, identity_id) VALUES (${platform.id}::uuid, ${group.id}::uuid, ${identity}::uuid)`;
      }
      const membershipCount = await db.economicGroupMember.count({ where: { tenant_id: tenant.id } });
      const managerCount = await db.economicGroupManager.count({ where: { identity_id: identity, revoked_at: null } });
      assert.equal(membershipCount, 2, "a fixture deve ter dois vínculos");
      assert.equal(managerCount, 2, "a identidade deve ter marca ativa nos dois grupos");
      assert.notEqual(groups[0].id, groups[1].id, "os dois vínculos devem apontar a grupos diferentes");
      await withTenantRls(db, tenant.id, async (tx) => {
        const repo = new PrismaAuctionRepository(tx);
        const at = new Date();
        assert.equal(await repo.isActiveGroupManager(tenant.id, user.id, at), false, "dois vínculos vivos falham fechado");
        const sale = [{ outcome: "SOLD", roundNumber: 1, recordedBy: user.id }] as never;
        await assert.rejects(resolveSecondPerson(sale, user.id, "self_confirmation_forbidden", { reason: "Motivo válido" }, () => repo.isActiveGroupManager(tenant.id, user.id, at)),
          (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 403 && (error as { reason?: string }).reason === "self_confirmation_forbidden");
      });
      // Controle positivo: com apenas um vínculo vigente, a mesma marca deve ser aceita.
      await db.economicGroupMember.updateMany({
        where: { tenant_id: tenant.id, group_id: groups[1].id },
        data: { valid_to: new Date("2021-01-01T00:00:00Z") },
      });
      await withTenantRls(db, tenant.id, async (tx) => {
        assert.equal(await new PrismaAuctionRepository(tx).isActiveGroupManager(tenant.id, user.id, new Date()), true);
      });
      execFileSync(process.execPath, ["--test", "--import", "tsx", "--test-name-pattern", "segregacao gestor: dois grupos recusam pela rota", "tests/b-grv-leilao-segregacao-db.test.ts"], {
        cwd: root, env: { ...process.env, DATABASE_URL: url.toString(), CORE_SAAS_PERSISTENCE: "prisma", F4_TWO_GROUPS_HTTP: "1" }, stdio: "pipe", timeout: 900_000,
      });
    } finally {
      await db?.$disconnect();
      await rootClient.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await rootClient.$disconnect();
    }
  });
}
