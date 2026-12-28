import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

// F2b/Y5 (B-DEPLOY-ACESSOS-INICIAIS, CA-19) — drill da migração 20270110075000_fleet_grant_platform_actor
// num banco descartável: envelope BEGIN/COMMIT, falha injetada em cada prefixo, ida, definições de FK e CHECK
// pelo texto inteiro, estado final com os dois formatos de autoria, concessões permanentes pré-existentes
// preservadas sem reescrita, recusa dos pares de autoria inválidos, volta atrás (a que está escrita no
// cabeçalho do arquivo e trata explicitamente as concessões criadas no novo formato) e nova ida.
const MIGRACAO = "20270110075000_fleet_grant_platform_actor";
const url = process.env.DATABASE_URL;
const read = (name: string): string =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const statements = (text: string): string[] =>
  text.split("\n").filter((line) => !line.startsWith("--")).join("\n").split(";").map((part) => part.trim()).filter(Boolean);

const up = read(MIGRACAO);
const steps = statements(up).slice(1, -1);
// A volta atrás é o texto comentado do cabeçalho: o que está escrito é o que roda aqui.
const down = up.slice(up.indexOf("-- Volta atrás")).split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(3)).join("\n");

test(`arquivo da migração ${MIGRACAO}: envelope, só acréscimo na tabela, XOR literal e volta explícita`, () => {
  const all = statements(up);
  assert.equal(all[0], "BEGIN");
  assert.equal(all.at(-1), "COMMIT");
  // O contrato inteiro, sentença a sentença: M-AUTOR (remover o XOR) e M-VALIDADE (regra antiga de prazo)
  // morrem aqui antes de qualquer banco.
  assert.deepEqual(steps, [
    `ALTER TABLE "user_permission_grants" ALTER COLUMN "created_by" DROP NOT NULL`,
    `ALTER TABLE "user_permission_grants" ALTER COLUMN "updated_by" DROP NOT NULL`,
    `ALTER TABLE "user_permission_grants" ADD COLUMN "created_by_platform" UUID`,
    `ALTER TABLE "user_permission_grants" ADD COLUMN "updated_by_platform" UUID`,
    `ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_created_by_platform_fkey" FOREIGN KEY ("created_by_platform") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_updated_by_platform_fkey" FOREIGN KEY ("updated_by_platform") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE`,
    `ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_created_author_check" CHECK (("created_by" IS NULL) <> ("created_by_platform" IS NULL))`,
    `ALTER TABLE "user_permission_grants" ADD CONSTRAINT "user_permission_grants_updated_author_check" CHECK (("updated_by" IS NULL) <> ("updated_by_platform" IS NULL))`,
  ]);
  // A regra genérica de cronologia vigente (20261231100000) é preservada: nenhuma sentença a toca, e
  // nenhuma reescreve dado histórico.
  assert.ok(!steps.some((step) => step.includes("user_permission_grants_validity_check")), "nenhuma sentença toca na regra de validade vigente");
  assert.ok(!steps.some((step) => /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|MERGE|COPY)\b/i.test(step)), "nenhuma reescrita de dado histórico");
  // O controle de volta trata explicitamente as concessões criadas no novo formato antes de restaurar o antigo.
  assert.match(down, /BEGIN;/);
  assert.match(down, /DELETE FROM "user_permission_grants" WHERE "created_by" IS NULL OR "updated_by" IS NULL OR "created_by_platform" IS NOT NULL OR "updated_by_platform" IS NOT NULL;/);
  assert.match(down, /DROP CONSTRAINT "user_permission_grants_created_author_check";/);
  assert.match(down, /DROP CONSTRAINT "user_permission_grants_updated_author_check";/);
  assert.match(down, /DROP CONSTRAINT "user_permission_grants_created_by_platform_fkey";/);
  assert.match(down, /DROP CONSTRAINT "user_permission_grants_updated_by_platform_fkey";/);
  assert.match(down, /DROP COLUMN "created_by_platform";/);
  assert.match(down, /DROP COLUMN "updated_by_platform";/);
  assert.match(down, /ALTER COLUMN "created_by" SET NOT NULL;/);
  assert.match(down, /ALTER COLUMN "updated_by" SET NOT NULL;/);
  assert.match(down, /COMMIT;/);
});

if (!url) {
  test(`drill ${MIGRACAO} requer DATABASE_URL`, { skip: "backend-postgres fornece banco migrado" });
} else {
  test(`migracao ${MIGRACAO}: prefixo, ida, volta e nova ida`, async () => {
    const name = `frotaautoria_drill_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    const target = new URL(url);
    target.pathname = `/${name}`;
    let client: pg.Client | undefined;
    try {
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
      const db = new pg.Client({ connectionString: target.toString() });
      client = db;
      await db.connect();
      // Pré-requisitos mínimos: as tabelas referenciadas pelas FKs da concessão.
      await db.query(`
        CREATE TABLE tenants (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
        CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id), UNIQUE (tenant_id, id));
        CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL UNIQUE);
      `);
      // A tabela exatamente como a cadeia a deixa antes da nova migração: DDL de 20261201190000 (só as
      // sentenças da própria tabela; o seed de catálogo não participa) + a regra de validade de 20261231100000.
      for (const statement of statements(read("20261201190000_add_user_permission_grants")).filter((part) => part.includes("user_permission_grants"))) {
        await db.query(statement);
      }
      for (const statement of statements(read("20261231100000_allow_permanent_user_permission_grants")).slice(1, -1)) {
        await db.query(statement);
      }

      // Semente: organização, admin de plataforma DE OUTRA organização (a FK simples permite), pessoa alvo.
      const [tenant, platformTenant] = [randomUUID(), randomUUID()];
      await db.query("INSERT INTO tenants (id) VALUES ($1), ($2)", [tenant, platformTenant]);
      const [orgUser, platformUser, targetUser] = [randomUUID(), randomUUID(), randomUUID()];
      await db.query("INSERT INTO users (id, tenant_id) VALUES ($1, $2), ($3, $4), ($5, $2)", [orgUser, tenant, platformUser, platformTenant, targetUser]);
      const keys = [
        "work_orders:create", "mobile:tow:intake", "screen:fleet.fuel", "screen:fleet.maintenance",
        "screen:fleet.fines", "screen:fleet.insurance", "screen:fleet.damages", "screen:fleet.statement",
        "screen:tenant.users", "screen:tenant.audit", "screen:patios.yards", "screen:operations.map",
      ];
      const permission: string[] = [];
      for (const key of keys) {
        const { rows } = await db.query("INSERT INTO permissions (key) VALUES ($1) RETURNING id", [key]);
        permission.push(rows[0].id as string);
      }

      // Concessões válidas anteriores, inclusive as permanentes de prazo nulo já aprovadas (regra de
      // 20261231100000:5–6) — todas de autoria de organização, o formato único de hoje.
      const grant = (permissionId: string, effect: "allow" | "deny", expiresAt: Date | null) =>
        db.query(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, 'Concessão anterior ao novo formato (drill F2b).', $6, $6)`,
          [tenant, targetUser, permissionId, effect, expiresAt, orgUser],
        );
      await grant(permission[0], "allow", null); // work_orders:create permanente
      await grant(permission[1], "allow", null); // mobile:tow:intake permanente
      await grant(permission[2], "allow", new Date(Date.now() + 30 * 86_400_000)); // datada
      await grant(permission[3], "deny", null); // deny histórico sem prazo
      const SELECT_CONCESSOES = `SELECT id, permission_id, effect, starts_at, expires_at, revoked_at, created_by, updated_by
        FROM user_permission_grants`;
      const SELECT_ANTERIORES = `${SELECT_CONCESSOES} ORDER BY permission_id`;
      const anteriores = (await db.query(SELECT_ANTERIORES)).rows;
      assert.equal(anteriores.length, 4);

      const shape = async (): Promise<Record<string, unknown>> => (await db.query(`
        SELECT (SELECT json_agg(json_build_array(attname, format_type(atttypid, atttypmod), attnotnull) ORDER BY attname) FROM pg_attribute
                 WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped) AS columns,
               (SELECT json_agg(json_build_array(conname, pg_get_constraintdef(oid)) ORDER BY conname) FROM pg_constraint WHERE conrelid = c.oid) AS constraints,
               (SELECT json_agg(json_build_array(indexname, indexdef) ORDER BY indexname) FROM pg_indexes WHERE tablename = 'user_permission_grants') AS indexes,
               (SELECT json_agg(json_build_array(polname, pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))) FROM pg_policy WHERE polrelid = c.oid) AS policies,
               c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c WHERE c.oid = 'user_permission_grants'::regclass`)).rows[0];
      const base = await shape();

      // Falha injetada em cada prefixo: o envelope desfaz tudo, nada de resto nem de dado tocado.
      for (let k = 1; k <= steps.length; k += 1) {
        await assert.rejects(db.query(`BEGIN; ${steps.slice(0, k).join("; ")}; SELECT 1/0; COMMIT;`), /division by zero/);
        await db.query("ROLLBACK");
        assert.deepEqual(await shape(), base, `falha depois do passo ${k} não deixa resto`);
        assert.deepEqual((await db.query(SELECT_ANTERIORES)).rows, anteriores, `falha depois do passo ${k} não toca nas concessões`);
      }

      // Ida.
      await db.query(up);
      const applied = await shape();
      const baseDefs = new Map(base.constraints as Array<[string, string]>);
      const defs = new Map(applied.constraints as Array<[string, string]>);
      // Definições de FK e CHECK pelo nome e pelo texto inteiro.
      assert.equal(defs.get("user_permission_grants_created_by_platform_fkey"), "FOREIGN KEY (created_by_platform) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT");
      assert.equal(defs.get("user_permission_grants_updated_by_platform_fkey"), "FOREIGN KEY (updated_by_platform) REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT");
      assert.equal(defs.get("user_permission_grants_created_author_check"), "CHECK (((created_by IS NULL) <> (created_by_platform IS NULL)))");
      assert.equal(defs.get("user_permission_grants_updated_author_check"), "CHECK (((updated_by IS NULL) <> (updated_by_platform IS NULL)))");
      // A regra genérica de cronologia vigente é a mesma de antes (M-VALIDADE, que restaura a regra antiga
      // com "deny", muda este texto ou derruba o insert permanente mais abaixo).
      assert.equal(defs.get("user_permission_grants_validity_check"), baseDefs.get("user_permission_grants_validity_check"));
      assert.doesNotMatch(defs.get("user_permission_grants_validity_check") ?? "", /deny/, "a regra antiga, que rejeita grants permanentes legítimos, não voltou");
      // Só as quatro restrições novas; todo o resto (FKs compostas, effect, reason, validade, pkey) intacto.
      assert.deepEqual(
        (applied.constraints as Array<[string, string]>).map(([conname]) => conname),
        [...(base.constraints as Array<[string, string]>).map(([conname]) => conname),
          "user_permission_grants_created_author_check", "user_permission_grants_created_by_platform_fkey",
          "user_permission_grants_updated_author_check", "user_permission_grants_updated_by_platform_fkey"].sort(),
      );
      // Colunas: autores de organização opcionais, autores de plataforma novos e opcionais; nada mais muda.
      const cols = new Map((applied.columns as Array<[string, string, boolean]>).map(([attname, tipo, obrigatoria]) => [attname, [tipo, obrigatoria]]));
      assert.deepEqual(cols.get("created_by"), ["uuid", false]);
      assert.deepEqual(cols.get("updated_by"), ["uuid", false]);
      assert.deepEqual(cols.get("created_by_platform"), ["uuid", false]);
      assert.deepEqual(cols.get("updated_by_platform"), ["uuid", false]);
      assert.deepEqual(applied.indexes, base.indexes, "nenhum índice muda");
      assert.deepEqual(applied.policies, base.policies, "a política de isolamento não muda");
      assert.deepEqual([applied.relrowsecurity, applied.relforcerowsecurity], [true, true], "RLS habilitado e forçado");

      // Concessões permanentes pré-existentes preservadas: mesmas linhas, novos campos nulos, sem reescrita.
      assert.deepEqual((await db.query(SELECT_ANTERIORES)).rows, anteriores, "as concessões anteriores — inclusive as permanentes de prazo nulo — passam intactas pelo novo XOR");
      const autoria = (await db.query(`SELECT created_by_platform, updated_by_platform FROM user_permission_grants ORDER BY permission_id`)).rows;
      assert.deepEqual(autoria, [{ created_by_platform: null, updated_by_platform: null }, { created_by_platform: null, updated_by_platform: null }, { created_by_platform: null, updated_by_platform: null }, { created_by_platform: null, updated_by_platform: null }]);

      // Estado final com os dois formatos: liberação de Frota pela plataforma, sem prazo (válida até
      // revogação, D-DONO-2212-RODADA-8-ACESSOS item 1), com autor de plataforma DE OUTRA organização.
      const { rows: [platformGrant] } = await db.query(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, created_by_platform, updated_by, updated_by_platform)
         VALUES ($1, $2, $3, 'allow', NULL, 'Liberação de Frota pela plataforma, válida até revogação (drill F2b).', NULL, $4, NULL, $4)
         RETURNING id`,
        [tenant, targetUser, permission[4], platformUser],
      );
      // Revogação pela plataforma: quem revoga escreve a própria autoria no par correspondente.
      await db.query(`UPDATE user_permission_grants SET revoked_at = now(), updated_by_platform = $2 WHERE id = $1`, [platformGrant.id, platformUser]);
      const [revogada] = (await db.query(`SELECT revoked_at, created_by, created_by_platform, updated_by, updated_by_platform FROM user_permission_grants WHERE id = $1`, [platformGrant.id])).rows;
      assert.ok(revocada.revoked_at instanceof Date);
      assert.deepEqual([revogada.created_by, revogada.created_by_platform], [null, platformUser]);
      assert.deepEqual([revogada.updated_by, revogada.updated_by_platform], [null, platformUser]);
      const formatos = (await db.query(
        `SELECT (count(*) FILTER (WHERE created_by IS NOT NULL AND created_by_platform IS NULL))::int AS organizacao,
                (count(*) FILTER (WHERE created_by IS NULL AND created_by_platform IS NOT NULL))::int AS plataforma
         FROM user_permission_grants`,
      )).rows[0];
      assert.deepEqual(formatos, { organizacao: 4, plataforma: 1 }, "os dois formatos de autoria coexistem");

      // Pares de autoria inválidos: nenhum autor ou dois autores em qualquer par, e FK de plataforma unknown.
      const recusa = (codigo: string, objeto: string) => (error: unknown) =>
        (error as { code?: string }).code === codigo && (error as { constraint?: string }).constraint === objeto;
      const caso = (permissionId: string, cb: string | null, cbp: string | null, ub: string | null, ubp: string | null) =>
        db.query(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, created_by_platform, updated_by, updated_by_platform)
           VALUES ($1, $2, $3, 'allow', now() + interval '1 day', 'Par de autoria inválido (drill F2b).', $4, $5, $6, $7)`,
          [tenant, targetUser, permissionId, cb, cbp, ub, ubp],
        );
      await assert.rejects(caso(permission[5], null, null, orgUser, null), recusa("23514", "user_permission_grants_created_author_check"), "criação sem nenhum autor");
      await assert.rejects(caso(permission[6], orgUser, platformUser, orgUser, null), recusa("23514", "user_permission_grants_created_author_check"), "criação com dois autores");
      await assert.rejects(caso(permission[7], orgUser, null, null, null), recusa("23514", "user_permission_grants_updated_author_check"), "atualização sem nenhum autor");
      await assert.rejects(caso(permission[8], orgUser, null, orgUser, platformUser), recusa("23514", "user_permission_grants_updated_author_check"), "atualização com dois autores");
      await assert.rejects(caso(permission[9], null, randomUUID(), orgUser, null), recusa("23503", "user_permission_grants_created_by_platform_fkey"), "autor de plataforma inexistente na criação");
      await assert.rejects(caso(permission[10], orgUser, null, null, randomUUID()), recusa("23503", "user_permission_grants_updated_by_platform_fkey"), "autor de plataforma inexistente na atualização");

      // Volta atrás: o controle escrito no cabeçalho trata explicitamente as concessões do novo formato.
      await db.query(down);
      assert.deepEqual(await shape(), base, "a volta atrás devolve a tabela de antes");
      assert.deepEqual((await db.query(SELECT_ANTERIORES)).rows, anteriores, "as concessões anteriores — inclusive as permanentes — sobrevivem à volta");
      const [{ n: sobras }] = (await db.query(`SELECT count(*)::int AS n FROM user_permission_grants`)).rows;
      assert.equal(sobras, 4, "a concessão criada no novo formato foi removida explicitamente pela volta");

      // Nova ida: a migração é repetível e o formato novo volta a caber.
      await db.query(up);
      assert.deepEqual(await shape(), applied, "e a nova ida, a de depois");
      const { rows: [novo] } = await db.query(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, created_by_platform, updated_by, updated_by_platform)
         VALUES ($1, $2, $3, 'allow', NULL, 'Liberação de Frota pela plataforma depois da nova ida (drill F2b).', NULL, $4, NULL, $4)
         RETURNING id`,
        [tenant, targetUser, permission[11], platformUser],
      );
      assert.ok(novo.id);
      const { rows: anterioresAposNovaIda } = await db.query(
        `${SELECT_CONCESSOES} WHERE id = ANY($1::uuid[]) ORDER BY permission_id`,
        [anteriores.map((row) => row.id)],
      );
      assert.deepEqual(anterioresAposNovaIda, anteriores, "as concessões anteriores seguem intactas depois da nova ida");
    } finally {
      await client?.end();
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    }
  });
}
