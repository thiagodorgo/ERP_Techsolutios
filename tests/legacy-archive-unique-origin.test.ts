import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M14-02 · unicidade da origem exige DATABASE_URL e banco migrado", {
    skip: "Defina DATABASE_URL para executar a unicidade tenant + tabela + chave de origem.",
  });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: h.tenantIds } } });
      await h.admin.tenant.deleteMany({ where: { id: { in: h.tenantIds } } });
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  test("B-LEG-M14-02 U1: mesma origem concorre uma vez na organização e continua válida em outra", async () => {
    const h = await harness();
    const [tenantA, tenantB] = await Promise.all([newTenant(h, "a"), newTenant(h, "b")]);
    const repository = new PrismaLegacyArchiveRepository(h.role.client as PrismaClient);
    const create = (tenantId: string) =>
      repository.createRecord(tenantId, {
        sourceTable: "teste",
        sourceKey: "linha-1",
        recordClass: "test",
        periodState: "closed",
        payload: { te_id: 1, te_inicio: "2026-01-01T00:00:00Z" },
      });

    const sameTenant = await Promise.allSettled([create(tenantA), create(tenantA)]);
    assert.equal(sameTenant.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(sameTenant.filter((result) => result.status === "rejected").length, 1);

    const otherTenant = await create(tenantB);
    assert.equal(otherTenant.tenant_id, tenantB, "a mesma chave de origem pode existir em outra organização");
  });
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  return { admin, role, tenantIds: [] as string[] };
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function newTenant(h: Harness, tag: string): Promise<string> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await h.admin.tenant.create({
    data: { name: `Unicidade arquivo ${tag}-${suffix}`, slug: `legacy-unique-${tag}-${suffix}` },
  });
  h.tenantIds.push(tenant.id);
  return tenant.id;
}
