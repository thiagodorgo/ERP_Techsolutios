import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-PERM-LEILAO-ENVIO-ADMIN — camada -db: quem envia lote ao leiloeiro, pela ROTA real e pelo banco real.
// Decisão do dono 18 (`auction:send_lot`: "admin e gestor e quem mais tiver acesso"), confirmada em 19/12 ("O
// administrador da organização deve poder enviar lote para leilão"), com as respostas Q-LEILAO-1 (gestor: manager e
// os gestores do legado), Q-LEILAO-2 (plataforma NÃO envia; o papel da organização vale no misto), Q-LEILAO-3 (sem
// alçada) e Q-LEILAO-4 (Supervisor de pátio envia).
// Arnês: o do `tests/b-leg-m05-08a-born-block-grants-db.test.ts` — resolvedor persistente de PRODUÇÃO e a rota
// `POST /api/v1/auction-events/:eventId/lot-dispatches` sob papel efêmero NOSUPERUSER NOBYPASSRLS; o ator entra como
// JWT (authType "jwt", sem x-permissions): papéis e permissões vêm SÓ do banco. Os papéis atribuídos são os GLOBAIS
// que o provisionamento (seed/provision-rbac) grava a partir de ROLE_PERMISSIONS. As divergências simuladas (linha
// de role_permissions à mão, papel platform_admin) ficam em CÓPIAS por organização, para não poluir o catálogo global
// que as outras suítes paralelas leem. O CA-5 roda numa base DESCARTÁVEL própria (migrate deploy + provisionamento).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const KEY = "auction:send_lot";
const AUTHORIZED_ROLES = [
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_supervisor",
  "manager",
  "tenant_admin",
] as const;
const MIGRATION_SUFFIX = "_grant_auction_send_lot_admin_and_managers";

function migrationDir(): string {
  const found = readdirSync(path.join(root, "prisma", "migrations")).filter((name) => name.endsWith(MIGRATION_SUFFIX));
  assert.equal(found.length, 1, `exatamente uma migração *${MIGRATION_SUFFIX}`);
  return found[0]!;
}

if (!connectionString) {
  test("B-PERM-LEILAO -db exige DATABASE_URL", { skip: "Defina DATABASE_URL (PostgreSQL migrado e provisionado)." });
} else {
  test("B-PERM-LEILAO CA-5: migração + provisionamento (2×) gravam a chave só nos 5 papéis, globais e por organização, sem tocar grants individuais", async () => {
    const databaseName = `bperm_leilao_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const admin = createPrismaClient(connectionString);
    const client = new pg.Client({ connectionString: target.toString() });
    let connected = false;
    try {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
      await client.connect();
      connected = true;

      const sql = readFileSync(path.join(root, "prisma", "migrations", migrationDir(), "migration.sql"), "utf8");
      assert.match(sql, /^BEGIN;$/m, "transação explícita");
      assert.match(sql, /SET LOCAL row_security = off;/, "falha fechado sob RLS de roles (R3.4)");
      assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(DELETE|UPDATE)\b/i, "aditiva: nenhum DELETE/UPDATE fora do comentário de rollback");

      const holders = async (): Promise<string[]> =>
        (await client.query<{ k: string }>(
          `SELECT r.key || '|' || CASE WHEN r.tenant_id IS NULL THEN 'global' ELSE 'org' END AS k
             FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
            WHERE p.key = $1 ORDER BY 1`,
          [KEY],
        )).rows.map((row) => row.k);

      // Logo após o migrate deploy: a migração alcança os papéis GLOBAIS que já existem (os 3 gestores do legado
      // nascem de migrações anteriores; tenant_admin e manager globais só nascem no provisionamento).
      const globalsBefore = (await client.query<{ key: string }>(
        `SELECT key FROM roles WHERE tenant_id IS NULL AND key = ANY($1::text[]) ORDER BY key`, [[...AUTHORIZED_ROLES]],
      )).rows.map((row) => row.key);
      assert.deepEqual(await holders(), globalsBefore.map((key) => `${key}|global`), "a migração grava em todo papel global autorizado que existe");

      // Uma organização EXISTENTE com cópias por organização dos 5 papéis + controles (operator, super_admin,
      // legacy_yard_operator) e uma concessão individual qualquer.
      const tenantId = randomUUID();
      await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `bperm-${tenantId.slice(0, 8)}`]);
      for (const key of [...AUTHORIZED_ROLES, "operator", "super_admin", "legacy_yard_operator"]) {
        await client.query("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')", [randomUUID(), tenantId, key]);
      }
      const userId = randomUUID();
      await client.query("INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, 'u', $3, 'active')", [userId, tenantId, `u-${userId}@example.invalid`]);
      await client.query(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
         SELECT $1::uuid, $2::uuid, id, 'allow', now() + interval '30 days', 'Concessão sintética de teste', $2::uuid, $2::uuid FROM permissions WHERE key = $3`,
        [tenantId, userId, KEY],
      );
      const grantsSnapshot = async () =>
        JSON.stringify((await client.query("SELECT * FROM user_permission_grants ORDER BY id")).rows);
      const grantsBefore = await grantsSnapshot();

      const provision = () =>
        execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
          cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000,
        });
      const expected = [...AUTHORIZED_ROLES.map((key) => `${key}|global`), ...AUTHORIZED_ROLES.map((key) => `${key}|org`)].sort();

      await client.query(sql);
      provision();
      assert.deepEqual(await holders(), expected, "1 linha por papel autorizado (global e cópia da organização); 0 nos demais");
      await client.query(sql);
      provision();
      assert.deepEqual(await holders(), expected, "migração + provisionamento repetidos não mudam a contagem");
      assert.equal(await grantsSnapshot(), grantsBefore, "user_permission_grants idêntico");
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).catch(() => undefined);
      await admin.$disconnect();
    }
  });

  test("B-PERM-LEILAO CA-1..CA-12: quem envia lote pela rota real (papéis do banco, papel sem bypass de RLS)", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    // Base DESCARTÁVEL própria (migrate deploy + provision-rbac, como um ambiente provisionado): o banco do job
    // `backend` da CI só é migrado, e outras suítes criam ali papéis globais sem as permissões do catálogo; medir
    // a rota nele mediria o arnês dos outros, não o provisionamento deste bloco.
    const databaseName = `bperm_rota_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const rootAdmin = createPrismaClient(connectionString!);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const dropDatabase = async () => {
      await rootAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).catch(() => undefined);
      await rootAdmin.$disconnect();
    };
    try {
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      const env = { ...process.env, DATABASE_URL: target.toString() };
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    } catch (error) {
      await dropDatabase();
      throw error;
    }
    const admin = createPrismaClient(target.toString());
    const role = await createEphemeralRole(admin, target.toString());
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    let server: Server | undefined;
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const globalRole = async (key: string): Promise<string> => {
        const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>("SELECT id FROM roles WHERE key = $1 AND tenant_id IS NULL", key);
        assert.equal(rows.length, 1, `papel global ${key} provisionado`);
        return rows[0]!.id;
      };
      const permissionId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("SELECT id FROM permissions WHERE key = $1", KEY))[0]?.id;
      assert.ok(permissionId, `${KEY} existe em permissions`);

      for (const tenantId of [tenantA, tenantB]) {
        await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenantId, `bperm-rota-${tenantId.slice(0, 8)}`);
      }
      // Cópias por organização SÓ para as divergências simuladas (CA-9 e CA-10).
      const orgRole = async (tenantId: string, key: string, withKey: boolean): Promise<string> => {
        const id = randomUUID();
        await admin.$executeRawUnsafe("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')", id, tenantId, key);
        if (withKey) await admin.$executeRawUnsafe("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)", id, permissionId);
        return id;
      };
      const poisonedSuperA = await orgRole(tenantA, "super_admin", true);
      const platformA = await orgRole(tenantA, "platform_admin", false);

      const makeUser = async (tenantId: string, label: string, roleIds: readonly string[], grants: ReadonlyArray<"allow" | "deny"> = []): Promise<{ tenantId: string; userId: string }> => {
        const userId: string = randomUUID();
        await admin.$executeRawUnsafe("INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')", userId, tenantId, label, `${label}-${userId}@example.invalid`);
        for (const roleId of roleIds) await admin.$executeRawUnsafe("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenantId, userId, roleId);
        // Recorte da organização inteira: o evento não tem pátio, então só a permissão decide (o recorte por pátio é
        // do serviço e está coberto pelo T-10 de tests/auction-lot-dispatch-db.test.ts).
        await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenantId, userId);
        for (const effect of grants) {
          await admin.$executeRawUnsafe(
            "INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,$4, now() + interval '30 days','Concessão sintética de teste',$2::uuid,$2::uuid)",
            tenantId, userId, permissionId, effect,
          );
        }
        return { tenantId, userId };
      };
      const g = Object.fromEntries(
        await Promise.all(
          ["tenant_admin", "manager", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_supervisor", "operator", "legacy_yard_operator", "super_admin"]
            .map(async (key) => [key, await globalRole(key)] as const),
        ),
      ) as Record<string, string>;

      // Domínio da organização A: cada cenário tem seu evento e seu processo.
      const profileId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil bperm', 'PUBLIC_AGREEMENT') RETURNING id", tenantA))[0]!.id;
      const seedUser = await makeUser(tenantA, "seed", []);
      const newEvent = async (): Promise<string> => {
        const eventId = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, status, version, client_action_id, created_by, updated_by) VALUES ($1::uuid, NULL, 'Leilão bperm', now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $2::uuid, $2::uuid) RETURNING id",
          tenantA, seedUser.userId,
        ))[0]!.id;
        const processId = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head) VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id",
          tenantA, profileId,
        ))[0]!.id;
        await admin.$executeRawUnsafe(
          "INSERT INTO auction_lots (tenant_id, event_id, process_id, status, lot_number, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', '0001', $4::uuid, $4::uuid)",
          tenantA, eventId, processId, seedUser.userId,
        );
        return eventId;
      };
      const eventA = await newEvent();
      const newAuctioneer = async (tenantId: string): Promise<string> =>
        (await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO official_auctioneers (tenant_id, name, email, created_by, updated_by) VALUES ($1::uuid, $2, $3, $4::uuid, $4::uuid) RETURNING id",
          tenantId, `Leiloeiro ${randomUUID().slice(0, 6)}`, `leiloeiro-${randomUUID().slice(0, 8)}@example.invalid`, seedUser.userId,
        ))[0]!.id;
      const dispatches = async (tenantId: string): Promise<number> =>
        Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM auction_lot_dispatches WHERE tenant_id = $1::uuid", tenantId))[0]!.n);

      const [{ default: express }, { createAuctionRouter }] = await Promise.all([import("express"), import("../src/modules/auction/auction.routes.js")]);
      let current = seedUser;
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = { tenantId: current.tenantId, userId: current.userId, email: `bperm-${current.userId}@example.invalid`, authType: "jwt", roles: [], permissions: [] } as typeof request.actor;
        next();
      });
      app.use("/api/v1", createAuctionRouter());
      server = app.listen(0);
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const send = async (actor: { tenantId: string; userId: string }, eventId = eventA) => {
        current = actor;
        const auctioneerId = await newAuctioneer(tenantA);
        const response = await fetch(`${base}/auction-events/${eventId}/lot-dispatches`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ auctioneer_id: auctioneerId }),
        });
        return { status: response.status, body: JSON.stringify(await response.json().catch(() => undefined)) };
      };
      // Cada cenário é medido e o desvio é ACUMULADO: a asserção final mostra o mapa inteiro (vermelho-controle legível).
      const failures: string[] = [];
      const expectSent = async (label: string, actor: { tenantId: string; userId: string }) => {
        const before = await dispatches(tenantA);
        const result = await send(actor, await newEvent());
        const delta = (await dispatches(tenantA)) - before;
        if (result.status !== 201 || delta !== 1) failures.push(`${label}: esperado 201 e +1 linha; veio ${result.status} e +${delta} ${result.body}`);
      };
      const expectDenied = async (label: string, actor: { tenantId: string; userId: string }) => {
        const before = await dispatches(tenantA);
        const result = await send(actor, await newEvent());
        const delta = (await dispatches(tenantA)) - before;
        if (result.status !== 403 || !/permission_required/.test(result.body) || delta !== 0) {
          failures.push(`${label}: esperado 403 permission_required e +0 linha; veio ${result.status} e +${delta} ${result.body}`);
        }
      };

      // CA-1 · CA-1b · CA-1c · CA-1d · CA-1e — os 5 papéis autorizados, cada um sozinho.
      await expectSent("CA-1 tenant_admin", await makeUser(tenantA, "ca1", [g.tenant_admin!]));
      await expectSent("CA-1b manager", await makeUser(tenantA, "ca1b", [g.manager!]));
      await expectSent("CA-1c legacy_unit_manager", await makeUser(tenantA, "ca1c", [g.legacy_unit_manager!]));
      await expectSent("CA-1d legacy_unit_authority_manager", await makeUser(tenantA, "ca1d", [g.legacy_unit_authority_manager!]));
      await expectSent("CA-1e legacy_yard_supervisor", await makeUser(tenantA, "ca1e", [g.legacy_yard_supervisor!]));

      // CA-2 · CA-2b — Operador e Operador de pátio do legado (conduz o leilão ≠ envia lote).
      await expectDenied("CA-2 operator", await makeUser(tenantA, "ca2", [g.operator!]));
      await expectDenied("CA-2b legacy_yard_operator", await makeUser(tenantA, "ca2b", [g.legacy_yard_operator!]));

      // CA-3 — tenant_admin + manager da organização B com o evento da A: 404 e nada gravado em A nem em B.
      {
        const actor = await makeUser(tenantB, "ca3", [g.tenant_admin!, g.manager!]);
        const beforeA = await dispatches(tenantA);
        const beforeB = await dispatches(tenantB);
        current = actor;
        const response = await fetch(`${base}/auction-events/${eventA}/lot-dispatches`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ auctioneer_id: await newAuctioneer(tenantA) }),
        });
        const body = JSON.stringify(await response.json().catch(() => undefined));
        const deltaA = (await dispatches(tenantA)) - beforeA;
        const deltaB = (await dispatches(tenantB)) - beforeB;
        if (response.status !== 404 || !/event_not_found/.test(body) || deltaA !== 0 || deltaB !== 0) {
          failures.push(`CA-3 tenant_admin+manager da B: esperado 404 event_not_found e +0 linha; veio ${response.status} e A+${deltaA} B+${deltaB} ${body}`);
        }
      }

      // CA-4 — plataforma sozinha não envia; CA-4b — o misto envia pelo papel da organização.
      await expectDenied("CA-4 super_admin", await makeUser(tenantA, "ca4s", [g.super_admin!]));
      await expectDenied("CA-4 platform_admin", await makeUser(tenantA, "ca4p", [platformA]));
      await expectSent("CA-4b super_admin + tenant_admin", await makeUser(tenantA, "ca4b", [g.super_admin!, g.tenant_admin!]));

      // CA-8 · CA-9 — plataforma com allow individual vigente: 403.
      await expectDenied("CA-8 super_admin + allow", await makeUser(tenantA, "ca8", [g.super_admin!], ["allow"]));
      await expectDenied("CA-9 platform_admin + allow", await makeUser(tenantA, "ca9", [platformA], ["allow"]));
      // CA-10 — linha de role_permissions da chave no PRÓPRIO papel de plataforma (divergência simulada): 403.
      await expectDenied("CA-10 super_admin com role_permissions da chave", await makeUser(tenantA, "ca10", [poisonedSuperA]));
      // CA-11 — sem papel de plataforma, o allow individual segue valendo ("quem mais tiver acesso").
      await expectSent("CA-11 operator + allow", await makeUser(tenantA, "ca11", [g.operator!], ["allow"]));
      // CA-12 — o deny individual vence: CA-8, CA-9 (allow + deny) e CA-4b (deny).
      await expectDenied("CA-12 super_admin + allow + deny", await makeUser(tenantA, "ca12s", [g.super_admin!], ["allow", "deny"]));
      await expectDenied("CA-12 platform_admin + allow + deny", await makeUser(tenantA, "ca12p", [platformA], ["allow", "deny"]));
      await expectDenied("CA-12 super_admin + tenant_admin + deny", await makeUser(tenantA, "ca12m", [g.super_admin!, g.tenant_admin!], ["deny"]));
      assert.deepEqual(failures, [], "todos os cenários da rota");
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        for (const tenantId of [tenantA, tenantB]) {
          for (const table of [
            "auction_lot_dispatch_items", "auction_lot_dispatch_outboxes", "auction_lot_dispatch_tokens", "auction_lot_dispatch_attempts",
            "auction_lot_dispatches", "auction_lots", "official_auctioneers", "auction_events", "impound_processes", "jurisdiction_profiles",
            "user_permission_grants", "user_role_assignments", "user_access_scopes",
          ]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
        }
      }).catch(() => undefined);
      for (const tenantId of [tenantA, tenantB]) {
        await admin.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId).catch(() => undefined);
        await admin.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = $1::uuid", tenantId).catch(() => undefined);
        await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId).catch(() => undefined);
      }
      await role.drop().catch(() => undefined);
      await admin.$disconnect();
      await dropDatabase();
    }
  });
}
