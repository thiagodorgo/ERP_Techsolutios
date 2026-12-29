// B-LEG-M08-06b (T-E4-db) — drill da migração `20261212190000_make_exit_document_party_optional` em BASE
// PRÓPRIA. Molde: tests/b-leg-m08-06-migration-drill-db.test.ts — deriva `<base>_m0806b_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho e derruba a base no teardown. O guard G6 de
// scripts/migration-transaction-guard.mjs exige que o NOME do diretório da migração apareça literalmente num
// `tests/*-migration-drill-db.test.ts`: é este arquivo.
//
// O que se prova (decisão do dono, decisoes-dono.md:1197 — documento de saída sem pessoa): party_id deixa de
// ser NOT NULL; o CHECK novo, pelo nome e pelo texto inteiro, impede linha sem pessoa com papel ou com dado
// pessoal; as ROTAS reais gravam os três documentos com party_id NULL; o drill por prefixo é atômico e a descida
// devolve o estado do bloco anterior.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261212190000_make_exit_document_party_optional";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "process_document_prints";
const CHECK_NAME = "process_document_prints_party_required_chk";
const CHECK_DEF =
  "CHECK (((party_id IS NOT NULL) OR ((party_role IS NULL) AND (party_role_id IS NULL) AND (with_personal_data = false))))";

const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");

// O arquivo não tem aspas nem dollar-quote: as sentenças são as do corpo, sem comentários, BEGIN e COMMIT.
function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

const connectionString = process.env.DATABASE_URL;
const dbModules = connectionString
  ? await Promise.all([
      import("../src/database/pg-connection.js"),
      import("pg"),
      import("./helpers/san3-18-modulos.js"),
      import("./helpers/db-permissions.js"),
    ])
  : null;

test("T-E4 (estático): a migração do 06b é atômica, aditiva e tem as duas sentenças do plano", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "o arquivo abre transação explícita (§C4)");
  assert.match(sql, /^COMMIT;/m, "o arquivo fecha a transação");
  assert.ok(!sql.includes("-- NAO-ATOMICA"));
  assert.ok(!/\bDROP\s+(TABLE|CONSTRAINT|INDEX|COLUMN|FUNCTION|TRIGGER|POLICY)\b/i.test(sql), "nenhum objeto é derrubado");
  assert.deepEqual(
    bodyStatements().map((statement) => statement.replace(/\s+/g, " ")),
    [
      'ALTER TABLE "process_document_prints" ALTER COLUMN "party_id" DROP NOT NULL',
      'ALTER TABLE "process_document_prints" ADD CONSTRAINT "process_document_prints_party_required_chk" CHECK (party_id IS NOT NULL OR (party_role IS NULL AND party_role_id IS NULL AND with_personal_data = false))',
    ],
  );
});

if (!connectionString) {
  test("T-E4-db (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar este drill.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ createPrismaClient }, pg, { TODOS_OS_MODULOS }, { ensurePermission }] = dbModules!;

  let admin: any;
  let db: any;
  let appPrisma: { $disconnect: () => Promise<void> } | null = null;
  let createdDatabase: string | undefined;
  let targetUrl = "";

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  after(async () => {
    if (appPrisma) await appPrisma.$disconnect();
    await db?.$disconnect();
    if (admin && createdDatabase) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
    process.env.DATABASE_URL = connectionString;
  });

  async function withClient<T>(work: (client: any) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: targetUrl });
    await client.connect();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  type State = { notNull: boolean; checks: string[]; partyCheck: string | null };

  async function state(): Promise<State> {
    return withClient(async (client) => {
      const notNull = (
        await client.query(
          `SELECT a.attnotnull FROM pg_attribute a WHERE a.attrelid = 'public.process_document_prints'::regclass AND a.attname = 'party_id'`,
        )
      ).rows[0].attnotnull as boolean;
      const rows = (
        await client.query(
          `SELECT con.conname, pg_get_constraintdef(con.oid) AS def FROM pg_constraint con
             JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = $1 AND con.contype = 'c' ORDER BY con.conname`,
          [TABLE],
        )
      ).rows as Array<{ conname: string; def: string }>;
      const party = rows.find((row) => row.conname === CHECK_NAME);
      return {
        notNull,
        checks: rows.map((row) => row.conname),
        partyCheck: party ? party.def.replace(/\s+/g, " ").trim() : null,
      };
    });
  }

  const BEFORE: State = {
    notNull: true,
    checks: ["process_document_prints_role_chk", "process_document_prints_role_pair_chk", "process_document_prints_type_chk"],
    partyCheck: null,
  };
  const AFTER: State = {
    notNull: false,
    checks: [CHECK_NAME, "process_document_prints_role_chk", "process_document_prints_role_pair_chk", "process_document_prints_type_chk"],
    partyCheck: CHECK_DEF,
  };
  // A descida não está no arquivo (a migração é aditiva): o drill a constrói. Só vale com a tabela sem linha
  // de party_id NULL — por isso o drill roda ANTES de a rota gravar.
  const DOWN = [
    `ALTER TABLE "${TABLE}" DROP CONSTRAINT "${CHECK_NAME}"`,
    `ALTER TABLE "${TABLE}" ALTER COLUMN "party_id" SET NOT NULL`,
  ];

  test("CHECK sem pessoa mantém papel e dado pessoal vazios nos três documentos", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_m0806b_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    targetUrl = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: "pipe",
    });
    db = createPrismaClient(targetUrl);

    // (1) o deploy real aplicou a migração; party_id aceita NULL; o CHECK novo, pelo nome e pelo texto inteiro.
    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    assert.deepEqual(await state(), AFTER, "attnotnull=false e o CHECK pelo texto inteiro");

    // (2) drill por prefixo e descida, com a tabela vazia.
    const statements = bodyStatements();
    assert.equal(statements.length, 2);
    await withClient(async (client) => {
      await client.query("BEGIN");
      for (const sql of DOWN) await client.query(sql);
      await client.query("COMMIT");
    });
    assert.deepEqual(await state(), BEFORE, "a descida devolve o estado da migração anterior");
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await withClient(async (client) => {
        await client.query("BEGIN");
        for (const sql of statements.slice(0, prefix)) await client.query(sql);
        await assert.rejects(client.query("SELECT 1/0"), /division by zero/);
        await client.query("ROLLBACK");
      });
      assert.deepEqual(await state(), BEFORE, `o prefixo quebrado de ${prefix} sentença(s) não deixa resíduo`);
    }
    const expectedByStep: State[] = [{ ...BEFORE, notNull: false }, AFTER];
    for (let step = 0; step < statements.length; step += 1) {
      await withClient((client) => client.query(statements[step]!));
      assert.deepEqual(await state(), expectedByStep[step], `estado após a etapa ${step + 1}`);
    }

    // (3) semeadura na base própria e a ROTA real com o app sobre ela.
    const suffix = randomUUID().slice(0, 8);
    const tenant = await db.tenant.create({
      data: { name: `M08-06b ${suffix}`, slug: `m0806b-${suffix}`, modules: [...TODOS_OS_MODULOS] },
    });
    const tenantId = tenant.id as string;
    const profile = await db.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT" },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantId);
    const yard = (await db.$queryRawUnsafe(
      `INSERT INTO yards (tenant_id, branch_id, name, address, street, address_number, address_neighborhood, address_city, address_state)
       VALUES ($1::uuid, $2::uuid, 'Pátio Sintético 06b', 'Endereço Sintético', 'Rua Sintética', '1', 'Bairro Sintético', 'Cidade Sintética', 'SP')
       RETURNING id`,
      tenantId, branchId,
    )) as Array<{ id: string }>;
    const processRows = (await db.$queryRawUnsafe(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, status, entered_at,
          regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
          regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade Sintética', 'SYN0B06', 'ACTIVE_CUSTODY', now(),
               'PUBLIC_AGREEMENT', 10, 30, 60, 15, 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb)
       RETURNING id`,
      tenantId,
      profile.id,
      yard[0]!.id,
    )) as Array<{ id: string }>;
    const processId = processRows[0]!.id;
    const partyRows = (await db.$queryRawUnsafe(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
       VALUES ($1::uuid, 'PERSON', 'Condutor Sintético 06b', 'CPF', '11144477735', 'CONFIRMED') RETURNING id`,
      tenantId,
    )) as Array<{ id: string }>;
    const roleRows = (await db.$queryRawUnsafe(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'DRIVER', '{}'::jsonb, 'legacy') RETURNING id`,
      tenantId,
      processId,
      partyRows[0]!.id,
    )) as Array<{ id: string }>;
    const email = `m0806b-${suffix}@example.invalid`;
    const user = await db.user.create({ data: { tenant_id: tenantId, name: "Operação Sintética", email } });
    const role = await db.role.create({ data: { tenant_id: tenantId, key: "tenant_admin", name: `Operação ${suffix}`, scope: "tenant" } });
    for (const key of ["release:process", "impound:read"]) {
      const permission = await ensurePermission(db, key);
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await db.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    await db.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)",
      tenantId,
      user.id,
    );

    // O app nasce DEPOIS da troca: o singleton Prisma das rotas usa a base própria.
    process.env.DATABASE_URL = targetUrl;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, { prisma: appClient }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/auth/index.js"),
        import("../src/database/prisma.js"),
      ]);
    appPrisma = appClient as any;
    const service = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        db,
        new repositories.TenantRepository(db),
        new repositories.UserRepository(db),
        new repositories.RoleRepository(db),
        new repositories.UserRoleRepository(db),
        new repositories.AuditLogRepository(db),
      ),
    );
    const server = createApp(service as any).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: [role.key] });
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const ids: string[] = [];
      for (const slug of ["transport-authorization", "driver-term", "repair-shop-term"]) {
        const post = async (rota: string) => {
          const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/${rota}`, { method: "POST", headers, body: "{}" });
          return { status: response.status, body: (await response.json()) as any };
        };
        const direct = await post(`exit-documents/${slug}/prints`);
        if (slug === "transport-authorization") {
          assert.equal(direct.status, 201, `${slug}: ${JSON.stringify(direct.body)}`);
          ids.push(direct.body.data.id);
          continue;
        }
        // Os dois termos só se imprimem pela versão guardada (dea36cf79): a rota antiga recusa, a de emissão grava.
        assert.equal(direct.status, 409, `${slug}: ${JSON.stringify(direct.body)}`);
        assert.equal(direct.body.error.reason, "versioned_document_required");
        const documentType = slug === "driver-term" ? "DRIVER_TERM" : "REPAIR_SHOP_TERM";
        const issued = await post(`documents/${documentType}/issue-and-print`);
        assert.equal(issued.status, 201, `${slug}: ${JSON.stringify(issued.body)}`);
        ids.push(issued.body.data.print.id);
      }
      const rows = (await db.$queryRawUnsafe(
        `SELECT document_type, party_id, party_role, party_role_id, with_personal_data FROM process_document_prints
          WHERE tenant_id = $1::uuid ORDER BY document_type`,
        tenantId,
      )) as Array<Record<string, unknown>>;
      assert.deepEqual(
        rows,
        ["DRIVER_TERM", "REPAIR_SHOP_TERM", "TRANSPORT_AUTHORIZATION"].map((documentType) => ({
          document_type: documentType,
          party_id: null,
          party_role: null,
          party_role_id: null,
          with_personal_data: false,
        })),
        "os três documentos gravados pelas rotas têm party_id NULL, sem papel e sem dado pessoal",
      );
      assert.equal(new Set(ids).size, 3);
      const logs = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid`,
        tenantId,
      )) as Array<{ n: number }>;
      assert.equal(logs[0]!.n, 0, "nenhuma trilha de acesso a dado pessoal");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // (4) o CHECK recusa linha sem pessoa com dado pessoal ou com papel; aceita a sem nada.
    await withClient(async (client) => {
      const insert = `INSERT INTO process_document_prints
         (tenant_id, process_id, document_type, party_id, party_role, party_role_id, with_personal_data, printed_by)
       VALUES ($1::uuid, $2::uuid, 'DRIVER_TERM', NULL, $3, $4::uuid, $5, $6::uuid)`;
      const attempt = async (label: string, params: unknown[]): Promise<any> => {
        await client.query("BEGIN");
        try {
          await client.query(insert, params);
          return undefined;
        } catch (error) {
          return error;
        } finally {
          await client.query("ROLLBACK");
        }
      };
      const personal = await attempt("dado pessoal", [tenantId, processId, null, null, true, user.id]);
      assert.equal(personal?.code, "23514", "party_id NULL com with_personal_data=true é recusado");
      assert.equal(personal?.constraint, CHECK_NAME);
      const withRole = await attempt("papel", [tenantId, processId, "DRIVER", roleRows[0]!.id, false, user.id]);
      assert.equal(withRole?.code, "23514", "party_id NULL com papel preenchido é recusado");
      assert.equal(withRole?.constraint, CHECK_NAME);
      const clean = await attempt("sem nada", [tenantId, processId, null, null, false, user.id]);
      assert.equal(clean, undefined, "party_id NULL sem papel e sem dado pessoal é aceito");
    });
  });
}
