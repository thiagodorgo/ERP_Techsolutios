// B-LEG-M02-15c — Postgres 16, papel efêmero NOSUPERUSER NOBYPASSRLS: o GET de vistorias antigas lê o
// mapa histórico PELO VÍNCULO DA RUN COM O PROCESSO e pela organização, no recorte de pátio do ator.
// T-M02-HIST-GET (db, duas épocas com itens S/N/A, km, direção e época 2026 derivada), T-M02-HIST-EMPTY
// (db), 404 uniforme (pátio alheio, organização alheia, inexistente, malformado) e o alvo da mutação
// M-M02-HIST-LINK: duas vistorias válidas da mesma organização em processos distintos — sem o predicado do
// vínculo, a leitura de um processo traria a vistoria excedente do outro.

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";

const actor = (tenantId: string, userId: string): AuthenticatedActor =>
  ({
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["legacy_archive:read", "legacy_archive:read_yard", "impound:read"],
    explicitPermissions: false,
  }) as const;

async function errorShape(run: () => Promise<unknown>): Promise<{ statusCode: number; code: string; reason: string }> {
  try {
    await run();
  } catch (error) {
    if (error && typeof error === "object" && "statusCode" in error && "code" in error && "reason" in error) {
      return {
        statusCode: (error as { statusCode: number }).statusCode,
        code: (error as { code: string }).code,
        reason: (error as { reason: string }).reason,
      };
    }
    throw error;
  }
  throw new Error("esperava erro, mas a chamada resolveu");
}

if (!connectionString) {
  test("B-LEG-M02-15c · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.LOG_LEVEL = "silent";

  type World = {
    readonly tenantA: string;
    readonly tenantB: string;
    readonly yardA1: string;
    readonly yardA2: string;
    readonly branchA1: string;
    readonly userOrgA: string;
    readonly userYardA1: string;
    readonly userBranchA1: string;
    readonly userOrgB: string;
    readonly processA1: string;
    readonly processA2: string;
    readonly processEmpty: string;
    readonly processB: string;
    readonly map1: string;
    readonly map2: string;
    readonly mapA2: string;
    readonly mapOrphan: string;
    readonly mapB: string;
    readonly run1: string;
    readonly run2: string;
  };

  let admin: PrismaClient | undefined;
  let role: EphemeralRole | undefined;
  let worldPromise: Promise<World> | undefined;
  const world = (): Promise<World> => (worldPromise ??= build());

  after(async () => {
    if (!admin) return;
    const w = await worldPromise;
    for (const tenantId of [w.tenantA, w.tenantB]) {
      await admin.impoundProcessChecklistLink.deleteMany({ where: { tenant_id: tenantId } });
      await admin.legacyInspectionMap.deleteMany({ where: { tenant_id: tenantId } });
      await admin.checklistRun.deleteMany({ where: { tenant_id: tenantId } });
      await admin.checklistTemplateComponent.deleteMany({ where: { tenant_id: tenantId } });
      await admin.checklistTemplate.deleteMany({ where: { tenant_id: tenantId } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.user.deleteMany({ where: { tenant_id: tenantId } });
      await admin.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
      await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await admin.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
      await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
    }
    await role?.drop();
    await admin.$disconnect();
  });

  async function build(): Promise<World> {
    admin = createPrismaClient(connectionString!);
    role = await createEphemeralRole(admin, connectionString!);
    const [posture] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
    );
    assert.equal(posture?.rolsuper, false, "papel de aplicação não pode ser superuser");
    assert.equal(posture?.rolbypassrls, false, "papel de aplicação não pode ter BYPASSRLS");

    const tag = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenantA = (await admin.tenant.create({ data: { name: `Vistoria A ${tag}`, slug: `vist-a-${tag}` } })).id;
    const tenantB = (await admin.tenant.create({ data: { name: `Vistoria B ${tag}`, slug: `vist-b-${tag}` } })).id;

    const seedUser = async (tenantId: string, label: string) =>
      withTenantRls(admin!, tenantId, (tx) =>
        tx.user.create({ data: { tenant_id: tenantId, name: `Ator ${label}`, email: `vistorias-${label}-${tag}@example.test` } }),
      );

    const seedBatch = async (tenantId: string, label: string) =>
      withTenantRls(admin!, tenantId, (tx) =>
        tx.legacyImportBatch.create({
          data: {
            tenant_id: tenantId,
            source_snapshot: `synthetic-snapshot-${label}-${tag}`,
            extractor_version: "extractor-v1",
            transformer_version: "transformer-v1",
            dictionary_version: "dictionary-v1",
            scope: "archive",
          },
        }),
      );

    const userOrgA = await seedUser(tenantA, "org-a");
    const userYardA1 = await seedUser(tenantA, "yard-a1");
    const userBranchA1 = await seedUser(tenantA, "branch-a1");
    const userOrgB = await seedUser(tenantB, "org-b");
    const batchA = await seedBatch(tenantA, "a");
    const batchB = await seedBatch(tenantB, "b");

    const branchA1 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.branch.create({ data: { tenant_id: tenantA, name: "Filial A1 sintética", code: `VA1-${tag}` } }),
    ).then((row) => row.id);
    const yardA1 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.yard.create({ data: { tenant_id: tenantA, name: "Pátio A1 sintético", address: "Rua Sintética, 1", branch_id: branchA1 } }),
    ).then((row) => row.id);
    const branchA2 = await insertFilialSql(admin!, tenantA);
    const yardA2 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.yard.create({ data: { tenant_id: tenantA, name: "Pátio A2 sintético", address: "Rua Sintética, 2", branch_id: branchA2 } }),
    ).then((row) => row.id);

    const seedScope = async (tenantId: string, userId: string, scopeType: string, resource: { branch?: string; yard?: string }): Promise<void> => {
      await withTenantRls(admin!, tenantId, (tx) =>
        tx.userAccessScope.create({
          data: {
            tenant_id: tenantId,
            user_id: userId,
            scope_type: scopeType,
            branch_id: resource.branch ?? null,
            yard_id: resource.yard ?? null,
            created_by: userId,
            updated_by: userId,
          },
        }),
      );
    };
    await seedScope(tenantA, userOrgA.id, "ORGANIZATION", {});
    await seedScope(tenantA, userYardA1.id, "YARD", { yard: yardA1 });
    await seedScope(tenantA, userBranchA1.id, "BRANCH", { branch: branchA1 });
    await seedScope(tenantB, userOrgB.id, "ORGANIZATION", {});

    const seedProcess = async (tenantId: string, yardId: string | null, branchId: string | null, label: string): Promise<string> =>
      withTenantRls(admin!, tenantId, async (tx) => {
        const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria ${label} ${tag}` } });
        const profile = await tx.jurisdictionProfile.create({
          data: {
            tenant_id: tenantId,
            name: `Perfil ${label} ${tag}`,
            scope: "PUBLIC_AGREEMENT",
            daily_model: "ROLLING_24H",
            daily_cap: "SIX_MONTHS",
            daily_service_catalog_id: service.id,
          },
        });
        const process = await tx.impoundProcess.create({
          data: {
            tenant_id: tenantId,
            profile_id: profile.id,
            branch_id: branchId,
            yard_id: yardId,
            origin_authority: "Autoridade sintética",
            vehicle_unidentified: true,
            unidentified_reason: "Em identificacao",
            status: "LOTTED",
            entered_at: new Date("2023-04-01T00:00:00.000Z"),
            custody_seq_head: 0,
            regime_scope: "PUBLIC_AGREEMENT",
            regime_owner_notif_days: 10,
            regime_notice_edict_day: 30,
            regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15,
            regime_daily_model: "ROLLING_24H",
            regime_daily_cap: "SIX_MONTHS",
            regime_daily_service_catalog_id: service.id,
            regime_release_requirements: [],
          },
        });
        return process.id;
      });

    const processA1 = await seedProcess(tenantA, yardA1, branchA1, "a1");
    const processA2 = await seedProcess(tenantA, yardA2, null, "a2");
    const processEmpty = await seedProcess(tenantA, yardA1, branchA1, "vazio");
    const processB = await seedProcess(tenantB, null, null, "b");

    // Modelo histórico publicado (o importador da 15a reutiliza modelos publicados; aqui o seed é direto).
    const seedTemplate = async (tenantId: string, label: string) =>
      withTenantRls(admin!, tenantId, async (tx) => {
        const template = await tx.checklistTemplate.create({
          data: {
            tenant_id: tenantId,
            name: `Modelo histórico ${label} ${tag}`,
            description: "Modelo sintético da vistoria do sistema antigo.",
            type: "custom",
            status: "published",
            version: 1,
            schema: { kind: "yard_inspection", vehicleInspectionType: "CAR" },
            published_at: new Date("2026-11-01T00:00:00.000Z"),
          },
        });
        const options = { options: [{ value: "S", label: "Sim" }, { value: "N", label: "Não" }, { value: "A", label: "Avariado" }] };
        const components = [
          { key: "vistoria1.vi_pneu1", type: "single_choice", label: "Pneu dianteiro esquerdo", config: options },
          { key: "vistoria1.vi_pneu2", type: "single_choice", label: "Pneu dianteiro direito", config: options },
          { key: "vistoria1.vi_estepe", type: "single_choice", label: "Estepe", config: options },
          { key: "vistoria1.vi_km", type: "observation", label: "Quilometragem", config: {} },
        ];
        await tx.checklistTemplateComponent.createMany({
          data: components.map((component, orderIndex) => ({
            tenant_id: tenantId,
            template_id: template.id,
            component_key: component.key,
            type: component.type,
            label: component.label,
            required: false,
            order_index: orderIndex,
            config: component.config,
            validation_rules: {},
            visibility_rules: {},
          })),
        });
        const rows = await tx.checklistTemplateComponent.findMany({ where: { tenant_id: tenantId, template_id: template.id } });
        return {
          templateId: template.id,
          componentIdByKey: new Map(rows.map((row) => [row.component_key, row.id])),
        };
      });

    const templateA = await seedTemplate(tenantA, "a");
    const templateB = await seedTemplate(tenantB, "b");

    // Run histórica concluída + vínculo ao processo + respostas (o que o importador da 15a grava).
    const seedRun = async (
      tenantId: string,
      template: { templateId: string; componentIdByKey: Map<string, string> },
      processId: string,
      input: { role: "custody_yard" | "custody_exit"; instant: string; answers: Array<[key: string, value: string]> },
    ): Promise<string> =>
      withTenantRls(admin!, tenantId, async (tx) => {
        const run = await tx.checklistRun.create({
          data: {
            tenant_id: tenantId,
            template_id: template.templateId,
            template_version: 1,
            role: input.role,
            status: "completed",
            related_entity_type: "impound_process",
            related_entity_id: processId,
            started_at: new Date(input.instant),
            completed_at: new Date(input.instant),
          },
        });
        if (input.answers.length > 0) {
          await tx.checklistRunAnswer.createMany({
            data: input.answers.map(([key, value]) => ({
              tenant_id: tenantId,
              run_id: run.id,
              component_id: template.componentIdByKey.get(key)!,
              value,
              metadata: { source: "legacy_import" },
            })),
          });
        }
        await tx.impoundProcessChecklistLink.create({
          data: { tenant_id: tenantId, process_id: processId, checklist_run_id: run.id, link_source: "AUTO" },
        });
        return run.id;
      });

    const run1 = await seedRun(tenantA, templateA, processA1, {
      role: "custody_yard",
      instant: "2022-03-15T17:30:00.000Z",
      answers: [
        ["vistoria1.vi_pneu1", "S"],
        ["vistoria1.vi_pneu2", "N"],
        ["vistoria1.vi_estepe", "A"],
        ["vistoria1.vi_km", "12345"],
      ],
    });
    const run2 = await seedRun(tenantA, templateA, processA1, {
      role: "custody_exit",
      instant: "2026-03-10T17:30:00.000Z",
      answers: [["vistoria1.vi_pneu1", "S"]],
    });
    const runA2 = await seedRun(tenantA, templateA, processA2, {
      role: "custody_yard",
      instant: "2019-05-01T15:00:00.000Z",
      answers: [["vistoria1.vi_pneu2", "S"]],
    });
    const runOrphan = await seedRun(tenantA, templateA, processA2, {
      role: "custody_exit",
      instant: "2020-06-01T15:00:00.000Z",
      answers: [],
    });
    const runB = await seedRun(tenantB, templateB, processB, {
      role: "custody_yard",
      instant: "2021-07-01T15:00:00.000Z",
      answers: [["vistoria1.vi_km", "999"]],
    });

    // Registro histórico de 2026 com data válida: o mapa guarda `undetermined` (CHECK vai até y2025) e a
    // leitura deriva `y2026` (P-M02-15A-EPOCA-2026).
    const record2026 = await withTenantRls(admin!, tenantA, (tx) =>
      tx.historicalRecord.create({
        data: {
          tenant_id: tenantA,
          source_system: SOURCE_SYSTEM,
          source_table: "vistoriacarro",
          source_key: `carro-2026-${tag}`,
          record_class: "historical",
          period_state: "undetermined",
          business_date: new Date("2026-03-10T03:00:00.000Z"),
          payload: {},
          payload_schema_version: "vistoriacarro@1",
          import_batch_id: batchA.id,
        },
      }),
    );
    // Mapa órfão de run (só acervo): nunca aparece na rota do processo.
    const recordOrphan = await withTenantRls(admin!, tenantA, (tx) =>
      tx.historicalRecord.create({
        data: {
          tenant_id: tenantA,
          source_system: SOURCE_SYSTEM,
          source_table: "vistoria1",
          source_key: `orfã-${tag}`,
          record_class: "historical",
          period_state: "closed",
          business_date: new Date("2020-02-01T03:00:00.000Z"),
          payload: {},
          payload_schema_version: "vistoria1@1",
          import_batch_id: batchA.id,
        },
      }),
    );

    const seedMap = async (
      tenantId: string,
      input: {
        sourceTable: string;
        sourceKey: string;
        batchId: string;
        epoch: string;
        vehicleKind: string;
        direction: "E" | "S" | null;
        runId: string | null;
        historicalRecordId: string | null;
      },
    ): Promise<string> =>
      withTenantRls(admin!, tenantId, (tx) =>
        tx.legacyInspectionMap.create({
          data: {
            tenant_id: tenantId,
            source_system: SOURCE_SYSTEM,
            source_table: input.sourceTable,
            source_key: input.sourceKey,
            historical_record_id: input.historicalRecordId,
            run_id: input.runId,
            epoch: input.epoch,
            vehicle_kind: input.vehicleKind,
            direction: input.direction,
            import_batch_id: input.batchId,
          },
        }),
      ).then((row) => row.id);

    const map1 = await seedMap(tenantA, {
      sourceTable: "vistoria1", sourceKey: `k1-${tag}`, batchId: batchA.id,
      epoch: "y2022", vehicleKind: "CAR", direction: "E", runId: run1, historicalRecordId: null,
    });
    const map2 = await seedMap(tenantA, {
      sourceTable: "vistoriacarro", sourceKey: `k2-${tag}`, batchId: batchA.id,
      epoch: "undetermined", vehicleKind: "CAR", direction: "S", runId: run2, historicalRecordId: record2026.id,
    });
    const mapA2 = await seedMap(tenantA, {
      sourceTable: "vistoria1", sourceKey: `k3-${tag}`, batchId: batchA.id,
      epoch: "pre_2020", vehicleKind: "MOTORCYCLE", direction: "E", runId: runA2, historicalRecordId: null,
    });
    const mapOrphan = await seedMap(tenantA, {
      sourceTable: "vistoria1", sourceKey: `orfã-${tag}`, batchId: batchA.id,
      epoch: "y2020", vehicleKind: "CAR", direction: null, runId: null, historicalRecordId: recordOrphan.id,
    });
    const mapB = await seedMap(tenantB, {
      sourceTable: "vistoria1", sourceKey: `kb-${tag}`, batchId: batchB.id,
      epoch: "y2021", vehicleKind: "TRUCK", direction: "S", runId: runB, historicalRecordId: null,
    });

    return {
      tenantA, tenantB, yardA1, yardA2, branchA1,
      userOrgA: userOrgA.id, userYardA1: userYardA1.id, userBranchA1: userBranchA1.id, userOrgB: userOrgB.id,
      processA1, processA2, processEmpty, processB,
      map1, map2, mapA2, mapOrphan, mapB,
      run1, run2,
    };
  }

  async function service(): Promise<LegacyArchiveService> {
    await world();
    const runtime = role!.client;
    const repository = new PrismaLegacyArchiveReadRepository(runtime);
    return new LegacyArchiveService(
      repository,
      async () => { throw new Error("approval não é usado na rota de vistorias antigas"); },
      undefined,
      undefined,
      new RlsUserAccessScopeRepository(runtime),
      repository,
    );
  }

  test("B-LEG-M02-15c T-M02-HIST-GET (db): organization actor reads two epochs with S/N/A items, km, direction and the derived 2026 epoch", async () => {
    const w = await world();
    const data = await (await service()).listProcessInspections(actor(w.tenantA, w.userOrgA), w.processA1);
    assert.deepEqual(Object.keys(data), ["inspections"], "allowlist exclusiva");
    assert.deepEqual(data.inspections, [
      {
        id: w.map1,
        run_id: w.run1,
        epoch: "y2022",
        vehicle_kind: "CAR",
        direction: "E",
        role: "custody_yard",
        completed_at: "2022-03-15T17:30:00.000Z",
        items: [
          { label: "Pneu dianteiro esquerdo", value: "S" },
          { label: "Pneu dianteiro direito", value: "N" },
          { label: "Estepe", value: "A" },
          { label: "Quilometragem", value: "12345" },
        ],
      },
      {
        id: w.map2,
        run_id: w.run2,
        epoch: "y2026",
        vehicle_kind: "CAR",
        direction: "S",
        role: "custody_exit",
        completed_at: "2026-03-10T17:30:00.000Z",
        items: [{ label: "Pneu dianteiro esquerdo", value: "S" }],
      },
    ], "duas épocas em ordem estável, itens na ordem do modelo");
    for (const inspection of data.inspections) {
      assert.deepEqual(Object.keys(inspection), ["id", "run_id", "epoch", "vehicle_kind", "direction", "role", "completed_at", "items"]);
    }
  });

  test("B-LEG-M02-15c (db): yard and branch actors read the inspections of their own process", async () => {
    const w = await world();
    const svc = await service();
    const yardRead = await svc.listProcessInspections(actor(w.tenantA, w.userYardA1), w.processA1);
    assert.deepEqual(yardRead.inspections.map((inspection) => inspection.id), [w.map1, w.map2], "ator de pátio A1 lê o próprio processo");
    const branchRead = await svc.listProcessInspections(actor(w.tenantA, w.userBranchA1), w.processA1);
    assert.deepEqual(branchRead.inspections.map((inspection) => inspection.id), [w.map1, w.map2], "ator da filial A1 lê o processo da filial");
    const orgBOwn = await svc.listProcessInspections(actor(w.tenantB, w.userOrgB), w.processB);
    assert.deepEqual(orgBOwn.inspections.map((inspection) => inspection.id), [w.mapB], "organização B lê o próprio processo");
  });

  test("B-LEG-M02-15c (db): other yard, other organization, unknown and malformed ids answer the identical archive 404", async () => {
    const w = await world();
    const svc = await service();
    const otherYard = await errorShape(() => svc.listProcessInspections(actor(w.tenantA, w.userYardA1), w.processA2));
    assert.deepEqual(otherYard, { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" }, "pátio A2 para ator de A1");

    const otherOrg = await errorShape(() => svc.listProcessInspections(actor(w.tenantB, w.userOrgB), w.processA1));
    assert.deepEqual(otherOrg, otherYard, "organização alheia: corpo idêntico");

    const unknown = await errorShape(() => svc.listProcessInspections(actor(w.tenantA, w.userOrgA), randomUUID()));
    assert.deepEqual(unknown, otherYard, "inexistente: corpo idêntico");

    const malformed = await errorShape(() => svc.listProcessInspections(actor(w.tenantA, w.userOrgA), "nao-e-uuid"));
    assert.deepEqual(malformed, otherYard, "malformado: corpo idêntico");
  });

  test("B-LEG-M02-15c T-M02-HIST-EMPTY (db): reachable process without historical link answers an empty list", async () => {
    const w = await world();
    const data = await (await service()).listProcessInspections(actor(w.tenantA, w.userOrgA), w.processEmpty);
    assert.deepEqual(data, { inspections: [] }, "lista vazia, não 404");
  });

  test("B-LEG-M02-15c M-M02-HIST-LINK (alvo): one process never reads the inspections linked to another process", async () => {
    const w = await world();
    // Duas vistorias válidas da mesma organização em processos distintos (A1 e A2), mais um mapa órfão de
    // run e um mapa de outra organização. Sem o predicado do vínculo run→processo no where do mapa, a
    // leitura de A1 traria a vistoria EXCEDENTE de A2 (e o órgão de mapas sem run), e esta asserção falha.
    const data = await (await service()).listProcessInspections(actor(w.tenantA, w.userOrgA), w.processA1);
    const ids = data.inspections.map((inspection) => inspection.id);
    assert.equal(ids.includes(w.mapA2), false, "vistoria excedente do processo A2 ausente");
    assert.equal(ids.includes(w.mapOrphan), false, "mapa sem run ausente");
    assert.equal(ids.includes(w.mapB), false, "mapa de outra organização ausente");
    assert.deepEqual(ids, [w.map1, w.map2], "exatamente as vistorias vinculadas ao processo lido");
  });
}
