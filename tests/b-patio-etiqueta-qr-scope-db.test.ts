// B-PATIO-ETIQUETA-QR F1 — T-08-db · CA-03 (-db): a etiqueta QR do processo de custódia respeita o recorte
// organização + pátio + autoridade sob RLS real (papel NOSUPERUSER NOBYPASSRLS), na MESMA composição de produção
// (`RlsPrismaImpoundDocumentRepository` + `RlsUserAccessScopeRepository`, concessões lidas de `user_access_scopes`).
// Para cada recorte alheio — processo de outra organização, pátio sem concessão, autoridade fora do alcance — o ator
// não emite (imprime) o código e não resolve (lê) o código emitido por quem tem acesso; a resposta HTTP serializada
// pelo mesmo `sendRouteError` das rotas é idêntica BYTE A BYTE à de um processo que não existe. O banco fica intacto:
// contagem e conteúdo de toda tabela com `tenant_id` das organizações do teste iguais antes e depois das recusas.
// Só dado fictício. Mutação de referência (M-03): trocar `requireScopedProcess` por `requireProcess` deixa este teste
// vermelho nos recortes de pátio e de autoridade.
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { sendRouteError } from "../src/modules/core-saas/routes/http.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundDocumentRepository } from "../src/modules/impound/impound.document-prisma.repository.js";
import { ImpoundDocumentService } from "../src/modules/impound/impound.document.service.js";
import { deriveImpoundQrKey, signImpoundQrCode } from "../src/modules/impound/impound.qr-code.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

const TENANT_A = "0e990001-0000-4000-8000-0000000000a1";
const TENANT_B = "0e990001-0000-4000-8000-0000000000b1";
const IDS = [TENANT_A, TENANT_B];
const BRANCH_A = "0e990001-0002-4000-8000-0000000000a1";
const BRANCH_B = "0e990001-0002-4000-8000-0000000000b1";
const YARD_A1 = "0e990001-0003-4000-8000-0000000000a1";
const YARD_A2 = "0e990001-0003-4000-8000-0000000000a2";
const YARD_B1 = "0e990001-0003-4000-8000-0000000000b1";
const AUTH_A1 = "0e990001-0001-4000-8000-0000000000a1";
const AUTH_A2 = "0e990001-0001-4000-8000-0000000000a2";
const AUTH_B1 = "0e990001-0001-4000-8000-0000000000b1";
const PROC_A1 = "0e990001-0004-4000-8000-0000000000a1"; // pátio A1 · autoridade A1
const PROC_A2 = "0e990001-0004-4000-8000-0000000000a2"; // pátio A2 · autoridade A2
const PROC_B1 = "0e990001-0004-4000-8000-0000000000b1"; // outra organização
const PROC_INEXISTENTE = "0e990001-0004-4000-8000-0000000000ff";
const USER_ORG_A = "0e990001-0005-4000-8000-0000000000a0";
const USER_YARD_A1 = "0e990001-0005-4000-8000-0000000000a1";
const USER_AUTH_A1 = "0e990001-0005-4000-8000-0000000000a2";
const USER_NONE_A = "0e990001-0005-4000-8000-0000000000a3";
const USER_ORG_B = "0e990001-0005-4000-8000-0000000000b0";
const ENTERED = new Date("2026-01-05T12:00:00.000Z");

function actor(tenantId: string, userId: string): ImpoundActorContext {
  return { tenantId, userId, roles: ["manager"], permissions: ["impound:read"] };
}

// A resposta que a rota devolveria: status + corpo JSON, serializados pelo mesmo `sendRouteError` das rotas QR.
async function wire(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    let status = 0;
    let body = "";
    const response = {
      status(code: number) {
        status = code;
        return response;
      },
      json(payload: unknown) {
        body = JSON.stringify(payload);
        return response;
      },
    };
    sendRouteError(response as never, error);
    return `${status} ${body}`;
  }
  return "ACEITO";
}

if (!url) {
  test("B-PATIO-ETIQUETA-QR T-08-db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let service: ImpoundDocumentService;
  const qrKey = deriveImpoundQrKey(env.PORTAL_LOG_SECRET);

  async function clearOwn(): Promise<void> {
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.tenant.deleteMany({ where: { id: { in: IDS } } });
  }

  async function seedTenant(tenantId: string, tag: string, branchId: string, yards: string[], profiles: string[]): Promise<void> {
    await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${tag}`, slug: `patio-etiqueta-qr-${tag}` } });
    for (const [index, profileId] of profiles.entries()) {
      await admin.jurisdictionProfile.create({ data: {
        id: profileId, tenant_id: tenantId, name: `Autoridade fictícia ${tag}${index + 1}`, scope: "PUBLIC_AGREEMENT",
        owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
    }
    await admin.branch.create({ data: { id: branchId, tenant_id: tenantId, name: `Filial fictícia ${tag}`, code: `F-QR-${tag}` } });
    for (const [index, yardId] of yards.entries()) {
      await admin.yard.create({ data: {
        id: yardId, tenant_id: tenantId, branch_id: branchId, name: `Pátio fictício ${tag}${index + 1}`,
        address: `Rua ${tag}${index + 1}`, address_city: "Cidade", address_state: "SP",
      } });
    }
  }

  async function seedProcess(tenantId: string, processId: string, yardId: string, profileId: string, plate: string): Promise<void> {
    await admin.impoundProcess.create({ data: {
      id: processId, tenant_id: tenantId, profile_id: profileId, yard_id: yardId,
      origin_authority: "Autoridade fictícia", vehicle_plate: plate, vehicle_brand: "Marca fictícia",
      vehicle_model: "Modelo fictício", status: "ACTIVE_CUSTODY", entered_at: ENTERED,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
  }

  async function seedUser(tenantId: string, userId: string, tag: string, grant?: { scope_type: string; yard_id?: string; jurisdiction_profile_id?: string }): Promise<void> {
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: `Usuário fictício ${tag}`, email: `qr-${tag}@etiqueta.test`, status: "active" } });
    if (grant) {
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId, ...grant } });
    }
  }

  // Estado de toda tabela com `tenant_id` (mais `tenants`), restrito às duas organizações: contagem + md5 das linhas.
  async function snapshot(): Promise<Record<string, string>> {
    const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`,
    );
    const result: Record<string, string> = {};
    const targets = [...tables.map(({ table_name }) => ({ name: table_name, column: "tenant_id" })), { name: "tenants", column: "id" }];
    for (const { name, column } of targets) {
      const [row] = await admin.$queryRawUnsafe<Array<{ c: number; h: string }>>(
        `SELECT count(*)::int AS c, coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') AS h
           FROM "${name}" t WHERE t."${column}"::text = ANY($1::text[])`,
        IDS,
      );
      result[name] = `${row.c}:${row.h}`;
    }
    return result;
  }

  before(async () => {
    await clearOwn();
    await seedTenant(TENANT_A, "a", BRANCH_A, [YARD_A1, YARD_A2], [AUTH_A1, AUTH_A2]);
    await seedTenant(TENANT_B, "b", BRANCH_B, [YARD_B1], [AUTH_B1]);
    await seedProcess(TENANT_A, PROC_A1, YARD_A1, AUTH_A1, "QRA1A11");
    await seedProcess(TENANT_A, PROC_A2, YARD_A2, AUTH_A2, "QRA2A22");
    await seedProcess(TENANT_B, PROC_B1, YARD_B1, AUTH_B1, "BSENT99");
    await seedUser(TENANT_A, USER_ORG_A, "org-a", { scope_type: "ORGANIZATION" });
    await seedUser(TENANT_A, USER_YARD_A1, "patio-a1", { scope_type: "YARD", yard_id: YARD_A1 });
    await seedUser(TENANT_A, USER_AUTH_A1, "autoridade-a1", { scope_type: "AUTHORITY", jurisdiction_profile_id: AUTH_A1 });
    await seedUser(TENANT_A, USER_NONE_A, "sem-concessao-a");
    await seedUser(TENANT_B, USER_ORG_B, "org-b", { scope_type: "ORGANIZATION" });
    role = await createEphemeralRole(admin, url);
    service = new ImpoundDocumentService(
      new RlsPrismaImpoundDocumentRepository(role.client),
      undefined,
      new RlsUserAccessScopeRepository(role.client),
    );
  });

  after(async () => {
    if (role) await role.drop();
    await clearOwn();
    await admin.$disconnect();
  });

  test("T-08-db · terreno — o papel do teste é NOSUPERUSER NOBYPASSRLS e as tabelas da etiqueta têm RLS forçada", async () => {
    assert.ok(role, "papel efêmero criado");
    const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role!.roleName,
    );
    assert.deepEqual(attrs, { rolsuper: false, rolbypassrls: false });
    const rls = await admin.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relname IN ('impound_processes', 'user_access_scopes') AND relnamespace = 'public'::regnamespace ORDER BY relname`,
    );
    assert.deepEqual(
      rls.map((row) => [row.relname, row.relrowsecurity, row.relforcerowsecurity]),
      [["impound_processes", true, true], ["user_access_scopes", true, true]],
    );
  });

  test("T-08-db · controle positivo — quem tem o recorte emite e resolve a etiqueta", async () => {
    const orgA = actor(TENANT_A, USER_ORG_A);
    for (const processId of [PROC_A1, PROC_A2]) {
      const code = await service.issueQrCode(orgA, processId);
      assert.equal(await service.resolveQrCode(orgA, code), processId);
    }
    const codeA1 = await service.issueQrCode(actor(TENANT_A, USER_YARD_A1), PROC_A1);
    assert.equal(await service.resolveQrCode(actor(TENANT_A, USER_YARD_A1), codeA1), PROC_A1, "pátio concedido passa");
    assert.equal(await service.resolveQrCode(actor(TENANT_A, USER_AUTH_A1), codeA1), PROC_A1, "autoridade concedida passa");
    const codeB1 = await service.issueQrCode(actor(TENANT_B, USER_ORG_B), PROC_B1);
    assert.equal(await service.resolveQrCode(actor(TENANT_B, USER_ORG_B), codeB1), PROC_B1);
  });

  test("T-08-db · organização — ator de A não emite nem resolve a etiqueta de B; resposta = inexistente, byte a byte; banco intacto", async () => {
    const orgA = actor(TENANT_A, USER_ORG_A);
    const codeB1 = await service.issueQrCode(actor(TENANT_B, USER_ORG_B), PROC_B1);
    const codeInexistente = signImpoundQrCode(qrKey, PROC_INEXISTENTE);
    const antes = await snapshot();
    assert.equal(antes.impound_processes.split(":")[0], "3", "a fotografia alcança os processos semeados");
    assert.equal(antes.user_access_scopes.split(":")[0], "4", "a fotografia alcança as concessões semeadas");

    const emitirInexistente = await wire(() => service.issueQrCode(orgA, PROC_INEXISTENTE));
    const emitirDeB = await wire(() => service.issueQrCode(orgA, PROC_B1));
    assert.equal(emitirInexistente, '404 {"error":{"code":"IMPOUND_NOT_FOUND","reason":"process_not_found","message":"Custody process was not found."}}');
    assert.equal(emitirDeB, emitirInexistente, "emitir a etiqueta de B = emitir a de processo inexistente");

    const resolverInexistente = await wire(() => service.resolveQrCode(orgA, codeInexistente));
    const resolverDeB = await wire(() => service.resolveQrCode(orgA, codeB1));
    assert.equal(resolverInexistente, '404 {"error":{"code":"IMPOUND_QR_NOT_FOUND","reason":"qr_process_not_found","message":"QR code does not match any custody process in this organization."}}');
    assert.equal(resolverDeB, resolverInexistente, "resolver o código de B = resolver código de processo inexistente");
    assert.ok(![emitirDeB, resolverDeB].some((body) => body.includes(PROC_B1) || body.includes(TENANT_B) || body.includes("BSENT99")));

    assert.deepEqual(await snapshot(), antes, "contagem e conteúdo das duas organizações intactos");
  });

  test("T-08-db · pátio — pátio sem concessão fica fora: não emite nem resolve; resposta = inexistente, byte a byte; banco intacto", async () => {
    const patioA1 = actor(TENANT_A, USER_YARD_A1);
    const codeA2 = await service.issueQrCode(actor(TENANT_A, USER_ORG_A), PROC_A2);
    const codeInexistente = signImpoundQrCode(qrKey, PROC_INEXISTENTE);
    const antes = await snapshot();

    const emitirInexistente = await wire(() => service.issueQrCode(patioA1, PROC_INEXISTENTE));
    const emitirForaDoPatio = await wire(() => service.issueQrCode(patioA1, PROC_A2));
    assert.match(emitirInexistente, /^404 /);
    assert.equal(emitirForaDoPatio, emitirInexistente, "pátio A2 sem concessão = inexistente");

    const resolverInexistente = await wire(() => service.resolveQrCode(patioA1, codeInexistente));
    const resolverForaDoPatio = await wire(() => service.resolveQrCode(patioA1, codeA2));
    assert.match(resolverInexistente, /^404 /);
    assert.equal(resolverForaDoPatio, resolverInexistente, "código emitido por quem tem acesso não abre fora do pátio");
    assert.ok(![emitirForaDoPatio, resolverForaDoPatio].some((body) => body.includes(PROC_A2) || body.includes(YARD_A2)));

    // fail-closed: sem concessão nenhuma (nem filial legada), nem o próprio pátio passa.
    const semConcessao = actor(TENANT_A, USER_NONE_A);
    assert.equal(await wire(() => service.issueQrCode(semConcessao, PROC_A1)), emitirInexistente);
    const codeA1 = await service.issueQrCode(actor(TENANT_A, USER_ORG_A), PROC_A1);
    assert.equal(await wire(() => service.resolveQrCode(semConcessao, codeA1)), resolverInexistente);

    assert.deepEqual(await snapshot(), antes, "contagem e conteúdo das duas organizações intactos");
  });

  test("T-08-db · autoridade — autoridade fora do alcance fica fora: não emite nem resolve; resposta = inexistente, byte a byte; banco intacto", async () => {
    const autoridadeA1 = actor(TENANT_A, USER_AUTH_A1);
    const codeA2 = await service.issueQrCode(actor(TENANT_A, USER_ORG_A), PROC_A2);
    const codeInexistente = signImpoundQrCode(qrKey, PROC_INEXISTENTE);
    const antes = await snapshot();

    const emitirInexistente = await wire(() => service.issueQrCode(autoridadeA1, PROC_INEXISTENTE));
    const emitirForaDaAutoridade = await wire(() => service.issueQrCode(autoridadeA1, PROC_A2));
    assert.match(emitirInexistente, /^404 /);
    assert.equal(emitirForaDaAutoridade, emitirInexistente, "autoridade A2 fora do alcance = inexistente");

    const resolverInexistente = await wire(() => service.resolveQrCode(autoridadeA1, codeInexistente));
    const resolverForaDaAutoridade = await wire(() => service.resolveQrCode(autoridadeA1, codeA2));
    assert.match(resolverInexistente, /^404 /);
    assert.equal(resolverForaDaAutoridade, resolverInexistente, "código emitido por quem tem acesso não abre fora da autoridade");
    assert.ok(![emitirForaDaAutoridade, resolverForaDaAutoridade].some((body) => body.includes(PROC_A2) || body.includes(AUTH_A2)));

    assert.deepEqual(await snapshot(), antes, "contagem e conteúdo das duas organizações intactos");
  });
}
