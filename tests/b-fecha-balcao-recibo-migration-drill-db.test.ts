// B-FECHA-BALCAO-QUITACAO-TELA, fatia D — quem quita no balcão (Liberação e Supervisor de pátio) lê o recibo que emitiu.
// O Operador de pátio continua sem recibo: o dono respondeu "só o termo" (P-F2c-2 = A).
//
//   T-13 (sem banco) — o catálogo dá a chave só aos perfis da lista escrita à mão; os dois que ganham já viam o encargo;
//   T-13 (banco) — base DESCARTÁVEL: `migrate deploy` sozinho entrega os dois pares; a migração muda EXATAMENTE os dois
//     pares, repetida não muda nada, cortada no meio não deixa nada; o papel próprio de uma organização não é tocado;
//   T-13 (rota) — a rota real com permissões lidas do BANCO (ator JWT sem lista de permissões), sob papel de banco
//     NOSUPERUSER NOBYPASSRLS: papel a papel antes e depois, pátio alheio, outra organização e negação individual.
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
const KEY = "screen:financial_receipt_detail";
const GAINED = ["legacy_release_operator", "legacy_yard_supervisor"];
// Escrita à mão, nunca derivada do catálogo: papel novo com a chave tem de passar por aqui.
const HOLDERS_BEFORE = [
  "finance",
  "legacy_finance",
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "manager",
  // D-DONO-0101-OPERADOR-TRABALHA-COM-O-CAIXA: recibo do operador do escritório.
  "operator",
  "platform_admin",
  "super_admin",
  "tenant_admin",
];
const HOLDERS_AFTER = [...HOLDERS_BEFORE, ...GAINED].sort();
// D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA: ambos os financeiros agora leem o processo.
const WITHOUT_IMPOUND_READ: readonly string[] = [];
// `platform_admin` só existe no catálogo: o provisionamento não cria esse papel no banco (scripts/provision-rbac.ts).
const inDatabase = (roles: readonly string[]) => roles.filter((role) => role !== "platform_admin");

function migrationSql(): string {
  const found = readdirSync(path.join(root, "prisma", "migrations")).filter((name) => name.endsWith("_grant_receipt_detail_balcao"));
  assert.equal(found.length, 1, "exatamente uma migração *_grant_receipt_detail_balcao");
  return readFileSync(path.join(root, "prisma", "migrations", found[0]!, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
}

test("T-13 catálogo: só Liberação e Supervisor ganham o recibo; Operador de pátio e complementos seguem sem", async () => {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const matrix = ROLE_PERMISSIONS as Record<string, readonly string[]>;
  const holders = Object.keys(matrix).filter((role) => matrix[role]!.includes(KEY)).sort();
  assert.deepEqual(holders, HOLDERS_AFTER);
  for (const role of GAINED) {
    // O recibo não mostra a eles valor que o resto do sistema nega: já leem os encargos e quitam.
    for (const already of ["impound:read", "charging:read", "screen:impound_charges", "charging:settle", "screen:impound_settlement"]) {
      assert.ok(matrix[role]!.includes(already), `${role} já tinha ${already}`);
    }
  }
  // B-OPERADOR-VE-DEBITOS-LIBERACAO: ele passou a ver os encargos; o recibo e a quitação seguem fechados.
  for (const closed of [KEY, "charging:settle", "screen:impound_settlement"]) {
    assert.equal(matrix.legacy_yard_operator!.includes(closed), false, `Operador de pátio sem ${closed}`);
  }
});

test("T-13 migração: transação única, só concede, só papel de sistema", () => {
  const sql = migrationSql();
  const body = sql.split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE|UPDATE|DROP|TRUNCATE|ALTER)\b/i);
  assert.match(body, /r\.tenant_id IS NULL/);
  assert.match(body, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(body, /legacy_yard_operator/);
});

if (!connectionString) {
  test("T-13 com banco exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o drill." });
} else {
  test("recibo: liberacao e supervisor leem, operador e os outros perfis nao mudam", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const databaseName = `balcao_recibo_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const env = { ...process.env, DATABASE_URL: target.toString() };
    const rootAdmin = createPrismaClient(connectionString);
    const client = new pg.Client({ connectionString: target.toString() });
    let connected = false;
    let admin: any;
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    let server: Server | undefined;
    try {
      await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      await client.connect();
      connected = true;

      const pairs = async (): Promise<string[]> =>
        (
          await client.query<{ pair: string }>(
            `SELECT COALESCE(r.tenant_id::text, 'sistema') || '|' || r.key || '|' || p.key AS pair
               FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
              ORDER BY 1`,
          )
        ).rows.map((row) => row.pair);
      const holders = async () =>
        (await pairs()).filter((pair) => pair.startsWith("sistema|") && pair.endsWith(`|${KEY}`)).map((pair) => pair.split("|")[1]!).sort();
      const expectedPairs = GAINED.map((key) => `sistema|${key}|${KEY}`);

      // 1) Banco SÓ migrado, sem semente: é assim que a produção recebe a concessão.
      const deployed = await pairs();
      for (const pair of expectedPairs) assert.ok(deployed.includes(pair), `migrate deploy sozinho grava ${pair}`);
      assert.equal((await holders()).includes("legacy_yard_operator"), false, "migrate deploy não dá o recibo ao Operador de pátio");

      execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      assert.deepEqual(await holders(), inDatabase(HOLDERS_AFTER), "banco provisionado e catálogo concordam");

      // 2) Volta ao estado anterior (a retirada escrita na migração) e um papel PRÓPRIO de organização com o mesmo nome.
      const ownTenant = randomUUID();
      await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [ownTenant, `balcao-${ownTenant.slice(0, 8)}`]);
      await client.query("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')", [
        randomUUID(),
        ownTenant,
        "legacy_yard_supervisor",
      ]);
      const sql = migrationSql();
      const rollback = sql.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
      assert.match(rollback, /DELETE FROM role_permissions/, "a volta atrás está escrita na migração");
      const provisioned = await pairs();
      await client.query(rollback);
      const before = await pairs();
      assert.deepEqual(before, provisioned.filter((pair) => !expectedPairs.includes(pair)), "rollback histórico tira exatamente Liberação e Supervisor; preserva operador e financeiros");
      assert.equal(Number((await client.query("SELECT count(*) AS total FROM permissions WHERE key = $1", [KEY])).rows[0]!.total), 1, "rollback não apaga a chave de recibo");
      assert.deepEqual(await holders(), inDatabase(HOLDERS_BEFORE), "rollback antigo tira só os dois; os perfis de 01/01 continuam na lista exata");

      // 3) A rota real, com as permissões lidas do banco.
      admin = createPrismaClient(target.toString());
      role = await createEphemeralRole(admin, target.toString());
      const posture = await admin.$queryRawUnsafe("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      (globalThis as { prisma?: unknown }).prisma = role.client;
      const world = await startWorld(client);
      server = world.server;

      const readAll = async () => {
        const out: Record<string, string> = {};
        for (const [key, actor] of Object.entries(world.byRole)) {
          const list = await world.call(actor, "GET", `/impound-processes/${world.px}/settlement-receipts`);
          const receipt = await world.call(actor, "GET", `/impound-processes/${world.px}/settlement-receipt/${world.receiptX}`);
          const logo = await world.call(actor, "GET", `/impound-processes/${world.px}/settlement-receipt/${world.receiptX}/logo`);
          for (const reply of [list, receipt, logo]) {
            if (reply.status !== 403) continue;
            assert.equal(reply.body.error?.reason, "permission_required", key);
            assert.equal(JSON.stringify(reply.body).includes("150.00"), false, `${key}: a recusa não traz o valor`);
          }
          if (receipt.status === 200) assert.equal(receipt.body.data.paidAmount, "150.00", key);
          // O recibo do cenário não tem logo: quem passa dos dois portões recebe 404; quem não passa, 403.
          out[key] = `${list.status}/${receipt.status}/${logo.status}`;
        }
        return out;
      };
      const expected = (readers: readonly string[]) =>
        Object.fromEntries(Object.keys(world.byRole).map((key) => [key, readers.includes(key) ? "200/200/404" : "403/403/403"]));
      const readersBefore = HOLDERS_BEFORE.filter((key) => !WITHOUT_IMPOUND_READ.includes(key));

      assert.deepEqual(await readAll(), expected(readersBefore), "antes: Liberação e Supervisor quitam, mas não leem o recibo");

      // 4) Corte no meio: a falha antes do COMMIT não deixa concessão nenhuma.
      const cut = sql.replace(/\nCOMMIT;/, "\nSELECT 1/0;\nCOMMIT;");
      assert.notEqual(cut, sql);
      await assert.rejects(client.query(cut), /division by zero/);
      await client.query("ROLLBACK");
      assert.deepEqual(await pairs(), before, "corte no meio: nada gravado");

      // 5) A migração, duas vezes: entram os dois pares e nada mais, nem no papel próprio da organização.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(sql);
        const after = await pairs();
        assert.deepEqual(after.filter((pair) => !before.includes(pair)), expectedPairs, `${round}: só os dois pares entram`);
        assert.deepEqual(before.filter((pair) => !after.includes(pair)), [], `${round}: nenhum par sai`);
        assert.equal(after.length, before.length + 2, `${round}: sem par repetido`);
      }

      assert.deepEqual(await readAll(), expected([...readersBefore, ...GAINED]), "depois: só os dois perfis mudam");

      // 6) O Operador de pátio vê os encargos e continua sem recibo e sem quitar.
      const operator = world.byRole.legacy_yard_operator!;
      for (const [method, route] of [
        ["GET", `/impound-processes/${world.px}/settlement-receipts`],
        ["GET", `/impound-processes/${world.px}/settlement-receipt/${world.receiptX}`],
        ["POST", `/impound-processes/${world.px}/charges/settle`],
      ] as const) {
        const reply = await world.call(operator, method, route, method === "POST" ? {} : undefined);
        assert.equal(reply.status, 403, `Operador ${method} ${route}: ${JSON.stringify(reply.body)}`);
        assert.equal(reply.body.error?.reason, "permission_required");
      }
      for (const route of ["charges", "charges/statement"]) {
        const reply = await world.call(operator, "GET", `/impound-processes/${world.px}/${route}`);
        assert.equal(reply.status, 200, `Operador ${route}: ${JSON.stringify(reply.body)}`);
        assert.ok(JSON.stringify(reply.body).includes("150.00"), `Operador ${route}: vê o encargo`);
      }

      // 7) Recorte: a chave nova não alarga o alcance. O próprio pátio passa primeiro; depois, o mesmo 404.
      for (const key of GAINED) {
        const own = await world.actorFor(key, world.tenantA, world.yardX);
        assert.equal((await world.call(own, "GET", `/impound-processes/${world.px}/settlement-receipt/${world.receiptX}`)).status, 200, `${key} no próprio pátio`);
        const foreign = await world.actorFor(key, world.tenantB);
        const unknownList = await world.call(own, "GET", `/impound-processes/${randomUUID()}/settlement-receipts`);
        const unknownReceipt = await world.call(own, "GET", `/impound-processes/${world.px}/settlement-receipt/${randomUUID()}`);
        assert.deepEqual([unknownList.status, unknownReceipt.status], [404, 404]);
        for (const [label, actor, processId, receiptId] of [
          ["pátio alheio", own, world.py, world.receiptY],
          ["outra organização", foreign, world.px, world.receiptX],
          ["recibo de outro processo", own, world.px, world.receiptY],
        ] as const) {
          assert.deepEqual(await world.call(actor, "GET", `/impound-processes/${processId}/settlement-receipt/${receiptId}`), unknownReceipt, `${key}: ${label}, recibo`);
          if (label === "recibo de outro processo") continue;
          assert.deepEqual(await world.call(actor, "GET", `/impound-processes/${processId}/settlement-receipts`), unknownList, `${key}: ${label}, lista`);
        }

        // 8) A negação individual continua vencendo o perfil.
        await client.query(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
           SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética de teste', $2::uuid, $2::uuid FROM permissions WHERE key = $3`,
          [own.tenantId, own.userId, KEY],
        );
        assert.equal((await world.call(own, "GET", `/impound-processes/${world.px}/settlement-receipts`)).status, 403, `${key} com negação individual`);
      }
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      try {
        const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
        await drainCloudUsageBestEffortForTests();
      } catch {
        // o módulo de uso de nuvem é opcional para esta suíte
      }
      delete (globalThis as { prisma?: unknown }).prisma;
      if (connected) await client.end().catch(() => undefined);
      await role?.drop().catch(() => undefined);
      await admin?.$disconnect();
      await rootAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin.$disconnect();
    }
  });
}

type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Record<string, any> };

// Duas organizações; A tem dois pátios com um processo quitado em cada um. Os papéis são os de SISTEMA gravados pelo
// provisionamento: um usuário por papel, com alcance da organização inteira, para que só a permissão decida.
async function startWorld(client: pg.Client) {
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await client.query<{ id: string }>(sql, params)).rows[0]!.id;
  const [{ default: express }, { createChargeRouter }] = await Promise.all([import("express"), import("../src/modules/charging/charge.routes.js")]);
  let current: Actor | undefined;
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { ...current!, email: "balcao@example.invalid", authType: "jwt", roles: [], permissions: [] } as unknown as typeof request.actor;
    next();
  });
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const call = async (actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> => {
    current = actor;
    const response = await fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };

  const actorFor = async (roleKey: string, tenantId: string, yardId?: string): Promise<Actor> => {
    const userId = randomUUID();
    await client.query("INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')", [
      userId,
      tenantId,
      roleKey,
      `${userId}@example.invalid`,
    ]);
    const assigned = await client.query(
      "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL",
      [tenantId, userId, roleKey],
    );
    assert.equal(assigned.rowCount, 1, `papel de sistema ${roleKey}`);
    await client.query(
      "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)",
      [tenantId, userId, yardId ? "YARD" : "ORGANIZATION", yardId ?? null],
    );
    return { tenantId, userId };
  };

  const organization = async (tag: string) => {
    const slug = `balcao-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug);
    const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id", tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    return { tenantId, branch, account, profile };
  };
  const a = await organization("a");
  const b = await organization("b");
  const tenantAdmin = await actorFor("tenant_admin", a.tenantId);

  const settledProcess = async (yardName: string, amount: string) => {
    const yardId = await one(
      "INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id",
      a.tenantId,
      a.branch,
      yardName,
      a.account,
    );
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      a.tenantId,
      a.profile,
      yardId,
    );
    const charge = await call(tenantAdmin, "POST", `/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
    assert.equal(charge.status, 201, `arranjo: cobrança: ${JSON.stringify(charge.body)}`);
    const settled = await call(tenantAdmin, "POST", `/impound-processes/${processId}/charges/settle`, {
      account_id: a.account,
      payment_method: "pix",
      amount,
      client_action_id: randomUUID(),
      occurred_at: new Date().toISOString(),
    });
    assert.equal(settled.status, 200, `arranjo: quitação: ${JSON.stringify(settled.body)}`);
    return { yardId, processId, receiptId: settled.body.data.settlement.id as string };
  };
  const x = await settledProcess("Pátio X", "150.00");
  const y = await settledProcess("Pátio Y", "80.00");

  const roleKeys = (await client.query<{ key: string }>("SELECT key FROM roles WHERE tenant_id IS NULL ORDER BY key")).rows.map((row) => row.key);
  const { DEFAULT_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
  assert.deepEqual([...roleKeys].sort(), inDatabase(DEFAULT_ROLES).sort(), "todos os papéis do banco entram na medição");
  const byRole: Record<string, Actor> = {};
  for (const key of roleKeys) byRole[key] = await actorFor(key, a.tenantId);

  return {
    server,
    call,
    actorFor,
    byRole,
    tenantA: a.tenantId,
    tenantB: b.tenantId,
    yardX: x.yardId,
    px: x.processId,
    py: y.processId,
    receiptX: x.receiptId,
    receiptY: y.receiptId,
  };
}
