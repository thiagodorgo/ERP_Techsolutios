// B-LEG-M08-06 (§7.2) — documentos de saída contra o Postgres 16 real (job `backend-postgres`).
//
// O que este arquivo prova: os objetos de banco da migração 20261211120000 nascem com o NOME e o TEXTO
// INTEIRO esperados (constraintdef, indexdef, triggerdef, functiondef e o qual/with_check da policy),
// a RLS é ENABLE+FORCE e isola de fato sob papel NOSUPERUSER NOBYPASSRLS, as FKs de três colunas
// recusam id de outra organização, os CHECKs recusam tipo/papel fora do conjunto e o par papel×id,
// o trigger torna a tabela append-only, o vocabulário de papéis do banco é o mesmo do código, o censo
// do medidor fecha, e — pela ROTA real — uma emissão recusada não deixa nenhuma linha gravada.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261211120000_add_process_document_prints";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "process_document_prints";

// Textos medidos no PostgreSQL 16 a partir do SQL do §3.1 do plano (mesma construção, mesma ordem de
// colunas, mesmo ON UPDATE/ON DELETE). A prova é de IGUALDADE do texto inteiro normalizado, nunca de
// `some(regex)` — regra do dono.
const EXPECTED_CONSTRAINTS: Record<string, string> = {
  process_document_prints_type_chk:
    "CHECK ((document_type = ANY (ARRAY['TRANSPORT_AUTHORIZATION'::text, 'DRIVER_TERM'::text, 'REPAIR_SHOP_TERM'::text, 'RELEASE_RECEIPT'::text, 'AUCTION_COMMITMENT_TERM'::text, 'REPAIR_PRESENTATION_TERM'::text, 'JUDICIAL_RELEASE_TERM'::text, 'ENTRY_INSPECTION_TERM'::text, 'EXIT_INSPECTION_TERM'::text, 'AUCTION_RELEASE_TERM'::text])))",
  process_document_prints_role_chk:
    "CHECK (((party_role IS NULL) OR (party_role = ANY (ARRAY['DRIVER'::text, 'REPAIR_SHOP_CONTACT'::text, 'TRANSPORTER'::text]))))",
  process_document_prints_role_pair_chk: "CHECK (((party_role IS NULL) = (party_role_id IS NULL)))",
  process_document_prints_tenant_id_fkey:
    "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_document_prints_tenant_id_process_id_fkey:
    "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_document_prints_tenant_id_party_id_fkey:
    "FOREIGN KEY (tenant_id, party_id) REFERENCES parties(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_document_prints_tenant_id_party_role_id_fkey:
    "FOREIGN KEY (tenant_id, party_role_id) REFERENCES process_party_roles(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_document_prints_tenant_id_versioned_document_id_fkey:
    "FOREIGN KEY (tenant_id, versioned_document_id) REFERENCES impound_process_documents(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
};
const EXPECTED_INDEXES: Record<string, string> = {
  process_document_prints_tenant_id_id_key:
    "CREATE UNIQUE INDEX process_document_prints_tenant_id_id_key ON public.process_document_prints USING btree (tenant_id, id)",
  process_document_prints_tenant_id_process_id_printed_at_idx:
    "CREATE INDEX process_document_prints_tenant_id_process_id_printed_at_idx ON public.process_document_prints USING btree (tenant_id, process_id, printed_at)",
  process_document_prints_tenant_id_party_id_idx:
    "CREATE INDEX process_document_prints_tenant_id_party_id_idx ON public.process_document_prints USING btree (tenant_id, party_id)",
  process_document_prints_tenant_id_printed_by_printed_at_idx:
    "CREATE INDEX process_document_prints_tenant_id_printed_by_printed_at_idx ON public.process_document_prints USING btree (tenant_id, printed_by, printed_at)",
};
const EXPECTED_TRIGGER =
  "CREATE TRIGGER process_document_prints_block_mutation BEFORE DELETE OR UPDATE ON public.process_document_prints FOR EACH ROW EXECUTE FUNCTION process_document_prints_block_mutation()";
const EXPECTED_FUNCTION =
  "CREATE OR REPLACE FUNCTION public.process_document_prints_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE='restrict_violation'; END; $function$";
const EXPECTED_POLICY_EXPR =
  "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

if (!connectionString) {
  test("B-LEG-M08-06: documentos de saída no Postgres", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ prisma }, { createPrismaClient }, { withTenantRls }, identity, pg, partyTypes, { TODOS_OS_MODULOS }, { ensurePermission }, { RlsPrismaProcessDocumentPrintRepository }] =
    await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("./helpers/auth-identity-fixture.js"),
      import("pg"),
      import("../src/modules/parties/process-party.types.js"),
      import("./helpers/san3-18-modulos.js"),
      import("./helpers/db-permissions.js"),
      import("../src/modules/parties/process-document-prisma.repository.js"),
    ]);

  const fx = {
    tenantA: "",
    tenantB: "",
    profileA: "",
    profileB: "",
    processActive: "",
    processClosed: "",
    processB: "",
    transporterA: "",
    driverA: "",
    partyB: "",
    driverRoleA: "",
    driverRoleB: "",
    userA: "",
    printA: "",
    yardA1: "",
    yardA2: "",
    yardB: "",
    processA2: "",
  };

  async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await prisma.$queryRawUnsafe(sql, ...params)) as T[];
  }

  async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
    const rows = await query<T>(sql, params);
    assert.equal(rows.length, 1, `esperava 1 linha de: ${sql.slice(0, 80)}`);
    return rows[0]!;
  }

  async function insertPrint(row: {
    tenant_id: string;
    process_id: string;
    document_type: string;
    party_id: string;
    party_role?: string | null;
    party_role_id?: string | null;
    printed_by?: string;
  }): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO process_document_prints
         (tenant_id, process_id, document_type, party_id, party_role, party_role_id, with_personal_data, printed_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::uuid, false, $7::uuid) RETURNING id`,
      [
        row.tenant_id,
        row.process_id,
        row.document_type,
        row.party_id,
        row.party_role ?? null,
        row.party_role_id ?? null,
        row.printed_by ?? randomUUID(),
      ],
    );
    return rows[0]!.id;
  }

  // Conexão crua como o papel efêmero NOSUPERUSER NOBYPASSRLS, com o GUC da organização (ou sem ele).
  async function asRole<T>(url: string, tenantId: string | undefined, work: (client: any) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [tenantId ?? ""]);
      return await work(client);
    } finally {
      await client.end();
    }
  }

  async function countPrints(tenantId: string, processId: string): Promise<number> {
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM process_document_prints WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
      [tenantId, processId],
    );
    return rows[0]!.n;
  }

  async function countAccessLogs(tenantId: string): Promise<number> {
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid`,
      [tenantId],
    );
    return rows[0]!.n;
  }

  async function makeProcess(tenantId: string, profileId: string, status: string, yardId: string | null = null): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, status, entered_at,
          regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
          regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements)
       VALUES ($1::uuid, $2::uuid, $4::uuid, 'Autoridade Sintética', 'SYN0A01', $3, now(),
               'PUBLIC_AGREEMENT', 10, 30, 60, 15, 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb)
       RETURNING id`,
      [tenantId, profileId, status, yardId],
    );
    return rows[0]!.id;
  }

  // B-LEG-M08-06b: o impresso lê o pátio do processo (ERRATA-R2 2) e o portão de escopo usa o pátio.
  async function makeYard(tenantId: string, name: string): Promise<string> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(prisma, tenantId);
    const rows = await query<{ id: string }>(
      `INSERT INTO yards (tenant_id, branch_id, name, address, street, address_number, address_neighborhood, address_city, address_state, phone, email)
       VALUES ($1::uuid, $3::uuid, $2, 'Endereço Sintético', 'Rua do Pátio Sintético', '100', 'Bairro Sintético', 'Cidade Sintética', 'SP',
               '1130000000', 'patio.sintetico@example.invalid')
       RETURNING id`,
      [tenantId, name, branchId],
    );
    return rows[0]!.id;
  }

  async function makeParty(tenantId: string, name: string, documentKey: string | null): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
       VALUES ($1::uuid, 'PERSON', $2, $3, $4, 'CONFIRMED') RETURNING id`,
      [tenantId, name, documentKey ? "CPF" : "NONE", documentKey],
    );
    return rows[0]!.id;
  }

  async function makeRole(tenantId: string, processId: string, partyId: string, role: string, snapshot: Record<string, unknown>): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, 'legacy') RETURNING id`,
      [tenantId, processId, partyId, role, JSON.stringify(snapshot)],
    );
    return rows[0]!.id;
  }

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `M08-06 A ${suffix}`, slug: `m0806-a-${suffix}`, modules: [...TODOS_OS_MODULOS] } });
    const tenantB = await prisma.tenant.create({ data: { name: `M08-06 B ${suffix}`, slug: `m0806-b-${suffix}`, modules: [...TODOS_OS_MODULOS] } });
    fx.tenantA = tenantA.id;
    fx.tenantB = tenantB.id;
    const profileA = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: `Perfil A ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    const profileB = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: `Perfil B ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    fx.profileA = profileA.id;
    fx.profileB = profileB.id;
    fx.yardA1 = await makeYard(tenantA.id, "Pátio Sintético A1");
    fx.yardA2 = await makeYard(tenantA.id, "Pátio Sintético A2");
    fx.yardB = await makeYard(tenantB.id, "Pátio Sintético B");
    fx.processActive = await makeProcess(tenantA.id, profileA.id, "ACTIVE_CUSTODY", fx.yardA1);
    fx.processClosed = await makeProcess(tenantA.id, profileA.id, "CLOSED", fx.yardA1);
    fx.processB = await makeProcess(tenantB.id, profileB.id, "ACTIVE_CUSTODY", fx.yardB);
    fx.processA2 = await makeProcess(tenantA.id, profileA.id, "ACTIVE_CUSTODY", fx.yardA2);
    fx.transporterA = await makeParty(tenantA.id, "Transportador Sintético A", "52998224725");
    fx.driverA = await makeParty(tenantA.id, "Condutor Sintético A", "11144477735");
    fx.partyB = await makeParty(tenantB.id, "Pessoa Sintética B", "30639151060");
    await prisma.partyKind.create({ data: { tenant_id: tenantA.id, party_id: fx.transporterA, kind: "AUTHORIZED_TRANSPORTER" } });
    fx.driverRoleA = await makeRole(tenantA.id, fx.processActive, fx.driverA, "DRIVER", { displayName: "Condutor Sintético A", documentType: "CPF", documentKey: "11144477735", contacts: [] });
    fx.driverRoleB = await makeRole(tenantB.id, fx.processB, fx.partyB, "DRIVER", { displayName: "Pessoa Sintética B", documentType: "CPF", documentKey: "30639151060", contacts: [] });
    fx.userA = randomUUID();
    fx.printA = await insertPrint({
      tenant_id: tenantA.id,
      process_id: fx.processActive,
      document_type: "DRIVER_TERM",
      party_id: fx.driverA,
      party_role: "DRIVER",
      party_role_id: fx.driverRoleA,
      printed_by: fx.userA,
    });
  });

  after(async () => {
    try {
      for (const tenantId of [fx.tenantA, fx.tenantB]) {
        if (!tenantId) continue;
        // A tabela é append-only por trigger: a limpeza da suíte desliga os gatilhos SÓ nesta transação
        // e SÓ para as linhas desta organização sintética (idioma de tests/party-merge-unmerge-db.test.ts).
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM process_document_prints WHERE tenant_id = $1::uuid", tenantId);
          // impound_process_documents (atos versionados do trem) referenciam processo e emissor: saem antes deles.
          await tx.$executeRawUnsafe("DELETE FROM impound_process_documents WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM party_data_access_logs WHERE tenant_id = $1::uuid", tenantId);
        });
        await prisma.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId);
        await prisma.$executeRawUnsafe("DELETE FROM cloud_usage_events WHERE tenant_id = $1::uuid", tenantId);
        await prisma.$executeRawUnsafe("DELETE FROM user_permission_grants WHERE tenant_id = $1::uuid", tenantId);
        await prisma.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid", tenantId);
        await prisma.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id = $1::uuid", tenantId);
        await prisma.branch.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyKind.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyContact.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyDocument.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.party.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.rolePermission.deleteMany({ where: { role_id: { in: (await prisma.role.findMany({ where: { tenant_id: tenantId }, select: { id: true } })).map((row) => row.id) } } });
        await prisma.role.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.user.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });
  // Conexão privilegiada curta (a mesma de `prisma`, que os moldes usam para semear): FK, CHECK e
  // trigger continuam valendo; o que se mede aqui é o SQLSTATE exato, não a tradução do Prisma.
  async function withAdmin<T>(work: (client: any) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: connectionString! });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  const INSERT_PRINT = `INSERT INTO process_document_prints
     (tenant_id, process_id, document_type, party_id, party_role, party_role_id, with_personal_data, printed_by)
   VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::uuid, false, $7::uuid)`;

  // Cada sentença roda dentro de BEGIN/ROLLBACK: o erro não deixa resíduo e a conexão segue utilizável.
  async function expectSqlState(client: any, label: string, code: string, sql: string, params: unknown[]): Promise<void> {
    await client.query("BEGIN");
    let failure: any;
    try {
      await client.query(sql, params);
    } catch (error) {
      failure = error;
    } finally {
      await client.query("ROLLBACK");
    }
    assert.ok(failure, `${label}: a sentença devia ter falhado com ${code}`);
    assert.equal(failure.code, code, `${label}: ${failure.message}`);
  }

  // ── T-D1 · RLS ENABLE+FORCE, texto da policy e isolamento de fato ──────────────────────────────────
  test("T-D1 — RLS forçada: policy pelo texto inteiro, leitura por organização e INSERT de outra organização recusado", async () => {
    const flags = await one<{ enabled: boolean; forced: boolean; policies: number }>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1`,
      [TABLE],
    );
    assert.deepEqual(flags, { enabled: true, forced: true, policies: 1 });

    const policy = await one<{ polname: string; qual: string; with_check: string }>(
      `SELECT polname, pg_get_expr(polqual, polrelid) AS qual, pg_get_expr(polwithcheck, polrelid) AS with_check
         FROM pg_policy WHERE polrelid = $1::regclass`,
      [TABLE],
    );
    assert.equal(policy.polname, "process_document_prints_tenant_isolation");
    assert.equal(normalize(policy.qual), EXPECTED_POLICY_EXPR);
    assert.equal(normalize(policy.with_check), EXPECTED_POLICY_EXPR);

    let roleUrl = "";
    const role = await identity.createEphemeralRole(prisma as any, connectionString!, (url: string) => {
      roleUrl = url;
      return createPrismaClient(url);
    });
    try {
      const posture = await asRole<{ rolsuper: boolean; rolbypassrls: boolean }>(
        roleUrl,
        undefined,
        async (client) => (await client.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows[0],
      );
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel medido é NOSUPERUSER NOBYPASSRLS");

      // Sem GUC: FORCE RLS filtra tudo (a linha semeada existe — provado pelo passo seguinte).
      const withoutGuc = await asRole<{ n: number }>(roleUrl, undefined, async (client) =>
        (await client.query(`SELECT count(*)::int AS n FROM process_document_prints`)).rows[0],
      );
      assert.equal(withoutGuc.n, 0, "sem app.current_tenant_id nenhuma linha aparece");

      const asA = await asRole<Array<{ id: string; tenant_id: string }>>(roleUrl, fx.tenantA, async (client) =>
        (await client.query(`SELECT id, tenant_id FROM process_document_prints ORDER BY id`)).rows,
      );
      assert.deepEqual(
        asA.map((row) => row.tenant_id),
        [fx.tenantA],
        "com o GUC de A só aparece linha de A",
      );
      assert.ok(asA.some((row) => row.id === fx.printA), "a linha semeada está visível para A");

      // Gravar linha de B sob o GUC de A → violação de política (WITH CHECK).
      await asRole(roleUrl, fx.tenantA, async (client) =>
        expectSqlState(
          client,
          "INSERT com tenant_id de B sob GUC de A",
          "42501",
          INSERT_PRINT,
          [fx.tenantB, fx.processB, "DRIVER_TERM", fx.partyB, "DRIVER", fx.driverRoleB, fx.userA],
        ),
      );
      // Controle positivo: a mesma gravação com o GUC certo passa (a policy não é uma negativa geral).
      await asRole(roleUrl, fx.tenantA, async (client) => {
        await client.query(INSERT_PRINT, [fx.tenantA, fx.processClosed, "DRIVER_TERM", fx.driverA, "DRIVER", fx.driverRoleA, fx.userA]);
      });
      assert.equal(await countPrints(fx.tenantA, fx.processClosed), 1, "o papel sem BYPASSRLS gravou a própria linha");

      // Defesa em profundidade: a conexão `prisma` dos testes é superuser e a RLS NÃO se aplica a
      // ela — quem segura a leitura cruzada nesse nível é o `tenant_id` no where do repositório.
      // Semeia uma impressão de B e lista como A sobre o processo de B: sem o filtro de tenant no
      // where, a linha de B vazaria (é exatamente isso que a mutação M18 remove).
      const printB = await insertPrint({
        tenant_id: fx.tenantB,
        process_id: fx.processB,
        document_type: "DRIVER_TERM",
        party_id: fx.partyB,
        party_role: "DRIVER",
        party_role_id: fx.driverRoleB,
        printed_by: fx.userA,
      });
      const prints = new RlsPrismaProcessDocumentPrintRepository(prisma as any);
      const crossTenant = await prints.listByProcess({ tenantId: fx.tenantA, processId: fx.processB, limit: 10 });
      assert.deepEqual(crossTenant.rows, [], "A não lê impressões do processo de B");
      assert.equal(crossTenant.nextBefore, null, "listagem cruzada vazia não sinaliza próxima página");
      const ownTenant = await prints.listByProcess({ tenantId: fx.tenantB, processId: fx.processB, limit: 10 });
      assert.deepEqual(ownTenant.rows.map((row) => row.id), [printB], "controle positivo: B lê a própria impressão");
    } finally {
      await role.drop();
    }
  });

  // ── T-D2 · FKs de três colunas (tenant-first) ───────────────────────────────────────────────────────
  test("T-D2 — FK de três colunas recusa party_id, process_id e party_role_id de outra organização", async () => {
    const rows = await query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = $1::regclass AND contype = 'f' ORDER BY conname`,
      [TABLE],
    );
    assert.deepEqual(
      rows.map((row) => row.conname),
      Object.keys(EXPECTED_CONSTRAINTS).filter((name) => name.endsWith("_fkey")).sort(),
    );
    for (const row of rows) assert.equal(normalize(row.def), EXPECTED_CONSTRAINTS[row.conname], `texto de ${row.conname}`);

    await withAdmin(async (client) => {
      // party_id existe em parties, mas pertence a B: a FK de (tenant_id, party_id) recusa.
      await expectSqlState(client, "party_id de outra organização", "23503", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "DRIVER_TERM", fx.partyB, null, null, fx.userA,
      ]);
      // process_id existe em impound_processes, mas pertence a B.
      await expectSqlState(client, "process_id de outra organização", "23503", INSERT_PRINT, [
        fx.tenantA, fx.processB, "DRIVER_TERM", fx.driverA, null, null, fx.userA,
      ]);
      // party_role_id existe em process_party_roles, mas pertence a B.
      await expectSqlState(client, "party_role_id de outra organização", "23503", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, "DRIVER", fx.driverRoleB, fx.userA,
      ]);
      // tenant_id inexistente: a FK simples de tenants também recusa.
      await expectSqlState(client, "tenant_id inexistente", "23503", INSERT_PRINT, [
        randomUUID(), fx.processActive, "DRIVER_TERM", fx.driverA, null, null, fx.userA,
      ]);
      // Controle positivo: tudo da mesma organização grava.
      await client.query("BEGIN");
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, "DRIVER", fx.driverRoleA, fx.userA]);
      await client.query("ROLLBACK");
    });
  });

  // ── T-D3 · CHECK do tipo e do papel ────────────────────────────────────────────────────────────────
  test("T-D3 — CHECK do tipo e do papel pelo texto inteiro; valor fora do conjunto dá 23514", async () => {
    const typeChk = await one<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'process_document_prints_type_chk' AND conrelid = $1::regclass`,
      [TABLE],
    );
    assert.equal(normalize(typeChk.def), EXPECTED_CONSTRAINTS.process_document_prints_type_chk);
    const roleChk = await one<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'process_document_prints_role_chk' AND conrelid = $1::regclass`,
      [TABLE],
    );
    assert.equal(normalize(roleChk.def), EXPECTED_CONSTRAINTS.process_document_prints_role_chk);

    await withAdmin(async (client) => {
      await expectSqlState(client, "document_type fora do conjunto", "23514", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "REPAIR_AUTHORIZATION", fx.driverA, null, null, fx.userA,
      ]);
      await expectSqlState(client, "document_type fora do conjunto (sentinela)", "23514", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "UNKNOWN_DOCUMENT_TYPE", fx.driverA, null, null, fx.userA,
      ]);
      await expectSqlState(client, "party_role fora do conjunto", "23514", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, "OWNER", fx.driverRoleA, fx.userA,
      ]);
      // Controle positivo: cada um dos quatro tipos novos da 12a grava (ROLLBACK para não deixar resíduo).
      await client.query("BEGIN");
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "RELEASE_RECEIPT", fx.driverA, null, null, fx.userA]);
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "AUCTION_COMMITMENT_TERM", fx.driverA, null, null, fx.userA]);
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "REPAIR_PRESENTATION_TERM", fx.driverA, null, null, fx.userA]);
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "JUDICIAL_RELEASE_TERM", fx.driverA, null, null, fx.userA]);
      await client.query("ROLLBACK");
    });
  });

  // ── T-D4 · CHECK do par papel × id do papel ────────────────────────────────────────────────────────
  test("T-D4 — papel e id do papel nascem e morrem juntos (CHECK do par pelo texto inteiro)", async () => {
    const pair = await one<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'process_document_prints_role_pair_chk' AND conrelid = $1::regclass`,
      [TABLE],
    );
    assert.equal(normalize(pair.def), EXPECTED_CONSTRAINTS.process_document_prints_role_pair_chk);

    await withAdmin(async (client) => {
      await expectSqlState(client, "party_role sem party_role_id", "23514", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, "DRIVER", null, fx.userA,
      ]);
      await expectSqlState(client, "party_role_id sem party_role", "23514", INSERT_PRINT, [
        fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, null, fx.driverRoleA, fx.userA,
      ]);
      // Controle positivo: os dois juntos passam; os dois ausentes também (transportador só do cadastro).
      await client.query("BEGIN");
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "TRANSPORT_AUTHORIZATION", fx.transporterA, null, null, fx.userA]);
      await client.query(INSERT_PRINT, [fx.tenantA, fx.processActive, "DRIVER_TERM", fx.driverA, "DRIVER", fx.driverRoleA, fx.userA]);
      await client.query("ROLLBACK");
    });
  });

  // ── T-D5 · append-only ─────────────────────────────────────────────────────────────────────────────
  test("T-D5 — trigger append-only pelo texto inteiro; UPDATE e DELETE dão restrict_violation (23001)", async () => {
    const trigger = await one<{ def: string }>(
      `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
        WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal AND t.tgname = 'process_document_prints_block_mutation'`,
      [TABLE],
    );
    assert.equal(normalize(trigger.def), EXPECTED_TRIGGER);
    const fn = await one<{ def: string }>(
      `SELECT pg_get_functiondef('process_document_prints_block_mutation()'::regprocedure) AS def`,
    );
    assert.equal(normalize(fn.def), EXPECTED_FUNCTION);

    await withAdmin(async (client) => {
      await expectSqlState(client, "UPDATE na linha gravada", "23001", `UPDATE process_document_prints SET with_personal_data = true WHERE id = $1::uuid`, [fx.printA]);
      await expectSqlState(client, "DELETE da linha gravada", "23001", `DELETE FROM process_document_prints WHERE id = $1::uuid`, [fx.printA]);
      const still = await client.query(`SELECT count(*)::int AS n FROM process_document_prints WHERE id = $1::uuid`, [fx.printA]);
      assert.equal(still.rows[0].n, 1, "a linha sobrevive às duas tentativas");
    });
  });

  // ── T-D6 · paridade banco × código do vocabulário de papéis ────────────────────────────────────────
  test("T-D6 — o CHECK process_party_roles_role_chk tem exatamente o conjunto de PROCESS_PARTY_ROLES", async () => {
    const check = await one<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'process_party_roles_role_chk'`,
    );
    const literals = [...check.def.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]);
    assert.ok(literals.length > 0, `nenhum literal extraído de: ${check.def}`);
    assert.deepEqual([...new Set(literals)].sort(), [...partyTypes.PROCESS_PARTY_ROLES].sort());
    assert.equal(partyTypes.PROCESS_PARTY_ROLES.length, 9, "os 9 papéis do §3.2");
  });

  // ── T-D7 · os quatro índices, pelo nome e pelo texto inteiro ───────────────────────────────────────
  test("T-D7 — os quatro índices existem com o indexdef esperado (ordem de colunas e UNIQUE inclusos)", async () => {
    const rows = await query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname`,
      [TABLE],
    );
    const byName = new Map(rows.map((row) => [row.indexname, normalize(row.indexdef)]));
    for (const [name, expected] of Object.entries(EXPECTED_INDEXES)) {
      assert.equal(byName.get(name), expected, `indexdef de ${name}`);
    }
    // O UNIQUE de (tenant_id, id) é o que garante a paginação estável por (printed_at, id) dentro da organização.
    const unique = await query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexdef LIKE 'CREATE UNIQUE%' ORDER BY indexname`,
      [TABLE],
    );
    assert.deepEqual(
      unique.map((row) => row.indexname),
      ["process_document_prints_pkey", "process_document_prints_tenant_id_id_key"],
    );
  });
  // ── T-D9 · censo do medidor ────────────────────────────────────────────────────────────────────────
  // Espelha scripts/build-metering-census.mjs (base.json + changes/*.json em ordem) para poder medir o
  // "sem o changes do bloco" SEM apagar nem mover arquivo rastreado (lição de 28/11).
  function censusWithout(excludedFile: string): string[] {
    const base = JSON.parse(readFileSync(path.join(ROOT, "config", "census", "metering", "base.json"), "utf8"));
    const tables = new Set<string>(base.tables as string[]);
    const dir = path.join(ROOT, "config", "census", "metering", "changes");
    for (const name of readdirSync(dir).filter((item) => item.endsWith(".json") && item !== excludedFile).sort()) {
      const event = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      for (const operation of event.operations ?? []) {
        if (operation.kind === "include") tables.add(operation.table);
        else if (operation.kind === "exclude") tables.delete(operation.table);
      }
    }
    return [...tables].sort();
  }

  test("T-D9 — o censo fecha com o changes do bloco e divergiria sem ele", () => {
    const changesFile = "b-leg-m08-06-document-prints.json";
    const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "gen-tenant-tables.mjs"), "--check"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: connectionString! },
      encoding: "utf8",
    });
    assert.match(output, /tabelas aprovadas/, output);

    const registered = JSON.parse(readFileSync(path.join(ROOT, "config", "census", "metering", "changes", changesFile), "utf8"));
    assert.equal(registered.id, "b-leg-m08-06-document-prints");
    assert.deepEqual(registered.operations, [{ kind: "include", table: TABLE }]);

    const withoutBlock = censusWithout(changesFile);
    assert.ok(!withoutBlock.includes(TABLE), "sem o changes do bloco a tabela fica FORA do censo aprovado");
    assert.ok(censusWithout("").includes(TABLE), "com todos os changes a tabela entra no censo");
  });

  // ── T-D10 · atomicidade pela ROTA (não pelo repositório) ───────────────────────────────────────────
  // Usuário, papel e app pela rota real em prisma; o escopo de acesso (pátio/autoridade/organização) é
  // gravado em user_access_scopes antes da chamada — o portão do serviço lê o banco, falha fechada.
  async function withRouteApp(
    scopes: Array<{ scopeType: "ORGANIZATION" } | { scopeType: "YARD"; yardId: string }>,
    work: (baseUrl: string, authHeaders: Record<string, string>) => Promise<void>,
  ): Promise<void> {
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);

    const suffix = randomUUID().slice(0, 8);
    const email = `operacao-${suffix}@example.invalid`;
    const user = (await withTenantRls(prisma as any, fx.tenantA, (tx: any) =>
      tx.user.create({ data: { tenant_id: fx.tenantA, name: "Operação Sintética", email } }),
    )) as { id: string; email: string };
    const role = await prisma.role.create({
      data: { tenant_id: fx.tenantA, key: "tenant_admin", name: `Operação ${suffix}`, scope: "tenant" },
    });
    for (const key of ["release:process", "impound:read", "impound:update", "parties:read", "parties:create", "parties:read_personal"]) {
      const permission = await ensurePermission(prisma as any, key);
      await prisma.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await prisma.userRoleAssignment.create({ data: { tenant_id: fx.tenantA, user_id: user.id, role_id: role.id } });
    for (const scope of scopes) {
      await prisma.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$2::uuid,$2::uuid)",
        fx.tenantA,
        user.id,
        scope.scopeType,
        scope.scopeType === "YARD" ? scope.yardId : null,
      );
    }

    const service = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        prisma as any,
        new repositories.TenantRepository(prisma as any),
        new repositories.UserRepository(prisma as any),
        new repositories.RoleRepository(prisma as any),
        new repositories.UserRoleRepository(prisma as any),
        new repositories.AuditLogRepository(prisma as any),
      ),
    );
    const server = createApp(service as any).listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: user.id, tenant_id: fx.tenantA, email, roles: [role.key] });
    assert.equal(role.key, "tenant_admin", "o papel do arnês tem chave do catálogo");
    const authHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    try {
      await work(baseUrl, authHeaders);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid", fx.tenantA, user.id);
      await prisma.userRoleAssignment.deleteMany({ where: { tenant_id: fx.tenantA, user_id: user.id } });
      await prisma.rolePermission.deleteMany({ where: { role_id: role.id } });
      await prisma.role.deleteMany({ where: { id: role.id } });
      // Os documentos que o arnês emitiu seguram o usuário (impound_process_documents_tenant_id_issued_by_fkey).
      // O ato é só-inserção também para o arnês: a limpeza desliga o gatilho só nesta transação, como o encerramento.
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.impoundProcessDocument.deleteMany({ where: { tenant_id: fx.tenantA, issued_by: user.id } });
      });
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  }

  test("T-D10 — pela rota real em prisma: resposta de erro não muda nada no banco; resposta 201 grava uma linha", async () => {
    await withRouteApp([{ scopeType: "ORGANIZATION" }], async (baseUrl, authHeaders) => {
      const printsClosedBefore = await countPrints(fx.tenantA, fx.processClosed);
      const printsActiveBefore = await countPrints(fx.tenantA, fx.processActive);
      const logsBefore = await countAccessLogs(fx.tenantA);

      // (a) estado recusado (CLOSED) → 409 e nada gravado.
      const denied = await call(baseUrl, `/api/v1/impound-processes/${fx.processClosed}/exit-documents/transport-authorization/prints`, authHeaders, { method: "POST", body: {} });
      assert.equal(denied.status, 409, JSON.stringify(denied.body));
      assert.equal(denied.body.error.code, "DOCUMENT_STATUS_NOT_ALLOWED");

      assert.equal(await countPrints(fx.tenantA, fx.processClosed), printsClosedBefore, "409 não gravou impressão");
      assert.equal(await countAccessLogs(fx.tenantA), logsBefore, "resposta de erro não gravou trilha de acesso");

      // (b) B-LEG-M08-06b (decisoes-dono.md:1197): o party_id antigo é IGNORADO — a autorização sai sem
      // pessoa, 201, uma linha com partyId null e nenhuma trilha (era 422 TRANSPORTER_NOT_AUTHORIZED).
      const transport = await call(
        baseUrl,
        `/api/v1/impound-processes/${fx.processActive}/exit-documents/transport-authorization/prints`,
        authHeaders,
        { method: "POST", body: { party_id: fx.driverA } },
      );
      assert.equal(transport.status, 201, JSON.stringify(transport.body));
      assert.equal(transport.body.data.partyId, null);
      assert.equal(transport.body.data.withPersonalData, false);
      assert.equal(await countPrints(fx.tenantA, fx.processActive), printsActiveBefore + 1, "o 201 sem pessoa gravou uma linha");

      // (c) Ambos os termos recusam o registro antigo e não gravam impressão nem acesso.
      for (const type of ["driver-term", "repair-shop-term"]) {
        const term = await call(baseUrl, `/api/v1/impound-processes/${fx.processActive}/exit-documents/${type}/prints`,
          authHeaders, { method: "POST", body: {} });
        assert.equal(term.status, 409, JSON.stringify(term.body));
        assert.equal(term.body.error.reason, "versioned_document_required");
        assert.equal(await countPrints(fx.tenantA, fx.processActive), printsActiveBefore + 1);
        assert.equal(await countAccessLogs(fx.tenantA), logsBefore);
      }
      assert.equal(transport.body.data.tenantId, undefined, "a resposta não expõe tenantId (§4.1 / A10)");
      assert.equal(transport.body.data.partyRole, null);
      const stored = await one<{ party_id: string | null; party_role: string | null; party_role_id: string | null; with_personal_data: boolean }>(
        `SELECT party_id, party_role, party_role_id, with_personal_data FROM process_document_prints WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        [fx.tenantA, transport.body.data.id],
      );
      assert.deepEqual(stored, { party_id: null, party_role: null, party_role_id: null, with_personal_data: false }, "a linha no banco não guarda pessoa");

      // A lista lê pela RLS do repositório Prisma e devolve só as linhas desta organização
      // (a mais recente primeiro: `printed_at desc, id desc`), sem nada da outra organização.
      const list = await call(baseUrl, `/api/v1/impound-processes/${fx.processActive}/exit-documents/prints`, authHeaders);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.deepEqual(list.body.data.map((row: any) => row.id), [transport.body.data.id, fx.printA]);
      // O documento emitido pela rota real não lê nem devolve pessoa (o papel do condutor existe no banco).
      const document = await call(baseUrl, `/api/v1/impound-processes/${fx.processActive}/exit-documents/driver-term`, authHeaders);
      assert.equal(document.status, 200, JSON.stringify(document.body));
      assert.equal(document.body.data.personalData, false);
      assert.equal(document.body.data.party, null);
      const raw = JSON.stringify(document.body);
      assert.ok(!raw.includes("Condutor Sintético A"), "o nome do condutor não entra na carga");
      assert.ok(!raw.includes("11144477735"), "o documento do condutor não entra na carga");
      assert.equal(document.body.data.print.yard.name, "Pátio Sintético A1", "o impresso traz o pátio do processo");
      assert.equal(await countAccessLogs(fx.tenantA), logsBefore, "o GET sem pessoa não gravou trilha");
    });
  });

  // ── T-E2-db · portão de pátio e de organização pela ROTA real (EMENDA-EIXOS-R2) ────────────────────
  test("documentos de saída isolam pátio e organização na rota real", async () => {
    await withRouteApp([{ scopeType: "YARD", yardId: fx.yardA1 }], async (baseUrl, authHeaders) => {
      const routes = (processId: string) => [
        { method: "GET", path: `/api/v1/impound-processes/${processId}/exit-documents/transport-authorization` },
        { method: "GET", path: `/api/v1/impound-processes/${processId}/exit-documents/driver-term` },
        { method: "GET", path: `/api/v1/impound-processes/${processId}/exit-documents/repair-shop-term` },
        { method: "GET", path: `/api/v1/impound-processes/${processId}/exit-documents/prints` },
        { method: "POST", path: `/api/v1/impound-processes/${processId}/exit-documents/transport-authorization/prints` },
        { method: "POST", path: `/api/v1/impound-processes/${processId}/exit-documents/driver-term/prints` },
        { method: "POST", path: `/api/v1/impound-processes/${processId}/exit-documents/repair-shop-term/prints` },
      ];
      const snapshot = async () => ({
        a2: await countPrints(fx.tenantA, fx.processA2),
        b: await countPrints(fx.tenantB, fx.processB),
        logsA: await countAccessLogs(fx.tenantA),
        logsB: await countAccessLogs(fx.tenantB),
      });
      const before = await snapshot();
      const missing = randomUUID();
      for (const [index, route] of routes(missing).entries()) {
        const absent = await call(baseUrl, route.path, authHeaders, route.method === "POST" ? { method: "POST", body: {} } : {});
        assert.equal(absent.status, 404, `${route.method} ${route.path}: ${JSON.stringify(absent.body)}`);
        assert.equal(absent.body.error.code, "PARTY_PROCESS_NOT_FOUND");
        for (const processId of [fx.processA2, fx.processB]) {
          const target = routes(processId)[index]!;
          const denied = await call(baseUrl, target.path, authHeaders, target.method === "POST" ? { method: "POST", body: {} } : {});
          assert.equal(denied.status, 404, `${target.method} ${target.path}: ${JSON.stringify(denied.body)}`);
          assert.deepEqual(denied.body.error, absent.body.error, "fora do escopo responde o MESMO 404 do processo inexistente");
        }
      }
      assert.deepEqual(await snapshot(), before, "nenhum 404 gravou impressão nem trilha");

      // Controle positivo: o pátio concedido abre o GET e o POST com o MESMO usuário.
      const own = await call(baseUrl, `/api/v1/impound-processes/${fx.processActive}/exit-documents/driver-term`, authHeaders);
      assert.equal(own.status, 200, JSON.stringify(own.body));
      assert.equal(own.body.data.party, null);
    });
  });

  // ── T-D12 · NG-2 da junta do PR #828 — cursor composto (printed_at, id) ────────────────────────────
  test("T-D12 — paginação por (printed_at, id): impressões no mesmo instante aparecem uma vez só entre páginas", async () => {
    const snapshotCondutor = { displayName: "Condutor Sintético A", documentType: "CPF", documentKey: "11144477735", contacts: [] };
    const processoEmpate = await makeProcess(fx.tenantA, fx.profileA, "ACTIVE_CUSTODY");
    const papelEmpate = await makeRole(fx.tenantA, processoEmpate, fx.driverA, "DRIVER", snapshotCondutor);
    const processoMicros = await makeProcess(fx.tenantA, fx.profileA, "ACTIVE_CUSTODY");
    const papelMicros = await makeRole(fx.tenantA, processoMicros, fx.driverA, "DRIVER", snapshotCondutor);
    const insertAt = async (processId: string, roleId: string, at: string): Promise<string> => {
      const rows = await query<{ id: string }>(
        `INSERT INTO process_document_prints
           (tenant_id, process_id, document_type, party_id, party_role, party_role_id, with_personal_data, printed_by, printed_at)
         VALUES ($1::uuid, $2::uuid, 'DRIVER_TERM', $3::uuid, 'DRIVER', $4::uuid, false, $5::uuid, $6::timestamptz)
         RETURNING id`,
        [fx.tenantA, processId, fx.driverA, roleId, fx.userA, at],
      );
      return rows[0]!.id;
    };
    const repo = new RlsPrismaProcessDocumentPrintRepository(prisma as any);

    // (a) Três impressões no MESMO instante (timestamptz(6) guarda microssegundos), página de 2.
    const mesmoInstante = "2026-12-11 10:00:00.123456+00";
    const idsEmpate = [
      await insertAt(processoEmpate, papelEmpate, mesmoInstante),
      await insertAt(processoEmpate, papelEmpate, mesmoInstante),
      await insertAt(processoEmpate, papelEmpate, mesmoInstante),
    ];
    const pagina1 = await repo.listByProcess({ tenantId: fx.tenantA, processId: processoEmpate, limit: 2 });
    assert.equal(pagina1.rows.length, 2, "a primeira página vem cheia");
    assert.ok(pagina1.nextBefore, "página cheia traz cursor para a próxima");
    const pagina2 = await repo.listByProcess({
      tenantId: fx.tenantA,
      processId: processoEmpate,
      limit: 2,
      before: pagina1.nextBefore!,
    });
    const vistosEmpate = [...pagina1.rows, ...pagina2.rows].map((row) => row.id);
    assert.deepEqual([...vistosEmpate].sort(), [...idsEmpate].sort(), "as 3 impressões do mesmo instante aparecem todas");
    assert.equal(new Set(vistosEmpate).size, 3, "nenhuma aparece duas vezes");

    // (b) Microssegundos distintos DENTRO do mesmo milissegundo (repro da junta: .1232/.1233/.1234),
    // página de 1 seguindo o cursor: o Date de JS truncaria para .123 e esconderia as demais.
    const idsMicros = [
      await insertAt(processoMicros, papelMicros, "2026-12-11 10:00:00.1232+00"),
      await insertAt(processoMicros, papelMicros, "2026-12-11 10:00:00.1233+00"),
      await insertAt(processoMicros, papelMicros, "2026-12-11 10:00:00.1234+00"),
    ];
    const colhidas: string[] = [];
    let cursor: any = null;
    for (let pagina = 0; pagina < 5; pagina += 1) {
      const result = await repo.listByProcess({
        tenantId: fx.tenantA,
        processId: processoMicros,
        limit: 1,
        ...(cursor ? { before: cursor } : {}),
      });
      colhidas.push(...result.rows.map((row) => row.id));
      if (!result.nextBefore) break;
      cursor = result.nextBefore;
    }
    assert.deepEqual([...colhidas].sort(), [...idsMicros].sort(), "limit 1 seguindo o cursor recolhe as 3, uma vez cada");
    assert.equal(new Set(colhidas).size, 3, "nenhuma repetida entre páginas");
  });

  async function call(
    baseUrl: string,
    route: string,
    headers: Record<string, string>,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}${route}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
}
