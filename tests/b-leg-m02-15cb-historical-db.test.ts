import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import {
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-LEG-M02-15 15cb — GET /api/v1/impound-processes/:processId/checklist-runs devolve `historical`
// por item: true para a vistoria que o mapa do importador (`legacy_inspection_maps`) aponta — A MESMA
// regra que já faz a reabertura responder 409 `legacy_historical_run_read_only` — e false para a
// vistoria comum. É o campo que permite à tela esconder o botão de reabrir sem a leitura do acervo
// (resíduo da pergunta 3 do diário clfechatelasd-2812: quem tem `checklist_runs:reopen` sem
// `legacy_archive:read_yard` via o botão e só descobria no 409).
//
// Molde: tests/b-leg-m02-15c-reopen-db.test.ts (app real no modo prisma + papel efêmero NOSUPERUSER
// NOBYPASSRLS + semente de domínio direto no banco).

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "combustivel", type: "observation", label: "Nivel de combustivel", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-15 15cb · lista com historical no PostgreSQL requer DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";

  const seed: {
    tenantA: string;
    gestorA: string;
    modeloA: string;
    processoA: string;
    batchId: string;
  } = {} as any;

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  function cabecalhos(tenantId: string, userId: string, papel: string): Record<string, string> {
    return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": papel };
  }
  const gestorA = (): Record<string, string> => cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin");

  /** Vistoria nova em andamento pela rota real de execução. */
  async function criarRun(headers: Record<string, string>): Promise<string> {
    const criada = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      method: "POST",
      headers,
      body: { checklistId: seed.modeloA },
    });
    assert.equal(criada.status, 201, `criar vistoria: ${JSON.stringify(criada.body)}`);
    return (criada.body as Json).data.id as string;
  }

  async function vincular(runId: string): Promise<void> {
    await admin.impoundProcessChecklistLink.create({
      data: { tenant_id: seed.tenantA, process_id: seed.processoA, checklist_run_id: runId, link_source: "AUTO" },
    });
  }

  /** SELECT sob RLS com o papel de aplicação (NOSUPERUSER NOBYPASSRLS). */
  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, organização semeada", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;

    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, checklists, linkService, sync] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/checklists/index.js"),
        import("../src/modules/impound/impound.checklist-link.service.js"),
        import("../src/modules/mobile/mobile-checklist-sync.js"),
      ]);
    checklists.resetChecklistRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Hist Lista A ${tag}`, slug: `hist-lista-a-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@histlista.test`, status: "active" } });
    seed.gestorA = gestor.id;

    await admin.userAccessScope.create({
      data: { tenant_id: tenantA.id, user_id: gestor.id, scope_type: "ORGANIZATION", created_by: gestor.id, updated_by: gestor.id },
    });

    const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: gestorA(),
      body: { name: `Vistoria de patio ${tag}`, type: "custom", schema: { vehicleInspectionType: "TRUCK" }, components: COMPONENTES },
    });
    assert.equal(criado.status, 201, `cadastro do modelo: ${JSON.stringify(criado.body)}`);
    const templateId = (criado.body as Json).data.id as string;
    const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${templateId}/publish`, {
      method: "POST",
      headers: gestorA(),
      body: { expectedUpdatedAt: (criado.body as Json).data.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(publicado.status, 200, `publicação do modelo: ${JSON.stringify(publicado.body)}`);
    seed.modeloA = templateId;

    const veiculo = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Caminhao toco", category: "TRUCK" } });
    const [perfil] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantA.id}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantA.id}::uuid, ${perfil!.id}::uuid, ${veiculo.id}::uuid, ${`HL${tag.slice(0, 6)}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    seed.processoA = processo!.id;

    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantA.id, source_snapshot: "vistorias-antigas", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    seed.batchId = batch.id;
  });

  test("a lista do processo diz historical pela mesma regra do 409", async () => {
    // Duas vistorias do mesmo processo: uma COMUM e uma que o mapa do importador aponta (HISTÓRICA).
    const runComum = await criarRun(gestorA());
    const runHistorica = await criarRun(gestorA());
    await vincular(runComum);
    await vincular(runHistorica);
    await admin.legacyInspectionMap.create({
      data: {
        tenant_id: seed.tenantA,
        source_system: "m02",
        source_table: "vistoria",
        source_key: `hist-${randomUUID()}`,
        epoch: "y2023",
        vehicle_kind: "TRUCK",
        direction: "E",
        run_id: runHistorica,
        import_batch_id: seed.batchId,
      },
    });

    const lista = await requestJson(baseUrl, `/api/v1/impound-processes/${seed.processoA}/checklist-runs`, {
      headers: gestorA(),
    });
    assert.equal(lista.status, 200, JSON.stringify(lista.body));
    const items = (lista.body as Json).items as Array<Json>;
    assert.equal(items.length, 2, "as duas vistorias vinculadas aparecem");
    const byId = new Map(items.map((item) => [item.id as string, item]));
    assert.equal(byId.get(runHistorica)?.historical, true, "vistoria com mapa do importador: historical true");
    assert.equal(byId.get(runComum)?.historical, false, "vistoria comum: historical false");

    // A marca da lista é a mesma prova que o 409 lê: o mapa desta organização para esta run.
    const [mapa] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT run_id::text AS run FROM legacy_inspection_maps WHERE tenant_id = ${seed.tenantA}::uuid AND run_id = ${runHistorica}::uuid`,
    )) as Array<{ run: string }>;
    assert.equal(mapa?.run, runHistorica, "o mapa aponta a run marcada como histórica");
  });
}
