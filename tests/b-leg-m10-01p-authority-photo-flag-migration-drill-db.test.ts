import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import {
  AuthorityRepairPhotoService,
  type AuthorityRepairPhotoDeps,
  type AuthorityRepairPhotoUpload,
} from "../src/modules/authority/authority-repair-photo.service.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
} from "../src/modules/portal-shared/index.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01p — drill da migração 20261215100000_m10_01p_authority_photo_flag:
// coluna `can_upload_photos` — existentes ficam true (backfill via DEFAULT do ADD COLUMN na MESMA
// transação) e novas nascem false (SET DEFAULT false). Padrões: tests/leg-m09-01-migration-drill-db.test.ts
// (base + migrate deploy real) e tests/ass-05-vault-migration-drill-db.test.ts:171-179 (prefixo atômico).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261215100000_m10_01p_authority_photo_flag";
const migrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const sessionSecret = "authority-repair-photo-session-secret-32-bytes";
const logSecret = "authority-repair-photo-log-secret-32-bytes";

function bodyStatements(): string[] {
  return migrationSql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function rollbackStatement(): string {
  const line = migrationSql.split("\n").find((candidate) => candidate.includes("-- ROLLBACK (manual):"));
  assert.ok(line, "migração carrega o ROLLBACK manual no cabeçalho");
  return line.replace(/.*-- ROLLBACK \(manual\):\s*/, "").replace(/;\s*$/, "").trim();
}

function runMigrateDeploy(targetUrl: string): void {
  const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: targetUrl },
    stdio: "pipe",
    timeout: 900_000,
  });
}

test("B-LEG-M10-01p G0: texto da migração — transação, DEFAULT true→false, aditiva", () => {
  const executable = migrationSql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.deepEqual(executable.slice(1, -1), [
    'ALTER TABLE "authority_credentials" ADD COLUMN "can_upload_photos" BOOLEAN NOT NULL DEFAULT true;',
    'ALTER TABLE "authority_credentials" ALTER COLUMN "can_upload_photos" SET DEFAULT false;',
  ]);
  assert.equal(/\b(?:DROP|UPDATE|DELETE|TRUNCATE)\b/i.test(executable.slice(1, -1).join("\n")), false, "aditiva: nada além dos dois ALTERs");
  assert.equal(bodyStatements().length, 2);
});

async function flagColumnCount(db: PrismaClient): Promise<number> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'authority_credentials' AND column_name = 'can_upload_photos'`,
  )) as Array<{ n: number }>;
  return rows[0]!.n;
}

async function credentialColumnCount(db: PrismaClient): Promise<number> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'authority_credentials'`,
  )) as Array<{ n: number }>;
  return rows[0]!.n;
}

async function credentialRowCount(db: PrismaClient): Promise<number> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM authority_credentials`,
  )) as Array<{ n: number }>;
  return rows[0]!.n;
}

// Prova PELO PRODUTO (EMX-4, T-P4b-db): o leitor PRISMA devolve canUploadPhotos e o AuthorityRepairPhotoService
// decide o envio na MESMA base migrada do drill — findById ausente/nulo falharia fechado e o caso 1 viraria
// `forbidden`. Sessão (JWE) sobe em memória; approvals/presentations/impound são dublês em memória.
type TransferHarness = {
  readonly service: AuthorityRepairPhotoService;
  readonly accessLog: InMemoryPortalAccessLogRepository;
  readonly processId: string;
  readonly presentationId: string;
  readonly loadCalls: () => number;
  readonly addCalls: () => number;
  readonly loadUpload: () => Promise<AuthorityRepairPhotoUpload>;
};

function mountTransferHarness(drill: PrismaClient, tenantId: string): TransferHarness {
  const accessLog = new InMemoryPortalAccessLogRepository();
  const processId = randomUUID();
  const presentationId = randomUUID();
  const releaseId = randomUUID();
  let loadCalls = 0;
  let addCalls = 0;

  const impound = {
    addInspectionPhoto: async (_actor: unknown, _processId: string, input: { readonly position?: string }) => {
      addCalls += 1;
      return { id: randomUUID(), position: input.position ?? "PHOTO_STUB", createdAt: new Date() };
    },
  } as unknown as AuthorityRepairPhotoDeps["impound"];

  const service = new AuthorityRepairPhotoService({
    currentProcessAccess: async () => true,
    tenantId,
    credentials: new PrismaAuthorityCredentialRepository(drill),
    approvals: { findLinkedRelease: async () => ({ releaseId, alreadyApproved: true }) } as unknown as AuthorityRepairPhotoDeps["approvals"],
    presentations: { findById: async () => ({ id: presentationId, releaseId, presentedAt: undefined, voidedAt: undefined }) } as unknown as AuthorityRepairPhotoDeps["presentations"],
    impound,
    accessLog,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret,
    sessionSecret,
    minLatencyMs: 0,
  });

  const loadUpload = async (): Promise<AuthorityRepairPhotoUpload> => {
    loadCalls += 1;
    return { position: "PHOTO_01", file: {} } as unknown as AuthorityRepairPhotoUpload;
  };

  return {
    service,
    accessLog,
    processId,
    presentationId,
    loadCalls: () => loadCalls,
    addCalls: () => addCalls,
    loadUpload,
  };
}

if (!connectionString) {
  test("B-LEG-M10-01p · drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let drill: PrismaClient | undefined;
  let drillUrl: string | undefined;
  let databaseName: string | undefined;
  let beforeTenantId: string | undefined;
  let beforeActiveCredentialId: string | undefined;
  let afterTenantId: string | undefined;
  let afterActiveCredentialId: string | undefined;

  after(async () => {
    await drill?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("T-P4 — existente antes da migração fica true; contagem igual; coluna NOT NULL DEFAULT false", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m1001p_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();
    // 1º deploy: tudo (inclusive a flag) — depois reconstruímos o estado "anterior à flag".
    runMigrateDeploy(drillUrl);
    drill = createPrismaClient(drillUrl);
    assert.equal(await flagColumnCount(drill), 1, "pré-condição: coluna existe após o deploy completo");

    // Estado anterior: sem a coluna e sem o registro da migração.
    await drill.$executeRawUnsafe(`ALTER TABLE "authority_credentials" DROP COLUMN "can_upload_photos"`);
    await drill.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = ${MIGRATION_NAME}`;
    assert.equal(await flagColumnCount(drill), 0, "estado anterior: coluna ausente");

    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [tenantA] = (await drill.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id`,
      `M1001p A ${suffix}`, `m1001p-a-${suffix}`,
    )) as Array<{ id: string }>;
    const [tenantB] = (await drill.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id`,
      `M1001p B ${suffix}`, `m1001p-b-${suffix}`,
    )) as Array<{ id: string }>;
    beforeTenantId = tenantA!.id;

    // F13 (credential_unit_not_null): o deploy do head já traz a unidade obrigatória; credencial sintética
    // nasce com vínculo inequívoco (dado de fixture — o drill aqui é da flag de foto, não da nulabilidade).
    const [unitA] = (await drill.$queryRawUnsafe(
      `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', $2) RETURNING id`,
      tenantA!.id, `Unidade A ${suffix}`,
    )) as Array<{ id: string }>;
    const [unitB] = (await drill.$queryRawUnsafe(
      `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', $2) RETURNING id`,
      tenantB!.id, `Unidade B ${suffix}`,
    )) as Array<{ id: string }>;
    const [active] = (await drill.$queryRawUnsafe(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, authority_unit_id)
       VALUES ($1::uuid, $2, $3, $4, 'ACTIVE', $5::uuid) RETURNING id`,
      tenantA!.id, "Órgão Ativo", `ativo-${suffix}`, "scrypt$test$synthetic", unitA!.id,
    )) as Array<{ id: string }>;
    beforeActiveCredentialId = active!.id;
    await drill.$executeRawUnsafe(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, authority_unit_id)
       VALUES ($1::uuid, $2, $3, $4, 'SUSPENDED', $5::uuid)`,
      tenantB!.id, "Órgão Suspenso", `susp-${suffix}`, "scrypt$test$synthetic", unitB!.id,
    );

    const count = async (): Promise<number> =>
      ((await drill!.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM authority_credentials WHERE tenant_id IN ($1::uuid, $2::uuid)`,
        tenantA!.id, tenantB!.id,
      )) as Array<{ n: number }>)[0]!.n;
    assert.equal(await count(), 2, "contagem antes da migração");

    // 2º deploy real: aplica SOMENTE a flag (única pendente).
    runMigrateDeploy(drillUrl);
    assert.equal(await count(), 2, "contagem de linhas igual antes e depois");

    const flags = (await drill.$queryRawUnsafe(
      `SELECT status, can_upload_photos FROM authority_credentials WHERE tenant_id IN ($1::uuid, $2::uuid) ORDER BY status`,
      tenantA!.id, tenantB!.id,
    )) as Array<{ status: string; can_upload_photos: boolean }>;
    assert.deepEqual(
      flags.map((row) => [row.status, row.can_upload_photos]),
      [["ACTIVE", true], ["SUSPENDED", true]],
      "existentes (ACTIVE e SUSPENDED) recebem true pelo backfill do ADD COLUMN",
    );

    const [column] = (await drill.$queryRawUnsafe(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
        WHERE table_name = 'authority_credentials' AND column_name = 'can_upload_photos'`,
    )) as Array<{ is_nullable: string; column_default: string | null; data_type: string }>;
    assert.deepEqual(column, { is_nullable: "NO", column_default: "false", data_type: "boolean" });
  });

  test("T-P5sql — INSERT cru sem a coluna depois da migração nasce false", async () => {
    assert.ok(drill, "depende do deploy do T-P4");
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [tenant] = (await drill.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id`,
      `M1001p C ${suffix}`, `m1001p-c-${suffix}`,
    )) as Array<{ id: string }>;
    afterTenantId = tenant!.id;
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const [unitC] = (await drill.$queryRawUnsafe(
      `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', $2) RETURNING id`,
      tenant!.id, `Unidade C ${suffix}`,
    )) as Array<{ id: string }>;
    const [row] = (await drill.$queryRawUnsafe(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, authority_unit_id)
       VALUES ($1::uuid, $2, $3, $4, 'ACTIVE', $5::uuid) RETURNING id, can_upload_photos`,
      tenant!.id, "Órgão Novo", `novo-${suffix}`, "scrypt$test$synthetic", unitC!.id,
    )) as Array<{ id: string; can_upload_photos: boolean }>;
    afterActiveCredentialId = row!.id;
    assert.equal(row!.can_upload_photos, false, "DEFAULT false vale para INSERT sem a coluna");
  });

  test("T-P4b-db — leitor Prisma + AuthorityRepairPhotoService decidem na base migrada do drill", async () => {
    assert.ok(drillUrl && beforeTenantId && beforeActiveCredentialId && afterTenantId && afterActiveCredentialId, "depende dos T-P4/T-P5sql");
    // Cliente de drill PRÓPRIO deste teste (piscina nova): a prova pelo produto usa transações interativas
    // (withTenantRls); piscina nova elimina qualquer estado retido pela piscina que fez o deploy completo.
    const proofDrill = createPrismaClient(drillUrl);
    try {
      // Caso 1: ACTIVE criada ANTES da migração -> can_upload_photos=true -> upload `created`, 1 foto, loadUpload 1x.
      const case1 = mountTransferHarness(proofDrill, beforeTenantId);
      const session1 = await signAuthoritySession({ credentialId: beforeActiveCredentialId }, { secret: sessionSecret });
      const result1 = await case1.service.upload({
        authorization: `Bearer ${session1}`,
        processId: case1.processId,
        presentationId: case1.presentationId,
        ip: "192.0.2.99",
        userAgent: "drill-m1001p",
        loadUpload: case1.loadUpload,
      });
      assert.equal(result1.kind, "created");
      assert.equal(case1.loadCalls(), 1, "ctx.loadUpload chamado 1 vez no caso permitido");
      assert.equal(case1.addCalls(), 1, "uma foto gravada (impound.addInspectionPhoto 1x)");
      const case1Log = case1.accessLog.readForTests().filter((row) => row.action === "REPAIR_PHOTO_UPLOADED");
      assert.deepEqual(case1Log.map((row) => [row.outcome, row.processId]), [["AUTHORIZED", case1.processId]]);

      // Caso 2: ACTIVE criada DEPOIS da migração por INSERT sem a coluna -> false -> `forbidden`, 0 foto, loadUpload 0x.
      const case2 = mountTransferHarness(proofDrill, afterTenantId);
      const session2 = await signAuthoritySession({ credentialId: afterActiveCredentialId }, { secret: sessionSecret });
      const result2 = await case2.service.upload({
        authorization: `Bearer ${session2}`,
        processId: case2.processId,
        presentationId: case2.presentationId,
        ip: "192.0.2.99",
        userAgent: "drill-m1001p",
        loadUpload: case2.loadUpload,
      });
      assert.equal(result2.kind, "forbidden", "findById mapeia false -> envio negado (prova o EMX-3)");
      assert.equal(case2.loadCalls(), 0, "multipart não é lido sem a flag");
      assert.equal(case2.addCalls(), 0, "nenhuma foto gravada sem a flag");
      const case2Log = case2.accessLog.readForTests().filter((row) => row.action === "REPAIR_PHOTO_UPLOADED");
      assert.deepEqual(case2Log.map((row) => [row.outcome, row.processId]), [["FORBIDDEN", undefined]]);
    } finally {
      await proofDrill.$disconnect();
    }
  });

  test("T-P10 — prefixo k=1 não deixa resíduo; ROLLBACK do cabeçalho tira só a coluna", async () => {
    assert.ok(drill, "depende do deploy do T-P4");
    const statements = bodyStatements();
    assert.equal(statements.length, 2);

    // Prefixo atômico: sem a coluna, cada prefixo quebrado (prefixo + SELECT de tabela inexistente) reverte por inteiro.
    await drill.$executeRawUnsafe(`ALTER TABLE "authority_credentials" DROP COLUMN "can_upload_photos"`);
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [
        ...statements.slice(0, k).map((sql: string) => drill!.$executeRawUnsafe(sql)),
        drill.$executeRawUnsafe(`SELECT * FROM m1001p_prefix_failure_${k}`),
      ];
      await assert.rejects(drill.$transaction(broken));
      assert.equal(await flagColumnCount(drill), 0, `prefixo k=${k} não deixa resíduo`);
    }
    await drill.$transaction(statements.map((sql: string) => drill!.$executeRawUnsafe(sql)));
    assert.equal(await flagColumnCount(drill), 1, "corpo íntegro reaplica a coluna");

    // ROLLBACK do cabeçalho, dentro de BEGIN…ROLLBACK: remove APENAS a coluna (as demais permanecem, linhas intactas).
    const columnsBefore = await credentialColumnCount(drill);
    const rowsBefore = await credentialRowCount(drill);
    const rollback = rollbackStatement();
    await assert.rejects(
      drill.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(rollback);
        assert.equal(await flagColumnCount(tx as unknown as PrismaClient), 0, "dentro da transação a coluna some");
        assert.equal(await credentialColumnCount(tx as unknown as PrismaClient), columnsBefore - 1, "nenhuma outra coluna é tocada");
        assert.equal(await credentialRowCount(tx as unknown as PrismaClient), rowsBefore, "linhas intactas");
        await tx.$executeRawUnsafe(`SELECT * FROM m1001p_rollback_guard_missing`);
      }),
    );
    assert.equal(await flagColumnCount(drill), 1, "o ROLLBACK desfaz o DROP e a coluna volta");
  });
}