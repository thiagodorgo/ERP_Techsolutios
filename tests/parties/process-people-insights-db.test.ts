import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";
import express from "express";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { RlsPrismaPartyRepository } from "../../src/modules/parties/party-prisma.repository.js";
import { PartyService } from "../../src/modules/parties/party.service.js";
import { RlsPrismaProcessPartyRoleRepository } from "../../src/modules/parties/process-party-prisma.repository.js";
import { PartyAccessLogError } from "../../src/modules/parties/party.types.js";
import { createProcessPartyRouter } from "../../src/modules/parties/process-party.routes.js";
import { buildPrismaProcessPartyService, ProcessPartyService } from "../../src/modules/parties/process-party.service.js";
import { RlsPrismaImpoundRepository } from "../../src/modules/impound/impound-prisma.repository.js";
import { RlsUserAccessScopeRepository } from "../../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createEphemeralRole, type EphemeralRole } from "../helpers/auth-identity-fixture.js";
import type { PersistentAuthorizationResult } from "../../src/modules/core-saas/services/persistent-authorization.service.js";

// B-LEG-M08-03b (T-11) — insights de pessoas no Postgres, sob papel NOSUPERUSER NOBYPASSRLS.
// Prova contagem ERP escopada por tenant + pátio, historicalCount NULL, média real, recordedByName
// autorizado (M-17) e merge da preferência processFilters preservando partyRegistry (EM-02).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("process-people-insights DB-gated requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let service: ProcessPartyService | undefined;
  let orgA: Org | undefined;
  let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
  let base = "";
  let currentPermissions: PersistentAuthorizationResult["permissions"] = ["impound:read"];

  type Org = {
    readonly tenant: string;
    readonly process1: string;
    readonly process2: string;
    readonly yard2: string;
    readonly party1: string;
    readonly party2: string;
    readonly userFull: string;
    readonly userScoped: string;
  };

  const q = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]) =>
    (await admin.$queryRawUnsafe(sql, ...args)) as T[];

  function appRole(): EphemeralRole {
    if (!role) throw new Error("papel efêmero ausente: o setup não rodou");
    return role;
  }

  function prodService(): ProcessPartyService {
    if (!service) throw new Error("serviço ausente: o setup não rodou");
    return service;
  }

  function currentOrg(): Org {
    if (!orgA) throw new Error("organização ausente: o setup não rodou");
    return orgA;
  }

  async function seedOrg(tag: string): Promise<Org> {
    const slug = `m0803b-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = await q<{ id: string }>(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`,
      slug,
    );
    const [profile] = await q<{ id: string }>(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`,
      tenant.id,
    );
    const branchId = await (await import("../helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
    const [yard1] = await q<{ id: string }>(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Um', 'Endereço Um') RETURNING id::text`,
      tenant.id, branchId,
    );
    const [yard2] = await q<{ id: string }>(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Dois', 'Endereço Dois') RETURNING id::text`,
      tenant.id, branchId,
    );
    const [userFull] = await q<{ id: string }>(
      `INSERT INTO users (tenant_id, name, email, status, ui_preferences)
       VALUES ($1::uuid, $2, $3, 'ACTIVE', $4::jsonb) RETURNING id::text`,
      tenant.id,
      `Gestor ${tag}`,
      `gestor-${slug}@example.invalid`,
      JSON.stringify({ partyRegistry: { kind: "PERSON", filter: "all", pageSize: 25 } }),
    );
    const [userScoped] = await q<{ id: string }>(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'ACTIVE') RETURNING id::text`,
      tenant.id,
      `Operador ${tag}`,
      `operador-${slug}@example.invalid`,
    );
    await q(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, branch_id, yard_id, team_id, jurisdiction_profile_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', NULL, NULL, NULL, NULL, $2::uuid, $2::uuid)`,
      tenant.id,
      userFull.id,
    );
    await q(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, branch_id, yard_id, team_id, jurisdiction_profile_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', NULL, $3::uuid, NULL, NULL, $2::uuid, $2::uuid)`,
      tenant.id,
      userScoped.id,
      yard2.id,
    );

    const now = Date.now();
    const hour = 3_600_000;
    const process1Created = new Date(now - 10 * hour);
    const process2Created = new Date(now - 6 * hour);
    const role1Created = new Date(now - 8 * hour);
    const role2Created = new Date(now - 7 * hour);
    const role3Created = new Date(now - 2 * hour);

    const [process1] = await q<{ id: string }>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), $5::timestamptz) RETURNING id::text`,
      tenant.id,
      profile.id,
      yard1.id,
      `P1${tag}`,
      process1Created,
    );
    const [process2] = await q<{ id: string }>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), $5::timestamptz) RETURNING id::text`,
      tenant.id,
      profile.id,
      yard2.id,
      `P2${tag}`,
      process2Created,
    );
    const [party1] = await q<{ id: string }>(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid, 'PERSON', $2, 'NONE', 'PROVISIONAL') RETURNING id::text`,
      tenant.id,
      `Pessoa Um ${tag}`,
    );
    const [party2] = await q<{ id: string }>(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid, 'PERSON', $2, 'NONE', 'PROVISIONAL') RETURNING id::text`,
      tenant.id,
      `Pessoa Dois ${tag}`,
    );
    const snapshot = JSON.stringify({ displayName: "x", documentType: "NONE", documents: [], contacts: [] });
    await q(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source, created_by, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', $4::jsonb, 'test', $5::uuid, $6::timestamptz)`,
      tenant.id,
      process1.id,
      party1.id,
      snapshot,
      userFull.id,
      role1Created,
    );
    await q(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source, created_by, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'DRIVER', $4::jsonb, 'test', $5::uuid, $6::timestamptz)`,
      tenant.id,
      process1.id,
      party2.id,
      snapshot,
      userFull.id,
      role2Created,
    );
    await q(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source, created_by, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', $4::jsonb, 'test', $5::uuid, $6::timestamptz)`,
      tenant.id,
      process2.id,
      party1.id,
      snapshot,
      userFull.id,
      role3Created,
    );

    return {
      tenant: tenant.id,
      process1: process1.id,
      process2: process2.id,
      yard2: yard2.id,
      party1: party1.id,
      party2: party2.id,
      userFull: userFull.id,
      userScoped: userScoped.id,
    };
  }

  const requestHeaders = (org: Org, user: string) => ({
    "content-type": "application/json",
    "x-tenant-id": org.tenant,
    "x-user-id": user,
    "x-role": "manager",
  });

  async function getJson(path: string, requestHeaders: Record<string, string>) {
    const response = await fetch(`${base}${path}`, { headers: requestHeaders });
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : undefined) as { data?: Array<Record<string, unknown>> } | undefined,
    };
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS + seed de três organizações + rota de insights", async () => {
    role = await createEphemeralRole(admin, connectionString!, (url) => createPrismaClient(url));
    const [who] = (await role.client.$queryRawUnsafe(
      `SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user`,
    )) as Array<{ su: boolean; by: boolean }>;
    assert.deepEqual(who, { su: false, by: false }, "o código roda sob papel sem bypass de RLS");

    orgA = await seedOrg("A");
    await seedOrg("B");
    await seedOrg("C");

    const partiesRepo = new RlsPrismaPartyRepository(role.client);
    service = new ProcessPartyService(
      new RlsPrismaProcessPartyRoleRepository(role.client),
      new PartyService(partiesRepo),
      partiesRepo,
      new RlsPrismaImpoundRepository(role.client),
      new RlsUserAccessScopeRepository(role.client),
    );

    const app = express();
    app.use(express.json());
    app.use((request: express.Request, _response, next) => {
      (request as unknown as { actor?: unknown }).actor = {
        userId: request.header("x-user-id")!,
        tenantId: request.header("x-tenant-id")!,
        email: "test@example.invalid",
        roles: ["manager"],
        authType: "jwt",
      };
      next();
    });
    app.use(
      "/api/v1",
      createProcessPartyRouter(
        async () => prodService(),
        async () => ({
          roles: ["manager"],
          permissions: [...currentPermissions],
          source: "persistent_rbac",
        }),
      ),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address unavailable");
    base = `http://127.0.0.1:${address.port}/api/v1`;
  });

  test("T-FPARTES-R8-DB: falha no registro de acesso desfaz pessoa e vínculo criados no processo", async () => {
    const org = await seedOrg("auditoria");
    const actor = {
      tenantId: org.tenant, userId: org.userFull, roles: ["manager"] as const,
      permissions: ["impound:update", "parties:read_personal"] as const,
    };
    const appClient = appRole().client;
    const unavailableAudit = appClient.$extends({
      query: {
        partyDataAccessLog: {
          create: ({ args, query }) => query({ ...args, data: { ...args.data, purpose: "" } }),
        },
      },
    });
    const broken = await buildPrismaProcessPartyService(unavailableAudit as unknown as PrismaClient);
    const normal = await buildPrismaProcessPartyService(appClient);
    const body = {
      role: "PAYER", display_name: "Pessoa do registro", document_type: "NONE",
      document_absence_reason: "Não apresentado",
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    };
    await assert.rejects(broken.register(actor, org.process2, body), (error: unknown) =>
      error instanceof PartyAccessLogError && /party_data_access_logs_required_chk/.test(String(error.cause)),
    );

    const people = new RlsPrismaPartyRepository(appClient);
    const roles = new RlsPrismaProcessPartyRoleRepository(appClient);
    assert.equal((await people.list({ tenantId: org.tenant, search: body.display_name })).length, 0);
    assert.equal((await roles.findActiveByRole(org.tenant, org.process2, "PAYER")).length, 0);

    const result = await normal.register(actor, org.process2, body);
    const logs = await q<{ actor_id: string; purpose: string }>(
      `SELECT actor_id::text, purpose FROM party_data_access_logs WHERE tenant_id = $1::uuid AND party_id = $2::uuid`,
      org.tenant, result.party.id,
    );
    assert.deepEqual(logs, [{ actor_id: org.userFull, purpose: "process_party_register" }]);
    assert.equal((await roles.findActiveByRole(org.tenant, org.process2, "PAYER"))[0]?.partyId, result.party.id);
  });

  test("T-FPARTESB-SIMULTANEOS-DB: rota confirma o mesmo vínculo e desfaz o recibo se a trilha falhar", async () => {
    const org = await seedOrg("replay");
    const appClient = appRole().client;
    const broken = appClient.$extends({
      query: { partyDataAccessLog: { create: ({ args, query }) => query({ ...args, data: { ...args.data, purpose: "" } }) } },
    });
    const previousService = service;
    const previousPermissions = currentPermissions;
    const body = {
      role: "PAYER", display_name: "Pessoa da repetição", document_type: "NONE",
      document_absence_reason: "Não apresentado", client_action_id: randomUUID(),
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    };
    const send = async (payload: object) => {
      const response = await fetch(`${base}/impound-processes/${org.process2}/parties`, {
        method: "POST", headers: requestHeaders(org, org.userFull), body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    };
    const parties = new RlsPrismaPartyRepository(appClient);
    const roles = new RlsPrismaProcessPartyRoleRepository(appClient);
    try {
      currentPermissions = ["impound:update", "parties:read_personal"];
      service = await buildPrismaProcessPartyService(broken as unknown as PrismaClient);
      assert.equal((await send(body)).status, 500);
      assert.equal((await parties.list({ tenantId: org.tenant, search: body.display_name })).length, 0);
      assert.equal((await roles.findActiveByRole(org.tenant, org.process2, "PAYER")).length, 0);

      service = await buildPrismaProcessPartyService(appClient);
      const [first, second] = await Promise.all([send(body), send(body)]);
      assert.equal(first.status, 201);
      assert.deepEqual(first, second);
      assert.equal((await send({ ...body, display_name: "Conteúdo diferente" })).status, 409);
      assert.equal((await parties.list({ tenantId: org.tenant, search: body.display_name })).length, 1);
      assert.equal((await roles.findActiveByRole(org.tenant, org.process2, "PAYER")).length, 1);
      assert.deepEqual(await q<{ purpose: string }>(
        "SELECT purpose FROM party_data_access_logs WHERE tenant_id = $1::uuid AND party_id = $2::uuid",
        org.tenant, first.body.data.partyId,
      ), [{ purpose: "process_party_register" }]);
    } finally {
      service = previousService;
      currentPermissions = previousPermissions;
    }
  });

  test("T-FPARTESBB-RETRATO-DB: POST, reenvio e GET devolvem pessoa e retrato com máscara integral", async () => {
    const org = await seedOrg("short-document");
    const previousService = service;
    const previousPermissions = currentPermissions;
    const path = `/impound-processes/${org.process2}/parties`;
    const headers = requestHeaders(org, org.userFull);
    const body = {
      role: "PAYER", display_name: "Pessoa de teste", document_type: "FOREIGN", document: "72",
      documents: [{ type: "RG", value: "8", source: "operator" }],
      contacts: [{ kind: "PHONE", phone: "239", source: "operator" }],
      procuracao_reference: "27", client_action_id: randomUUID(),
    };
    const send = async () => {
      const response = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    try {
      currentPermissions = ["impound:read", "impound:update"];
      service = await buildPrismaProcessPartyService(appRole().client);
      const first = await send();
      assert.equal(first.status, 201, JSON.stringify(first.body));
      const { party, snapshot } = first.body.data;
      for (const data of [party, snapshot]) {
        assert.equal(data.document, "**");
        assert.equal(data.documents[0]?.value, "*");
        assert.equal(data.contacts[0]?.phone, "***");
      }
      assert.equal(snapshot.procuracaoReference, "**");
      assert.deepEqual(await send(), first);
      const listed = await getJson(path, headers);
      assert.equal(listed.status, 200);
      const entry = listed.body?.data?.find((row) => row.id === first.body.data.id);
      assert.deepEqual(entry?.party, party);
      assert.deepEqual(entry?.snapshot, snapshot);
    } finally {
      service = previousService;
      currentPermissions = previousPermissions;
    }
  });

  test("insights: contagem escopada por tenant/pátio, histórico NULL e média real", async () => {
    const org = currentOrg();
    const actorFull = { tenantId: org.tenant, userId: org.userFull, roles: ["manager"] as const, permissions: ["impound:read", "parties:read_personal"] as const };
    const actorScoped = { tenantId: org.tenant, userId: org.userScoped, roles: ["manager"] as const, permissions: ["impound:read"] as const };

    const routePath = `/impound-processes/${org.process1}/parties/insights`;
    currentPermissions = ["impound:read", "parties:read_personal"];
    const full = await getJson(routePath, requestHeaders(org, org.userFull));
    assert.equal(full.status, 200, JSON.stringify(full.body));
    const rows = full.body?.data ?? [];
    const p1 = rows.find((row) => row.partyId === org.party1);
    const p2 = rows.find((row) => row.partyId === org.party2);
    assert.ok(p1, "uma entrada por pessoa distinta do processo");
    assert.ok(p2, "todas as pessoas do processo têm linha de insight");
    assert.equal(p1.erpCount, 2, "Pessoa Um tem papéis em 2 processos da organização");
    assert.equal(p1.historicalCount, null, "historicalCount é NULL até a virada (M14)");
    assert.equal(p1.avgRoleDelayHours, 3, "média real (2h e 4h)");
    assert.equal(p2.erpCount, 1);
    assert.equal(p2.historicalCount, null);
    assert.equal(p2.avgRoleDelayHours, 3);

    const scoped = await prodService().insights(actorScoped, org.process2);
    const scopedP1 = scoped.find((row) => row.partyId === org.party1);
    assert.equal(scopedP1?.erpCount, 1, "escopo YARD restringe aos processos do pátio 2 (papel no pátio 1 não conta)");
    assert.equal(scopedP1?.avgRoleDelayHours, 4);
    assert.ok(!scoped.some((row) => row.partyId === org.party2), "o pátio 2 só tem a Pessoa Um");
  });

  test("insights: processo de outro pátio responde 404 sem revelar partyId (03ba-FX)", async () => {
    const org = currentOrg();

    currentPermissions = ["impound:read"];
    const crossYard = await getJson(`/impound-processes/${org.process1}/parties/insights`, requestHeaders(org, org.userScoped));
    assert.equal(crossYard.status, 404, JSON.stringify(crossYard.body));
    assert.ok(!JSON.stringify(crossYard.body ?? {}).includes("partyId"), "404 não revela partyId nem contagem");

    const ownYard = await getJson(`/impound-processes/${org.process2}/parties/insights`, requestHeaders(org, org.userScoped));
    assert.equal(ownYard.status, 200, JSON.stringify(ownYard.body));
    assert.ok(Array.isArray(ownYard.body?.data), "200 devolve a lista de insights");
  });

  test("recordedByName autorizado e merge processFilters preserva partyRegistry", async () => {
    const org = currentOrg();
    const partiesPath = `/impound-processes/${org.process1}/parties`;

    currentPermissions = ["impound:read"];
    const masked = await getJson(partiesPath, requestHeaders(org, org.userFull));
    assert.equal(masked.status, 200);
    assert.equal(masked.body?.data?.[0]?.recordedByName, null, "sem parties:read_personal não há nome de quem registrou");

    currentPermissions = ["impound:read", "parties:read_personal"];
    const licensed = await getJson(partiesPath, requestHeaders(org, org.userFull));
    assert.equal(licensed.status, 200);
    assert.equal(licensed.body?.data?.[0]?.recordedByName, "Gestor A", "parties:read_personal autoriza o nome");

    await new RlsPrismaPartyRepository(appRole().client).saveProcessFilters(org.tenant, org.userFull, { personGap: "missing_owner" });
    const [preference] = await q<{ ui_preferences: { partyRegistry?: Record<string, unknown>; processFilters?: Record<string, unknown> } }>(
      `SELECT ui_preferences FROM users WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      org.tenant,
      org.userFull,
    );
    assert.ok(preference?.ui_preferences?.partyRegistry, "partyRegistry preservado no merge");
    assert.deepEqual(preference.ui_preferences.processFilters, { personGap: "missing_owner" });
  });

  test("processFilters: Começar do zero limpa a preferência no Prisma", async () => {
    const org = currentOrg();
    const repo = new RlsPrismaPartyRepository(appRole().client);

    await repo.saveProcessFilters(org.tenant, org.userScoped, { personGap: "missing_owner" });
    assert.deepEqual(await repo.getProcessFilters(org.tenant, org.userScoped), { personGap: "missing_owner" });

    await repo.saveProcessFilters(org.tenant, org.userScoped, {});
    assert.deepEqual(await repo.getProcessFilters(org.tenant, org.userScoped), {});

    const [row] = await q<{ ui_preferences: { processFilters?: unknown } }>(
      `SELECT ui_preferences FROM users WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      org.tenant,
      org.userScoped,
    );
    assert.deepEqual(row.ui_preferences.processFilters, {}, "processFilters fica vazio após Começar do zero");
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin.$disconnect();
  });
}
