// B-LEG-M06-06 (06b) — T-BDB05-COMPROMISSO: o termo de compromisso do arrematante nas portas HTTP existentes,
// com PostgreSQL real sob papel NOSUPERUSER/NOBYPASSRLS e SESSÃO REAL (JWT). D-DONO-2712-TERMOS-LEILAO + E-03:
// o conteúdo integral (winnerRef + soldAmount) exige o pátio alcançável (F06, pré-existente) E as duas chaves
// (parties:read_personal + reports:money:read); leitura auditada ANTES da entrega — (a) PartyDataAccessLog quando
// existe autorização de retirada da MESMA rodada com winner_party_id; (b) audit_logs (autor, processo, documento,
// motivo — sem nome, documento pessoal nem valor) quando o compromisso é anterior ao vínculo. Falha de gravação
// NÃO libera conteúdo nem deixa efeito (falha fechada). Controle: o termo de reparo mantém a política existente.
// M-COMPROMISSO-ALCADA: sem a exigência de valor, os casos "semDinheiro" abaixo ficam vermelhos.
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
const PASSWORD = "SenhaCompromisso!1";

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };

if (!connectionString) {
  test("b-leg-m06-06-document-version-db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const databaseName = `compromisso_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let baseUrl = "";
  let tenantId = "";
  let yardId = "";
  let chefe: Person;
  let semPessoal: Person;
  let semDinheiro: Person;
  let procA = ""; // rodada SOLD + autorização de retirada da rodada 1 (trilha (a))
  let procB = ""; // rodada SOLD sem autorização (compromisso anterior ao vínculo — trilha (b))
  let documentSeq = 0;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  const docsCount = (processId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tenantId, processId)
      .then((rows) => rows[0]!.n);
  const printsCount = (processId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM process_document_prints WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, tenantId, processId)
      .then((rows) => rows[0]!.n);
  const partyLogs = (userId: string) =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid AND actor_id = $2::uuid`, tenantId, userId)
      .then((rows) => rows[0]!.n);
  const actAudits = () =>
    query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'impound.document.commitment_term.access'`, tenantId)
      .then((rows) => rows[0]!.n);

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

    // ── semente: organização com módulo patios, pátio alcançável, dois processos arrematados ──────────────
    const slug = `compromisso-${randomUUID().slice(0, 8)}`;
    tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const issuer = await one(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
       VALUES ($1::uuid, 'COMPANY', 'Matriz Teste', 'CNPJ', '11222333000181', 'CONFIRMED', true) RETURNING id`, tenantId);
    await run(`UPDATE tenants SET legal_party_id = $2::uuid WHERE id = $1::uuid`, tenantId, issuer);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    yardId = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, timezone, financial_account_id, address_city, address_state)
       VALUES ($1::uuid, $2::uuid, 'Pátio Leilão', 'Rua 1', 'America/Sao_Paulo', $3::uuid, 'Cidade Teste', 'PR') RETURNING id`, tenantId, branch, account);
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`, tenantId);

    chefe = await person("Chefe Patio", ["tenant_admin"]);
    semPessoal = await person("Sem Pessoal", ["tenant_admin"]);
    semDinheiro = await person("Sem Dinheiro", ["tenant_admin"]);
    await deny(semPessoal, "parties:read_personal");
    await deny(semDinheiro, "reports:money:read");

    procA = await seedAuctionProcess(profile, true);
    procB = await seedAuctionProcess(profile, false);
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

  async function person(name: string, roles: readonly string[]): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    await run(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', NULL, $2::uuid, $2::uuid)`, tenantId, userId);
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
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética (teste M06-06)', $2::uuid, $2::uuid
       FROM permissions WHERE key = $3`, tenantId, who.userId, key);
    assert.equal(inserted, 1, `deny de ${key} requer a chave no catálogo provisionado`);
  }

  async function seedAuctionProcess(profile: string, withAuthorization: boolean): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
                                       status, entered_at, frozen_at, custody_seq_head, vehicle_brand, vehicle_model)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Placa adulterada', 'AUCTION_CLOSED',
               now() - interval '90 days', now() - interval '2 days', 0, 'Marca Teste', 'Modelo Teste') RETURNING id`, tenantId, profile, yardId);
    const saleId = await one(
      `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, recorded_by)
       VALUES ($1::uuid, $2::uuid, 1, 'SOLD', 'Arrematante 01', 9500.00, $3::uuid) RETURNING id`, tenantId, processId, chefe.userId);
    documentSeq += 1;
    const cpf = String(documentSeq).padStart(11, "0");
    const partyId = await one(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
       VALUES ($1::uuid, 'PERSON', 'Arrematante Um', 'CPF', $2, 'CONFIRMED', true) RETURNING id`, tenantId, cpf);
    await run(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current)
       VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'test', 'Rua Teste', 'Cidade Teste', 'PR', true)`, tenantId, partyId);
    await run(
      `INSERT INTO auction_sale_winners (tenant_id, sale_id, name, document_type, document_number, recorded_by)
       VALUES ($1::uuid, $2::uuid, 'Arrematante Um', 'CPF', $3, $4::uuid)`, tenantId, saleId, cpf, chefe.userId);
    if (withAuthorization) {
      const roleId = await one(
        `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'AUCTION_WINNER', '{}'::jsonb, 'AUCTION_PICKUP') RETURNING id`, tenantId, processId, partyId);
      await run(
        `INSERT INTO auction_pickup_authorizations (tenant_id, process_id, sold_round, winner_party_id, winner_role_id,
                                                    collector_party_id, collector_role_id, transport_snapshot, party_snapshot,
                                                    restriction_alerts_snapshot, authorized_at, authorized_by, term_template_version)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, $4::uuid, $3::uuid, $4::uuid, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
                 now(), $5::uuid, 'auction-pickup-v1')`, tenantId, processId, partyId, roleId, chefe.userId);
    }
    // Controle do termo de reparo: obrigação de reapresentação semeada nos dois processos.
    const releaseId = await one(
      `INSERT INTO impound_releases (tenant_id, process_id, kind, status, repair_deadline)
       VALUES ($1::uuid, $2::uuid, 'FOR_REPAIR', 'AUTHORIZED', now() + interval '10 days') RETURNING id`, tenantId, processId);
    await run(
      `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, now() + interval '10 days')`, tenantId, processId, releaseId);
    return processId;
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

  const COMMITMENT_TITLE = "Termo de compromisso do arrematante";
  const docs = (processId: string) => `/impound-processes/${processId}/documents`;
  const doc = (processId: string, documentId: string) => `/impound-processes/${processId}/documents/${documentId}`;
  const issue = (processId: string) => `/impound-processes/${processId}/documents/AUCTION_COMMITMENT_TERM/issue-and-print`;

  test("B-LEG-M06-06 T-BDB05-COMPROMISSO: criação/versão pelas portas HTTP — duas chaves gravam com trilha; cada chave ausente é recusada sem efeito", async () => {
    // ── (b) criação no processo SEM autorização: audit_logs com autor, processo, documento e motivo ────────
    const baseAuditB = await actAudits();
    const criouB = await call(chefe, "POST", docs(procB), { documentType: "AUCTION_COMMITMENT_TERM", title: COMMITMENT_TITLE });
    assert.equal(criouB.status, 201, JSON.stringify(criouB.body));
    assert.equal(criouB.body.data.payload.winnerRef, "Arrematante 01");
    assert.equal(criouB.body.data.payload.soldAmount, "9500.00");
    assert.equal(criouB.body.data.payload.snapshot.signer.street, "Rua Teste");
    assert.equal(await docsCount(procB), 1);
    assert.equal(await actAudits(), baseAuditB + 1, "trilha (b) gravada na mesma transação da criação");
    const [auditB] = await query<{ actor_user_id: string; entity: string; entity_id: string; metadata: any }>(
      `SELECT actor_user_id, entity, entity_id, metadata FROM audit_logs
       WHERE tenant_id = $1::uuid AND action = 'impound.document.commitment_term.access' ORDER BY created_at DESC LIMIT 1`, tenantId);
    assert.equal(auditB!.actor_user_id, chefe.userId);
    assert.equal(auditB!.entity, "impound_process_document");
    assert.equal(auditB!.entity_id, criouB.body.data.documentId);
    assert.deepEqual(auditB!.metadata, { processId: procB, purpose: "create" });
    const serialized = JSON.stringify(auditB!.metadata);
    for (const proibido of ["Arrematante", "9500", "winnerRef", "soldAmount"]) {
      assert.ok(!serialized.includes(proibido), `metadado (b) não carrega ${proibido}`);
    }

    // ── (a) criação no processo COM autorização da rodada 1: PartyDataAccessLog como o recibo ──────────────
    const baseParty = await partyLogs(chefe.userId);
    const criouA = await call(chefe, "POST", docs(procA), { documentType: "AUCTION_COMMITMENT_TERM", title: COMMITMENT_TITLE });
    assert.equal(criouA.status, 201, JSON.stringify(criouA.body));
    assert.equal(criouA.body.data.payload.winnerRef, "Arrematante 01");
    assert.equal(await partyLogs(chefe.userId), baseParty + 1, "trilha (a) gravada antes da entrega");
    const [partyLog] = await query<{ party_id: string; field_class: string; purpose: string }>(
      `SELECT p.party_id, p.field_class, p.purpose FROM party_data_access_logs p
       JOIN auction_pickup_authorizations a ON a.tenant_id = p.tenant_id AND a.winner_party_id = p.party_id AND a.process_id = $2::uuid AND a.sold_round = 1
       WHERE p.tenant_id = $1::uuid AND p.actor_id = $3::uuid ORDER BY p.accessed_at DESC LIMIT 1`, tenantId, procA, chefe.userId);
    assert.equal(partyLog!.field_class, "PERSONAL_DATA");
    assert.equal(partyLog!.purpose, "impound_document");
    const docA = criouA.body.data.documentId as string;

    // ── nova versão: chefe grava v2 + trilha; negados → 403 e zero versão nova ─────────────────────────────
    const docsAntes = await docsCount(procA);
    const v2 = await call(chefe, "POST", `${doc(procA, docA)}/versions`, { reason: "Ajuste de rodada" });
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    assert.equal(v2.body.data.version, 2);
    assert.equal(await docsCount(procA), docsAntes + 1);
    assert.equal(await partyLogs(chefe.userId), baseParty + 2);
    for (const negado of [semPessoal, semDinheiro]) {
      const antes = await docsCount(procA);
      const antesTrilha = await partyLogs(negado.userId);
      const recusa = await call(negado, "POST", `${doc(procA, docA)}/versions`, { reason: "Tentativa sem alçada" });
      assert.equal(recusa.status, 403, `${negado.name}: ${JSON.stringify(recusa.body)}`);
      assert.equal(recusa.body.error.reason, "commitment_term_permission_required");
      assert.equal(await docsCount(procA), antes, `${negado.name}: zero versão nova na recusa`);
      assert.equal(await partyLogs(negado.userId), antesTrilha, `${negado.name}: 403 não grava trilha`);
    }

    // ── criação recusada: zero documento novo nas recusas ──────────────────────────────────────────────────
    for (const negado of [semPessoal, semDinheiro]) {
      const antes = await docsCount(procB);
      const antesAudits = await actAudits();
      const recusa = await call(negado, "POST", docs(procB), { documentType: "AUCTION_COMMITMENT_TERM", title: COMMITMENT_TITLE });
      assert.equal(recusa.status, 403, `${negado.name}: ${JSON.stringify(recusa.body)}`);
      assert.equal(recusa.body.error.reason, "commitment_term_permission_required");
      assert.equal(await docsCount(procB), antes, `${negado.name}: zero documento novo na recusa`);
      assert.equal(await actAudits(), antesAudits, `${negado.name}: 403 não grava trilha`);
    }
  });

  test("B-LEG-M06-06 T-BDB05-COMPROMISSO: leituras (coleção/cabeça/histórico) — conteúdo só com as duas chaves e trilha antes da entrega", async () => {
    // ── cabeça: positivo com trilha (a); negados 403 sem trilha e sem conteúdo ─────────────────────────────
    const [docA] = await query<{ document_id: string }>(
      `SELECT document_id FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid
       AND document_type = 'AUCTION_COMMITMENT_TERM' ORDER BY version DESC LIMIT 1`, tenantId, procA);
    const documentId = docA!.document_id;
    const baseParty = await partyLogs(chefe.userId);
    const head = await call(chefe, "GET", doc(procA, documentId));
    assert.equal(head.status, 200, JSON.stringify(head.body));
    assert.equal(head.body.data.payload.winnerRef, "Arrematante 01");
    assert.equal(head.body.data.payload.soldAmount, "9500.00");
    assert.equal(await partyLogs(chefe.userId), baseParty + 1, "cabeça positiva trilha antes de entregar");

    const versions = await call(chefe, "GET", `${doc(procA, documentId)}/versions`);
    assert.equal(versions.status, 200, JSON.stringify(versions.body));
    assert.equal(versions.body.versions[0].payload.soldAmount, "9500.00");
    assert.equal(versions.body.versions[0].payload.winnerRef, undefined);
    assert.equal(await partyLogs(chefe.userId), baseParty + 3, "histórico positivo trilha cada versão");

    for (const negado of [semPessoal, semDinheiro]) {
      const antesTrilha = await partyLogs(negado.userId);
      const headNeg = await call(negado, "GET", doc(procA, documentId));
      assert.equal(headNeg.status, 403, `${negado.name}: ${JSON.stringify(headNeg.body)}`);
      assert.equal(headNeg.body.error.reason, "commitment_term_permission_required");
      assert.ok(!JSON.stringify(headNeg.body).includes("Arrematante"), `${negado.name}: conteúdo ausente na recusa`);
      const versionsNeg = await call(negado, "GET", `${doc(procA, documentId)}/versions`);
      assert.equal(versionsNeg.status, 403, `${negado.name}: ${JSON.stringify(versionsNeg.body)}`);
      assert.equal(await partyLogs(negado.userId), antesTrilha, `${negado.name}: recusa não trilha`);
    }

    // ── coleção mista: metadados seguros para o compromisso, demais documentos preservados ─────────────────
    const colecaoChefe = await call(chefe, "GET", docs(procA));
    assert.equal(colecaoChefe.status, 200, JSON.stringify(colecaoChefe.body));
    const itemChefe = colecaoChefe.body.items.find((item: any) => item.documentType === "AUCTION_COMMITMENT_TERM");
    assert.equal(itemChefe.payload.soldAmount, "9500.00");
    assert.equal(itemChefe.payload.winnerRef, undefined, "a coleção não entrega o nome");

    for (const negado of [semPessoal, semDinheiro]) {
      const antesTrilha = await partyLogs(negado.userId);
      const colecao = await call(negado, "GET", docs(procA));
      assert.equal(colecao.status, 200, `${negado.name}: coleção mista continua 200: ${JSON.stringify(colecao.body)}`);
      const item = colecao.body.items.find((i: any) => i.documentType === "AUCTION_COMMITMENT_TERM");
      assert.equal(item.payload, null, `${negado.name}: compromisso sai com metadados seguros`);
      assert.ok(item.id && item.title && item.version, `${negado.name}: metadados públicos preservados`);
      assert.ok(!JSON.stringify(colecao.body).includes("Arrematante"), `${negado.name}: winnerRef ausente da coleção`);
      assert.equal(await partyLogs(negado.userId), antesTrilha, `${negado.name}: coleção sem conteúdo não trilha`);
    }
  });

  test("G1: coleção e histórico auditam ambas as rodadas entregues", async () => {
    const documentId = randomUUID();
    const inserted = await run(`INSERT INTO impound_process_documents
      (tenant_id, process_id, document_id, document_type, title, version, reason, payload, issued_by, issued_at)
      SELECT tenant_id, process_id, $3::uuid, document_type, title, version, reason,
             CASE WHEN version = 1 THEN jsonb_set(payload, '{roundNumber}', '2'::jsonb) ELSE payload END,
             issued_by, issued_at
      FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid
        AND document_type = 'AUCTION_COMMITMENT_TERM'`, tenantId, procA, documentId);
    assert.equal(inserted, 2);
    for (const [route, field] of [[docs(procA), "items"], [`${doc(procA, documentId)}/versions`, "versions"]] as const) {
      const partyBefore = await partyLogs(chefe.userId);
      const auditBefore = await actAudits();
      const reply = await call(chefe, "GET", route);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const rows = reply.body[field].filter((item: any) => item.documentId === documentId);
      assert.deepEqual(rows.map((item: any) => item.payload.roundNumber), [1, 2]);
      assert.equal(await partyLogs(chefe.userId), partyBefore + (field === "items" ? 3 : 1));
      assert.equal(await actAudits(), auditBefore + 1, "rodada sem autorização gera trilha de ato");
      const [audit] = await query<{ entity_id: string; metadata: any }>(
        `SELECT entity_id, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND entity_id = $2
         AND action = 'impound.document.commitment_term.access' ORDER BY created_at DESC LIMIT 1`, tenantId, documentId);
      assert.equal(audit!.entity_id, documentId);
      assert.deepEqual(audit!.metadata, { processId: procA, purpose: "read" });
    }
  });

  test("B-LEG-M06-06 T-BDB05-COMPROMISSO: emissão e reimpressão — trilha (a), retrato congelado, zero impressão nas recusas", async () => {
    const basePrints = await printsCount(procA);
    const baseDocs = await docsCount(procA);
    const baseParty = await partyLogs(chefe.userId);

    const emissao = await call(chefe, "POST", issue(procA), {});
    assert.equal(emissao.status, 201, JSON.stringify(emissao.body));
    assert.equal(emissao.body.data.document.payload.winnerRef, "Arrematante 01");
    assert.equal(emissao.body.data.document.payload.soldAmount, "9500.00");
    assert.equal(await printsCount(procA), basePrints + 1, "emissão grava a impressão existente");
    assert.equal(await docsCount(procA), baseDocs + 1);
    assert.equal(await partyLogs(chefe.userId), baseParty + 1, "emissão trilha (a) na mesma transação");
    const emittedId = emissao.body.data.document.documentId as string;
    const emittedPayload = emissao.body.data.document.payload;

    const reimpressao = await call(chefe, "POST", issue(procA), { documentId: emittedId });
    assert.equal(reimpressao.status, 201, JSON.stringify(reimpressao.body));
    assert.equal(reimpressao.body.data.document.id, emissao.body.data.document.id, "reimpressão não cria documento");
    assert.deepEqual(reimpressao.body.data.document.payload, emittedPayload, "retrato congelado preservado");
    assert.equal(await printsCount(procA), basePrints + 2, "reimpressão grava a trilha de impressão existente");
    assert.equal(await docsCount(procA), baseDocs + 1);
    assert.equal(await partyLogs(chefe.userId), baseParty + 2, "reimpressão é leitura auditada");

    for (const negado of [semPessoal, semDinheiro]) {
      const antesPrints = await printsCount(procA);
      const antesDocs = await docsCount(procA);
      const antesTrilha = await partyLogs(negado.userId);
      const emissaoNeg = await call(negado, "POST", issue(procA), {});
      assert.equal(emissaoNeg.status, 403, `${negado.name}: ${JSON.stringify(emissaoNeg.body)}`);
      assert.equal(emissaoNeg.body.error.reason, "commitment_term_permission_required");
      const reimpressaoNeg = await call(negado, "POST", issue(procA), { documentId: emittedId });
      assert.equal(reimpressaoNeg.status, 403, `${negado.name}: ${JSON.stringify(reimpressaoNeg.body)}`);
      assert.equal(await printsCount(procA), antesPrints, `${negado.name}: zero impressão nova nas recusas`);
      assert.equal(await docsCount(procA), antesDocs, `${negado.name}: zero documento/versão nova nas recusas`);
      assert.equal(await partyLogs(negado.userId), antesTrilha, `${negado.name}: recusa não trilha`);
    }
  });

  test("B-LEG-M06-06 T-BDB05-COMPROMISSO: controle do termo de reparo — portas existentes sem as duas chaves e sem trilha nova", async () => {
    const baseAudit = await actAudits();
    const basePartyNeg = await partyLogs(semPessoal.userId);
    const criou = await call(semPessoal, "POST", docs(procA), { documentType: "REPAIR_PRESENTATION_TERM", title: "Termo de reapresentação após reparo" });
    assert.equal(criou.status, 201, `termo de reparo segue a política antiga: ${JSON.stringify(criou.body)}`);
    assert.ok(criou.body.data.payload.dueAt, "conteúdo do reparo presente sem as duas chaves");
    const head = await call(semDinheiro, "GET", doc(procA, criou.body.data.documentId));
    assert.equal(head.status, 200, JSON.stringify(head.body));
    assert.ok(head.body.data.payload.dueAt);
    const colecao = await call(semPessoal, "GET", docs(procA));
    assert.equal(colecao.status, 200);
    const item = colecao.body.items.find((i: any) => i.documentType === "REPAIR_PRESENTATION_TERM");
    assert.ok(item.payload && item.payload.dueAt, "coleção mista preserva o reparo na política antiga");
    assert.equal(await actAudits(), baseAudit, "reparo não ganha trilha de compromisso");
    assert.equal(await partyLogs(semPessoal.userId), basePartyNeg, "reparo não ganha trilha pessoal");
  });

  test("B-LEG-M06-06 T-BDB05-COMPROMISSO: falha de gravação da trilha não libera conteúdo nem deixa efeito (falha fechada)", async () => {
    const [docA] = await query<{ document_id: string }>(
      `SELECT document_id FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid
       AND document_type = 'AUCTION_COMMITMENT_TERM' ORDER BY version DESC LIMIT 1`, tenantId, procA);
    const documentId = docA!.document_id;
    const roleName = role!.roleName;
    const writeCatalog = (sql: string) => withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(sql));
    // Contrato da plataforma (B-SEC-LOG-SANITIZA H1, src/modules/core-saas/routes/http.ts): o 42501 do driver é
    // erro "opaco" para o tratador comum de rotas → 400 fixo sem a mensagem do banco. É o mesmo cenário já medido
    // em b-leg-m08-06-print-atomicity-db (REVOKE INSERT na mesma trilha). O essencial do mandato: a porta FALHA,
    // o conteúdo não sai e a transação abortada não deixa documento, versão, impressão nem trilha parcial.
    const RECUSA_FALHA_FECHADA = { error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Invalid request." } };

    // (a) trilha pessoal indisponível: leitura e emissão falham sem entregar conteúdo nem gravar documento.
    await writeCatalog(`REVOKE INSERT ON party_data_access_logs FROM "${roleName}"`);
    try {
      const antesDocs = await docsCount(procA);
      const antesPrints = await printsCount(procA);
      const head = await call(chefe, "GET", doc(procA, documentId));
      assert.equal(head.status, 400, `esperada a recusa fixa com a trilha bloqueada, veio ${head.status}: ${JSON.stringify(head.body)}`);
      assert.deepEqual(head.body, RECUSA_FALHA_FECHADA);
      assert.ok(!JSON.stringify(head.body ?? {}).includes("Arrematante"), "o conteúdo não sai quando a trilha falha");
      const emissao = await call(chefe, "POST", issue(procA), {});
      assert.equal(emissao.status, 400, `esperada a recusa fixa na emissão, veio ${emissao.status}: ${JSON.stringify(emissao.body)}`);
      assert.deepEqual(emissao.body, RECUSA_FALHA_FECHADA);
      assert.equal(await docsCount(procA), antesDocs, "zero documento novo com trilha bloqueada");
      assert.equal(await printsCount(procA), antesPrints, "zero impressão nova com trilha bloqueada");
    } finally {
      await writeCatalog(`GRANT INSERT ON party_data_access_logs TO "${roleName}"`);
    }

    // (b) trilha de ato indisponível: criação no processo sem vínculo falha sem deixar documento.
    await writeCatalog(`REVOKE INSERT ON audit_logs FROM "${roleName}"`);
    try {
      const antesDocs = await docsCount(procB);
      const criou = await call(chefe, "POST", docs(procB), { documentType: "AUCTION_COMMITMENT_TERM", title: COMMITMENT_TITLE });
      assert.equal(criou.status, 400, `esperada a recusa fixa com audit_logs bloqueado, veio ${criou.status}: ${JSON.stringify(criou.body)}`);
      assert.deepEqual(criou.body, RECUSA_FALHA_FECHADA);
      assert.equal(await docsCount(procB), antesDocs, "transação abortada: nenhum documento parcial");
    } finally {
      await writeCatalog(`GRANT INSERT ON audit_logs TO "${roleName}"`);
    }

    // Restaurado: a porta volta a funcionar com trilha (prova de que a falha era a gravação, não outro estado).
    const baseParty = await partyLogs(chefe.userId);
    const headOk = await call(chefe, "GET", doc(procA, documentId));
    assert.equal(headOk.status, 200, JSON.stringify(headOk.body));
    assert.equal(headOk.body.data.payload.winnerRef, "Arrematante 01");
    assert.equal(await partyLogs(chefe.userId), baseParty + 1);
  });

  // ── 06b: o leitor da versão EXATA (GET …/versions/:version) ──────────────────────────────────────────────
  const exact = (processId: string, documentId: string, version: number | string) => `${doc(processId, documentId)}/versions/${version}`;
  const NOT_FOUND = { code: "IMPOUND_DOCUMENT_NOT_FOUND", reason: "document_not_found" };

  async function twoVersions(): Promise<{ documentId: string; v1: any; v2: any }> {
    const v1 = await call(chefe, "POST", docs(procA), { documentType: "AUCTION_COMMITMENT_TERM", title: COMMITMENT_TITLE });
    assert.equal(v1.status, 201, JSON.stringify(v1.body));
    const documentId = v1.body.data.documentId as string;
    const v2 = await call(chefe, "POST", `${doc(procA, documentId)}/versions`, { reason: "Correção posterior" });
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    return { documentId, v1: v1.body.data, v2: v2.body.data };
  }

  test("T-BDB01: versão exata é tenant-first e outra organização recebe 404", async () => {
    const { documentId, v1 } = await twoVersions();
    const own = await call(chefe, "GET", exact(procA, documentId, 1));
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.data.id, v1.id);

    const mine = tenantId;
    let other: Person;
    try {
      tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, `outra-${randomUUID().slice(0, 8)}`);
      other = await person("Chefe Outra", ["tenant_admin"]);
    } finally {
      tenantId = mine;
    }
    const foreign = await call(other!, "GET", exact(procA, documentId, 1));
    assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
    assert.ok(!JSON.stringify(foreign.body).includes("Arrematante"), "a recusa não carrega conteúdo");

    // Mesma organização, processo errado ou versão que não existe: o mesmo 404, nunca a última versão.
    for (const route of [exact(procB, documentId, 1), exact(procA, documentId, 3)]) {
      const missing = await call(chefe, "GET", route);
      assert.equal(missing.status, 404, JSON.stringify(missing.body));
      assert.equal(missing.body.error.code, NOT_FOUND.code);
      assert.equal(missing.body.error.reason, NOT_FOUND.reason);
    }
    for (const negado of [semPessoal, semDinheiro]) {
      const before = await partyLogs(negado.userId);
      const refused = await call(negado, "GET", exact(procA, documentId, 1));
      assert.equal(refused.status, 403, `${negado.name}: ${JSON.stringify(refused.body)}`);
      assert.equal(await partyLogs(negado.userId), before, `${negado.name}: recusa não trilha`);
    }
  });

  test("T-BDB02: UPDATE e DELETE da versão congelada continuam recusados", async () => {
    const { documentId } = await twoVersions();
    const where = `WHERE tenant_id = $1::uuid AND document_id = $2::uuid AND version = 1`;
    await assert.rejects(run(`UPDATE impound_process_documents SET payload = '{}'::jsonb ${where}`, tenantId, documentId), /append-only/);
    await assert.rejects(run(`DELETE FROM impound_process_documents ${where}`, tenantId, documentId), /append-only/);
  });

  test("T-BDB03: impressão não cria versão nem altera o ato", async () => {
    const { documentId } = await twoVersions();
    const state = () => query(
      `SELECT (SELECT count(*)::int FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS docs,
              (SELECT md5(string_agg(a::text, '|' ORDER BY a.id)) FROM auction_attempts a WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS act,
              (SELECT md5(string_agg(p::text, '|' ORDER BY p.id)) FROM auction_pickup_authorizations p WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS pickup`,
      tenantId, procA);
    const before = await state();
    const trail = await partyLogs(chefe.userId);
    for (let print = 0; print < 2; print += 1) assert.equal((await call(chefe, "GET", exact(procA, documentId, 1))).status, 200);
    assert.deepEqual(await state(), before);
    assert.equal(await partyLogs(chefe.userId), trail + 2, "cada reimpressão é leitura com trilha");
  });

  test("T-BDB04: a versão 1 continua exata depois da versão 2", async () => {
    const { documentId, v1, v2 } = await twoVersions();
    const first = await call(chefe, "GET", exact(procA, documentId, 1));
    const second = await call(chefe, "GET", exact(procA, documentId, 2));
    assert.deepEqual([first.body.data.id, first.body.data.version, first.body.data.payload], [v1.id, 1, v1.payload]);
    assert.deepEqual([second.body.data.id, second.body.data.version], [v2.id, 2]);
  });
}
