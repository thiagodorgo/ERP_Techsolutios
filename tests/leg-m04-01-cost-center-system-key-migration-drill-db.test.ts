import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  FinancialClassificationError,
  FinancialClassificationService,
  createPrismaCostCenterRepository,
  createPrismaFinancialCategoryRepository,
  DEFAULT_COST_CENTER_NAME,
  DEFAULT_COST_CENTER_SYSTEM_KEY,
  type FinancialClassificationActorContext,
} from "../src/modules/registry/financial-classifications/index.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-01 (conserto A-03 do PR #707) — drill da migração aditiva
//   20261203130000_cost_center_system_key: coluna system_key + índice único (tenant_id, system_key)
//   + provisionamento idempotente do padrão protegido "Administrativo" (colisão → ".2"/".3"),
//   proteção contra renomear/descrever/inativar e isolamento por organização sob RLS.
// Padrão: leg-m04-01-migration-drill-db.test.ts / leg-m12-08-financial-classifications-migration-drill-db.test.ts.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261203130000_cost_center_system_key";
const INDEX = "cost_centers_tenant_id_system_key_key";

let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

async function getService(): Promise<FinancialClassificationService> {
  const [costCenters, categories] = await Promise.all([createPrismaCostCenterRepository(), createPrismaFinancialCategoryRepository()]);
  return new FinancialClassificationService(costCenters, categories);
}

function actor(tenantId: string): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["cost_centers:read", "cost_centers:create", "cost_centers:update", "financial_categories:read", "financial_categories:create", "financial_categories:update"],
  };
}

function protectedError(error: unknown): boolean {
  return error instanceof FinancialClassificationError && error.statusCode === 409 && error.reason === "system_cost_center_immutable";
}

if (!connectionString) {
  test("B-LEG-M04-01 A-03 · drill exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o drill da marca de sistema do centro de custo padrão.",
  });
} else {
  test(`${MIGRATION}: coluna system_key e índice único (tenant_id, system_key) existem`, async () => {
    const db = await getPrisma();
    const columns = (await db.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'cost_centers' AND column_name = 'system_key'`,
    )) as Array<{ column_name: string }>;
    assert.equal(columns.length, 1, "coluna system_key existe");

    const indexes = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = '${INDEX}'`,
    )) as Array<{ indexdef: string }>;
    assert.equal(indexes.length, 1, "índice único existe");
    const def = indexes[0]!.indexdef.toLowerCase();
    assert.ok(def.includes("unique"), "é UNIQUE");
    assert.ok(def.includes("tenant_id") && def.includes("system_key"), "chave (tenant_id, system_key)");
  });

  test(`${MIGRATION}: provisionamento idempotente, colisão (.2/.3), proteção e isolamento por organização`, async () => {
    const db = await getPrisma();
    const svc = await getService();
    const systemUserId = randomUUID();

    const slugA = `leg-m0401-cc-a-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const slugB = `leg-m0401-cc-b-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const slugC = `leg-m0401-cc-c-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const tenants = (
      await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2), ($3, $3) RETURNING id`, slugA, slugB, slugC)
    ) as Array<{ id: string }>;
    const [a, b, c] = [tenants[0]!.id, tenants[1]!.id, tenants[2]!.id];
    // A trilha do provisionamento aponta para quem provisionou: a pessoa precisa existir.
    await db.user.create({ data: { id: systemUserId, tenant_id: a, name: "Provisionador sintético", email: `${slugA}@example.invalid`, status: "active" } });

    // organização nova: um único padrão, mesmo ID ao repetir
    const first = await svc.provisionDefaultCostCenter(a, systemUserId);
    assert.equal(first.name, DEFAULT_COST_CENTER_NAME);
    assert.equal(first.systemKey, DEFAULT_COST_CENTER_SYSTEM_KEY);
    const again = await svc.provisionDefaultCostCenter(a, systemUserId);
    assert.equal(again.id, first.id);
    const listA = await svc.listCostCenters(actor(a), {});
    assert.equal(listA.total, 1);

    // padrão protegido: PATCH de nome/descrição/ativo recusado; estado íntegro
    await assert.rejects(() => svc.updateCostCenter(actor(a), first.id, { name: "Alterado" }), protectedError);
    await assert.rejects(() => svc.updateCostCenter(actor(a), first.id, { description: "outra" }), protectedError);
    await assert.rejects(() => svc.updateCostCenter(actor(a), first.id, { isActive: false }), protectedError);
    const intact = await svc.getCostCenter(actor(a), first.id);
    assert.equal(intact.name, DEFAULT_COST_CENTER_NAME);
    assert.equal(intact.isActive, true);

    // colisão simples: "Administrativo" comum fica intacto + padrão ".2"
    const commonB = await svc.createCostCenter(actor(b), { name: "Administrativo" });
    const defB = await svc.provisionDefaultCostCenter(b, systemUserId);
    assert.equal(defB.name, "Administrativo.2");
    assert.equal(defB.systemKey, DEFAULT_COST_CENTER_SYSTEM_KEY);
    assert.notEqual(defB.id, commonB.id);
    const commonBAfter = await svc.getCostCenter(actor(b), commonB.id);
    assert.equal(commonBAfter.name, "Administrativo");
    assert.equal(commonBAfter.systemKey, undefined);

    // colisão dupla: "Administrativo" e "Administrativo.2" comuns → padrão ".3"; comuns intactos
    const commonC1 = await svc.createCostCenter(actor(c), { name: "Administrativo" });
    const commonC2 = await svc.createCostCenter(actor(c), { name: "Administrativo.2" });
    const defC = await svc.provisionDefaultCostCenter(c, systemUserId);
    assert.equal(defC.name, "Administrativo.3");
    assert.equal((await svc.getCostCenter(actor(c), commonC1.id)).systemKey, undefined);
    assert.equal((await svc.getCostCenter(actor(c), commonC2.id)).systemKey, undefined);

    // RLS: papel efêmero NOSUPERUSER NOBYPASSRLS; cada organização só alcança o próprio padrão
    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const namesA = (await withTenantRls(role.client, a, (tx) =>
        tx.$queryRawUnsafe<Array<{ name: string }>>(`SELECT name FROM cost_centers WHERE system_key IS NOT NULL ORDER BY name`),
      )).map((row) => row.name);
      assert.deepEqual(namesA, [DEFAULT_COST_CENTER_NAME]);

      const namesB = (await withTenantRls(role.client, b, (tx) =>
        tx.$queryRawUnsafe<Array<{ name: string }>>(`SELECT name FROM cost_centers WHERE system_key IS NOT NULL ORDER BY name`),
      )).map((row) => row.name);
      assert.deepEqual(namesB, ["Administrativo.2"]);
    } finally {
      await role.drop();
    }
  });
}
