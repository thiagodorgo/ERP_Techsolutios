import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaNotificationRepository } from "../src/modules/impound/impound.notifications-prisma.repository.js";
import { RlsPrismaReceivedDocumentRepository } from "../src/modules/impound/impound.received-document-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-08 · drill da migração `20261201000000_impound_received_documents` (ofícios recebidos) e prova, no
// Postgres, das consultas novas das filas de notificação. Molde: `tests/impound-document-migration-drill-db.test.ts`
// (base PRÓPRIA por CREATE DATABASE + `prisma migrate deploy`) — M1 texto, M2 catálogo pós-deploy, M3 falha por
// prefixo, M4 papel efêmero + RLS, M5 repositórios Prisma sob papel sem bypass (filas e ofícios, duas organizações).
// Dados sintéticos.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261201000000_impound_received_documents";
const TABLE = "impound_received_documents";
const POLICY = "impound_received_documents_tenant_isolation";

const INDEXES = [
  "impound_received_documents_pkey",
  "impound_received_documents_tenant_id_id_key",
  "impound_received_documents_tenant_id_process_id_received_on_idx",
] as const;

const CHECKS = [
  "impound_received_documents_description_chk",
  "impound_received_documents_response_chk",
  "impound_received_documents_sender_chk",
  "impound_received_documents_void_chk",
  "impound_received_documents_void_reason_chk",
] as const;

const FKS = ["impound_received_documents_tenant_id_fkey", "impound_received_documents_tenant_id_process_id_fkey"] as const;

const SENTENCAS_DO_CORPO = 9;

const migrationSql = (): string =>
  readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

type Catalogo = {
  table: number;
  indexes: string[];
  checks: string[];
  fks: string[];
  rls: boolean | null;
  force: boolean | null;
  policy: number;
};

const VAZIO: Catalogo = { table: 0, indexes: [], checks: [], fks: [], rls: null, force: null, policy: 0 };
const CHEIO: Catalogo = {
  table: 1,
  indexes: [...INDEXES].sort(),
  checks: [...CHECKS].sort(),
  fks: [...FKS].sort(),
  rls: true,
  force: true,
  policy: 1,
};

async function catalog(db: any): Promise<Catalogo> {
  const [row] = (await db.$queryRawUnsafe(
    `SELECT
      (SELECT count(*)::int FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS table,
      COALESCE((SELECT array_agg(c.relname::text ORDER BY c.relname::text) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                 JOIN pg_class t ON t.oid = i.indrelid WHERE t.relname = '${TABLE}'), '{}') AS indexes,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AND contype = 'c'), '{}') AS checks,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AND contype = 'f'), '{}') AS fks,
      (SELECT relrowsecurity FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS rls,
      (SELECT relforcerowsecurity FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS force,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = '${TABLE}' AND policyname = '${POLICY}') AS policy`,
  )) as Catalogo[];
  return {
    ...row!,
    indexes: [...row!.indexes].sort(),
    checks: [...row!.checks].sort(),
    fks: [...row!.fks].sort(),
  };
}

// Organização + perfil + processo em custódia com t0 = `enteredDaysAgo` dias atrás e regime 10/30 (PUBLIC_AGREEMENT).
async function seed(db: any, plate: string, enteredDaysAgo: number): Promise<{ tenantId: string; processId: string }> {
  const slug = `leg-ofi-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [{ id: tenantId }] = (await db.$queryRawUnsafe(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`,
    slug,
  )) as Array<{ id: string }>;
  return withTenantRls(db, tenantId, async (tx) => {
    const [profile] = (await tx.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`,
      tenantId,
    )) as Array<{ id: string }>;
    const [proc] = (await tx.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', $3, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now() - ($4::int * interval '1 day'), 1, $5) RETURNING id::text`,
      tenantId,
      profile.id,
      plate,
      enteredDaysAgo,
      "a".repeat(64),
    )) as Array<{ id: string }>;
    return { tenantId, processId: proc.id };
  });
}

if (!connectionString) {
  test("B-LEG-M01-08 · drill da migração dos ofícios recebidos exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migração 20261201000000_impound_received_documents.",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let drillUrl: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("[M1] o texto da migração: BEGIN; … COMMIT;, sem concessão de privilégio, só a tabela nova", () => {
    const sql = migrationSql();
    const sentencas = bodyStatements();
    assert.equal(sentencas.length, SENTENCAS_DO_CORPO, `o corpo tem ${SENTENCAS_DO_CORPO} sentenças`);

    const linhas = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(linhas[0]?.trim(), "BEGIN;", "a 1ª sentença é BEGIN;");
    assert.equal(linhas.at(-1)?.trim(), "COMMIT;", "a última sentença é COMMIT;");
    assert.equal(/\bgrant\b/i.test(sql), false, "a migração concede privilégio");
    assert.equal(
      /\b(ALTER TABLE "(?!impound_received_documents")|DROP TABLE|NO FORCE|DISABLE ROW)/i.test(sentencas.join("\n")),
      false,
      "a migração só toca a tabela nova",
    );
  });

  test("[M2] migrate deploy cria a tabela, os 3 índices, os 2 FKs, as 5 restrições, RLS ligado e forçado e a política", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_ofi_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
    const [{ n }] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(n, 1, `a migração ${MIGRATION} não foi aplicada`);
    assert.deepEqual(await catalog(db), CHEIO, "o catálogo do B-LEG-M01-08");
  });

  test("[M3] falha por prefixo: nada fica aplicado — nem com a última sentença antes do COMMIT adulterada", async () => {
    assert.ok(db, "depende do deploy do M2");
    const statements = bodyStatements();
    assert.equal(statements.length, SENTENCAS_DO_CORPO);

    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${TABLE}"`);
    assert.deepEqual(await catalog(db), VAZIO, "ponto de partida do M3: a tabela não existe");

    const ultimaAdulterada = [...statements.slice(0, -1), `SELECT * FROM leg_ofi_falha_por_prefixo`];
    await assert.rejects(db.$transaction(ultimaAdulterada.map((statement: string) => db.$executeRawUnsafe(statement))));
    assert.deepEqual(await catalog(db), VAZIO, "a última sentença adulterada deixou resíduo");

    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_ofi_prefixo_${k}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await catalog(db), VAZIO, `prefixo k=${k} deixou resíduo`);
    }

    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), CHEIO, "depois da reaplicação do corpo íntegro, o catálogo é o do M2");
  });

  test("[M4] papel efêmero lê/grava; RLS forçado 0 linha sem contexto e só a própria organização; CHECKs de anulação e prazo", async () => {
    assert.ok(db && drillUrl, "depende do deploy do M2");
    const a = await seed(db, "TST1A23", 3);
    const b = await seed(db, "TST9Z99", 3);

    // CHECK: anular exige motivo; motivo sem anulação é recusado; prazo antes da data do ofício é recusado.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, description, voided_at) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Ofício', now())`,
        a.tenantId,
        a.processId,
      ),
      /impound_received_documents_void_chk/,
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, description, void_reason) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Ofício', 'motivo')`,
        a.tenantId,
        a.processId,
      ),
      /impound_received_documents_void_chk/,
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, response_due_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-10', '2026-11-09', 'Ofício')`,
        a.tenantId,
        a.processId,
      ),
      /impound_received_documents_response_chk/,
    );
    // FK composta: o processo de B não aceita ofício com tenant_id de A.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Ofício')`,
        a.tenantId,
        b.processId,
      ),
      /impound_received_documents_tenant_id_process_id_fkey/,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Ofício de B')`,
      b.tenantId,
      b.processId,
    );

    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const [posture] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel efêmero é NOSUPERUSER NOBYPASSRLS");

      const semContexto = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      assert.equal(semContexto[0]!.n, 0, "sem contexto de organização, o RLS FORÇADO devolve 0 linha");

      const visto = await withTenantRls(role.client as any, a.tenantId, async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO ${TABLE} (tenant_id, process_id, received_on, description) VALUES ($1::uuid, $2::uuid, '2026-11-02', 'Ofício de A')`,
          a.tenantId,
          a.processId,
        );
        const rows = (await tx.$queryRawUnsafe(`SELECT description FROM ${TABLE} ORDER BY description`)) as Array<{ description: string }>;
        return rows.map((row) => row.description);
      });
      assert.deepEqual(visto, ["Ofício de A"], "sob o contexto de A, a linha de B não aparece");
    } finally {
      await role.drop();
    }
  });

  test("[M5] repositórios Prisma sob papel sem bypass: filas de notificação e ofícios por organização", async () => {
    assert.ok(db && drillUrl, "depende do deploy do M2");
    const a = await seed(db, "ABC-1D23", 12); // inicial vencida há 2 dias
    const b = await seed(db, "ABC1D23", 12); // mesma placa em OUTRA organização

    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const notifications = new RlsPrismaNotificationRepository(role.client as any);
      const snapshot = await notifications.loadToNotifySnapshot(a.tenantId);
      assert.deepEqual(snapshot.candidates.map((c) => c.processId), [a.processId], "só o processo da organização A");
      assert.equal(snapshot.candidates[0]!.ownerNotifDays, 10, "regime capturado na abertura");
      assert.equal(snapshot.candidates[0]!.plate, "ABC-1D23");

      const due = await notifications.markDue({
        tenantId: a.tenantId,
        processId: a.processId,
        kind: "OWNER_INITIAL",
        dueAt: new Date(Date.now() - 2 * 86_400_000),
        occurredAt: new Date(),
      });
      assert.equal(due.created, true);
      await notifications.markDue({ tenantId: b.tenantId, processId: b.processId, kind: "OWNER_INITIAL", dueAt: new Date(), occurredAt: new Date() });

      const trail = await notifications.listTrail(a.tenantId, { plate: "abc1d23", page: 1, pageSize: 25 });
      assert.equal(trail.total, 1, "a placa digitada sem hífen acha 'ABC-1D23', e só na organização A");
      assert.equal(trail.items[0]!.vehicle.processId, a.processId);
      assert.equal(trail.items[0]!.notification.status, "DUE");
      assert.equal((await notifications.listTrail(a.tenantId, { status: "ISSUED", page: 1, pageSize: 25 })).total, 0);
      assert.deepEqual(await notifications.countTrailByStatus(a.tenantId, {}), { DUE: 1, ISSUED: 0, WAIVED: 0, FAILED: 0 });
      assert.deepEqual(await notifications.countTrailByStatus(a.tenantId, { kind: "COMPLEMENTARY_EDICT" }), { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 });

      const documents = new RlsPrismaReceivedDocumentRepository(role.client as any);
      assert.equal(await documents.processExists(a.tenantId, b.processId), false, "o processo de B não existe para A");
      const created = await documents.create({ tenantId: a.tenantId, processId: a.processId, receivedOn: "2026-11-02", description: "Ofício sintético", responseDueOn: "2026-11-10" });
      assert.equal(created.receivedOn, "2026-11-02", "DATE ida e volta sem deslocar o dia");
      assert.equal(created.responseDueOn, "2026-11-10");
      assert.equal(await documents.findById(b.tenantId, created.id), undefined, "B não acha o ofício de A");
      await assert.rejects(
        documents.voidDocument({ tenantId: b.tenantId, processId: a.processId, documentId: created.id, reason: "x", voidedAt: new Date() }),
        (error: { statusCode?: number }) => error.statusCode === 404,
      );
      const voided = await documents.voidDocument({ tenantId: a.tenantId, processId: a.processId, documentId: created.id, reason: "Processo errado", voidedAt: new Date() });
      assert.equal(voided.voidReason, "Processo errado");
      await assert.rejects(
        documents.voidDocument({ tenantId: a.tenantId, processId: a.processId, documentId: created.id, reason: "de novo", voidedAt: new Date() }),
        (error: { statusCode?: number }) => error.statusCode === 409,
      );
      assert.equal((await documents.listForProcess(a.tenantId, a.processId, false)).length, 0, "o anulado sai da lista padrão");
      assert.equal((await documents.listForProcess(a.tenantId, a.processId, true)).length, 1, "e continua na trilha");
    } finally {
      await role.drop();
    }
  });
}
