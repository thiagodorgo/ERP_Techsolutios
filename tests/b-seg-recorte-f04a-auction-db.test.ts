import "./fixtures/legacy-m01/prisma-mode.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { env } from "../src/config/env.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

// B-SEG-RECORTE-PATIO F04a corte 2: reciclagem direta ligada para as rotas reclassify-* chegarem ao portão de
// alcance (a trava global não tem dado de processo; desligada, o 404 uniforme não é alcançável nessas duas rotas).
env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
env.AUCTION_DIRECT_RECYCLING_ENABLED = true;

test("T-F04a-DB/eligibility: a rota protege o processo antes da transição", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do banco descartável é obrigatória");
  const admin = createPrismaClient(url);
  let server: Server | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    const q = async <T>(sql: string, ...args: unknown[]) => await admin.$queryRawUnsafe<T[]>(sql, ...args);
    const one = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(sql, ...args))[0]!.id;
    const tag = randomUUID().slice(0, 8);
    const email = (label: string) => [`f04a-${label}-${tag}`, "example.invalid"].join("@");
    const tenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `f04a-${tag}`);
    const otherTenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `f04a-other-${tag}`);
    const branch = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F04a',$2) RETURNING id::text", tenant, `F${tag}`);
    const yardA = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant, branch);
    const yardB = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio B','Rua B') RETURNING id::text", tenant, branch);
    const branchOther = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F04a',$2) RETURNING id::text", otherTenant, `F${tag}`);
    const yardOther = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio C','Rua C') RETURNING id::text", otherTenant, branchOther);
    const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04a','PUBLIC_AGREEMENT') RETURNING id::text", tenant);
    const profileOther = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04a','PUBLIC_AGREEMENT') RETURNING id::text", otherTenant);
    const makeProcess = async (t: string, p: string, y: string, suffix: string) => one("INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade F04a',true,'Teste','ACTIVE_CUSTODY',now()) RETURNING id::text", t, p, y, `F04${suffix}${tag}`);
    const a = await makeProcess(tenant, profile, yardA, "A");
    const b = await makeProcess(tenant, profile, yardB, "B");
    const other = await makeProcess(otherTenant, profileOther, yardOther, "C");
    const roleId = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F04a','TENANT') RETURNING id::text", tenant);
    // impound:read entra pelo corte 3 (T-F04a-DB/settlement): a porta GET .../auction/settlement o exige, e o admin
    // sem concessão (noScope) precisa dele para ATRAVESSAR a trava de área e bater no portão do serviço (404 uniforme).
    for (const key of ["auction:manage", "auction:record_result", "auction:appraise", "auction:reclaim", "impound:transition", "impound:read"]) {
      const permission = await ensurePermission(admin as never, key);
      await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", roleId, permission.id);
    }
    const user = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Ator F04a',$2,'active') RETURNING id::text", tenant, email("user"));
    const unprivileged = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Sem permissão',$2,'active') RETURNING id::text", tenant, email("unprivileged"));
    const noScope = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Sem alcance',$2,'active') RETURNING id::text", tenant, email("noscope"));
    const orgUser = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Organização',$2,'active') RETURNING id::text", tenant, email("org"));
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, user, roleId);
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, noScope, roleId);
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, orgUser, roleId);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)", tenant, user, yardA);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant, orgUser);
    const orgNoPerm = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Organização sem permissão',$2,'active') RETURNING id::text", tenant, email("orgnoperm"));
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant, orgNoPerm);
    role = await createEphemeralRole(admin, url);
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/auth/index.js"), import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: user, tenant_id: tenant, email: email("user"), roles: ["tenant_admin"] });
    const unprivilegedToken = await signAccessToken({ user_id: unprivileged, tenant_id: tenant, email: email("unprivileged"), roles: ["tenant_admin"] });
    const noScopeToken = await signAccessToken({ user_id: noScope, tenant_id: tenant, email: email("noscope"), roles: ["tenant_admin"] });
    const orgToken = await signAccessToken({ user_id: orgUser, tenant_id: tenant, email: email("org"), roles: ["tenant_admin"] });
    const orgNoPermToken = await signAccessToken({ user_id: orgNoPerm, tenant_id: tenant, email: email("orgnoperm"), roles: ["tenant_admin"] });
    const request = async (id: string, accessToken = token) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction/eligibility`, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: "{}" });
      return { status: response.status, body: await response.json() };
    };
    const snapshot = async () => ({
      processes: await q("SELECT id::text,status,updated_at FROM impound_processes WHERE id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      charges: await q("SELECT id::text,process_id::text FROM process_charges WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      events: await q("SELECT id::text,process_id::text FROM custody_events WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
    });
    const before = await snapshot();
    const denied = await Promise.all([b, other, randomUUID()].map((id) => request(id)));
    for (const result of denied) assert.equal(result.status, 404, JSON.stringify(result.body));
    assert.deepEqual(denied[0]!.body, denied[1]!.body);
    assert.deepEqual(denied[0]!.body, denied[2]!.body);
    assert.deepEqual(await snapshot(), before);
    const forbidden = await request(a, unprivilegedToken);
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
    const withoutScope = await request(a, noScopeToken);
    assert.equal(withoutScope.status, 404, JSON.stringify(withoutScope.body));
    assert.deepEqual(withoutScope.body, denied[0]!.body);
    assert.deepEqual(await snapshot(), before);
    const own = await request(a);
    assert.equal(own.status, 409, JSON.stringify(own.body));
    assert.notEqual((own.body as { error?: { reason?: string } }).error?.reason, "process_not_found");
    const organization = await request(b, orgToken);
    assert.equal(organization.status, 409, JSON.stringify(organization.body));

    // ── T-F04a-DB/ações (corte 2): as 14 rotas de ação do processo protegem o processo antes de qualquer efeito. ──
    // As 14 rotas de ação ainda são área FECHADA da trava por área: quem não vê a empresa inteira recebe
    // 403 area_needs_whole_company antes do portão. No app, o portão é medido por quem a trava deixa passar sem
    // alcance gravado (administrador sem concessão): 404 idêntico para pátio A, pátio B, outra organização e id
    // inexistente, sem escrita. O recorte pátio A × pátio B é medido pelo serviço da fábrica de produção, no mesmo
    // papel sem bypass. O corpo {} recusa em validação/guarda para quem alcança, nunca em alcance.
    const routes = ["edicts", "reclassify-scrap", "reclassify-unrecoverable", "attempts", "appraisal", "prep", "lot", "sale", "close", "default", "reclaim", "deserted", "relot", "withdraw-settled"] as const;
    const methods = {
      edicts: "registerEdict", "reclassify-scrap": "reclassifyScrap", "reclassify-unrecoverable": "reclassifyUnrecoverable",
      attempts: "recordAttempt", appraisal: "setAppraisal", prep: "prepareForAuction", lot: "lotForAuction", sale: "recordSale",
      close: "closeAuction", default: "defaultAuction", reclaim: "reclaim", deserted: "recordDesertedAfterLot",
      relot: "relotForResale", "withdraw-settled": "withdrawSettled",
    } as const;
    const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
    const service = (await createDefaultAuctionService()) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    // Avaliar sem rodada agora usa a rodada livre; o corpo inválido continua provando o portão antes da validação.
    const invalidActionBody = (route: string) => route === "appraisal" ? { round_number: 0 } : {};
    const direct = async (id: string, route: (typeof routes)[number]) => {
      try {
        await service[methods[route]]!.call(service, { tenantId: tenant, userId: user }, id, invalidActionBody(route));
        return { status: 200, error: {} as Record<string, unknown> };
      } catch (caught) {
        const error = caught as { statusCode?: number; code?: string; reason?: string; message?: string };
        return { status: error.statusCode ?? 500, error: { code: error.code, reason: error.reason, message: error.message } as Record<string, unknown> };
      }
    };
    const post = async (id: string, route: string, accessToken: string) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction/${route}`, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: JSON.stringify(invalidActionBody(route)) });
      return { status: response.status, body: (await response.json()) as { error?: { reason?: string } } };
    };
    const actionSnapshot = async () => ({
      processes: await q("SELECT id::text,status,updated_at FROM impound_processes WHERE id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      charges: await q("SELECT id::text,process_id::text FROM process_charges WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      events: await q("SELECT id::text,process_id::text FROM custody_events WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      edicts: await q("SELECT id::text,process_id::text FROM auction_edicts WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      attempts: await q("SELECT id::text,process_id::text FROM auction_attempts WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
    });
    for (const route of routes) {
      const before = await actionSnapshot();
      for (const id of [a, b, other]) {
        const closed = await post(id, route, token);
        assert.equal(closed.status, 403, `${route}: ${JSON.stringify(closed.body)}`);
        assert.equal(closed.body.error?.reason, "area_needs_whole_company", `${route}: trava por área`);
      }
      const denied = await Promise.all([a, b, other, randomUUID()].map((id) => post(id, route, noScopeToken)));
      for (const result of denied) {
        assert.equal(result.status, 404, `${route} (sem alcance): ${JSON.stringify(result.body)}`);
        assert.equal(result.body.error?.reason, "process_not_found", route);
        assert.deepEqual(result.body, denied[0]!.body, `${route}: sem alcance, sempre a mesma resposta`);
      }
      const outside = [await direct(b, route), await direct(other, route), await direct(randomUUID(), route)];
      for (const result of outside) {
        assert.equal(result.status, 404, `${route} (serviço, fora do pátio): ${JSON.stringify(result.error)}`);
        assert.equal(result.error.reason, "process_not_found", route);
        assert.deepEqual(result.error, outside[0]!.error, `${route}: pátio B, outra organização e inexistente idênticos`);
      }
      const forbidden = await post(a, route, orgNoPermToken);
      assert.equal(forbidden.status, 403, `${route}: ${JSON.stringify(forbidden.body)}`);
      assert.notEqual(forbidden.body.error?.reason, "area_needs_whole_company", `${route}: 403 de permissão`);
      assert.deepEqual(await actionSnapshot(), before, `${route}: pedidos recusados não escrevem`);
      const own = await direct(a, route);
      assert.ok([400, 409, 422].includes(own.status), `${route} (pátio A): ${own.status} ${JSON.stringify(own.error)}`);
      assert.notEqual(own.error.reason, "process_not_found", `${route} (pátio A)`);
      const organization = await post(b, route, orgToken);
      assert.ok([400, 409, 422].includes(organization.status), `${route} (organização): ${organization.status} ${JSON.stringify(organization.body)}`);
      assert.notEqual(organization.body.error?.reason, "process_not_found", `${route} (organização)`);
      assert.deepEqual(await actionSnapshot(), before, `${route}: a recusa de negócio com corpo {} não escreve`);
    }

    // ── T-F04a-DB/settlement (corte 3 · P-F04A-LIQUIDACAO-SEM-RECORTE): as QUATRO portas da liquidação (get,
    // distribute, claim-balance, revert-funset) aplicam a MESMA verificação de processo e protegem o processo ANTES
    // de ler a liquidação, calcular o saldo, validar o destinatário ou transitar o estado. As rotas estão na área
    // FECHADA leilao-por-processo: HTTP com ator só-YARD recebe 403 area_needs_whole_company ANTES do serviço; o
    // portão do serviço é medido por chamada DIRETA da fábrica de produção (papel sem superusuário/bypass) e por
    // HTTP com admin sem concessão gravada (atravessa a trava como empresa-inteira e bate no portão → 404 uniforme).
    // Fora do alcance ≡ outra organização ≡ id inexistente: o MESMO corpo, sem escrita em nenhuma tabela tocada.
    const { createDefaultAuctionSettlementService } = await import("../src/modules/auction/auction.settlement.service.js");
    const settlement = (await createDefaultAuctionSettlementService()) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const settlementDoors = [
      { route: "settlement", method: "GET", door: "get" },
      { route: "settlement", method: "POST", door: "distribute" },
      { route: "settlement/claim-balance", method: "POST", door: "claimBalance" },
      { route: "settlement/revert-funset", method: "POST", door: "revertToFunset" },
    ] as const;
    const directSettlement = async (door: string, id: string) => {
      const who = { tenantId: tenant, userId: user };
      try {
        if (door === "get") await settlement.get(who, id);
        else if (door === "distribute") await settlement.distribute(who, id, {});
        else if (door === "claimBalance") await settlement.claimBalance(who, id, {});
        else await settlement.revertToFunset(who, id);
        return { status: 200, error: {} as Record<string, unknown> };
      } catch (caught) {
        const error = caught as { statusCode?: number; code?: string; reason?: string; message?: string };
        return { status: error.statusCode ?? 500, error: { code: error.code, reason: error.reason, message: error.message } as Record<string, unknown> };
      }
    };
    const httpSettlement = async (method: string, route: string, id: string, accessToken: string) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction/${route}`, { method, headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
      return { status: response.status, body: (await response.json()) as { error?: { reason?: string } } };
    };
    const settlementSnapshot = async () => ({
      settlements: await q("SELECT id::text,status,updated_at FROM settlements WHERE tenant_id = $1::uuid ORDER BY id", tenant),
      allocations: await q("SELECT id::text,settlement_id::text,order_seq,amount FROM settlement_allocations WHERE tenant_id = $1::uuid ORDER BY id", tenant),
      events: await q("SELECT id::text,process_id::text,type FROM custody_events WHERE tenant_id = $1::uuid ORDER BY id", tenant),
    });
    for (const { route, method, door } of settlementDoors) {
      const before = await settlementSnapshot();
      // HTTP · ator só-YARD (token): a área é FECHADA → 403 area_needs_whole_company antes do serviço.
      const closed = await httpSettlement(method, route, a, token);
      assert.equal(closed.status, 403, `${route}: ${JSON.stringify(closed.body)}`);
      assert.equal(closed.body.error?.reason, "area_needs_whole_company", `${route}: trava por área`);
      // HTTP · admin sem concessão (noScopeToken): atravessa a trava (admin=empresa inteira), o portão do serviço
      // recusa → 404 process_not_found uniforme para pátio A, pátio B, outra organização e id inexistente.
      const denied = await Promise.all([a, b, other, randomUUID()].map((id) => httpSettlement(method, route, id, noScopeToken)));
      for (const result of denied) {
        assert.equal(result.status, 404, `${route} (sem alcance): ${JSON.stringify(result.body)}`);
        assert.equal(result.body.error?.reason, "process_not_found", route);
        assert.deepEqual(result.body, denied[0]!.body, `${route}: sem alcance, sempre a mesma resposta`);
      }
      assert.deepEqual(await settlementSnapshot(), before, `${route}: pedidos recusados não escrevem`);
      // Serviço DIRETO (fábrica de produção, papel sem bypass) · ator YARD A: pátio B, outra organização e
      // inexistente = 404 process_not_found IDÊNTICOS; pátio A atravessa o portão (negócio, nunca process_not_found).
      const outside = [await directSettlement(door, b), await directSettlement(door, other), await directSettlement(door, randomUUID())];
      for (const result of outside) {
        assert.equal(result.status, 404, `${door} (serviço, fora do pátio): ${JSON.stringify(result.error)}`);
        assert.equal(result.error.reason, "process_not_found", door);
        assert.deepEqual(result.error, outside[0]!.error, `${door}: pátio B, outra organização e inexistente idênticos`);
      }
      const own = await directSettlement(door, a);
      assert.notEqual(own.error.reason, "process_not_found", `${door} (pátio A atravessa o portão): ${JSON.stringify(own.error)}`);
      assert.deepEqual(await settlementSnapshot(), before, `${door}: recusas não escrevem`);
      // HTTP · ORGANIZATION (orgToken): atravessa trava + portão; corpo {} recusa em negócio, nunca em alcance.
      const organization = await httpSettlement(method, route, b, orgToken);
      assert.notEqual(organization.body.error?.reason, "process_not_found", `${route} (organização): ${JSON.stringify(organization.body)}`);
      assert.notEqual(organization.body.error?.reason, "area_needs_whole_company", `${route} (organização atravessa a trava)`);
      assert.deepEqual(await settlementSnapshot(), before, `${route}: organização com corpo {} não escreve`);
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});
