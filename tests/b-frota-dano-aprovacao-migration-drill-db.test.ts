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

// B-FROTA-DANO-APROVACAO fatia F1 — drill por prefixo da migração aditiva
// 20261218160000_damage_discount_approval (discount_status + proposta/motivo/quem decide, quatro CHECKs
// de coerência com NOME FIXO, índice tenant-first, DROP DEFAULT na mesma transação e a permissão
// `damages:approve_discount` concedida SÓ ao tenant_admin). Molde: tests/b-frota-compras-migration-drill-db.test.ts.
// Cobre CA-10 (T-10 — o legado fica `legacy` com o débito intacto) e CA-13 (T-13 — aplica/reaplica/reverte em
// transação; CHECK ausente, default sobrando ou aplicação parcial matam o teste).

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261218160000_damage_discount_approval";
const PREVIOUS = "20261218120000_add_maintenance_order_supplier_id";
const TABLE = "damages";
const INDEX_NAME = "damages_tenant_discount_status_idx";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const NEW_COLUMNS = [
  { name: "discount_status", type: "text", nullable: "NO" },
  { name: "discount_proposed_amount", type: "numeric", nullable: "YES" },
  { name: "discount_proposed_installments", type: "integer", nullable: "YES" },
  { name: "discount_proposed_first_due_date", type: "timestamp with time zone", nullable: "YES" },
  { name: "discount_decided_by", type: "uuid", nullable: "YES" },
  { name: "discount_decided_at", type: "timestamp with time zone", nullable: "YES" },
  { name: "discount_decision_reason", type: "text", nullable: "YES" },
  { name: "discount_decision_action_id", type: "uuid", nullable: "YES" },
] as const;

const CHECK_NAMES = [
  "damages_discount_status_check",
  "damages_discount_driver_check",
  "damages_discount_decided_check",
  "damages_discount_reason_check",
] as const;

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("[CA-13] T-13-drill estático: 8 colunas, 4 CHECKs nomeados, DROP DEFAULT, índice e permissão só do tenant_admin", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;", "abre transação explícita");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;", "fecha transação explícita");
  assert.match(MIGRATION, /^\d{14}_damage_discount_approval$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION.slice(0, 14) > PREVIOUS.slice(0, 14), `o carimbo vem depois de ${PREVIOUS}`);

  const statements = bodyStatements();
  assert.equal(statements.length, 16, "8 ADD COLUMN + 4 ADD CONSTRAINT + CREATE INDEX + DROP DEFAULT + 2 INSERT");

  for (const column of NEW_COLUMNS) {
    assert.ok(
      statements.some((statement) => statement.includes(`ADD COLUMN "${column.name}"`)),
      `há um ADD COLUMN para ${column.name}`,
    );
  }
  for (const check of CHECK_NAMES) {
    assert.ok(
      statements.some((statement) => statement.includes(`ADD CONSTRAINT "${check}"`)),
      `há um ADD CONSTRAINT com o nome fixo ${check}`,
    );
  }
  assert.ok(statements.some((statement) => statement.includes(`CREATE INDEX "${INDEX_NAME}"`)), "índice tenant-first presente");
  assert.ok(
    sql.includes(`ALTER TABLE "${TABLE}" ALTER COLUMN "discount_status" DROP DEFAULT;`),
    "o DEFAULT do backfill é retirado na mesma transação",
  );

  // CA-10 (M-10): o backfill do legado é `legacy`, nunca `pending`.
  const statusColumn = statements.find((statement) => statement.includes('ADD COLUMN "discount_status"'));
  assert.ok(statusColumn, "ADD COLUMN discount_status existe");
  assert.match(statusColumn!, /DEFAULT 'legacy'/, "o backfill entra como legacy");
  assert.doesNotMatch(statusColumn!, /pending/, "o legado não pode virar pending");

  // Aditiva: não toca o extrato (o débito antigo não muda) e não tem DDL destrutiva. Só o CORPO executável
  // conta — o runbook de descida vive no cabeçalho como comentário e não é DDL, então não pode derrubar o drill.
  const body = executable.join("\n");
  assert.doesNotMatch(body, /professional_statement_entries/, "a migração não toca o extrato do profissional");
  assert.doesNotMatch(body, /\bDROP (COLUMN|CONSTRAINT|INDEX|TABLE)\b/, "nenhum DROP destrutivo no corpo");

  // CA-08 (também na base): a chave nasce concedida SÓ ao tenant_admin (super_admin/platform_admin bloqueados).
  assert.ok(/INSERT INTO permissions \(key, description\)[\s\S]*'damages:approve_discount'/.test(body));
  assert.match(body, /INSERT INTO role_permissions[\s\S]*r\.key IN \('tenant_admin'\)/, "o grão concede apenas tenant_admin");
  assert.doesNotMatch(body, /super_admin|platform_admin/, "admins de plataforma ficam fora do grão");
});

type ObjectState = { cols: string; checks: string; index: number; permission: string };

const APPLIED: ObjectState = {
  cols:
    "discount_decided_at|timestamp with time zone|YES|0;" +
    "discount_decided_by|uuid|YES|0;" +
    "discount_decision_action_id|uuid|YES|0;" +
    "discount_decision_reason|text|YES|0;" +
    "discount_proposed_amount|numeric|YES|0;" +
    "discount_proposed_first_due_date|timestamp with time zone|YES|0;" +
    "discount_proposed_installments|integer|YES|0;" +
    "discount_status|text|NO|0",
  checks:
    "damages_discount_decided_check;damages_discount_driver_check;damages_discount_reason_check;damages_discount_status_check",
  index: 1,
  // FRESCO (migrate deploy logo depois de CREATE DATABASE): a permissão existe e o papel `tenant_admin`
  // ainda NÃO foi semeado (papéis globais chegam pelo seed, não por migração), então o grão não tem alvo.
  permission: "1|0|0",
};

// MUNDO PROVISIONADO (papéis globais presentes, como produção): o grão da migração liga o tenant_admin.
const APPLIED_SEEDED: ObjectState = { ...APPLIED, permission: "1|1|0" };

const EMPTY: ObjectState = { cols: "", checks: "", index: 0, permission: "0|0|0" };

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("[CA-13] T-13-drill · drill por prefixo exige DATABASE_URL e CREATE DATABASE", {
    skip: "Executado no backend-postgres do CI.",
  });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let createdDatabase: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function objectState(client: ReturnType<typeof createPrismaClient>): Promise<ObjectState> {
    const [row] = await client.$queryRawUnsafe<Array<ObjectState>>(
      `SELECT
         (SELECT coalesce(string_agg(column_name || '|' || data_type || '|' || is_nullable || '|' || (column_default IS NOT NULL)::int::text, ';' ORDER BY column_name), '')
            FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
             AND column_name IN ('discount_status','discount_proposed_amount','discount_proposed_installments',
               'discount_proposed_first_due_date','discount_decided_by','discount_decided_at',
               'discount_decision_reason','discount_decision_action_id')) AS cols,
         (SELECT coalesce(string_agg(conname, ';' ORDER BY conname), '')
            FROM pg_constraint
           WHERE conrelid = $2::regclass AND contype = 'c'
             AND conname IN ('damages_discount_status_check','damages_discount_driver_check',
               'damages_discount_decided_check','damages_discount_reason_check')) AS checks,
         (SELECT count(*)::int FROM pg_indexes WHERE indexname = $3) AS index,
         (SELECT (SELECT count(*) FROM permissions WHERE key = 'damages:approve_discount')::text || '|' ||
                 (SELECT count(*) FROM role_permissions rp
                    JOIN permissions p ON p.id = rp.permission_id
                    JOIN roles r ON r.id = rp.role_id
                   WHERE p.key = 'damages:approve_discount' AND r.key = 'tenant_admin')::text || '|' ||
                 (SELECT count(*) FROM role_permissions rp
                    JOIN permissions p ON p.id = rp.permission_id
                    JOIN roles r ON r.id = rp.role_id
                   WHERE p.key = 'damages:approve_discount' AND r.key IN ('super_admin','platform_admin'))::text) AS permission`,
      TABLE,
      TABLE,
      INDEX_NAME,
    );
    return row!;
  }

  test("[CA-13] T-13-drill: deploy aplica o objeto exato; CHECKs têm dente; DEFAULT retirado; prefixo atômico reverte; legado intacto", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${base}_dano_aprov_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/, "nome de base derivado inseguro");
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${createdDatabase}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);

    assert.deepEqual(await objectState(db), APPLIED, "deploy materializa colunas/CHECKs/índice/permissão com o DEFAULT retirado");

    // Os CHECKs não são só nomes — têm dente (CA-13: "coluna sem CHECK" é vermelho).
    const checkDefs = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = ANY($1::text[]) ORDER BY conname`,
      [...CHECK_NAMES],
    );
    const byName: Record<string, string> = Object.fromEntries(checkDefs.map((row) => [row.conname, row.def]));
    assert.match(byName["damages_discount_status_check"], /legacy/, "status check fecha o domínio");
    assert.match(byName["damages_discount_status_check"], /approved/);
    assert.match(byName["damages_discount_driver_check"], /responsible_operator_profile_id/, "driver check liga situação ao motorista");
    assert.match(byName["damages_discount_decided_check"], /discount_decided_by/, "decided check exige quem");
    assert.match(byName["damages_discount_decided_check"], /discount_decision_action_id/, "decided check exige a ação idempotente");
    assert.match(byName["damages_discount_reason_check"], /btrim/, "reason check trima o motivo");

    // Motorista sintético para exercitar os CHECKs (status/garagem).
    const slug = `dano-aprov-${randomUUID().replaceAll("-", "").slice(0, 6)}`;
    const tenantId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Drill', $2, now())`, tenantId, slug);
    const [vehicle] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, 'DRILL00', 'Drill') RETURNING id`,
      tenantId,
    );
    const vehicleId = vehicle!.id;

    // Sem DEFAULT (M-13): inserir SEM discount_status falha no NOT NULL — o DEFAULT 'legacy' foi mesmo removido.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao) VALUES ($1::uuid, $2::uuid, now(), 'leve', 'sem-situacao')`,
        tenantId,
        vehicleId,
      ),
      /discount_status/,
      "inserir sem discount_status deve falhar (coluna sem DEFAULT)",
    );
    // Domínio fechado, pendência exige motorista e recusa exige motivo.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao, discount_status) VALUES ($1::uuid, $2::uuid, now(), 'leve', 'x', 'bogus')`,
        tenantId,
        vehicleId,
      ),
      /damages_discount_status_check/,
      "status fora do domínio é rejeitado",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao, discount_status) VALUES ($1::uuid, $2::uuid, now(), 'leve', 'x', 'pending')`,
        tenantId,
        vehicleId,
      ),
      /damages_discount_driver_check/,
      "pending sem motorista é rejeitado",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao, discount_status, discount_decided_by, discount_decided_at, discount_decision_action_id)
         VALUES ($1::uuid, $2::uuid, now(), 'leve', 'x', 'rejected', $1::uuid, now(), $1::uuid)`,
        tenantId,
        vehicleId,
      ),
      /damages_discount_(driver|reason)_check/,
      "rejected sem motivo ou sem motorista é rejeitado",
    );
    const [garage] = await db.$queryRawUnsafe<Array<{ id: string; status: string }>>(
      `INSERT INTO damages (tenant_id, vehicle_id, data, gravidade, descricao, discount_status) VALUES ($1::uuid, $2::uuid, now(), 'leve', 'garagem', 'no_driver') RETURNING id, discount_status AS status`,
      tenantId,
      vehicleId,
    );
    assert.equal(garage!.status, "no_driver", "no_driver sem motorista é aceito");
    await db.$executeRawUnsafe(`DELETE FROM damages WHERE id = $1::uuid`, garage!.id);

    // Desce a migração pelo runbook do cabeçalho (dependências na ordem) e semeia o mundo LEGADO.
    for (const statement of [
      `DELETE FROM role_permissions rp USING permissions p WHERE rp.permission_id = p.id AND p.key = 'damages:approve_discount'`,
      `DELETE FROM permissions WHERE key = 'damages:approve_discount'`,
      `DROP INDEX "${INDEX_NAME}"`,
      `ALTER TABLE "${TABLE}" DROP CONSTRAINT "damages_discount_reason_check"`,
      `ALTER TABLE "${TABLE}" DROP CONSTRAINT "damages_discount_decided_check"`,
      `ALTER TABLE "${TABLE}" DROP CONSTRAINT "damages_discount_driver_check"`,
      `ALTER TABLE "${TABLE}" DROP CONSTRAINT "damages_discount_status_check"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_decision_action_id"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_decision_reason"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_decided_at"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_decided_by"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_proposed_first_due_date"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_proposed_installments"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_proposed_amount"`,
      `ALTER TABLE "${TABLE}" DROP COLUMN "discount_status"`,
    ]) {
      await db.$executeRawUnsafe(statement);
    }
    assert.deepEqual(await objectState(db), EMPTY, "o runbook de descida remove o objeto por completo");

    // Mundo anterior ao bloco: dano com responsável + débito já lançado no extrato (o legado da PR-09).
    const legacyTenant = randomUUID();
    await db.$executeRawUnsafe(
      `INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`,
      legacyTenant,
      `legado-${legacyTenant.slice(0, 8)}`,
    );
    const [legacyUser] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Operador legado', $2) RETURNING id`,
      legacyTenant,
      `legado-${legacyTenant.slice(0, 8)}@example.invalid`,
    );
    const [legacyProfile] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO operator_profiles (tenant_id, user_id, full_name, is_active) VALUES ($1::uuid, $2::uuid, 'Motorista legado', true) RETURNING id`,
      legacyTenant,
      legacyUser!.id,
    );
    const [legacyVehicle] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, 'LEG1A23', 'Legado') RETURNING id`,
      legacyTenant,
    );
    const [legacyDamage] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO damages (tenant_id, vehicle_id, responsible_operator_profile_id, data, gravidade, descricao, status, custo_real)
       VALUES ($1::uuid, $2::uuid, $3::uuid, now() - interval '1 day', 'moderada', 'Dano legado', 'registrado', 500.00) RETURNING id`,
      legacyTenant,
      legacyVehicle!.id,
      legacyProfile!.id,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO professional_statement_entries (tenant_id, operator_profile_id, group_id, entry_type, direction, description, amount, installment_number, installment_total, due_date, competencia, status, source_type, source_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'damage', 'debit', 'Desconto legado', 500.00, 1, 5, now() + interval '30 days', '2026-11', 'pending', 'damage', $4::uuid)`,
      legacyTenant,
      legacyProfile!.id,
      randomUUID(),
      legacyDamage!.id,
    );
    const statementBefore = await statementDigest(db, legacyTenant);

    // Mundo provisionado, como produção: os papéis GLOBAIS existem (chegam pelo seed). Sem eles o grão
    // da migração não teria alvo. super_admin/platform_admin são criados de PROPÓSITO para provar que a
    // chave NÃO os alcança (o predicado fecha em tenant_admin) — são o dente do CA-08 no banco.
    for (const roleKey of ["tenant_admin", "super_admin", "platform_admin"]) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope)
         SELECT $1, $1, 'system'
          WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = $1 AND tenant_id IS NULL)`,
        roleKey,
      );
    }

    // CA-13: aplicar um prefixo quebrado reverte INTEIRO (transação atômica); nada parcial permanece.
    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction([
          ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
          db.$executeRawUnsafe(`SELECT * FROM dano_aprov_prefix_failure_${prefix}`),
        ]),
        undefined,
        `prefixo ${prefix} falha e reverte`,
      );
      assert.deepEqual(await objectState(db), EMPTY, `prefixo ${prefix} não deixa aplicação parcial`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectState(db), APPLIED_SEEDED, "re-aplicação do corpo converge para o objeto exato com o grão ligado ao tenant_admin");

    // CA-10: o legado fica `legacy` e o débito do extrato não muda um real.
    const [legacy] = await db.$queryRawUnsafe<Array<{ status: string }>>(
      `SELECT discount_status AS status FROM damages WHERE id = $1::uuid`,
      legacyDamage!.id,
    );
    assert.equal(legacy!.status, "legacy", "o dano anterior à migração fica legacy");
    assert.equal(await statementDigest(db, legacyTenant), statementBefore, "o débito antigo fica intacto (contagem e soma iguais)");
  });

  async function statementDigest(client: ReturnType<typeof createPrismaClient>, tenantId: string): Promise<string> {
    const [row] = await client.$queryRawUnsafe<Array<{ digest: string }>>(
      `SELECT coalesce(count(*)::text, '0') || '|' || coalesce(sum(amount)::text, '0') AS digest
         FROM professional_statement_entries WHERE tenant_id = $1::uuid`,
      tenantId,
    );
    return row!.digest;
  }
}