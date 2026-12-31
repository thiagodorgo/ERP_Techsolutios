// B-SUPERVISOR-AUTORIZA-SAIDA (1ª fatia) — a autorização da saída no PostgreSQL, pela rede e com SESSÃO REAL: cada pessoa
// entra com e-mail e senha (e segundo fator, quando o perfil pede), o perfil e o alcance dela estão gravados no banco, e a
// aplicação fala com o banco por um papel NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento.
//   T-01 supervisor e gestor de unidade anexam, autorizam e o veículo sai (comum, com mandado e reparo);
//   T-02 sem documento certo, sem número ou fora do pátio nada é gravado; T-03 duas pessoas, ou motivo escrito;
//   T-04 nenhum outro perfil do banco autoriza; T-05 o documento da autorização não se apaga, nem na corrida;
//   T-06 o que já estava autorizado sai e aparece marcado.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaSaidaPatio!1";
const LEGACY_REASON = "Só eu estava no plantão da noite";
// Âncoras das travas: a autorização trava lendo a cadeia do processo; apagar documento trava só pelo id.
const APPROVE_LOCK = "custody_hash_head";
const DELETE_LOCK = "SELECT id\n    FROM impound_processes";

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };
type ProfileKey = "livre" | "exigencias" | "judicial";
type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profiles: Record<ProfileKey, string> };
type PersonKey =
  | "liberacao" | "supervisor" | "supervisor2" | "gestorUnidade" | "gestor" | "admin" | "supervisorY" | "porAutoridade" | "somado" | "negado" | "supervisorB";

if (!connectionString) {
  test("B-SUPERVISOR-AUTORIZA-SAIDA db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const applicationName = buildApplicationName("superv");
  const databaseName = `supervisor_saida_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const storage = mkdtempSync(path.join(tmpdir(), "supervisor-saida-"));
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let locker: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let openServer: () => Promise<void>;
  let baseUrl = "";
  let a: Org;
  let b: Org;
  let plates = 0;
  let people: Record<PersonKey, Person>;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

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
      JWT_EXPIRES_IN: "60m", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    admin = createPrismaClient(targetUrl);
    locker = createPrismaClient(targetUrl);
    // Nas corridas o teste segura o processo de propósito: numa máquina carregada a espera passa dos 5 s padrão da transação e
    // viraria uma recusa por tempo, que não é o que se mede aqui.
    role = await createEphemeralRole(admin, withApplicationName(targetUrl, applicationName), (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    assert.deepEqual(await query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client, applicationName);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    // O limite de tentativas de login é por porta de entrada: quem entra com muita gente abre outra, em vez de afrouxá-lo.
    openServer = async () => {
      servers.push(createApp(new PrismaCoreSaasService(
        new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
        c,
      )).listen(0));
      baseUrl = await getBaseUrl(servers.at(-1)!);
    };
    await openServer();

    a = await seedOrg("a");
    b = await seedOrg("b");
    people = {
      liberacao: await person(a, "Libera", ["legacy_release_operator"], { yard: a.yardX }),
      supervisor: await person(a, "Supervisor Um", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisor2: await person(a, "Supervisor Dois", ["legacy_yard_supervisor"], { yard: a.yardX }),
      gestorUnidade: await person(a, "Gestor Unidade", ["legacy_unit_manager"], { yard: a.yardX }),
      gestor: await person(a, "Gestor", ["manager"]),
      admin: await person(a, "Administrador", ["tenant_admin"]),
      supervisorY: await person(a, "Supervisor Y", ["legacy_yard_supervisor"], { yard: a.yardY }),
      porAutoridade: await person(a, "Por Autoridade", ["legacy_yard_supervisor"], { authority: a.profiles.livre }),
      somado: await person(a, "Dois Perfis", ["legacy_release_operator", "legacy_yard_supervisor"], { yard: a.yardX }),
      negado: await person(a, "Negado", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisorB: await person(b, "Supervisor B", ["legacy_yard_supervisor"]),
    };
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:approve'`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await locker?.$disconnect();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

  // ── semente ──────────────────────────────────────────────────────────────────────────────────────────────────────
  async function seedOrg(tag: string): Promise<Org> {
    const slug = `superv-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
      tenantId, branch, name, account);
    const profile = (name: string, requirements: readonly unknown[]) => one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $3::jsonb) RETURNING id`, tenantId, name, JSON.stringify(requirements));
    return {
      tenantId, account, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"),
      profiles: {
        livre: await profile("Livre", []),
        exigencias: await profile("Com exigências", [{ code: "PAPEL_CONFERIDO", label: "Papel conferido", required: true }]),
        judicial: await profile("Judicial", [{ code: "JUDICIAL_RELEASE", label: "Autorização judicial", required: true }]),
      },
    };
  }

  async function person(org: Org, name: string, roles: readonly string[], reach: { yard?: string; authority?: string } = {}): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        org.tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    await setReach(org.tenantId, userId, reach);
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tenantId: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId: org.tenantId, userId, email, name };
  }

  async function setReach(tenantId: string, userId: string, reach: { yard?: string; authority?: string }, client: any = admin): Promise<void> {
    await client.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, tenantId, userId);
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, jurisdiction_profile_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $2::uuid, $2::uuid)`,
      tenantId, userId, reach.yard ? "YARD" : reach.authority ? "AUTHORITY" : "ORGANIZATION", reach.yard ?? null, reach.authority ?? null);
  }

  // ── rede ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    const versioned = method === "POST" && /^(\/impound-processes\/[^/]+\/release)\/(recipient|transport|consume|for-repair\/start)$/.exec(route);
    if (versioned) {
      const current = await call(who, "GET", versioned[1]!);
      const version = current.body?.data?.version;
      if (current.status === 200 && typeof version === "string") body = { ...(body as Record<string, unknown>), expected_version: version };
      else if (versioned[2] !== "for-repair/start" || current.status !== 404) throw new Error(`Falha lendo versão: ${current.status}`);
    }
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(who)}`, ...(form ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  const ok = async (label: string, reply: Promise<Reply>, status: number): Promise<any> => {
    const got = await reply;
    assert.equal(got.status, status, `${label}: ${JSON.stringify(got.body)}`);
    return got.body;
  };
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];

  async function upload(who: Person, processId: string, documentType: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "documento-com-nome-de-pessoa.pdf");
    form.set("entity_type", "custody_document");
    form.set("entity_id", processId);
    form.set("document_type", documentType);
    return call(who, "POST", "/attachments", form);
  }
  const document = async (processId: string, type = "oficio", who = people.supervisor): Promise<string> =>
    (await ok(`arranjo: anexar ${type}`, upload(who, processId, type), 201)).data.id;
  const approve = (who: Person, processId: string, body: Record<string, unknown>) => call(who, "POST", `/impound-processes/${processId}/release/approve`, body);
  const read = (who: Person, processId: string) => call(who, "GET", `/impound-processes/${processId}/release`);
  const number = { authority_reference: "OF-123/2026" };

  /** Veículo em custódia com uma cobrança; `paid`: já quitada. */
  async function vehicle(options: { org?: Org; profile?: ProfileKey; plate?: string; paid?: boolean } = {}): Promise<string> {
    const org = options.org ?? a;
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      org.tenantId, org.profiles[options.profile ?? "livre"], org.yardX, options.plate ?? `SUP${String(++plates).padStart(4, "0")}`);
    await run(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150, 150, 'BRL')`,
      org.tenantId, processId);
    if (options.paid ?? true) await settle(processId);
    return processId;
  }
  const settle = (processId: string) => run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid`, processId);
  const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
  const setRecipient = (processId: string) =>
    ok("quem retira", call(people.liberacao, "POST", `/impound-processes/${processId}/release/recipient`, recipient), 200);
  async function started(options: Parameters<typeof vehicle>[0] = {}): Promise<string> {
    const processId = await vehicle(options);
    await ok("arranjo: abrir a liberação", call(people.liberacao, "POST", `/impound-processes/${processId}/release/start`, recipientForStart), 201);
    await setRecipient(processId);
    return processId;
  }
  const repairStep = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/for-repair/start`, {
    ...recipient, repair_deadline: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  });
  const consume = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/consume`, {});
  const release = async (processId: string): Promise<any> =>
    (await query(`SELECT * FROM impound_releases WHERE process_id = $1::uuid ORDER BY created_at DESC LIMIT 1`, processId))[0];
  // Semeada: registrar pela rota ainda exige alcance da organização inteira, e o perfil do pátio só ganha isso noutro bloco.
  const checkedLegacy = (processId: string, who: Person) => run(
    `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, note, checked_by) VALUES ($1::uuid, $2::uuid, 'divergent', 'Semente', $3::uuid)`,
    who.tenantId, processId, who.userId);

  /** Tudo o que uma autorização poderia gravar, nas duas organizações. */
  const snapshot = async () => (await query(
    `SELECT (SELECT md5(string_agg(r::text, '|' ORDER BY r.id)) FROM impound_releases r) AS releases,
            (SELECT md5(string_agg(p::text, '|' ORDER BY p.id)) FROM impound_processes p) AS processes,
            (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM attachments t) AS attachments,
            (SELECT count(*)::int FROM custody_events) AS events,
            (SELECT count(*)::int FROM notifications) AS notices,
            (SELECT count(*)::int FROM audit_logs WHERE action = 'release.authority_approved') AS audits`))[0];
  const approvers = () => ({ supervisor: people.supervisor, gestorUnidade: people.gestorUnidade, gestor: people.gestor, admin: people.admin });

  /** Segura o processo, deixa os pedidos chegarem à trava na ordem dada e solta. */
  async function whileLocked(processId: string, steps: (tx: any) => Promise<void>): Promise<void> {
    await locker.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE`, processId);
      await steps(tx);
    }, { maxWait: 60_000, timeout: 60_000 });
  }
  const blocked = (fragment: string, label: string) => waitForOwnBlockedStatement(admin, { applicationName, fragment, label });

  // ── T-01 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const key of ["supervisor", "gestorUnidade"] as const) {
    test(`supervisor e gestor de unidade anexam, autorizam e o veiculo sai (${key})`, async () => {
      const who = people[key];
      const processId = await started({ paid: false });
      const empty = await ok("lê antes", read(who, processId), 200);
      assert.deepEqual([empty.approval?.documentType, empty.approval?.documents, empty.approval?.checkedLegacy], ["oficio", [], false]);
      const documentId = await document(processId, "oficio", who);
      const ready = await ok("lê com o documento", read(who, processId), 200);
      assert.deepEqual(ready.approval.documents.map((item: any) => [item.id, item.documentType, item.uploadedByName]), [[documentId, "oficio", who.name]]);
      assert.equal(JSON.stringify(ready).includes("documento-com-nome-de-pessoa"), false, "o nome do arquivo não sai na leitura");
      await settle(processId);
      assert.deepEqual(reason(await consume(processId)), [409, "release_authority_missing"], "sem autorização não sai");

      const approved = await ok("autoriza", approve(who, processId, { ...number, document_id: documentId }), 200);
      assert.deepEqual([approved.data.status, approved.data.approvedWithoutDocument, approved.data.approvedBySamePerson], ["AUTHORIZED", false, false]);
      const row = await release(processId);
      assert.deepEqual(
        [row.authority_approved_by, row.authority_document_id, row.authority_reference, row.authority_same_person_reason, row.authority_credential_id],
        [who.userId, documentId, "OF-123/2026", null, null]);
      assert.ok(row.authority_approved_at instanceof Date);

      // As outras travas continuam depois de autorizado (CA-07).
      await run(`UPDATE process_charges SET settled_at = NULL WHERE process_id = $1::uuid`, processId);
      assert.deepEqual(reason(await consume(processId)), [409, "release_debts_unsettled"], "débito em aberto");
      await settle(processId);
      const renajud = await one(
        `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Restrição de trânsito', 'MANUAL', now() - interval '1 day') RETURNING id`, a.tenantId, processId);
      assert.deepEqual(reason(await consume(processId)), [409, "release_renajud_active"]);
      await run(`UPDATE process_legal_restrictions SET valid_to = now(), closure_reason = 'Baixa' WHERE id = $1::uuid`, renajud);
      await run(`UPDATE impound_releases SET recipient_name = NULL WHERE id = $1::uuid`, row.id);
      assert.deepEqual(reason(await consume(processId)), [409, "release_recipient_missing"]);
      await setRecipient(processId);
      assert.equal((await ok("o veículo sai", consume(processId), 200)).data.status, "COMPLETED");

      const audits = await query(`SELECT metadata::text AS text FROM audit_logs WHERE action = 'release.authority_approved' AND entity_id = $1`, row.id);
      assert.equal(audits.length, 1);
      assert.equal(/OF-123|documento-com-nome/.test(audits[0].text), false, "a auditoria não leva o número nem o nome do arquivo");
    });
  }

  test("supervisor e gestor de unidade anexam, autorizam e o veiculo sai (exigencias e mandado)", async () => {
    const plain = await started({ profile: "exigencias" });
    await ok("autoriza", approve(people.supervisor, plain, { ...number, document_id: await document(plain) }), 200);
    assert.deepEqual(reason(await consume(plain)), [409, "release_requirement_unmet"], "exigência faltando continua travando");

    const judicial = await started({ profile: "judicial" });
    const office = await document(judicial, "oficio");
    const warrant = await document(judicial, "mandado");
    const view = await ok("lê", read(people.supervisor, judicial), 200);
    assert.deepEqual([view.approval?.documentType, view.approval?.documents.map((item: any) => item.id)], ["mandado", [warrant]]);
    assert.deepEqual(reason(await approve(people.supervisor, judicial, { ...number, document_id: office })), [422, "release_document_required"]);
    await ok("com o mandado", approve(people.supervisor, judicial, { ...number, document_id: warrant }), 200);
    assert.equal((await ok("sai", consume(judicial), 200)).data.status, "COMPLETED");
  });

  test("supervisor e gestor de unidade anexam, autorizam e o veiculo sai (reparo; o oficio dele nao serve de novo)", async () => {
    const processId = await vehicle();
    await ok("prepara o reparo", repairStep(processId), 201);
    assert.deepEqual(reason(await repairStep(processId)), [409, "release_authority_missing"]);
    assert.deepEqual(reason(await approve(people.supervisor, processId, number)), [422, "release_document_required"], "reparo também pede documento");
    const repairDocument = await document(processId);
    await ok("autoriza o reparo", approve(people.supervisor, processId, { ...number, document_id: repairDocument }), 200);
    await ok("sai para reparo", repairStep(processId), 200);
    await ok("volta", call(people.liberacao, "POST", `/impound-processes/${processId}/release/for-repair/return`, {}), 200);

    await ok("abre a liberação", call(people.liberacao, "POST", `/impound-processes/${processId}/release/start`, recipientForStart), 201);
    await setRecipient(processId);
    assert.deepEqual((await ok("lê", read(people.supervisor, processId), 200)).approval.documents, [], "o ofício do reparo não é oferecido");
    const before = await snapshot();
    assert.deepEqual(reason(await approve(people.supervisor, processId, { ...number, document_id: repairDocument })), [422, "release_document_required"]);
    assert.deepEqual(await snapshot(), before);
    await ok("com o ofício da liberação", approve(people.supervisor, processId, { ...number, document_id: await document(processId) }), 200);
    assert.equal((await ok("sai", consume(processId), 200)).data.status, "COMPLETED");
  });

  // ── T-02 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("sem documento certo ou fora do patio nada e gravado (documento)", async () => {
    const plate = "SUP9999";
    // Duas passagens do mesmo veículo: a antiga já terminou, e o ofício dela não serve para a de agora.
    const oldProcess = await vehicle({ plate });
    const oldPassage = await document(oldProcess);
    await run(`UPDATE impound_processes SET status = 'RELEASED' WHERE id = $1::uuid`, oldProcess);
    const processId = await started({ plate });
    const good = await document(processId);
    const otherVehicle = await document(await vehicle());
    const wrongType = await document(processId, "crlv");
    const notStored = await document(processId);
    await run(`UPDATE attachments SET status = 'pending_review' WHERE id = $1::uuid`, notStored);
    const erased = await document(processId);
    await ok("apagar antes de autorizar pode", call(people.supervisor, "DELETE", `/attachments/${erased}`), 204);
    const otherOrg = await document(await vehicle({ org: b }), "oficio", people.supervisorB);
    const cases = { otherVehicle, oldPassage, wrongType, notStored, erased, otherOrg };

    const before = await snapshot();
    for (const [label, who] of Object.entries(approvers())) {
      const unknown = await approve(who, processId, { ...number, document_id: randomUUID() });
      assert.deepEqual(reason(unknown), [422, "release_document_required"], `${label}: inexistente`);
      for (const [name, documentId] of Object.entries(cases)) {
        assert.deepEqual(await approve(who, processId, { ...number, document_id: documentId }), unknown, `${label}: ${name} responde como inexistente`);
      }
      assert.deepEqual(reason(await approve(who, processId, number)), [422, "release_document_required"], `${label}: sem documento`);
      assert.deepEqual(reason(await approve(who, processId, { ...number, document_id: "não é id" })), [422, "release_document_required"], label);
      for (const authority_reference of [undefined, "", "   ", "---", " / … "]) {
        assert.deepEqual(reason(await approve(who, processId, { authority_reference, document_id: good })), [422, "authority_reference_required"], `${label}: sem número`);
      }
    }
    assert.deepEqual(await snapshot(), before, "nenhuma recusa grava");
    const view = await ok("lê", read(people.gestor, processId), 200);
    assert.deepEqual(view.approval.documents.map((item: any) => item.id), [good], "a tela só oferece o que a gravação aceita");
    await ok("e com o certo passa", approve(people.admin, processId, { ...number, document_id: good }), 200);
  });

  test("sem documento certo ou fora do patio nada e gravado (alcance)", async () => {
    const processId = await started();
    const body = { ...number, document_id: await document(processId) };
    const before = await snapshot();
    const unknown = await approve(people.supervisor, randomUUID(), body);
    assert.deepEqual(reason(unknown), [404, "process_not_found"]);
    for (const key of ["supervisorY", "porAutoridade", "supervisorB"] as const) {
      assert.deepEqual(await approve(people[key], processId, body), unknown, key);
      assert.deepEqual(await approve(people[key], processId, {}), unknown, `${key}: pedido vazio não revela que o processo existe`);
    }
    const byAuthority = await ok("por autoridade ainda lê", read(people.porAutoridade, processId), 200);
    assert.equal(byAuthority.approval, null, "mas a tela não oferece autorizar");
    assert.deepEqual(await snapshot(), before);

    // O alcance muda depois do portão da rota e antes da trava: vale o que está gravado na hora de autorizar.
    const moved = await person(a, "Mudou de pátio", ["legacy_yard_supervisor"], { yard: a.yardX });
    await tokenOf(moved);
    let pending!: Promise<Reply>;
    await whileLocked(processId, async (tx) => {
      pending = approve(moved, processId, body);
      await blocked(APPROVE_LOCK, "a autorização espera o processo");
      await setReach(a.tenantId, moved.userId, { yard: a.yardY }, tx);
    });
    assert.deepEqual(await pending, unknown, "acesso trocado no meio");
    assert.equal((await release(processId)).authority_approved_at, null);
  });

  // ── T-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("quem conferiu so autoriza com motivo escrito", async () => {
    const everyone = [people.supervisor, people.supervisor2, people.gestorUnidade, people.gestor, people.admin, people.somado].map((who) => who.userId);
    const moved = (await query(`SELECT id::text AS id FROM users WHERE tenant_id = $1::uuid AND name = 'Mudou de pátio'`, a.tenantId)).map((row) => row.id);
    for (const [label, who] of Object.entries({ ...approvers(), somado: people.somado })) {
      const processId = await started();
      await checkedLegacy(processId, who);
      if (label === "gestor") await checkedLegacy(processId, people.supervisor2); // corrigida por outra pessoa: continua valendo
      const body = { ...number, document_id: await document(processId) };
      assert.equal((await ok("lê", read(who, processId), 200)).approval.checkedLegacy, true, label);
      const before = await snapshot();
      for (const same_person_reason of [undefined, "", "   ", "ab", "... --- ...", "a".repeat(501)]) {
        assert.deepEqual(
          reason(await approve(who, processId, { ...body, same_person_reason })), [409, "release_second_person_required"],
          `${label}: ${String(same_person_reason).slice(0, 12)}`);
      }
      assert.deepEqual(
        reason(await approve(who, processId, { ...number, same_person_reason: LEGACY_REASON })), [422, "release_document_required"],
        `${label}: motivo não dispensa documento`);
      assert.deepEqual(
        reason(await approve(who, processId, { ...number, document_id: randomUUID(), same_person_reason: LEGACY_REASON })), [422, "release_document_required"],
        `${label}: nem um documento que não serve`);
      assert.deepEqual(await snapshot(), before, `${label}: as recusas não gravam nem avisam`);

      const approved = await ok(label, approve(who, processId, { ...body, same_person_reason: `  ${LEGACY_REASON}  ` }), 200);
      assert.equal(approved.data.approvedBySamePerson, true);
      assert.equal(JSON.stringify(approved).includes(LEGACY_REASON), false, "o motivo não volta na resposta comum");
      const row = await release(processId);
      assert.equal(row.authority_same_person_reason, LEGACY_REASON);
      assert.equal((await ok("outro autorizador lê o motivo", read(people.supervisor2, processId), 200)).approval.samePersonReason, LEGACY_REASON);
      const plainReader = await ok("a Liberação lê", read(people.liberacao, processId), 200);
      assert.deepEqual([plainReader.data.approvedBySamePerson, plainReader.approval], [true, null]);
      assert.equal(JSON.stringify(plainReader).includes(LEGACY_REASON), false, "quem não autoriza vê só a marca");

      const notices = await query(`SELECT recipient_user_id::text AS id, message, action_url FROM notifications WHERE source_id = $1 ORDER BY 1`, row.id);
      assert.deepEqual(
        notices.map((notice) => notice.id), everyone.filter((id) => id !== who.userId).sort(),
        `${label}: avisa quem autoriza ali, menos o autor, o negado e quem é de outro pátio (${moved.length})`);
      for (const notice of notices) {
        assert.match(notice.message, new RegExp(`^${who.name} .*SUP\\d{4}`));
        assert.equal(notice.message.includes(LEGACY_REASON), false, "o motivo não vai no aviso");
        assert.equal(notice.action_url, `/patios/processos/${processId}`);
      }
      const [audit] = await query(`SELECT metadata FROM audit_logs WHERE action = 'release.authority_approved' AND entity_id = $1`, row.id);
      assert.equal(audit.metadata.samePerson, true);
      assert.equal(JSON.stringify(audit.metadata).includes(LEGACY_REASON), false);

      const kept = await snapshot();
      await ok("repete", approve(people.supervisor2, processId, { ...number, document_id: randomUUID() }), 200);
      assert.deepEqual({ ...(await snapshot()), audits: kept.audits }, kept, `${label}: quem autorizou primeiro fica, sem novo aviso`);
    }

    const shared = await started();
    await checkedLegacy(shared, people.supervisor);
    await ok("outra pessoa não precisa de motivo", approve(people.supervisor2, shared, { ...number, document_id: await document(shared), same_person_reason: "motivo à toa" }), 200);
    const row = await release(shared);
    assert.deepEqual([row.authority_same_person_reason, row.authority_approved_by], [null, people.supervisor2.userId], "motivo sem precisar não é gravado");
    assert.deepEqual(await query(`SELECT id FROM notifications WHERE source_id = $1`, row.id), []);

    // O aviso falha: a autorização vale e a marca continua.
    await run(`ALTER TABLE notifications ADD CONSTRAINT aviso_fora_do_ar CHECK (type <> 'release.same_person_approval') NOT VALID`);
    try {
      const processId = await started();
      await checkedLegacy(processId, people.gestor);
      const reply = await ok("autoriza sem aviso", approve(people.gestor, processId, { ...number, document_id: await document(processId), same_person_reason: LEGACY_REASON }), 200);
      assert.equal(reply.data.approvedBySamePerson, true);
      assert.deepEqual(await query(`SELECT id FROM notifications WHERE source_id = $1`, (await release(processId)).id), []);
    } finally {
      await run(`ALTER TABLE notifications DROP CONSTRAINT aviso_fora_do_ar`);
    }
  });

  // ── T-04 (banco) ─────────────────────────────────────────────────────────────────────────────────────────────────
  test("portal igual e ninguem mais autoriza (perfis gravados no banco)", async () => {
    const processId = await started();
    const body = { ...number, document_id: await document(processId) };
    const keys = (await query<{ key: string }>(`SELECT key FROM roles WHERE tenant_id IS NULL ORDER BY key`)).map((row) => row.key);
    // Escrita à mão: perfil novo que passe a autorizar tem de passar por aqui.
    const passes = ["super_admin", "tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager"];
    for (const key of [...passes, "legacy_release_operator", "legacy_yard_operator", "legacy_unit_authority_manager"]) assert.ok(keys.includes(key), key);
    const before = await snapshot();
    for (const [index, key] of keys.filter((candidate) => !passes.includes(candidate)).entries()) {
      if (index % 5 === 0) await openServer();
      assert.equal((await approve(await person(a, `Papel ${key}`, [key]), processId, body)).status, 403, key);
    }
    assert.equal((await approve(people.negado, processId, body)).status, 403, "a negação individual vence o perfil");
    assert.deepEqual(await snapshot(), before);
  });

  // ── T-05 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("o documento da autorizacao nao se apaga", async () => {
    const erase = (who: Person, id: string) => call(who, "DELETE", `/attachments/${id}`);
    const processId = await started();
    const [first, second] = [await document(processId), await document(processId)];
    await ok("antes de autorizar apaga", erase(people.supervisor, first), 204);
    assert.deepEqual(reason(await approve(people.supervisor, processId, { ...number, document_id: first })), [422, "release_document_required"]);
    await ok("autoriza", approve(people.supervisor, processId, { ...number, document_id: second }), 200);
    const before = await snapshot();
    for (const who of Object.values(approvers())) assert.deepEqual(reason(await erase(who, second)), [409, "attachment_supports_release"], who.name);
    assert.deepEqual(await snapshot(), before);
    // A rota de revogar é só do ato da autoridade; a autorização dada por dentro se desfaz em `approve/undo`
    // (b-autorizacao-interna-desfazer-db). A revogação abaixo é semeada no banco.
    const undo = (who: Person) => call(who, "POST", `/impound-processes/${processId}/release/revert`, { reason: "Documento errado", reference: "OF-1", client_action_id: randomUUID() });
    assert.deepEqual(reason(await undo(people.gestorUnidade)), [409, "release_authority_decision_missing"]);
    assert.deepEqual(reason(await undo(people.supervisor)), [409, "release_authority_self_revert"]);
    await run(`UPDATE impound_releases SET status = 'REVOKED' WHERE process_id = $1::uuid`, processId);
    await ok("revogada, apaga", erase(people.supervisor, second), 204);

    const outcomes = { approved: 0, deleted: 0 };
    for (let round = 0; round < 20; round += 1) {
      const id = await started();
      const documentId = await document(id);
      let approval!: Promise<Reply>;
      let deletion!: Promise<Reply>;
      const steps = [
        async () => {
          approval = approve(people.supervisor, id, { ...number, document_id: documentId });
          await blocked(APPROVE_LOCK, "a autorização espera");
        },
        async () => {
          deletion = erase(people.supervisor2, documentId);
          await blocked(DELETE_LOCK, "o apagar espera");
        },
      ];
      await whileLocked(id, async () => {
        for (const step of round % 2 === 0 ? steps : steps.reverse()) await step();
      });
      const [approved, deleted] = [await approval, await deletion];
      const [state] = await query(
        `SELECT r.authority_approved_at IS NOT NULL AS approved, (t.purge_requested_at IS NOT NULL OR t.deleted_at IS NOT NULL) AS deleted
           FROM impound_releases r JOIN attachments t ON t.id = $2::uuid WHERE r.process_id = $1::uuid`, id, documentId);
      assert.notEqual(state.approved, state.deleted, `rodada ${round}: ou autorizou, ou apagou`);
      assert.deepEqual(
        [reason(approved), reason(deleted)],
        state.approved ? [[200, undefined], [409, "attachment_supports_release"]] : [[422, "release_document_required"], [204, undefined]],
        `rodada ${round}`);
      outcomes[state.approved ? "approved" : "deleted"] += 1;
    }
    assert.deepEqual(outcomes, { approved: 10, deleted: 10 }, "as duas ordens aconteceram de verdade");
  });

  test("duas autorizacoes ao mesmo tempo: a primeira fica inteira", async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await started();
      const contenders = [people.supervisor, people.supervisor2];
      const documents = [await document(id), await document(id)];
      const replies: Promise<Reply>[] = [];
      await whileLocked(id, async () => {
        for (const [index, who] of contenders.entries()) replies.push(approve(who, id, { authority_reference: `OF-${index}`, document_id: documents[index] }));
        await blocked(APPROVE_LOCK, "as autorizações esperam");
      });
      const answers = await Promise.all(replies);
      const row = await release(id);
      const winner = contenders.findIndex((who) => who.userId === row.authority_approved_by);
      assert.ok(winner >= 0);
      assert.deepEqual([row.authority_document_id, row.authority_reference], [documents[winner], `OF-${winner}`], "pessoa, documento e número são do mesmo pedido");
      for (const answer of answers) assert.deepEqual([answer.status, answer.body.data?.authorityApprovedBy], [200, row.authority_approved_by], `rodada ${round}`);
    }
  });

  // ── T-06 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("o que ja estava autorizado sai e aparece marcado", async () => {
    const oldApproval = (processId: string, credentialId: string | null = null) => run(
      `UPDATE impound_releases SET status = 'AUTHORIZED', authority_approved_at = now() - interval '2 days', authority_approved_by = $2::uuid,
              authority_reference = 'ANTIGA', authority_credential_id = $3::uuid WHERE process_id = $1::uuid`,
      processId, credentialId ? null : people.gestor.userId, credentialId);
    const plain = await started();
    await oldApproval(plain);
    const repair = await vehicle();
    await ok("prepara o reparo", repairStep(repair), 201);
    await oldApproval(repair);
    const portal = await started();
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    await oldApproval(portal, await one(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1::uuid, 'Órgão', $2, 'scrypt$x', $3::uuid) RETURNING id`,
      a.tenantId, `orgao-${randomUUID().slice(0, 8)}`,
      await one(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Unidade') RETURNING id`, a.tenantId)));
    const fresh = await started();
    await ok("autorização nova", approve(people.supervisor, fresh, { ...number, document_id: await document(fresh) }), 200);

    const mark = async (id: string) => (await ok("lê", read(people.supervisor, id), 200)).data.approvedWithoutDocument;
    assert.deepEqual([await mark(plain), await mark(repair), await mark(portal), await mark(fresh)], [true, true, false, false]);

    const list = (tenantId: string) => execFileSync(
      process.execPath, ["--import", "tsx", "scripts/patio-listar-autorizacoes-sem-documento.ts", "--organizacao", tenantId],
      { cwd: root, env: { ...process.env, DATABASE_URL: targetUrl }, encoding: "utf8", timeout: 120_000 });
    const before = await snapshot();
    const listed = list(a.tenantId);
    assert.deepEqual([...listed.matchAll(/processo ([0-9a-f-]{36})/g)].map((match) => match[1]).sort(), [plain, repair].sort());
    assert.match(listed, /total: 2/);
    assert.match(list(b.tenantId), /total: 0/);
    assert.deepEqual(await snapshot(), before, "a lista não grava");

    const stored = async (id: string) => {
      const row = await release(id);
      for (const exitField of ["status", "released_at", "updated_at", "updated_by", "settled_total"]) delete row[exitField];
      return row;
    };
    const [plainBefore, repairBefore] = [await stored(plain), await stored(repair)];
    await ok("repetir a autorização não muda", approve(people.supervisor, plain, { ...number, document_id: await document(plain) }), 200);
    assert.equal((await ok("sai", consume(plain), 200)).data.status, "COMPLETED");
    await ok("o reparo sai", repairStep(repair), 200);
    assert.deepEqual([await stored(plain), await stored(repair)], [plainBefore, repairBefore], "a linha antiga só ganha os dados da saída");
    assert.equal(await mark(repair), true);
  });
}
