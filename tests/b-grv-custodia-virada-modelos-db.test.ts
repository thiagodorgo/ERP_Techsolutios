// B-GRV-VEICULO-CUSTODIA-VIRADA — Postgres 16. Modelos de vistoria do pátio por organização (decisão do dono de
// 18/12, item 3; errata E-CX-02/E-CX-05): as 4 cópias correntes seguem independentes por organização (T-01), e a
// vistoria antiga responde contra a VERSÃO 1 do legado da própria organização, nunca contra a cópia corrente que o
// cliente ajustou, nem contra a de outra organização (T-02). Papel efêmero NOSUPERUSER NOBYPASSRLS no importador;
// dados sintéticos; sem relógio, sem skip.

import "dotenv/config";

import assert from "node:assert/strict";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  cleanupGrvTenants,
  createGrvTenant,
  inspectionRow,
  m02RunnerInput,
  provisionCurrentYardTemplates,
  runnerFor,
  seedImpoundProcess,
  SOURCE_SYSTEM,
  type GrvTenant,
} from "./helpers/grv-custodia-fixture.js";

const connectionString = process.env.DATABASE_URL;

async function templatesOf(admin: PrismaClient, tenantId: string) {
  return admin.checklistTemplate.findMany({
    where: { tenant_id: tenantId },
    include: { components: { orderBy: { order_index: "asc" } } },
    orderBy: { created_at: "asc" },
  });
}

function kindOf(schema: unknown): string | undefined {
  return (schema as { kind?: string } | null)?.kind;
}

function typeOf(schema: unknown): string | undefined {
  return (schema as { vehicleInspectionType?: string } | null)?.vehicleInspectionType;
}

async function seedVehicleMap(client: PrismaClient, tenant: GrvTenant, sourceKey: string, processId: string): Promise<void> {
  await runnerFor(client).repo.putRecordMap(tenant.tenantId, {
    sourceSystem: SOURCE_SYSTEM,
    sourceTable: "veiculos",
    sourceKey,
    targetModel: "ImpoundProcess",
    targetId: processId,
    relationType: "1:1",
    importBatchId: tenant.seedBatchId,
  });
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
  );
  assert.equal(attrs?.rolsuper, false);
  assert.equal(attrs?.rolbypassrls, false);
  return { admin, role, created: [] as string[] };
}

if (!connectionString) {
  test("B-GRV-CUSTODIA-VIRADA modelos · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const rig = await harnessPromise;
    await cleanupGrvTenants(rig.admin, rig.created);
    await rig.role.drop();
    await rig.admin.$disconnect();
  });

  // ── T-01 — cada organização tem as PRÓPRIAS 4 cópias correntes; o ajuste de A fica em A ──
  test("B-GRV T-01: B recebe os próprios 4 modelos de pátio (versão 1 do catálogo) e A mantém o ajuste e o mesmo id", async () => {
    const rig = await harness();
    const tenantA = await createGrvTenant(rig.admin, "t01a", rig.created);
    const tenantB = await createGrvTenant(rig.admin, "t01b", rig.created);

    const provisionedA = await provisionCurrentYardTemplates(rig.admin, tenantA);
    assert.equal(provisionedA.created.length, 4);
    const [carA] = (await templatesOf(rig.admin, tenantA.tenantId)).filter((template) => typeOf(template.schema) === "CAR");
    assert.ok(carA);
    await withTenantRls(rig.admin, tenantA.tenantId, (tx) =>
      tx.checklistTemplate.update({ where: { id: carA.id }, data: { name: "Vistoria do automóvel (ajustada pela organização A)" } }),
    );

    const provisionedB = await provisionCurrentYardTemplates(rig.admin, tenantB);
    assert.deepEqual([...provisionedB.created].sort(), YARD_CHECKLIST_TEMPLATE_DEFINITIONS.map((d) => d.vehicleInspectionType).sort(), "B ganha os 4");
    const templatesB = await templatesOf(rig.admin, tenantB.tenantId);
    assert.equal(templatesB.length, 4, "B com 4 modelos próprios");
    for (const template of templatesB) {
      assert.equal(template.version, 1);
      assert.equal(kindOf(template.schema), "yard_inspection");
      const definition = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((d) => d.vehicleInspectionType === typeOf(template.schema))!;
      assert.deepEqual(template.components.map((c) => c.component_key), definition.components.map((c) => c.key), "componentes do catálogo");
    }

    const templatesA = await templatesOf(rig.admin, tenantA.tenantId);
    const carAfter = templatesA.find((template) => typeOf(template.schema) === "CAR")!;
    assert.equal(carAfter.id, carA.id, "A mantém o mesmo id");
    assert.equal(carAfter.name, "Vistoria do automóvel (ajustada pela organização A)", "A mantém o ajuste");
    const idsA = new Set(templatesA.map((template) => template.id));
    assert.ok(templatesB.every((template) => !idsA.has(template.id)), "nenhum modelo compartilhado entre organizações");

    // Repetir a provisão em A não toca o que existe.
    const again = await provisionCurrentYardTemplates(rig.admin, tenantA);
    assert.equal(again.created.length, 0);
    assert.equal(again.kept.length, 4);
  });

  // ── T-02 — vistoria antiga contra a versão 1 de A, mesmo com a cópia corrente de A sem um componente ──
  test("B-GRV T-02: A remove um componente da cópia corrente; a vistoria antiga importa contra a versão 1 de A, preserva a resposta e não lê B nem altera a cópia corrente", async () => {
    const rig = await harness();
    const tenantA = await createGrvTenant(rig.admin, "t02a", rig.created);
    const tenantB = await createGrvTenant(rig.admin, "t02b", rig.created);
    await provisionCurrentYardTemplates(rig.admin, tenantA);
    await provisionCurrentYardTemplates(rig.admin, tenantB);

    const currentCarA = (await templatesOf(rig.admin, tenantA.tenantId)).find((template) => typeOf(template.schema) === "CAR")!;
    const removed = currentCarA.components.find((component) => component.component_key === "vistoriacarro.vi_painel")!;
    await withTenantRls(rig.admin, tenantA.tenantId, (tx) => tx.checklistTemplateComponent.delete({ where: { id: removed.id } }));
    const currentBefore = (await templatesOf(rig.admin, tenantA.tenantId)).find((template) => template.id === currentCarA.id)!;
    const idsB = new Set((await templatesOf(rig.admin, tenantB.tenantId)).flatMap((template) => [template.id, ...template.components.map((c) => c.id)]));

    const processId = await seedImpoundProcess(rig.admin, tenantA.tenantId, "t02");
    const client = rig.role.client as PrismaClient;
    await seedVehicleMap(client, tenantA, "200", processId);
    const batch = await runnerFor(client).runner.run(
      m02RunnerInput(tenantA.tenantId, [
        { name: "vistoriacarro", rows: [inspectionRow("vistoriacarro", "21", "200", { vi_painel: "S", vi_obs: "VISTORIA ANTIGA COM O PAINEL" })] },
      ]),
    );
    assert.equal(batch.state, "done", "a importação dá certo");
    assert.equal(batch.rows_held, 0n);

    const templatesA = await templatesOf(rig.admin, tenantA.tenantId);
    const baselines = templatesA.filter((template) => kindOf(template.schema) === "yard_inspection_legacy_v1");
    assert.equal(baselines.length, 4, "a versão 1 do legado materializada para os 4 tipos de A");
    const baselineCar = baselines.find((template) => typeOf(template.schema) === "CAR")!;
    assert.equal(baselineCar.status, "archived", "oculta das listas");
    assert.equal(baselineCar.version, 1);
    assert.deepEqual((baselineCar.schema as Record<string, unknown>).legacyBaseline, "v1");

    const map = await rig.admin.legacyInspectionMap.findFirstOrThrow({ where: { tenant_id: tenantA.tenantId, source_table: "vistoriacarro", source_key: "21" } });
    const run = await rig.admin.checklistRun.findFirstOrThrow({ where: { tenant_id: tenantA.tenantId, id: map.run_id! } });
    assert.equal(run.template_id, baselineCar.id, "a run aponta para a versão 1 de A");
    assert.equal(run.template_version, 1);
    assert.equal(run.related_entity_id, processId);
    const answers = await rig.admin.checklistRunAnswer.findMany({ where: { tenant_id: tenantA.tenantId, run_id: run.id } });
    const painel = baselineCar.components.find((component) => component.component_key === "vistoriacarro.vi_painel")!;
    assert.equal(answers.find((answer) => answer.component_id === painel.id)?.value, "S", "a resposta do componente removido da cópia corrente é preservada");
    assert.ok(answers.every((answer) => baselineCar.components.some((component) => component.id === answer.component_id)), "toda resposta em componente da versão 1");
    assert.ok(![run.template_id, ...answers.map((answer) => answer.component_id)].some((id) => idsB.has(id)), "nenhum id de B");

    const currentAfter = (await templatesOf(rig.admin, tenantA.tenantId)).find((template) => template.id === currentCarA.id)!;
    assert.deepEqual(currentAfter, currentBefore, "a cópia corrente de A fica intacta");

    // Repetir não cria outra versão 1.
    await runnerFor(client).runner.run(
      m02RunnerInput(tenantA.tenantId, [
        { name: "vistoriacarro", rows: [inspectionRow("vistoriacarro", "21", "200", { vi_painel: "S", vi_obs: "VISTORIA ANTIGA COM O PAINEL" })] },
      ]),
    );
    assert.equal(
      (await templatesOf(rig.admin, tenantA.tenantId)).filter((template) => kindOf(template.schema) === "yard_inspection_legacy_v1").length,
      4,
      "a versão 1 é materializada uma vez só",
    );
  });
}
