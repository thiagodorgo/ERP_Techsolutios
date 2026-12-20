import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, describe } from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F6-03/04/05/06-DB exigem DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  describe("B-LEG-M03-03 F-6 — snapshot financeiro no PostgreSQL", () => {
    let db: any;
    const tenantId = randomUUID();
    const processId = randomUUID();
    const serviceCatalogId = randomUUID();
    const createdIds: string[] = [];

    before(async () => {
      const { createPrismaClient } = await import("../src/database/pg-connection.js");
      db = createPrismaClient(connectionString);
    });

    after(async () => {
      if (!db) return;
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const id of createdIds) await tx.$executeRawUnsafe("DELETE FROM process_charges WHERE id = $1::uuid", id);
      });
      await db.$disconnect();
    });

    test("T-F6-05-DB objeto nomeado tem predicado completo e snapshot é imutável", async () => {
      const objects = await db.$queryRawUnsafe<Array<{ constraint_def: string; trigger_def: string; function_def: string }>>(`
        SELECT pg_get_constraintdef(c.oid) AS constraint_def,
               pg_get_triggerdef(t.oid) AS trigger_def,
               pg_get_functiondef(p.oid) AS function_def
          FROM pg_constraint c
          JOIN pg_trigger t ON t.tgname = 'process_charges_cap_base_immutable' AND NOT t.tgisinternal
          JOIN pg_proc p ON p.proname = 'process_charges_cap_base_immutable'
         WHERE c.conname = 'process_charges_item_cap_base_required'
      `);
      assert.equal(objects.length, 1);
      assert.equal(normalize(objects[0]!.constraint_def), "CHECK (((service_catalog_id IS NULL) OR (informed_quantity IS NULL) OR (cap_base_quantity IS NOT NULL))) NOT VALID");
      assert.equal(normalize(objects[0]!.trigger_def), "CREATE TRIGGER process_charges_cap_base_immutable BEFORE UPDATE ON public.process_charges FOR EACH ROW EXECUTE FUNCTION process_charges_cap_base_immutable()");
      assert.equal(
        normalize(objects[0]!.function_def),
        "CREATE OR REPLACE FUNCTION public.process_charges_cap_base_immutable() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN IF NEW.cap_base_quantity IS DISTINCT FROM OLD.cap_base_quantity THEN RAISE EXCEPTION 'process_charges.cap_base_quantity is immutable' USING ERRCODE = 'restrict_violation'; END IF; RETURN NEW; END; $function$",
      );

      const id = await insertItem("8.000000");
      await assert.rejects(
        db.$executeRawUnsafe("UPDATE process_charges SET cap_base_quantity = 9 WHERE id = $1::uuid", id),
        /cap_base_quantity is immutable/,
      );
      const row = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", id);
      assert.equal(row[0]?.cap_base_quantity, "8.000000");
    });

    test("T-F6-04-DB falha após o INSERT reverte a transação inteira", async () => {
      const id = randomUUID();
      await assert.rejects(
        db.$transaction(async (tx: any) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(insertSql(), id, tenantId, processId, serviceCatalogId, "8.000000");
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");
          await tx.$executeRawUnsafe("UPDATE process_charges SET cap_base_quantity = 9 WHERE id = $1::uuid", id);
        }),
        /cap_base_quantity is immutable/,
      );
      const count = await db.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM process_charges WHERE id = $1::uuid", id);
      assert.equal(count[0]?.n, 0, "resposta de erro implica delta zero");
    });

    test("T-F6-06-DB legado NULL permanece; novo item exige snapshot inclusive zero", async () => {
      const legacyId = randomUUID();
      createdIds.push(legacyId);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(insertSql(false), legacyId, tenantId, processId, null, null);
      });
      const legacy = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string | null }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", legacyId);
      assert.equal(legacy[0]?.cap_base_quantity, null);

      const dailyId = randomUUID();
      createdIds.push(dailyId);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(
          `INSERT INTO process_charges
          (id, tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, currency, service_catalog_id, billing_mode, cap_base_quantity, created_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'DAILY', 900001, DATE '2026-12-19', 1, 1, 1, 'BRL', $4::uuid, 'DAILY', NULL, now(), now())`,
          dailyId,
          tenantId,
          processId,
          serviceCatalogId,
        );
      });
      const daily = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string | null }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", dailyId);
      assert.equal(daily[0]?.cap_base_quantity, null, "diária automática não passa por capBaseFor");

      await assert.rejects(
        db.$transaction(async (tx: any) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(insertSql(), randomUUID(), tenantId, processId, serviceCatalogId, null);
        }),
        /process_charges_item_cap_base_required/,
      );
      const zeroId = await insertItem("0.000000");
      const zero = await db.$queryRawUnsafe<Array<{ cap_base_quantity: string }>>("SELECT cap_base_quantity::text FROM process_charges WHERE id = $1::uuid", zeroId);
      assert.equal(zero[0]?.cap_base_quantity, "0.000000");
    });

    async function insertItem(capBase: string): Promise<string> {
      const id = randomUUID();
      createdIds.push(id);
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(insertSql(), id, tenantId, processId, serviceCatalogId, capBase);
      });
      return id;
    }
  });
}

function insertSql(withItem = true): string {
  return `INSERT INTO process_charges
    (id, tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, service_catalog_id, billing_mode, informed_quantity, cap_base_quantity, created_at, updated_at)
    VALUES ($1::uuid, $2::uuid, $3::uuid, 'ADDITIONAL', 1, 1, 1, 'BRL', $4::uuid, ${withItem ? "'DISTANCE'" : "NULL"}, ${withItem ? "1" : "NULL"}, $5::decimal, now(), now())`;
}

function normalize(value: string): string {
  return value.replaceAll('"', "").replace(/\s+/g, " ").trim();
}

// ── A4-DB-ROTA (fix983c-claude-0405; reconferência conf983b-cx8-0350, achado A4) ───────────────────────────────
// CA-F6-03, CA-F6-04 e CA-F6-05 pela ROTA REAL do produto: `createApp` no modo `prisma`, base PRÓPRIA migrada
// (template0 + `migrate deploy`), o singleton do Prisma apontado para um papel NOSUPERUSER NOBYPASSRLS (molde:
// tests/charging-item-terms-db.test.ts). Nada de INSERT/UPDATE do encargo por SQL: quem calcula e grava a base é o
// produto (POST …/charges com item). O SQL só LÊ o que ficou gravado e, no fim do CA-F6-05, tenta o UPDATE direto
// pelo papel de runtime para provar que o banco recusa. Casos e as mutações que os deixam vermelhos:
//   T-F6-03-DB-ROTA — 1º item informado 10, franquia 2 → cobrada 8; o 2º lançamento grava base 8, não 10 (M-F6-03);
//   T-F6-04-DB-ROTA-CORRIDA — dois POST simultâneos com barreira na trava do processo: as bases gravadas são 0 e 8,
//          o segundo leu sob a trava a linha do primeiro (M-F6-04: ler a base antes da trava → 0 e 0);
//   T-F6-04-DB-ROTA-FALHA — falha injetada no fluxo do produto DEPOIS do INSERT do encargo (no append da cadeia de
//          custódia): resposta de erro e delta zero em encargos, eventos e head da cadeia (M-F6-04b: engolir a falha do
//          append → 201 e a linha fica gravada);
//   T-F6-05-DB-ROTA — ajuste parcial, estorno total e novo item pela rota: o snapshot das linhas anteriores é igual
//          antes e depois de cada passo; o novo item grava a base de agora; o UPDATE direto pelo papel de runtime é
//          recusado (M-F6-05: predicado do gatilho → FALSE; M-F6-05b: o ajuste reescreve a base do encargo ajustado).
if (connectionString) {
  describe("B-LEG-M03-03 F-6 — snapshot da base do teto pela rota real (A4-DB-ROTA)", () => {
    let admin: any;
    let db: any;
    let role: any;
    let databaseName = "";
    let server: import("node:http").Server | undefined;
    let baseUrl = "";
    const PERMISSIONS = "charging:create,charging:read,screen:impound_charges";

    type Org = { tenantId: string; userId: string; processId: string; km: string };

    before(async () => {
      const { execFileSync } = await import("node:child_process");
      const { createRequire } = await import("node:module");
      const path = await import("node:path");
      const { fileURLToPath } = await import("node:url");
      const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const { PrismaClient } = await import("@prisma/client");
      const { createPgAdapter } = await import("../src/database/pg-connection.js");
      admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });
      const base = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres";
      databaseName = `${base}_f6rota_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const url = new URL(connectionString);
      url.pathname = `/${databaseName}`;
      const targetUrl = url.toString();
      const prismaCli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
      db = new PrismaClient({ adapter: createPgAdapter(targetUrl) });
      role = await createEphemeralRole(db, targetUrl);
      const [posture] = (await db.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

      (globalThis as { prisma?: unknown }).prisma = role.client;
      process.env.DATABASE_URL = targetUrl;
      process.env.CORE_SAAS_PERSISTENCE = "prisma";
      process.env.LOG_LEVEL = "silent";
      process.env.JWT_SECRET ??= "dev-only-change-me";
      process.env.JWT_EXPIRES_IN ??= "15m";
      const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
        import("../src/config/env.js"),
        import("../src/app.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
      ]);
      (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
      server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    });

    after(async () => {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      try {
        const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
        await drainCloudUsageBestEffortForTests();
      } catch {
        // o módulo de uso de nuvem é opcional para esta suíte
      }
      await role?.drop();
      await db?.$disconnect();
      if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin?.$disconnect();
    });

    async function call(org: Org, method: string, body?: unknown): Promise<{ status: number; body: any }> {
      const response = await fetch(`${baseUrl}/api/v1/impound-processes/${org.processId}/charges`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "tenant_admin", "x-permissions": PERMISSIONS },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : {} };
    }

    const item = (org: Org, informedQuantity: string) => call(org, "POST", { kind: "ADDITIONAL", serviceCatalogId: org.km, informedQuantity });

    async function seedOrg(tag: string): Promise<Org> {
      const slug = `f6rota-${tag}-${randomUUID().slice(0, 8)}`;
      const one = async (sql: string, ...params: unknown[]): Promise<string> => ((await db.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;
      const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
      const userId = await one(`INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Operador', $2) RETURNING id`, tenantId, `${slug}@example.com`);
      await db.$executeRawUnsafe(`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`, tenantId, userId);
      const km = await one(`INSERT INTO service_catalog (tenant_id, name, free_allowance, quantity_cap) VALUES ($1::uuid, 'Km rodado', 2, NULL) RETURNING id`, tenantId);
      const daily = await one(`INSERT INTO service_catalog (tenant_id, name, free_allowance, quantity_cap) VALUES ($1::uuid, 'Diária', NULL, NULL) RETURNING id`, tenantId);
      const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
      for (const [serviceId, price, mode] of [[km, "10.00", "DISTANCE"], [daily, "30.00", "DAILY"]]) {
        await db.$executeRawUnsafe(
          `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'test', $5)`,
          tenantId, table, serviceId, price, mode,
        );
      }
      const profileId = await one(
        `INSERT INTO jurisdiction_profiles
           (tenant_id, name, scope, owner_notif_days, notice_edict_day, auction_eligible_day, auction_edict_business_days,
            daily_model, daily_cap, release_requirements, daily_service_catalog_id)
         VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'ROLLING_24H', 'SIX_MONTHS',
                 '[{"code":"crlv","label":"CRLV","required":true}]'::jsonb, $2::uuid) RETURNING id`,
        tenantId, daily,
      );
      const processId = await one(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
         VALUES ($1::uuid, $2::uuid, true, 'Aguardando vistoria', 'IN_REMOVAL', 'Órgão') RETURNING id`,
        tenantId, profileId,
      );
      await db.$executeRawUnsafe(
        `UPDATE impound_processes SET entered_at = $2::timestamptz, status = 'ACTIVE_CUSTODY' WHERE id = $1::uuid`,
        processId, new Date(Date.now() - 3_600_000).toISOString(),
      );
      return { tenantId, userId, processId, km };
    }

    type Row = { id: string; kind: string; quantity: string; informed_quantity: string | null; cap_base_quantity: string | null; total_amount: string };
    async function rows(org: Org): Promise<Row[]> {
      return (await db.$queryRawUnsafe(
        `SELECT id::text AS id, kind, quantity::text AS quantity, informed_quantity::text AS informed_quantity,
                cap_base_quantity::text AS cap_base_quantity, total_amount::text AS total_amount
           FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY created_at, id`,
        org.tenantId, org.processId,
      )) as Row[];
    }
    async function snapshots(org: Org): Promise<Record<string, string | null>> {
      return Object.fromEntries((await rows(org)).filter((row) => row.kind !== "ADJUSTMENT").map((row) => [row.id, row.cap_base_quantity]));
    }
    async function trail(org: Org): Promise<{ charges: number; events: number; head: number }> {
      const [row] = (await db.$queryRawUnsafe(
        `SELECT (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid) AS charges,
                (SELECT count(*)::int FROM custody_events WHERE process_id = $1::uuid) AS events,
                (SELECT custody_seq_head::int FROM impound_processes WHERE id = $1::uuid) AS head`,
        org.processId,
      )) as Array<{ charges: number; events: number; head: number }>;
      return row!;
    }

    test("T-F6-03-DB-ROTA o 2º lançamento grava base 8 (cobrada), não 10 (informada)", async () => {
      const org = await seedOrg("base");
      const first = await item(org, "10.00");
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(first.body.data.quantity, "8.00", "franquia 2 sobre 10 informados → 8 cobrados");
      assert.equal(first.body.data.capBaseQuantity, "0.00");
      const second = await item(org, "5.00");
      assert.equal(second.status, 201, JSON.stringify(second.body));
      assert.equal(second.body.data.capBaseQuantity, "8.00", "a resposta da rota traz a base gravada");
      const ledger = await rows(org);
      assert.deepEqual(ledger.map((row) => [row.informed_quantity, row.quantity, row.cap_base_quantity]), [
        ["10.00", "8.00", "0.000000"],
        ["5.00", second.body.data.quantity, "8.000000"],
      ]);
      const listed = await call(org, "GET");
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.items.map((charge: any) => charge.capBaseQuantity), ["0.00", "8.00"]);
    });

    test("T-F6-04-DB-ROTA-CORRIDA dois POST simultâneos sob a trava: bases gravadas 0 e 8", async () => {
      const org = await seedOrg("corrida");
      const { Client } = (await import("pg")) as any;
      const holder = new Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE`, [org.processId]);
        const both = Promise.all([item(org, "10.00"), item(org, "10.00")]);
        const deadline = Date.now() + 8_000;
        let waiting = 0;
        while (Date.now() < deadline) {
          const found = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`, role.roleName)) as Array<{ n: number }>;
          waiting = found[0]!.n;
          if (waiting >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        assert.equal(waiting >= 2, true, `a barreira não fechou: ${waiting} pedido(s) na trava`);
        await holder.query("COMMIT");
        const responses = await both;
        assert.deepEqual(responses.map((response) => response.status), [201, 201], JSON.stringify(responses.map((response) => response.body)));
        const ledger = await rows(org);
        assert.deepEqual(ledger.map((row) => row.cap_base_quantity).sort(), ["0.000000", "8.000000"], "o segundo leu a base sob a trava, já com a linha do primeiro");
        assert.deepEqual(responses.map((response) => response.body.data.capBaseQuantity).sort(), ["0.00", "8.00"]);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
    });

    test("T-F6-04-DB-ROTA-FALHA falha injetada depois do INSERT do encargo → recusa e delta zero", async () => {
      const org = await seedOrg("falha");
      assert.equal((await item(org, "10.00")).status, 201);
      const before = await trail(org);
      const beforeSnapshots = await snapshots(org);
      const { PrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
      const proto = PrismaChargeRepository.prototype as unknown as Record<string, (...args: any[]) => Promise<unknown>>;
      const original = proto.appendChargeEventTx!;
      let injected = 0;
      proto.appendChargeEventTx = async function (this: unknown, tenantId: string, processId: string, ...rest: any[]) {
        if (processId === org.processId) {
          // A linha do encargo (com o snapshot) já foi inserida nesta transação; a falha vem no passo seguinte.
          const inserted = (await (this as { client: any }).client.$queryRawUnsafe(
            `SELECT count(*)::int AS n FROM process_charges WHERE process_id = $1::uuid AND cap_base_quantity = 8`, processId,
          )) as Array<{ n: number }>;
          assert.equal(inserted[0]!.n, 1, "controle: o INSERT do encargo com a base 8 aconteceu antes da falha");
          injected += 1;
          throw new Error("falha injetada no append da cadeia de custódia");
        }
        return original.call(this, tenantId, processId, ...rest);
      };
      let failed: { status: number; body: any };
      try {
        failed = await item(org, "5.00");
      } finally {
        proto.appendChargeEventTx = original;
      }
      assert.equal(injected, 1, "a falha foi injetada uma vez, no fluxo do produto");
      // O tratador de erro do app responde 400 `invalid_request` para erro genérico (comportamento da main, fora da F-6);
      // o que este caso prova é a RECUSA (nenhum 2xx) e o delta zero.
      assert.ok(failed.status >= 400 && failed.status < 600, `esperava recusa, veio ${failed.status}: ${JSON.stringify(failed.body)}`);
      assert.deepEqual(await trail(org), before, "encargos, eventos e head da cadeia: delta zero");
      assert.deepEqual(await snapshots(org), beforeSnapshots);
      const retry = await item(org, "5.00");
      assert.equal(retry.status, 201, "controle: sem a falha, o mesmo pedido grava");
      assert.equal(retry.body.data.capBaseQuantity, "8.00");
    });

    test("T-F6-05-DB-ROTA ajuste, estorno e novo item pela rota não mudam o snapshot; UPDATE direto recusado", async () => {
      const org = await seedOrg("estavel");
      const first = await item(org, "10.00"); // cobrada 8, base 0
      const second = await item(org, "6.00"); // base 8
      assert.deepEqual([first.status, second.status], [201, 201]);
      const firstId = first.body.data.id as string;
      const secondId = second.body.data.id as string;
      const step0 = await snapshots(org);
      assert.deepEqual(step0, { [firstId]: "0.000000", [secondId]: "8.000000" });

      const partial = await call(org, "POST", { kind: "ADJUSTMENT", adjustmentOfChargeId: firstId, unitAmount: "10.00", totalAmount: "-10.00" });
      assert.equal(partial.status, 201, JSON.stringify(partial.body));
      assert.deepEqual(await snapshots(org), step0, "ajuste parcial não muda snapshot");

      const secondTotal = (await rows(org)).find((row) => row.id === secondId)!.total_amount;
      const reversal = await call(org, "POST", { kind: "ADJUSTMENT", adjustmentOfChargeId: secondId, unitAmount: secondTotal, totalAmount: `-${secondTotal}` });
      assert.equal(reversal.status, 201, JSON.stringify(reversal.body));
      assert.deepEqual(await snapshots(org), step0, "estorno total não muda snapshot");

      const third = await item(org, "3.00");
      assert.equal(third.status, 201, JSON.stringify(third.body));
      // Base de AGORA: 1º (8, ajuste parcial não zera) + 2º estornado (fora) = 8.
      assert.equal(third.body.data.capBaseQuantity, "8.00");
      assert.deepEqual(await snapshots(org), { ...step0, [third.body.data.id]: "8.000000" }, "novo item não muda os anteriores");

      const listed = await call(org, "GET");
      assert.equal(listed.status, 200);
      const byId = Object.fromEntries(listed.body.items.map((charge: any) => [charge.id, charge.capBaseQuantity]));
      assert.deepEqual([byId[firstId], byId[secondId], byId[third.body.data.id]], ["0.00", "8.00", "8.00"], "a leitura mostra o gravado, não recalcula");

      await assert.rejects(
        role.client.$transaction(async (tx: any) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${org.tenantId}, true)`;
          await tx.$executeRawUnsafe(`UPDATE process_charges SET cap_base_quantity = 99 WHERE id = $1::uuid`, secondId);
        }),
        /cap_base_quantity is immutable/,
        "o papel de runtime não reescreve o snapshot",
      );
      assert.deepEqual(await snapshots(org), { ...step0, [third.body.data.id]: "8.000000" });
    });
  });
}
