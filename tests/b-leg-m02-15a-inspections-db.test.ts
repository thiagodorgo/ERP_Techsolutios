import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { applyLegacyM02Inspections } from "../src/modules/legacy-import/importers/m02.import.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-15a · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const all = [h.tenantA, h.tenantB];
    await h.admin.legacyInspectionMap.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistRunAnswer.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistRun.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistTemplateComponent.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.checklistTemplate.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: all } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  // ── T-03: contagens por tabela e partição de resultado ──

  test("B-LEG-M02-15a T-03: projeção cria runs + answers + maps e fecha contagens", async () => {
    const h = await harness();
    const { templateId, componentIds } = await createSyntheticTemplate(h.admin, h.tenantA);

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", vi_item2: "N", _source_table: "vistoria1" },
      { vi_id: 2, vi_es: "S", vi_data: "15/06/2023", vi_km: "2000", vi_item1: "A", vi_item2: "S", _source_table: "vistoria1" },
      { vi_id: 3, vi_es: "E", vi_data: "01/12/2023", vi_km: "500", vi_farol_d: "S", _source_table: "vistoriacarro" },
    ];

    const result = await applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
      sourceSystem: "legacy-synthetic",
      importBatchId: randomUUID(),
      inspectionRows: rows,
      yardTemplateId: templateId,
      yardTemplateVersion: 1,
      componentMap: componentIds,
    });

    assert.equal(result.total, 3);
    assert.equal(result.projected, 3);
    assert.equal(result.held, 0);

    // Verifica runs criadas
    const runs = await h.admin.checklistRun.findMany({ where: { tenant_id: h.tenantA } });
    assert.equal(runs.length, 3);
    assert.equal(runs.filter((r) => r.role === "custody_yard").length, 2, "2 entradas");
    assert.equal(runs.filter((r) => r.role === "custody_exit").length, 1, "1 saída");

    // Verifica answers
    const answers = await h.admin.checklistRunAnswer.findMany({ where: { tenant_id: h.tenantA } });
    const expectedAnswers = 2 + 2 + 1; // 2 items + 2 items + 1 item
    assert.equal(answers.length, expectedAnswers);

    // Verifica maps
    const maps = await h.admin.legacyInspectionMap.findMany({ where: { tenant_id: h.tenantA } });
    assert.equal(maps.length, 3);
    assert.ok(maps.every((m) => m.run_id !== null), "todo map tem run_id");
    assert.equal(maps.filter((m) => m.direction === "E").length, 2);
    assert.equal(maps.filter((m) => m.direction === "S").length, 1);
  });

  // ── T-03: replay não duplica ──

  test("B-LEG-M02-15a T-03: replay não duplica runs nem maps", async () => {
    const h = await harness();
    const { templateId, componentIds } = await createSyntheticTemplate(h.admin, h.tenantA);

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    const batchId = randomUUID();
    const r1 = await applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
      sourceSystem: "legacy-synthetic",
      importBatchId: batchId,
      inspectionRows: rows,
      yardTemplateId: templateId,
      yardTemplateVersion: 1,
      componentMap: componentIds,
    });
    assert.equal(r1.projected, 1);

    // Replay com mesmo batchId não duplica (unique constraint no map)
    // O unique (tenant_id, source_system, source_table, source_key) impede duplicação
    await assert.rejects(
      applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
        sourceSystem: "legacy-synthetic",
        importBatchId: batchId,
        inspectionRows: rows,
        yardTemplateId: templateId,
        yardTemplateVersion: 1,
        componentMap: componentIds,
      }),
      /Unique constraint|duplicate/i,
      "replay com mesmo source_key colide no unique",
    );

    // Mas com batchId diferente, também colide (unique é por tenant+source)
    const r3 = await applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
      sourceSystem: "legacy-synthetic",
      importBatchId: randomUUID(),
      inspectionRows: rows,
      yardTemplateId: templateId,
      yardTemplateVersion: 1,
      componentMap: componentIds,
    }).catch(() => null);

    assert.equal(r3, null, "replay com mesmo source_key colide independente do batchId");
  });

  // ── T-04: erro forçado → transação inteira recua ──

  test("B-LEG-M02-15a T-04: falha no meio da transação → nada gravado", async () => {
    const h = await harness();
    const { templateId, componentIds } = await createSyntheticTemplate(h.admin, h.tenantA);

    // Cria uma linha com component_id inválido (inexistente) para forçar erro no meio
    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
      { vi_id: 2, vi_es: "S", vi_data: "01/01/2023", vi_km: "2000", vi_nonexistent_item: "S", _source_table: "vistoria1" },
    ];

    // O segundo item tem uma coluna que não está no componentMap → component_id será o label cru
    // que não é um UUID válido → erro de FK ou formato
    await assert.rejects(
      applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
        sourceSystem: "legacy-synthetic",
        importBatchId: randomUUID(),
        inspectionRows: rows,
        yardTemplateId: templateId,
        yardTemplateVersion: 1,
        componentMap: componentIds,
      }),
      /foreign key|uuid|invalid input/i,
      "segundo item com component_id inválido causa erro",
    );

    // NADA foi gravado (atomicidade)
    const runs = await h.admin.checklistRun.count({ where: { tenant_id: h.tenantA } });
    assert.equal(runs, 0, "nenhuma run gravada após falha");

    const maps = await h.admin.legacyInspectionMap.count({ where: { tenant_id: h.tenantA } });
    assert.equal(maps, 0, "nenhum map gravado após falha");
  });

  // ── T-06: isolamento entre tenants ──

  test("B-LEG-M02-15a T-06: tenant A não vaza para tenant B", async () => {
    const h = await harness();
    const { templateId, componentIds } = await createSyntheticTemplate(h.admin, h.tenantA);

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    await applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
      sourceSystem: "legacy-synthetic",
      importBatchId: randomUUID(),
      inspectionRows: rows,
      yardTemplateId: templateId,
      yardTemplateVersion: 1,
      componentMap: componentIds,
    });

    // Tenant A tem dados
    assert.equal(await h.admin.checklistRun.count({ where: { tenant_id: h.tenantA } }), 1);
    assert.equal(await h.admin.legacyInspectionMap.count({ where: { tenant_id: h.tenantA } }), 1);

    // Tenant B não tem nada
    assert.equal(await h.admin.checklistRun.count({ where: { tenant_id: h.tenantB } }), 0);
    assert.equal(await h.admin.legacyInspectionMap.count({ where: { tenant_id: h.tenantB } }), 0);
  });

  test("B-LEG-M02-15a T-06: role NOSUPERUSER NOBYPASSRLS não lê outro tenant via RLS", async () => {
    const h = await harness();
    const { templateId, componentIds } = await createSyntheticTemplate(h.admin, h.tenantA);

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    await applyLegacyM02Inspections(h.role.client as PrismaClient, h.tenantA, {
      sourceSystem: "legacy-synthetic",
      importBatchId: randomUUID(),
      inspectionRows: rows,
      yardTemplateId: templateId,
      yardTemplateVersion: 1,
      componentMap: componentIds,
    });

    // O role.client opera com RLS setado para tenantA → só vê tenantA
    const mapsVisible = await h.role.client.legacyInspectionMap.findMany();
    assert.ok(mapsVisible.every((m) => m.tenant_id === h.tenantA), "RLS filtra para tenant A");
  });
}

// ── Helpers ──

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, {
    createTenant: true,
    tenantName: `m0215a-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
  });

  // Cria um segundo tenant para testes de isolamento
  const tenantB = randomUUID();
  await admin.$executeRawUnsafe(
    `INSERT INTO tenants (id, name, slug, status, created_at, updated_at) VALUES ($1, $2, $3, 'active', now(), now())`,
    tenantB, "Tenant B sintético", `tenant-b-${randomUUID().replace(/-/g, "").slice(0, 8)}`,
  );

  return {
    admin,
    role,
    tenantA: role.tenantId,
    tenantB,
  };
}

async function createSyntheticTemplate(
  admin: PrismaClient,
  tenantId: string,
): Promise<{ templateId: string; componentIds: Record<string, string> }> {
  return withTenantRls(admin, tenantId, async (tx) => {
    const template = await tx.checklistTemplate.create({
      data: {
        tenant_id: tenantId,
        name: "Vistoria Sintética M02-15a",
        type: "towing_collection",
        status: "published",
        schema: {},
      },
    });

    // Cria componentes para os itens comuns
    const itemKeys = ["vi_item1", "vi_item2", "vi_farol_d"];
    const componentIds: Record<string, string> = {};

    for (const key of itemKeys) {
      const comp = await tx.checklistTemplateComponent.create({
        data: {
          tenant_id: tenantId,
          template_id: template.id,
          key,
          label: `Item ${key}`,
          type: "select",
          config: { options: ["S", "N", "A"] },
          order_index: itemKeys.indexOf(key),
        },
      });
      componentIds[key] = comp.id;
    }

    return { templateId: template.id, componentIds };
  });
}
