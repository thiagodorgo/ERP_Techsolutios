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
    const all = h.tenantIds();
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
    const ctx = await h.prepare("t03");

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", vi_item2: "N", _source_table: "vistoria1" },
      { vi_id: 2, vi_es: "S", vi_data: "15/06/2023", vi_km: "2000", vi_item1: "A", vi_item2: "S", _source_table: "vistoria1" },
      { vi_id: 3, vi_es: "E", vi_data: "01/12/2023", vi_km: "500", vi_farol_d: "S", _source_table: "vistoriacarro" },
    ];

    const result = await applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
      sourceSystem: "legacy-synthetic",
      importBatchId: ctx.importBatchId,
      inspectionRows: rows,
      yardTemplateId: ctx.templateId,
      yardTemplateVersion: 1,
      componentMap: ctx.componentIds,
    });

    assert.equal(result.total, 3);
    assert.equal(result.projected, 3);
    assert.equal(result.held, 0);

    // Verifica runs criadas
    const runs = await h.admin.checklistRun.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(runs.length, 3);
    assert.equal(runs.filter((r) => r.role === "custody_yard").length, 2, "2 entradas");
    assert.equal(runs.filter((r) => r.role === "custody_exit").length, 1, "1 saída");

    // Verifica answers
    const answers = await h.admin.checklistRunAnswer.findMany({ where: { tenant_id: ctx.tenantId } });
    const expectedAnswers = 2 + 2 + 1; // 2 items + 2 items + 1 item
    assert.equal(answers.length, expectedAnswers);

    // Verifica maps
    const maps = await h.admin.legacyInspectionMap.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(maps.length, 3);
    assert.ok(maps.every((m) => m.run_id !== null), "todo map tem run_id");
    assert.equal(maps.filter((m) => m.direction === "E").length, 2);
    assert.equal(maps.filter((m) => m.direction === "S").length, 1);
    assert.ok(maps.every((m) => m.epoch === "y2023"), "época derivada da data de negócio");
    assert.ok(maps.every((m) => m.vehicle_kind === "CAR"), "vistoria1 e vistoriacarro são CAR");
    assert.ok(maps.every((m) => m.import_batch_id === ctx.importBatchId), "todo map aponta para o lote");
    assert.deepEqual(
      maps.map((m) => m.source_table).sort(),
      ["vistoria1", "vistoria1", "vistoriacarro"].sort(),
      "partição por tabela de origem preservada",
    );
  });

  // ── T-03: replay não duplica ──

  test("B-LEG-M02-15a T-03: replay não duplica runs nem maps", async () => {
    const h = await harness();
    const ctx = await h.prepare("t03replay");

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    const batchId = ctx.importBatchId;
    const r1 = await applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
      sourceSystem: "legacy-synthetic",
      importBatchId: batchId,
      inspectionRows: rows,
      yardTemplateId: ctx.templateId,
      yardTemplateVersion: 1,
      componentMap: ctx.componentIds,
    });
    assert.equal(r1.projected, 1);

    // Replay com mesmo batchId não duplica (unique constraint no map)
    // O unique (tenant_id, source_system, source_table, source_key) impede duplicação
    await assert.rejects(
      applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
        sourceSystem: "legacy-synthetic",
        importBatchId: batchId,
        inspectionRows: rows,
        yardTemplateId: ctx.templateId,
        yardTemplateVersion: 1,
        componentMap: ctx.componentIds,
      }),
      /Unique constraint|duplicate/i,
      "replay com mesmo source_key colide no unique",
    );

    // Mas com batchId diferente, também colide (o unique é por tenant+origem). O lote existe de
    // verdade: a recusa tem de vir da chave de origem, nunca de uma FK de lote inexistente.
    await assert.rejects(
      applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
        sourceSystem: "legacy-synthetic",
        importBatchId: await h.newBatch(ctx.tenantId),
        inspectionRows: rows,
        yardTemplateId: ctx.templateId,
        yardTemplateVersion: 1,
        componentMap: ctx.componentIds,
      }),
      /Unique constraint|duplicate/i,
      "replay com mesmo source_key colide independente do batchId",
    );

    // "Não duplica" medido no banco: três chamadas, uma run, uma resposta e um mapa só.
    assert.equal(await h.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 1, "replay não duplica run");
    assert.equal(await h.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } }), 1, "replay não duplica resposta");
    assert.equal(await h.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }), 1, "replay não duplica mapa");
  });

  // ── T-04: erro forçado → transação inteira recua ──

  test("B-LEG-M02-15a T-04: falha no meio da transação → nada gravado", async () => {
    const h = await harness();
    const ctx = await h.prepare("t04");

    // A primeira linha projeta run + resposta + mapa; a ÚLTIMA resposta da segunda linha aponta
    // para um componente que não existe, e a FK (tenant_id, component_id) recusa. O que já foi
    // gravado está DENTRO da mesma transação: sem atomicidade sobraria run/mapa parcial (A4).
    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
      { vi_id: 2, vi_es: "S", vi_data: "15/06/2023", vi_km: "2000", vi_item1: "S", vi_item2: "N", _source_table: "vistoria1" },
    ];
    const componentMap = { ...ctx.componentIds, vi_item2: randomUUID() };

    await assert.rejects(
      applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
        sourceSystem: "legacy-synthetic",
        importBatchId: ctx.importBatchId,
        inspectionRows: rows,
        yardTemplateId: ctx.templateId,
        yardTemplateVersion: 1,
        componentMap,
      }),
      /foreign key|uuid|invalid input/i,
      "componente inexistente na última resposta causa erro",
    );

    // NADA foi gravado (atomicidade)
    const runs = await h.admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } });
    assert.equal(runs, 0, "nenhuma run gravada após falha");

    const answers = await h.admin.checklistRunAnswer.count({ where: { tenant_id: ctx.tenantId } });
    assert.equal(answers, 0, "nenhuma resposta gravada após falha");

    const maps = await h.admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } });
    assert.equal(maps, 0, "nenhum map gravado após falha");
  });

  // ── T-06: isolamento entre tenants ──

  test("B-LEG-M02-15a T-06: tenant A não vaza para tenant B", async () => {
    const h = await harness();
    const ctxA = await h.prepare("t06a");
    const ctxB = await h.prepare("t06b");

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    await applyLegacyM02Inspections(h.role.client as PrismaClient, ctxA.tenantId, {
      sourceSystem: "legacy-synthetic",
      importBatchId: ctxA.importBatchId,
      inspectionRows: rows,
      yardTemplateId: ctxA.templateId,
      yardTemplateVersion: 1,
      componentMap: ctxA.componentIds,
    });

    // Tenant A tem dados
    assert.equal(await h.admin.checklistRun.count({ where: { tenant_id: ctxA.tenantId } }), 1);
    assert.equal(await h.admin.legacyInspectionMap.count({ where: { tenant_id: ctxA.tenantId } }), 1);

    // Tenant B não tem nada
    assert.equal(await h.admin.checklistRun.count({ where: { tenant_id: ctxB.tenantId } }), 0);
    assert.equal(await h.admin.checklistRunAnswer.count({ where: { tenant_id: ctxB.tenantId } }), 0);
    assert.equal(await h.admin.legacyInspectionMap.count({ where: { tenant_id: ctxB.tenantId } }), 0);
  });

  test("B-LEG-M02-15a T-06: role NOSUPERUSER NOBYPASSRLS não lê outro tenant via RLS", async () => {
    const h = await harness();
    const ctxA = await h.prepare("t06rlsa");
    const ctxB = await h.prepare("t06rlsb");
    const ctxC = await h.prepare("t06rlsc");

    const rows = [
      { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S", _source_table: "vistoria1" },
    ];

    for (const ctx of [ctxA, ctxC]) {
      await applyLegacyM02Inspections(h.role.client as PrismaClient, ctx.tenantId, {
        sourceSystem: "legacy-synthetic",
        importBatchId: ctx.importBatchId,
        inspectionRows: rows,
        yardTemplateId: ctx.templateId,
        yardTemplateVersion: 1,
        componentMap: ctx.componentIds,
      });
    }

    // Postura do papel: nem superusuário, nem BYPASSRLS.
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    // Sob o contexto de A, o papel vê o mapa de A — e só o de A (C também tem dado).
    const visibleA = await withTenantRls(h.role.client as PrismaClient, ctxA.tenantId, (tx) =>
      tx.legacyInspectionMap.findMany(),
    );
    assert.equal(visibleA.length, 1, "contexto de A devolve o mapa de A");
    assert.ok(visibleA.every((m) => m.tenant_id === ctxA.tenantId), "RLS filtra para tenant A");

    const visibleC = await withTenantRls(h.role.client as PrismaClient, ctxC.tenantId, (tx) =>
      tx.legacyInspectionMap.findMany(),
    );
    assert.equal(visibleC.length, 1, "contexto de C devolve o mapa de C");
    assert.ok(visibleC.every((m) => m.tenant_id === ctxC.tenantId), "RLS filtra para tenant C");

    // Sob o contexto de B, que não recebeu projeção, nada aparece.
    const visibleB = await withTenantRls(h.role.client as PrismaClient, ctxB.tenantId, (tx) =>
      tx.legacyInspectionMap.findMany(),
    );
    assert.deepEqual(visibleB, [], "contexto de B não vê mapa de A nem de C");

    // Sem contexto nenhum, o FORCE ROW LEVEL SECURITY devolve zero linha (a política casa com NULL).
    assert.deepEqual(
      await h.role.client.legacyInspectionMap.findMany(),
      [],
      "sem GUC de organização, RLS forçado não devolve nada",
    );

    // Escrita cruzada é recusada pela política, e a leitura cruzada não apaga nada do vizinho.
    await assert.rejects(
      withTenantRls(h.role.client as PrismaClient, ctxB.tenantId, (tx) =>
        tx.legacyInspectionMap.create({
          data: {
            tenant_id: ctxA.tenantId,
            source_system: "legacy-synthetic",
            source_table: "vistoria1",
            source_key: "cross-tenant",
            epoch: "y2023",
            vehicle_kind: "CAR",
            direction: "E",
            import_batch_id: ctxA.importBatchId,
          },
        }),
      ),
    );
    const deleted = await withTenantRls(h.role.client as PrismaClient, ctxB.tenantId, (tx) =>
      tx.legacyInspectionMap.deleteMany({ where: { tenant_id: ctxA.tenantId } }),
    );
    assert.equal(deleted.count, 0, "deleteMany cruzado não atinge o vizinho");
    assert.equal(
      await h.admin.legacyInspectionMap.count({ where: { tenant_id: ctxA.tenantId } }),
      1,
      "o mapa de A sobrevive à tentativa cruzada",
    );
  });
}

// ── Helpers ──

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  // Arnês das suítes irmãs (tests/legacy-import-rls-db.test.ts, tests/legacy-import-idempotency-db.test.ts):
  // o 2º argumento de createEphemeralRole é a CONNECTION STRING do ambiente. A fixture cria o papel
  // NOSUPERUSER NOBYPASSRLS dentro do withRoleCatalogLock e devolve { roleName, client, drop } — não
  // existe opção de criar organização, e um objeto no lugar da URL vira new URL("[object Object]").
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  const created: string[] = [];

  // O mapa carrega FK tenant-first para o lote: um batchId inventado estouraria em 23503 e o teste
  // passaria a provar a FK em vez da propriedade que ele nomeia.
  async function newBatch(tenantId: string): Promise<string> {
    const batch = await withTenantRls(admin, tenantId, (tx) =>
      tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId,
          source_snapshot: "synthetic-snapshot",
          extractor_version: "extractor-v1",
          transformer_version: "transformer-v1",
          dictionary_version: "dictionary-v1",
          scope: "inspection",
        },
      }),
    );

    return batch.id;
  }

  // Cada subteste recebe organização, template e lote PRÓPRIOS: as contagens são absolutas por
  // organização e a chave única de origem (tenant+source_system+source_table+source_key) não
  // colide entre subtestes.
  async function prepare(tag: string) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({
      data: { name: `Vistoria M02 ${tag} ${suffix}`, slug: `m0215a-${tag}-${suffix}` },
    });
    created.push(tenant.id);

    const { templateId, componentIds } = await createSyntheticTemplate(admin, tenant.id);
    const importBatchId = await newBatch(tenant.id);

    return { tenantId: tenant.id, templateId, componentIds, importBatchId };
  }

  return { admin, role, prepare, newBatch, tenantIds: (): string[] => [...created] };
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
          component_key: key,
          label: `Item ${key}`,
          // 'select' não existe no CHECK checklist_template_components_type_check; a forma canônica
          // de S/N/A é single_choice (tests/b-leg-m02-01-yard-checklists.test.ts:103).
          type: "single_choice",
          required: false,
          config: { options: ["S", "N", "A"] },
          validation_rules: {},
          visibility_rules: {},
          order_index: itemKeys.indexOf(key),
        },
      });
      componentIds[key] = comp.id;
    }

    return { templateId: template.id, componentIds };
  });
}
