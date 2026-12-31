// B-LEG-M06-06 (06b · retrato) — o servidor grava o retrato dos DOIS termos do leilão no dia do ato, com
// PostgreSQL real sob papel NOSUPERUSER/NOBYPASSRLS e SESSÃO REAL (JWT). Prova de banco do mandato:
// (1) TRANSAÇÃO ÚNICA: com o INSERT da trilha negado (REVOKE), a emissão do termo responde erro e NADA fica
//     gravado (zero documento, zero impressão, zero trilha); devolvido o GRANT, a mesma rota grava documento +
//     payload.snapshot + impressão + trilha juntos (molde medido: b-leg-m08-06-print-atomicity-db.test.ts).
// (2) ORGANIZAÇÃO E PÁTIO ALHEIOS: processo de outra organização e processo de pátio fora do alcance do ator
//     recebem o mesmo 404 process_not_found, sem nenhum efeito (D-DONO-2712-TERMOS-LEILAO + recorte F06/06-0).
// (3) REEMISSÃO: a liberação usa o retrato congelado da retirada mesmo na primeira impressão e na nova versão.
//     O compromisso ganha novo retrato na reemissão e preserva a versão antiga (CA4/CA5). O retirante do termo de
//     liberação sai do retrato CONGELADO da autorização (party_snapshot), nunca do cadastro vivo.
// A impressão do termo de liberação também exercita a migração 20270110135800_allow_auction_release_term_print
// (CHECK process_document_prints_type_chk): sem ela, o INSERT da impressão falha 23514.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, withRoleCatalogLock, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaRetrato!1";

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };

// Instantes FIXOS semeados: o retrato gravado é comparado campo a campo contra estes literais.
const ENTRADA_VEICULO = "2026-09-01T10:00:00.000Z";
const AUTORIZADO_EM = "2026-12-19T12:00:00.000Z";

const esperadoLiberacao = (releasedAt: string) => ({
  legalName: "Matriz Teste Guarda de Veículos Ltda.",
  matrixDocument: "11222333000181",
  address: "Rua da Filial, 100 - Bairro Filial - Cidade Filial - PR",
  phone: "(41) 3000-0000",
  email: "contato@filial.invalid",
  logo: null,
  timeZone: "America/Sao_Paulo",
  releasedAt,
  auctioneerName: "Leiloeiro Oficial Teste",
  retriever: { name: "Retirante Congelado", document: "98765432100", foreign: false, phone: "41988887777" },
  transport: { modality: "TOWED", plate: "REB1234", carrierName: null },
  vehicle: {
    enteredAt: ENTRADA_VEICULO, origin: null, drv: "DRV-123", type: null, plate: "ABC1D23",
    brand: "FIAT", model: "UNO 1.0", color: "BRANCA", chassis: "9BWZZZ000XX000000",
    renavam: "0000111122223", ownerName: "Proprietário Original", ownerDocument: null,
  },
  yard: { street: "Rodovia do Pátio", number: "500", complement: null, district: "Distrito Pátio", city: "Cidade do Pátio", state: "PR" },
});

const ESPERADO_COMPROMISSO_SEM_SIGNED_AT = {
  legalName: "Matriz Teste Guarda de Veículos Ltda.",
  matrixDocument: "11222333000181",
  address: "Rua da Filial, 100 - Bairro Filial - Cidade Filial - PR",
  phone: "(41) 3000-0000",
  email: "contato@filial.invalid",
  logo: null,
  timeZone: "America/Sao_Paulo",
  signer: {
    name: "Arrematante Um", document: "11122233344", street: "Rua do Arrematante", number: "77",
    complement: null, district: "Bairro Arrematante", city: "Cidade Arrematante", state: "PR",
  },
  byProxy: false,
  vehicle: { brand: "FIAT", model: "UNO 1.0", plate: "ABC1D23" },
  yard: { city: "Cidade do Pátio", state: "PR" },
};

if (!connectionString) {
  test("b-leg-m06-06-term-snapshot-db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const databaseName = `retrato_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let baseUrl = "";
  let tenantId = "";
  let tenantB = "";
  let yard1 = "";
  let yard2 = "";
  let chefe: Person;
  let operador: Person;
  let retratoRetirada: ReturnType<typeof esperadoLiberacao>;
  let patio1: Person;
  let semPessoal: Person;
  let procFull = "";   // rodada SOLD + autorização + ato de retirada gravado (os dois termos nascem dele)
  let procYard2 = "";  // processo do pátio 2 (fora do alcance de patio1)
  let procB = "";      // processo da organização B (alheia)
  let winnerPartyId = "";
  let collectorPartyId = "";
  let releaseDocumentId = "";
  let commitmentDocumentId = "";

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  const docsCount = (tid: string, processId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tid, processId)
      .then((rows) => rows[0]!.n);
  const printsCount = (tid: string, processId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM process_document_prints WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tid, processId)
      .then((rows) => rows[0]!.n);
  const partyLogs = (userId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid AND actor_id = $2::uuid`, tenantId, userId)
      .then((rows) => rows[0]!.n);
  const storedPayload = (processId: string, documentId: string, version: number) =>
    query<{ payload: any }>(
      `SELECT payload FROM impound_process_documents
       WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND document_id = $3::uuid AND version = $4`,
      tenantId, processId, documentId, version)
      .then((rows) => rows[0]!.payload);

  before(async () => {
    const { createPgAdapter, createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaClient } = await import("@prisma/client");
    rootAdmin = createPrismaClient(connectionString);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const env = { ...process.env, DATABASE_URL: targetUrl };
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });

    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent", JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      JWT_EXPIRES_IN: "60m",
    });
    admin = createPrismaClient(targetUrl);
    role = await createEphemeralRole(admin, targetUrl, (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    servers.push(createApp(new PrismaCoreSaasService(
      new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
      c,
    )).listen(0, "127.0.0.1"));
    baseUrl = await getBaseUrl(servers.at(-1)!);

    // ── semente: organização com módulo patios, matriz (timbre), dois pátios, processo arrematado e retirado ──
    const slug = `retrato-${randomUUID().slice(0, 8)}`;
    tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const legalParty = await one(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
       VALUES ($1::uuid, 'COMPANY', 'Matriz Teste Guarda de Veículos Ltda.', 'CNPJ', '11222333000181', 'CONFIRMED', true) RETURNING id`, tenantId);
    await run(`UPDATE tenants SET legal_party_id = $2::uuid WHERE id = $1::uuid`, tenantId, legalParty);
    const branch = await one(
      `INSERT INTO branches (tenant_id, name, code, street, number, district, city, state, phone, company_email)
       VALUES ($1::uuid, 'Filial Pátio', 'F1', 'Rua da Filial', '100', 'Bairro Filial', 'Cidade Filial', 'PR', '(41) 3000-0000', 'contato@filial.invalid') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    yard1 = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, timezone, financial_account_id,
                          street, address_number, address_neighborhood, address_city, address_state)
       VALUES ($1::uuid, $2::uuid, 'Pátio Leilão', 'Rua 1', 'America/Sao_Paulo', $3::uuid,
               'Rodovia do Pátio', '500', 'Distrito Pátio', 'Cidade do Pátio', 'PR') RETURNING id`, tenantId, branch, account);
    yard2 = await one(
      `INSERT INTO yards (tenant_id, name, address, timezone, financial_account_id, branch_id)
       VALUES ($1::uuid, 'Pátio Alheio', 'Rua 2', 'America/Sao_Paulo', $2::uuid, $3::uuid) RETURNING id`, tenantId, account, branch);
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`, tenantId);

    chefe = await person("Chefe Patio", ["tenant_admin"]);
    operador = await person("Operador Retirada", ["tenant_admin"]);
    patio1 = await person("Chefe Patio Um", ["tenant_admin"], { scopeType: "YARD", yardId: () => yard1 });
    semPessoal = await person("Sem Pessoal", ["tenant_admin"]);
    await deny(semPessoal, "parties:read_personal");

    procFull = await seedAuthorizedProcess(profile, yard1, chefe);
    procYard2 = await seedBareProcess(profile, yard2);

    // Organização alheia com o próprio processo.
    const slugB = `retrato-b-${randomUUID().slice(0, 8)}`;
    tenantB = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slugB);
    const profileB = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, 'Perfil B', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`, tenantB);
    procB = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
                                      status, entered_at, custody_seq_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade B', true, 'Sem placa', 'AUCTION_CLOSED', now(), 0) RETURNING id`, tenantB, profileB);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
    }
  });

  async function person(
    name: string,
    roles: readonly string[],
    scope: { scopeType: "ORGANIZATION" } | { scopeType: "YARD"; yardId: () => string } = { scopeType: "ORGANIZATION" },
  ): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    if (scope.scopeType === "ORGANIZATION") {
      await run(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', NULL, $2::uuid, $2::uuid)`, tenantId, userId);
    } else {
      await run(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`, tenantId, userId, scope.yardId());
    }
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tid: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tid }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId, userId, email, name };
  }

  async function deny(who: Person, key: string): Promise<void> {
    const inserted = await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética (teste M06-06 retrato)', $2::uuid, $2::uuid
       FROM permissions WHERE key = $3`, tenantId, who.userId, key);
    assert.equal(inserted, 1, `deny de ${key} requer a chave no catálogo provisionado`);
  }

  /** Processo pronto para a retirada pela rota, com venda, autorização e leiloeiro da rodada. */
  async function seedAuthorizedProcess(profile: string, yardId: string, recordedBy: Person): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified,
                                      vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, vehicle_chassis,
                                      vehicle_renavam, owner_name, removal_document_number,
                                      status, entered_at, frozen_at, custody_seq_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', false,
               'ABC1D23', 'FIAT', 'UNO 1.0', 'BRANCA', '9BWZZZ000XX000000',
               '0000111122223', 'Proprietário Original', 'DRV-123',
               'AUCTION_CLOSED', $4, now() - interval '2 days', 0) RETURNING id`, tenantId, profile, yardId, ENTRADA_VEICULO);
    const saleId = await one(
      `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, recorded_by)
       VALUES ($1::uuid, $2::uuid, 1, 'SOLD', 'Arrematante 01', 9500.00, $3::uuid) RETURNING id`, tenantId, processId, recordedBy.userId);

    winnerPartyId = await one(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
       VALUES ($1::uuid, 'PERSON', 'Arrematante Um', 'CPF', '11122233344', 'CONFIRMED', true) RETURNING id`, tenantId);
    await run(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, number, neighborhood, city, state, phone, is_current)
       VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'test', 'Rua do Arrematante', '77', 'Bairro Arrematante', 'Cidade Arrematante', 'PR', '41977776666', true)`,
      tenantId, winnerPartyId);
    const winnerRoleId = await one(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'AUCTION_WINNER', '{}'::jsonb, 'AUCTION_PICKUP') RETURNING id`, tenantId, processId, winnerPartyId);
    // A retirada exige a pessoa do arrematante confirmada na venda.
    await run(
      `INSERT INTO auction_sale_winner_versions (tenant_id, process_id, sale_id, party_id, role_id, reason, recorded_by, recorded_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Arrematante confirmado na venda', $6::uuid, now() - interval '1 day')`,
      tenantId, processId, saleId, winnerPartyId, winnerRoleId, recordedBy.userId);

    // O retirante VIVO difere do retrato CONGELADO da autorização de propósito: o termo de liberação imprime o
    // congelado ('Retirante Congelado'), nunca o cadastro atual ('Retirante Vivo').
    collectorPartyId = await one(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
       VALUES ($1::uuid, 'PERSON', 'Retirante Vivo', 'CPF', '98765432100', 'CONFIRMED', true) RETURNING id`, tenantId);
    const collectorRoleId = await one(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'RECIPIENT', '{}'::jsonb, 'AUCTION_PICKUP') RETURNING id`, tenantId, processId, collectorPartyId);

    await run(
      `INSERT INTO auction_pickup_authorizations (tenant_id, process_id, sold_round, winner_party_id, winner_role_id,
                                                  collector_party_id, collector_role_id, transport_snapshot, party_snapshot,
                                                  restriction_alerts_snapshot, authorized_at, authorized_by, term_template_version)
       VALUES ($1::uuid, $2::uuid, 1, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
               '{"modality":"TOWED","plate":"REB1234"}'::jsonb,
               '{"version":1,"collector":{"displayName":"Retirante Congelado","documentType":"CPF","documentKey":"98765432100","contacts":[{"kind":"PHONE","phone":"41988887777"}]}}'::jsonb,
               '[]'::jsonb, $7, $8::uuid, 'auction-pickup-v1')`,
      tenantId, processId, winnerPartyId, winnerRoleId, collectorPartyId, collectorRoleId, AUTORIZADO_EM, recordedBy.userId);

    const auctioneerId = await one(
      `INSERT INTO official_auctioneers (tenant_id, name, created_by, updated_by)
       VALUES ($1::uuid, 'Leiloeiro Oficial Teste', $2::uuid, $2::uuid) RETURNING id`, tenantId, recordedBy.userId);
    const edictId = await one(
      `INSERT INTO auction_edicts (tenant_id, process_id, round_number)
       VALUES ($1::uuid, $2::uuid, 1) RETURNING id`, tenantId, processId);
    await run(
      `INSERT INTO auction_edict_official_auctioneers (tenant_id, auction_edict_id, official_auctioneer_id, created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid)`, tenantId, edictId, auctioneerId, recordedBy.userId);
    return processId;
  }

  async function seedBareProcess(profile: string, yardId: string): Promise<string> {
    return one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
                                      status, entered_at, custody_seq_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'AUCTION_CLOSED', now(), 0) RETURNING id`, tenantId, profile, yardId);
  }

  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(who)}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  const issue = (processId: string, type: string) => `/impound-processes/${processId}/documents/${type}/issue-and-print`;
  const docs = (processId: string) => `/impound-processes/${processId}/documents`;
  const versions = (processId: string, documentId: string) => `/impound-processes/${processId}/documents/${documentId}/versions`;

  test("B-LEG-M06-06 G1-db: retirada e termo gravam juntos; primeira impressão usa o retrato do ato", async () => {
    const pickup = `/impound-processes/${procFull}/auction/pickup`;
    const state = async () => (await query(
      `SELECT p.status, p.custody_seq_head, p.custody_hash_head,
              (SELECT count(*)::int FROM auction_pickups WHERE tenant_id = p.tenant_id AND process_id = p.id) AS pickups,
              (SELECT count(*)::int FROM process_exits WHERE tenant_id = p.tenant_id AND process_id = p.id) AS exits,
              (SELECT count(*)::int FROM custody_events WHERE tenant_id = p.tenant_id AND process_id = p.id) AS events
       FROM impound_processes p WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid`, tenantId, procFull))[0];
    const before = await state();
    await run(`UPDATE yards SET address_city = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, yard1);
    try {
      const denied = await call(operador, "POST", pickup, {});
      assert.equal(denied.status, 409, JSON.stringify(denied.body));
      assert.equal(denied.body.error.reason, "term_snapshot_incomplete");
      assert.match(denied.body.error.message, /yard\.city/);
      assert.deepEqual(await state(), before, "a recusa do retrato reverte retirada, saída e cadeia");
      assert.equal(await docsCount(tenantId, procFull), 0);
      assert.equal(await printsCount(tenantId, procFull), 0);
    } finally {
      await run(`UPDATE yards SET address_city = 'Cidade do Pátio' WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, yard1);
    }

    const recorded = await call(operador, "POST", pickup, {});
    assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
    assert.equal((await state()).status, "TRANSFERRED_OUT");
    const [act] = await query<{ id: string; picked_up_at: Date }>(
      `SELECT id, picked_up_at FROM auction_pickups WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tenantId, procFull);
    assert.ok(act);
    retratoRetirada = esperadoLiberacao(act.picked_up_at.toISOString());
    const [row] = await query<{ document_id: string; payload: any; issued_at: Date }>(
      `SELECT document_id, payload, issued_at FROM impound_process_documents
       WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND document_type = 'AUCTION_RELEASE_TERM' AND version = 1`, tenantId, procFull);
    assert.ok(row, "o retrato existe no banco antes de qualquer impressão");
    releaseDocumentId = row.document_id;
    assert.deepEqual(row.payload, {
      roundNumber: 1, sourceAct: { kind: "AUCTION_PICKUP", id: act.id }, snapshot: retratoRetirada,
    });
    assert.equal(row.issued_at.toISOString(), retratoRetirada.releasedAt);
    const issuanceAudit = await query(
      `SELECT actor_user_id, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND entity_id = $2
       AND action = 'impound.document.auction_release_term.created'`, tenantId, releaseDocumentId);
    assert.deepEqual(issuanceAudit, [{ actor_user_id: operador.userId, metadata: { processId: procFull, pickupId: act.id } }]);
    assert.equal(await printsCount(tenantId, procFull), 0);
    const replay = await call(operador, "POST", pickup, {});
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(await docsCount(tenantId, procFull), 1);
  });

  test("B-LEG-M06-06 T-RDB-RETRATO-01: falha de trilha reverte a impressão e preserva o termo emitido na retirada", async () => {
    await withRoleCatalogLock(admin as any, async (tx) => {
      await tx.$executeRawUnsafe(`REVOKE INSERT ON party_data_access_logs FROM "${role!.roleName}"`);
    });
    try {
      const negado = await call(chefe, "POST", issue(procFull, "AUCTION_RELEASE_TERM"), {});
      assert.equal(negado.status, 400, `trilha negada derruba a impressão (veio ${negado.status}: ${JSON.stringify(negado.body)})`);
      assert.deepEqual(negado.body, { error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Invalid request." } },
        "42501 do driver é erro opaco do tratador comum (contrato medido em b-leg-m08-06-print-atomicity-db)");
      assert.equal(await docsCount(tenantId, procFull), 1, "falha de impressão mantém a versão criada pela retirada");
      assert.equal(await printsCount(tenantId, procFull), 0, "transação abortada: zero impressão");
      assert.equal(await partyLogs(chefe.userId), 0, "transação abortada: zero trilha");
    } finally {
      await withRoleCatalogLock(admin as any, async (tx) => {
        await tx.$executeRawUnsafe(`GRANT INSERT ON party_data_access_logs TO "${role!.roleName}"`);
      });
    }
    const baseLogs = await partyLogs(chefe.userId);
    await run(`UPDATE yards SET address_city = 'Cidade após a retirada' WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, yard1);
    const emitido = await call(chefe, "POST", issue(procFull, "AUCTION_RELEASE_TERM"), {}).finally(() =>
      run(`UPDATE yards SET address_city = 'Cidade do Pátio' WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, yard1));
    assert.equal(emitido.status, 201, JSON.stringify(emitido.body));
    const documento = emitido.body.data.document;
    assert.equal(documento.documentType, "AUCTION_RELEASE_TERM");
    assert.equal(documento.version, 1);
    assert.equal(documento.title, "Termo de liberação de veículo leiloado");
    assert.deepEqual(documento.payload.snapshot, retratoRetirada, "primeira impressão usa o retrato anterior à mudança no cadastro");
    assert.deepEqual(documento.payload.sourceAct, { kind: "AUCTION_PICKUP", id: documento.payload.sourceAct.id });
    assert.equal(documento.payload.roundNumber, 1);
    assert.equal(documento.documentId, releaseDocumentId, "impressão usa o documento já gravado pela retirada");

    // CA3: a impressão deixa linha em process_document_prints (o CHECK aceita o tipo novo — migração 20270110135800).
    assert.equal(await printsCount(tenantId, procFull), 1);
    const [print] = await query<{ document_type: string; with_personal_data: boolean; party_id: string; versioned_document_id: string }>(
      `SELECT document_type, with_personal_data, party_id, versioned_document_id FROM process_document_prints
       WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tenantId, procFull);
    assert.equal(print!.document_type, "AUCTION_RELEASE_TERM");
    assert.equal(print!.with_personal_data, true);
    assert.equal(print!.party_id, collectorPartyId, "dado pessoal da impressão é o retirante PRESO AO ATO");
    const [docRow] = await query<{ id: string }>(
      `SELECT id FROM impound_process_documents WHERE tenant_id = $1::uuid AND document_id = $2::uuid AND version = 1`, tenantId, releaseDocumentId);
    assert.equal(print!.versioned_document_id, docRow!.id, "impressão aponta a versão imutável que prova o conteúdo");

    // Trilha: (a) dado pessoal do arrematante da rodada + log de PII da impressão, na mesma transação.
    assert.equal(await partyLogs(chefe.userId), baseLogs + 2, "trilha do termo + log de PII da impressão");

    // O que está GRAVADO no banco (não só na resposta): retrato inteiro na linha da versão 1.
    const gravado = await storedPayload(procFull, releaseDocumentId, 1);
    assert.deepEqual(gravado.snapshot, retratoRetirada);
    assert.equal(gravado.snapshot.retriever.name, "Retirante Congelado", "retirante sai do retrato congelado da autorização, nunca do cadastro vivo");

    // ── compromisso: mesma transação, retrato montado dos dados do dia ─────────────────────────────────────
    const baseCompLogs = await partyLogs(chefe.userId);
    const compromisso = await call(chefe, "POST", issue(procFull, "AUCTION_COMMITMENT_TERM"), {});
    assert.equal(compromisso.status, 201, JSON.stringify(compromisso.body));
    const snapshotComp = compromisso.body.data.document.payload.snapshot as { signedAt?: string } & Record<string, unknown>;
    assert.equal(typeof snapshotComp.signedAt, "string");
    assert.ok(!Number.isNaN(Date.parse(snapshotComp.signedAt as string)), "signedAt = instante da emissão");
    const { signedAt: _omitido, ...restoComp } = snapshotComp;
    assert.deepEqual(restoComp, ESPERADO_COMPROMISSO_SEM_SIGNED_AT);
    assert.equal(compromisso.body.data.document.payload.winnerRef, "Arrematante 01", "payload base derivado preservado");
    assert.equal(compromisso.body.data.document.payload.soldAmount, "9500.00", "dinheiro lido do gravado, nunca recalculado");
    commitmentDocumentId = compromisso.body.data.document.documentId as string;
    assert.equal(await partyLogs(chefe.userId), baseCompLogs + 1, "trilha (a) do compromisso na mesma transação");
    assert.equal(await printsCount(tenantId, procFull), 2, "impressão do compromisso também deixa linha");
    const gravadoComp = await storedPayload(procFull, commitmentDocumentId, 1);
    const { signedAt: _o2, ...restoGravado } = gravadoComp.snapshot as Record<string, unknown>;
    assert.deepEqual(restoGravado, ESPERADO_COMPROMISSO_SEM_SIGNED_AT);
  });

  test("B-LEG-M06-06 T-RDB-RETRATO-02: organização alheia e pátio fora do alcance recebem o mesmo 404, sem nenhum efeito", async () => {
    // ── outra organização: nem existência vaza ─────────────────────────────────────────────────────────────
    const leituraB = await call(chefe, "GET", docs(procB));
    assert.equal(leituraB.status, 404);
    assert.equal(leituraB.body.error.reason, "process_not_found");
    const emissaoB = await call(chefe, "POST", issue(procB, "AUCTION_RELEASE_TERM"), {});
    assert.equal(emissaoB.status, 404);
    assert.equal(emissaoB.body.error.reason, "process_not_found");
    assert.equal(await docsCount(tenantB, procB), 0, "organização alheia: zero documento");
    assert.equal(await printsCount(tenantB, procB), 0, "organização alheia: zero impressão");

    // ── pátio fora do alcance do ator (escopo YARD no pátio 1; processo no pátio 2): mesmo 404 uniforme ───
    for (const tipo of ["AUCTION_COMMITMENT_TERM", "AUCTION_RELEASE_TERM"]) {
      const recusa = await call(patio1, "POST", issue(procYard2, tipo), {});
      assert.equal(recusa.status, 404, `${tipo}: ${JSON.stringify(recusa.body)}`);
      assert.equal(recusa.body.error.reason, "process_not_found");
    }
    assert.equal(await docsCount(tenantId, procYard2), 0, "pátio alheio: zero documento");
    assert.equal(await printsCount(tenantId, procYard2), 0, "pátio alheio: zero impressão");

    // ── sem as duas chaves: 403 antes do primeiro efeito (mesmo recorte do compromisso, D-DONO-2712) ───────
    const docsAntes = await docsCount(tenantId, procFull);
    const recusa403 = await call(semPessoal, "POST", issue(procFull, "AUCTION_RELEASE_TERM"), { documentId: releaseDocumentId });
    assert.equal(recusa403.status, 403, JSON.stringify(recusa403.body));
    assert.equal(recusa403.body.error.reason, "commitment_term_permission_required");
    assert.equal(await docsCount(tenantId, procFull), docsAntes, "403 não cria versão");
    assert.equal(await printsCount(tenantId, procFull), 2, "403 não imprime");

    // ── controle positivo: o ator com escopo no pátio do processo segue alcançando ─────────────────────────
    const controle = await call(patio1, "GET", docs(procFull));
    assert.equal(controle.status, 200, JSON.stringify(controle.body));
  });

  test("B-LEG-M06-06 T-RDB-RETRATO-03: alterar o cadastro depois da emissão não muda o papel; reemissão gera versão nova e preserva a antiga", async () => {
    const v1Antes = JSON.stringify(await storedPayload(procFull, releaseDocumentId, 1));
    const compV1Antes = JSON.stringify(await storedPayload(procFull, commitmentDocumentId, 1));

    // O cadastro muda DEPOIS da emissão: leiloeiro, pátio, arrematante (nome e cidade do contato).
    await run(`UPDATE official_auctioneers SET name = 'Leiloeiro Retificado' WHERE tenant_id = $1::uuid`, tenantId);
    await run(`UPDATE yards SET address_city = 'Pátio Retificado' WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, yard1);
    await run(`UPDATE parties SET display_name = 'Arrematante Retificado' WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, winnerPartyId);
    await run(`UPDATE party_contacts SET city = 'Cidade Retificada' WHERE tenant_id = $1::uuid AND party_id = $2::uuid`, tenantId, winnerPartyId);

    // ── reimpressão: serve o retrato CONGELADO da versão presa ao ato; nenhuma relida do cadastro ──────────
    const reimpresso = await call(chefe, "POST", issue(procFull, "AUCTION_RELEASE_TERM"), { documentId: releaseDocumentId });
    assert.equal(reimpresso.status, 201, JSON.stringify(reimpresso.body));
    assert.deepEqual(reimpresso.body.data.document.payload.snapshot, retratoRetirada, "papel continua o retrato do dia do ato");
    assert.equal(reimpresso.body.data.document.version, 1, "reimpressão não cria versão");
    assert.equal(await printsCount(tenantId, procFull), 3, "reimpressão deixa nova linha de impressão");

    const v2 = await call(chefe, "POST", versions(procFull, releaseDocumentId), { reason: "Reemissão do termo de liberação" });
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    assert.equal(v2.body.data.version, 2);
    const snapshotV2 = v2.body.data.payload.snapshot;
    assert.deepEqual(snapshotV2, retratoRetirada, "a nova versão usa o retrato da retirada");
    assert.equal(JSON.stringify(await storedPayload(procFull, releaseDocumentId, 1)), v1Antes, "V1 intacta no banco");

    // ── compromisso: o assinante da V2 é a pessoa viva do dia da reemissão; a V1 fica congelada ────────────
    const compV2 = await call(chefe, "POST", versions(procFull, commitmentDocumentId), { reason: "Retificação do arrematante" });
    assert.equal(compV2.status, 201, JSON.stringify(compV2.body));
    assert.equal(compV2.body.data.version, 2);
    const snapshotCompV2 = compV2.body.data.payload.snapshot;
    assert.equal(snapshotCompV2.signer.name, "Arrematante Retificado");
    assert.equal(snapshotCompV2.signer.city, "Cidade Retificada");
    assert.equal(JSON.stringify(await storedPayload(procFull, commitmentDocumentId, 1)), compV1Antes, "V1 do compromisso intacta");

    // ── documento antigo sem retrato continua como está: nada é completado com o cadastro atual ────────────
    const [antigo] = await query<{ id: string; document_id: string }>(
      `INSERT INTO impound_process_documents (tenant_id, document_id, process_id, document_type, title, version, payload, issued_by, issued_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'AUCTION_COMMITMENT_TERM', 'Termo antigo', 1,
               '{"winnerRef":"ARR-ANTIGO","soldAmount":"100.00","roundNumber":9}'::jsonb, $4::uuid, now())
       RETURNING id, document_id`, tenantId, randomUUID(), procFull, chefe.userId);
    const lido = await call(chefe, "GET", `${docs(procFull)}/${antigo!.document_id}`);
    assert.equal(lido.status, 200, JSON.stringify(lido.body));
    assert.equal(lido.body.data.payload.snapshot, undefined, "leitura NÃO completa o documento antigo com retrato");
    assert.equal(lido.body.data.payload.winnerRef, "ARR-ANTIGO");
    const antigoDepois = JSON.stringify(await storedPayload(procFull, antigo!.document_id, 1));
    assert.ok(!antigoDepois.includes("snapshot"), "nada foi gravado no documento antigo");
  });
}
