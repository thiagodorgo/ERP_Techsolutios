// B-LEG-M02-03c — T-23-db: o RECORTE DE PÁTIO (concessão YARD) na lista, no available e no sync, no
// PostgreSQL 16 REAL sob papel efêmero NOSUPERUSER NOBYPASSRLS, com o app inteiro no modo prisma e TUDO
// pela rota HTTP. Molde: tests/b-leg-m02-03c0-yard-list-state-db.test.ts (arnês da 03c-0).
//
//   · o ator tem UMA concessão YARD (yard_id = P1); filial e UOP das custódias ficam FORA do recorte,
//     para que SÓ o pátio decida;
//   · (1a) GET sem filtro e (1b) GET com entry_inspection_status=none trazem SÓ a custódia de P1, e o
//     total = oráculo SQL sob RLS com o mesmo recorte, nos DOIS caminhos do repositório (findMany/count
//     com buildYardProcessWhere e o SQL de findYardProcessIdsByEntryInspectionStatus);
//   · (2) available da custódia de P2 → 404 process_not_found, com corpo IGUAL ao de um id que nunca
//     existiu e ao da custódia de outra organização;
//   · (3) checklist.yard_run_create de P2 → rejected process_not_found, SELECT antes/depois sem run nem
//     vínculo novos; (4) a mesma ação para P1 → accepted.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";

import {
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "estado_geral", type: "single_choice", label: "Estado geral", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observacao", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-03c · T-23-db no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";

  const seed: {
    tenantA: string; tenantB: string;
    gestorA: string; atorA: string;
    yardP1: string; yardP2: string; branchA: string; uopA: string;
    pP1: string; pP2: string; processoB: string;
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

  async function syncUma(
    headers: Record<string, string>,
    acao: { readonly client_action_id: string; readonly type: string; readonly payload: Json },
  ): Promise<{ readonly status: number; readonly body: Json; readonly recibo: Json; readonly onde: string }> {
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: randomUUID(), actions: [{ ...acao, local_created_at: "2026-12-01T10:00:00.000Z" }] },
    });
    const data = (resposta.body as Json)?.data ?? {};
    for (const onde of ["accepted", "already_applied", "conflicts", "rejected"] as const) {
      const achado = (data[onde] ?? []).find((item: Json) => item.client_action_id === acao.client_action_id);
      if (achado) return { status: resposta.status, body: resposta.body as Json, recibo: achado, onde };
    }
    return { status: resposta.status, body: resposta.body as Json, recibo: {}, onde: "ausente" };
  }

  function acaoYard(clientActionId: string, processId: string) {
    return { client_action_id: clientActionId, type: "checklist.yard_run_create", payload: { processId, phase: "entry" } };
  }

  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  async function vinculosDe(processId: string): Promise<number> {
    return sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_process_checklist_links
        WHERE tenant_id = ${seed.tenantA}::uuid AND process_id = ${processId}::uuid
      `) as Array<{ n: number }>;
      return row!.n;
    });
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, dois pátios e uma concessão YARD", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, (url) => {
      const client = new PrismaClient({ adapter: createPgAdapter(url) });
      return client;
    });
    runtime = role.client;

    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, sync, linkService, checklists] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/mobile/mobile-checklist-sync.js"),
        import("../src/modules/impound/impound.checklist-link.service.js"),
        import("../src/modules/checklists/index.js"),
      ]);
    checklists.resetChecklistRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Patio Escopo A ${tag}`, slug: `escopo-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Patio Escopo B ${tag}`, slug: `escopo-b-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id; seed.tenantB = tenantB.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@escopo.test`, status: "active" } });
    const ator = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Tecnico com Recorte de Patio", email: `ator-${tag}@escopo.test`, status: "active" } });
    seed.gestorA = gestor.id; seed.atorA = ator.id;

    await admin.userAccessScope.create({
      data: { tenant_id: tenantA.id, user_id: gestor.id, scope_type: "ORGANIZATION", created_by: gestor.id, updated_by: gestor.id },
    });

    const veiculoTruckA = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Caminhao toco", category: "TRUCK" } });
    const veiculoB = await admin.vehicleType.create({ data: { tenant_id: tenantB.id, name: "Caminhao B", category: "TRUCK" } });

    const gestorHeaders = cabecalhos(tenantA.id, gestor.id, "tenant_admin");
    const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: gestorHeaders,
      body: { name: `Vistoria de patio TRUCK ${tag}`, type: "custom", schema: { vehicleInspectionType: "TRUCK" }, components: COMPONENTES },
    });
    assert.equal(criado.status, 201, `cadastro do modelo TRUCK: ${JSON.stringify(criado.body)}`);
    const templateId = (criado.body as Json).data.id as string;
    const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${templateId}/publish`, {
      method: "POST",
      headers: gestorHeaders,
      body: { expectedUpdatedAt: (criado.body as Json).data.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(publicado.status, 200, `publicação do modelo TRUCK: ${JSON.stringify(publicado.body)}`);
    await admin.$executeRaw`
      INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active, created_by, updated_by)
      VALUES (${tenantA.id}::uuid, ${templateId}::uuid, 'TRUCK', 'custody_yard', true, ${gestor.id}::uuid, ${gestor.id}::uuid)
    `;

    const branchA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: "Setor das Custodias", code: `SET-${tag}`, kind: "SETOR" } });
    const uopA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: "UOP das Custodias", code: `UOP-${tag}`, kind: "FILIAL" } });
    const yardP1 = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: uopA.id, name: "Patio P1", address: "Endereco do patio P1" } });
    const yardP2 = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: uopA.id, name: "Patio P2", address: "Endereco do patio P2" } });
    seed.branchA = branchA.id; seed.uopA = uopA.id; seed.yardP1 = yardP1.id; seed.yardP2 = yardP2.id;

    // UMA concessão YARD = P1. Filial e UOP NÃO são concedidos: só o pátio decide o recorte.
    await admin.userAccessScope.create({
      data: { tenant_id: tenantA.id, user_id: ator.id, scope_type: "YARD", yard_id: yardP1.id, created_by: gestor.id, updated_by: gestor.id },
    });

    async function perfil(tenantId: string): Promise<string> {
      const [row] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id`) as Array<{ id: string }>;
      return row!.id;
    }
    async function processo(
      tenantId: string,
      profileId: string,
      vehicleTypeId: string,
      plate: string,
      local: { branchId?: string; uopId?: string; yardId?: string } = {},
    ): Promise<string> {
      const [row] = (await admin.$queryRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at, branch_id, uop_id, yard_id)
        VALUES (${tenantId}::uuid, ${profileId}::uuid, ${vehicleTypeId}::uuid, ${plate}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days',
                ${local.branchId ?? null}::uuid, ${local.uopId ?? null}::uuid, ${local.yardId ?? null}::uuid)
        RETURNING id
      `) as Array<{ id: string }>;
      return row!.id;
    }

    const perfilA = await perfil(tenantA.id);
    const perfilB = await perfil(tenantB.id);
    // Mesma filial/UOP nas duas custódias de A; SÓ o pátio difere (P1 dentro, P2 fora do recorte).
    seed.pP1 = await processo(tenantA.id, perfilA, veiculoTruckA.id, `P1${tag.slice(0, 4)}`, { branchId: branchA.id, uopId: uopA.id, yardId: yardP1.id });
    seed.pP2 = await processo(tenantA.id, perfilA, veiculoTruckA.id, `P2${tag.slice(0, 4)}`, { branchId: branchA.id, uopId: uopA.id, yardId: yardP2.id });
    seed.processoB = await processo(tenantB.id, perfilB, veiculoB.id, `BB${tag.slice(0, 4)}`);

    // RLS ENABLE+FORCE nas tabelas que o recorte lê.
    const tabelas = ["impound_processes", "checklist_runs", "impound_process_checklist_links", "checklist_applicability_rules", "yards"];
    const rls = (await runtime.$queryRaw`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${tabelas})
    `) as Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    const porTabela = new Map(rls.map((row) => [row.relname, row]));
    for (const tabela of tabelas) {
      const row = porTabela.get(tabela);
      assert.ok(row, `tabela ${tabela} existe`);
      assert.equal(row!.relrowsecurity, true, `RLS ENABLE em ${tabela}`);
      assert.equal(row!.relforcerowsecurity, true, `RLS FORCE em ${tabela}`);
    }
  });

  test("T-23-db (1a) · GET sem filtro traz só P1 e o total = oráculo SQL do recorte YARD (findMany/count)", async () => {
    const headers = cabecalhos(seed.tenantA, seed.atorA, "field_technician");
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/yard-processes?limit=50", { headers });
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    const data = (resposta.body as Json).data;
    const ids = data.items.map((item: Json) => item.process_id).sort();
    assert.deepEqual(ids, [seed.pP1], "só a custódia do pátio concedido P1");
    const serializado = JSON.stringify(data);
    assert.equal(serializado.includes(seed.pP2), false, "a custódia de P2 não aparece");
    assert.equal(serializado.includes(seed.processoB), false, "a custódia de outra organização não aparece");
    assert.equal(serializado.includes(seed.tenantB), false, "a resposta não carrega o tenant B");

    const oraculo = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_processes
        WHERE tenant_id = ${seed.tenantA}::uuid AND yard_id = ANY(${[seed.yardP1]}::uuid[])
      `) as Array<{ n: number }>;
      return row!.n;
    });
    assert.equal(data.pagination.total, oraculo, "total sem filtro = oráculo SQL com o recorte YARD");
    assert.equal(data.pagination.total, 1);
  });

  test("T-23-db (1b) · GET entry_inspection_status=none traz só P1 e o total = oráculo SQL (caminho SQL do filtro)", async () => {
    const headers = cabecalhos(seed.tenantA, seed.atorA, "field_technician");
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/yard-processes?entry_inspection_status=none&limit=50", { headers });
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    const data = (resposta.body as Json).data;
    const ids = data.items.map((item: Json) => item.process_id).sort();
    assert.deepEqual(ids, [seed.pP1], "só P1, sem vistoria, dentro do pátio concedido");

    const oraculo = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_processes p
        WHERE p.tenant_id = ${seed.tenantA}::uuid
          AND p.yard_id = ANY(${[seed.yardP1]}::uuid[])
          AND NOT EXISTS (
            SELECT 1 FROM impound_process_checklist_links l
            JOIN checklist_runs r ON r.id = l.checklist_run_id AND r.tenant_id = l.tenant_id
            WHERE l.process_id = p.id AND l.tenant_id = p.tenant_id AND r.role = 'custody_yard'
          )
      `) as Array<{ n: number }>;
      return row!.n;
    });
    assert.equal(data.pagination.total, oraculo, "total(none, recorte YARD) = oráculo SQL do caminho filtrado");
    assert.equal(data.pagination.total, 1);
  });

  test("T-23-db (2) · available fora do pátio → 404 process_not_found uniforme (P2, inexistente, outra org)", async () => {
    const headers = cabecalhos(seed.tenantA, seed.atorA, "field_technician");
    async function available(processId: string): Promise<{ status: number; body: Json }> {
      const resposta = await requestJson(baseUrl, `/api/v1/mobile/yard-checklists/${processId}/available?phase=entry`, { headers });
      return { status: resposta.status, body: resposta.body as Json };
    }
    const dentro = await available(seed.pP1);
    assert.equal(dentro.status, 200, `P1 dentro do recorte: ${JSON.stringify(dentro.body)}`);

    const fora = await available(seed.pP2);
    const inexistente = await available(randomUUID());
    const outraOrg = await available(seed.processoB);
    for (const resposta of [fora, inexistente, outraOrg]) {
      assert.equal(resposta.status, 404, JSON.stringify(resposta.body));
      assert.equal(resposta.body.error.reason, "process_not_found");
    }
    assert.deepEqual(fora.body, inexistente.body, "pátio alheio e id inexistente respondem IGUAL");
    assert.deepEqual(fora.body, outraOrg.body, "pátio alheio e organização alheia respondem IGUAL");
  });

  test("T-23-db (3+4) · sync yard_run_create fora do pátio → rejected sem run/vínculo; dentro → accepted", async () => {
    const headers = cabecalhos(seed.tenantA, seed.atorA, "field_technician");

    const antesP2 = await vinculosDe(seed.pP2);
    assert.equal(antesP2, 0, "P2 começa sem vínculo");
    const recusa = await syncUma(headers, acaoYard(`yard-${randomUUID()}`, seed.pP2));
    assert.equal(recusa.onde, "rejected", JSON.stringify(recusa.recibo));
    assert.equal(recusa.recibo.error.reason, "process_not_found");
    const depoisP2 = await vinculosDe(seed.pP2);
    assert.equal(depoisP2, 0, "a recusa NÃO cria vínculo para P2");
    assert.equal(depoisP2, antesP2, "nenhum vínculo novo depois da recusa");

    const aceita = await syncUma(headers, acaoYard(`yard-${randomUUID()}`, seed.pP1));
    assert.equal(aceita.onde, "accepted", JSON.stringify(aceita.recibo));
    assert.ok(aceita.recibo.server_run_id, "P1 dentro do recorte cria a run");
    const depoisP1 = await vinculosDe(seed.pP1);
    assert.equal(depoisP1, 1, "P1 ganha exatamente um vínculo");
  });
}
