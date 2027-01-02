import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

// B-SEG-RECORTE-PATIO F01 — as 3 rotas de pagamento on-line do processo de pátio (GET live, GET lista, POST criar) com o
// recorte de pátio do ATOR, no Postgres. O app e o serviço rodam sob um papel efêmero NOSUPERUSER NOBYPASSRLS; a semeadura
// e a limpeza usam a conexão privilegiada do teste. O modo de persistência e o Prisma global (o papel sem bypass) são
// ligados ANTES de qualquer import de src: a composição padrão de produção (`createApp()` → `createImpoundPaymentRouter()`)
// é a que se prova aqui. Processo fora do recorte, de outra organização ou inexistente → 404 uniforme, sem linha nova.

const connectionString = process.env.DATABASE_URL;

type Outcome = string;

if (!connectionString) {
  test("T-F01-DB recorte de pátio do pagamento on-line exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-F01-DB recorte de pátio nas 3 rotas de pagamento on-line (Postgres, papel sem bypass)", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenants: string[] = [];
    let server: Server | undefined;
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      (globalThis as { prisma?: unknown }).prisma = role.client;

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, { ROLE_PERMISSIONS }, paymentService, paymentRepo, types] =
        await Promise.all([
          import("../src/app.js"),
          import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
          import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
          import("../src/modules/core-saas/repositories/index.js"),
          import("../src/modules/auth/index.js"),
          import("../src/modules/core-saas/permissions/catalog.js"),
          import("../src/modules/impound-payments/impound-payment.service.js"),
          import("../src/modules/impound-payments/impound-payment-prisma.repository.js"),
          import("../src/modules/impound-payments/impound-payment.types.js"),
        ]);

      const routePermissions = ["impound_payments:read", "charging:online_payment", "screen:impound_online_payment"];
      const grants = ROLE_PERMISSIONS as Record<string, readonly string[]>;
      for (const permission of routePermissions) {
        assert.ok((grants.tenant_admin ?? []).includes(permission), `tenant_admin precisa de ${permission}`);
      }
      // As linhas de `permissions` nascem nas migrações; o papel de sistema e o seu vínculo com elas dependem da semeadura
      // (no job `backend` da CI só há `migrate deploy`). Para a autorização da ROTA não depender da ordem dos testes, cada ator tem
      // o papel da própria organização e a concessão individual `allow` das 3 permissões da rota (user_permission_grants).
      const permissionRows = await admin.$queryRawUnsafe<Array<{ id: string; key: string }>>("SELECT id, key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key", routePermissions);
      assert.deepEqual(permissionRows.map((row) => row.key), [...routePermissions].sort(), "as 3 permissões da rota existem no banco");

      // ------------------------------------------------------------------ semeadura (conexão privilegiada)
      const marca = randomUUID().slice(0, 8);
      const newTenant = async (label: string) => {
        const tenant = await admin.tenant.create({ data: { name: `F01 ${label} ${marca}`, slug: `f01-${label}-${marca}`, modules: ["patios"] } });
        tenants.push(tenant.id);
        const owner = await admin.user.create({ data: { tenant_id: tenant.id, name: `F01 dono ${label}`, email: `f01-dono-${label}-${marca}@example.com` } });
        const [profile] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
          tenant.id,
          `Perfil ${label} ${marca}`,
        );
        // Papel da própria organização do teste (não depende de outro teste ter semeado o papel de sistema).
        const [role] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Administrador', 'tenant') RETURNING id",
          tenant.id,
        );
        // Administrador sem alcance gravado vê a empresa inteira: quem é restrito sem linha gravada usa o gestor.
        const [manager] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'manager', 'Gestor', 'tenant') RETURNING id",
          tenant.id,
        );
        return { id: tenant.id, ownerId: owner.id, profileId: profile!.id, roleId: role!.id, managerRoleId: manager!.id };
      };
      const newBranch = async (tenantId: string, code: string) =>
        (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id", tenantId, `Filial ${code}`, `${code}-${marca}`))[0]!.id;
      const newYard = async (tenantId: string, branchId: string, label: string) => {
        const account = await admin.financialAccount.create({ data: { tenant_id: tenantId, name: `Conta ${label} ${marca}` } });
        const [yard] = await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id)
          VALUES (${tenantId}::uuid, ${branchId}::uuid, ${`Pátio ${label} ${marca}`}, 'Rua Sintética, 1', ${account.id}::uuid)
          RETURNING id
        `;
        return yard!.id;
      };
      // Processo em liberação STANDARD com uma remoção devida: o POST chega até a trava quando o portão deixa passar.
      const newProcess = async (tenant: { id: string; profileId: string }, yardId: string | null) => {
        const [proc] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head, yard_id)
           VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now() - interval '3 days', now(), 0, NULL, $3::uuid) RETURNING id`,
          tenant.id,
          tenant.profileId,
          yardId,
        );
        await admin.$executeRawUnsafe("INSERT INTO impound_releases (tenant_id, process_id) VALUES ($1::uuid, $2::uuid)", tenant.id, proc!.id);
        await admin.$executeRawUnsafe(
          "INSERT INTO process_charges (tenant_id, process_id, kind, unit_amount, total_amount) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 150, 150)",
          tenant.id,
          proc!.id,
        );
        return proc!.id;
      };
      const newPendingIntent = async (tenantId: string, processId: string) => {
        const connectionId = await seedPaymentProviderConnection(admin, tenantId, "asaas");
        return (await admin.$queryRawUnsafe<Array<{ id: string }>>(
          `INSERT INTO impound_payment_intents
             (tenant_id, process_id, status, amount, paid_amount, applied_amount, held_amount, refunded_amount, methods, payer_name, payer_document, provider, payment_connection_id, expires_at, settled_charge_ids)
           VALUES ($1::uuid, $2::uuid, 'pending', 150.00, 0, 0, 0, 0, ARRAY['pix','credit_card','debit_card']::text[], 'Maria', '52998224725', 'asaas', $3::uuid, now() + interval '1 day', '{}'::uuid[])
           RETURNING id`,
          tenantId,
          processId,
          connectionId,
        ))[0]!.id;
      };

      const t1 = await newTenant("t1");
      const t2 = await newTenant("t2");
      const branchX = await newBranch(t1.id, "X");
      const branchY = await newBranch(t1.id, "Y");
      const yardA = await newYard(t1.id, branchX, "A");
      const yardB = await newYard(t1.id, branchX, "B");
      const yardC = await newYard(t1.id, branchY, "C");
      const pA = await newProcess(t1, yardA);
      const pB = await newProcess(t1, yardB);
      const pC = await newProcess(t1, yardC);
      const qA = await newProcess(t1, yardA);
      const qB = await newProcess(t1, yardB);
      const p2 = await newProcess(t2, await newYard(t2.id, await newBranch(t2.id, "T2"), "T2"));
      const intentA = await newPendingIntent(t1.id, pA);
      const intentB = await newPendingIntent(t1.id, pB);
      const intentC = await newPendingIntent(t1.id, pC);
      const intent2 = await newPendingIntent(t2.id, p2);
      const randomProcess = randomUUID();

      type Grant = { scope: "ORGANIZATION" } | { scope: "YARD"; yardId: string } | { scope: "BRANCH"; branchId: string } | { scope: "LEGACY"; branchId: string } | { scope: "NONE" };
      const newActor = async (tenant: { id: string; ownerId: string; roleId: string; managerRoleId: string }, label: string, grant: Grant) => {
        const restrictedWithoutRow = grant.scope === "NONE" || grant.scope === "LEGACY";
        const roleKey = restrictedWithoutRow ? "manager" : "tenant_admin";
        const user = await admin.user.create({
          data: { tenant_id: tenant.id, name: `F01 ${label}`, email: `f01-${label}-${randomUUID().slice(0, 8)}@example.com`, branch_id: grant.scope === "LEGACY" ? grant.branchId : null },
        });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: restrictedWithoutRow ? tenant.managerRoleId : tenant.roleId } });
        for (const permission of permissionRows) {
          await admin.$executeRawUnsafe(
            `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'Concessão do teste F01', $4::uuid, $4::uuid)`,
            tenant.id,
            user.id,
            permission.id,
            tenant.ownerId,
          );
        }
        if (grant.scope === "ORGANIZATION" || grant.scope === "YARD" || grant.scope === "BRANCH") {
          await admin.userAccessScope.create({
            data: {
              tenant_id: tenant.id,
              user_id: user.id,
              scope_type: grant.scope,
              yard_id: grant.scope === "YARD" ? grant.yardId : null,
              branch_id: grant.scope === "BRANCH" ? grant.branchId : null,
              created_by: tenant.ownerId,
              updated_by: tenant.ownerId,
            },
          });
        }
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: [roleKey] });
        return { actor: { tenantId: tenant.id, userId: user.id, roles: [roleKey], permissions: [] } as never, token };
      };
      const org = await newActor(t1, "org", { scope: "ORGANIZATION" });
      const yardOnlyA = await newActor(t1, "patio-a", { scope: "YARD", yardId: yardA });
      const branchOnlyX = await newActor(t1, "filial-x", { scope: "BRANCH", branchId: branchX });
      const legacyY = await newActor(t1, "legado-y", { scope: "LEGACY", branchId: branchY });
      const noGrant = await newActor(t1, "sem-concessao", { scope: "NONE" });
      const orgT2 = await newActor(t2, "org-t2", { scope: "ORGANIZATION" });

      const snapshot = async () =>
        JSON.stringify(
          await Promise.all(
            ["impound_payment_intents", "impound_payment_refs", "audit_logs"].map((table) =>
              admin.$queryRawUnsafe(`SELECT to_jsonb(x)::text AS row FROM ${table} x WHERE tenant_id = ANY($1::uuid[]) ORDER BY 1`, [t1.id, t2.id]),
            ),
          ),
          (_key, value) => (typeof value === "bigint" ? value.toString() : value),
        );
      const outcome = async (run: () => Promise<unknown>): Promise<Outcome> => {
        try {
          const value = await run();
          return `ok ${JSON.stringify(value === null ? null : Array.isArray(value) ? value.map((item) => (item as { id: string }).id) : (value as { id?: string })?.id ?? value)}`;
        } catch (error) {
          const facts = error as { statusCode?: number; reason?: string };
          if (typeof facts.statusCode === "number") return `${facts.statusCode} ${facts.reason}`;
          throw error;
        }
      };
      const openConnections = new Map(await Promise.all([t1.id, t2.id].map(async (tenantId) =>
        [tenantId, await seedPaymentProviderConnection(admin, tenantId, "asaas")] as const,
      )));
      const openPorts = {
        connections: {
          resolve: async (tenantId: string) => ({
            ok: true as const,
            account: { scope: "organization" as const, connectionId: openConnections.get(tenantId)!, ownerTenantId: tenantId },
            provider: "asaas",
            methods: types.PAYMENT_METHODS,
          }),
        } as never,
        gate: { isEnabled: async () => true },
      };
      const body = { payerName: "Maria da Silva", payerDocument: "529.982.247-25" };

      // ------------------------------------------------------------------ T-F01-WIRE-DB: a composição de produção, pela rota
      await t.test("T-F01-WIRE-DB · createApp() padrão: GET live/lista 200 no recorte, 404 uniforme fora; POST 422 uniforme; nada gravado", async () => {
        const service = new PrismaCoreSaasService(
          new PrismaCoreSaasStore(
            admin,
            new repositories.TenantRepository(admin),
            new repositories.UserRepository(admin),
            new repositories.RoleRepository(admin),
            new repositories.UserRoleRepository(admin),
            new repositories.AuditLogRepository(admin),
          ),
        );
        server = createApp(service).listen(0, "127.0.0.1");
        await new Promise<void>((resolve) => server!.once("listening", resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const call = async (token: string, method: "GET" | "POST", processId: string, path: "online-payment" | "online-payments") => {
          const response = await fetch(`${base}/api/v1/impound-processes/${processId}/${path}`, {
            method,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: method === "POST" ? JSON.stringify(body) : undefined,
          });
          return { status: response.status, body: (await response.json()) as { data?: unknown; error?: { reason?: string } } };
        };
        const before = await snapshot();

        const liveA = await call(yardOnlyA.token, "GET", pA, "online-payment");
        assert.equal(liveA.status, 200, JSON.stringify(liveA.body));
        assert.equal((liveA.body.data as { intent?: { id?: string } | null })?.intent?.id, intentA);
        const listA = await call(yardOnlyA.token, "GET", pA, "online-payments");
        assert.equal(listA.status, 200, JSON.stringify(listA.body));
        assert.deepEqual((listA.body.data as Array<{ id: string }>).map((item) => item.id), [intentA]);
        const listQA = await call(yardOnlyA.token, "GET", qA, "online-payments");
        assert.equal(listQA.status, 200, JSON.stringify(listQA.body));
        assert.deepEqual(listQA.body.data, [], "processo visível sem pagamento devolve lista vazia");

        for (const path of ["online-payment", "online-payments"] as const) {
          const absent = await call(yardOnlyA.token, "GET", randomProcess, path);
          assert.equal(absent.status, 404, JSON.stringify(absent.body));
          assert.equal(absent.body.error?.reason, "process_not_found");
          for (const [label, processId] of [["pátio B", pB], ["filial Y", pC], ["outra organização", p2]] as const) {
            const denied = await call(yardOnlyA.token, "GET", processId, path);
            assert.deepEqual(denied, absent, `${path} ${label}: 404 igual ao inexistente`);
          }
        }

        const post = await Promise.all([pA, pB, p2, randomProcess].map((processId) => call(yardOnlyA.token, "POST", processId, "online-payment")));
        assert.deepEqual(post.map((item) => item.status), [422, 422, 422, 422], JSON.stringify(post));
        assert.equal(post[0]!.body.error?.reason, "channel_disabled");
        for (const other of post.slice(1)) assert.deepEqual(other, post[0], "o canal desligado responde igual para qualquer processo");
        assert.equal(await snapshot(), before, "nenhuma intenção, referência nem auditoria nova");
      });

      // ------------------------------------------------------------------ portas do serviço, composição Prisma da fatia
      const scoped = await paymentService.buildPrismaImpoundPaymentService(role.client as never, openPorts);

      await t.test("T-F01-DB/getLive · pátio A vê o link do processo A; B, filial Y, outra organização e inexistente → 404 uniforme", async () => {
        const before = await snapshot();
        const results = {
          A: await outcome(() => scoped.getLive(yardOnlyA.actor, pA)),
          B: await outcome(() => scoped.getLive(yardOnlyA.actor, pB)),
          C: await outcome(() => scoped.getLive(yardOnlyA.actor, pC)),
          T2: await outcome(() => scoped.getLive(yardOnlyA.actor, p2)),
          inexistente: await outcome(() => scoped.getLive(yardOnlyA.actor, randomProcess)),
        };
        assert.deepEqual(results, {
          A: `ok ${JSON.stringify(intentA)}`,
          B: "404 process_not_found",
          C: "404 process_not_found",
          T2: "404 process_not_found",
          inexistente: "404 process_not_found",
        });
        assert.equal(await snapshot(), before);
      });

      await t.test("T-F01-DB/list · a lista é subordinada ao processo: fora do recorte → 404; visível sem pagamento → lista vazia", async () => {
        const before = await snapshot();
        const results = {
          A: await outcome(() => scoped.list(yardOnlyA.actor, pA)),
          qA: await outcome(() => scoped.list(yardOnlyA.actor, qA)),
          B: await outcome(() => scoped.list(yardOnlyA.actor, pB)),
          qB: await outcome(() => scoped.list(yardOnlyA.actor, qB)),
          C: await outcome(() => scoped.list(yardOnlyA.actor, pC)),
          T2: await outcome(() => scoped.list(yardOnlyA.actor, p2)),
          inexistente: await outcome(() => scoped.list(yardOnlyA.actor, randomProcess)),
        };
        assert.deepEqual(results, {
          A: `ok ${JSON.stringify([intentA])}`,
          qA: "ok []",
          B: "404 process_not_found",
          qB: "404 process_not_found",
          C: "404 process_not_found",
          T2: "404 process_not_found",
          inexistente: "404 process_not_found",
        });
        assert.equal(await snapshot(), before);
      });

      await t.test("T-F01-DB/create-replay · canal aberto: B nunca chega à trava (404, nenhuma linha); A segue o fluxo (409 no replay, 422 sem linha)", async () => {
        const before = await snapshot();
        const results = {
          replayA: await outcome(() => scoped.create(yardOnlyA.actor, pA, body)),
          freshA: await outcome(() => scoped.create(yardOnlyA.actor, qA, body)),
          replayB: await outcome(() => scoped.create(yardOnlyA.actor, pB, body)),
          freshB: await outcome(() => scoped.create(yardOnlyA.actor, qB, body)),
          C: await outcome(() => scoped.create(yardOnlyA.actor, pC, body)),
          T2: await outcome(() => scoped.create(yardOnlyA.actor, p2, body)),
          inexistente: await outcome(() => scoped.create(yardOnlyA.actor, randomProcess, body)),
        };
        assert.deepEqual(results, {
          replayA: "409 payment_already_pending",
          freshA: "422 channel_disabled",
          replayB: "404 process_not_found",
          freshB: "404 process_not_found",
          C: "404 process_not_found",
          T2: "404 process_not_found",
          inexistente: "404 process_not_found",
        });
        assert.equal(await snapshot(), before, "nenhuma intenção, referência nem auditoria nova");
      });

      await t.test("T-F01-DB/visibilidade · organização, filial persistida, filial legada e ator sem concessão", async () => {
        const visible = async (actor: never) => {
          const seen: string[] = [];
          for (const [label, processId] of [["A", pA], ["B", pB], ["C", pC], ["T2", p2]] as const) {
            if ((await outcome(() => scoped.list(actor, processId))).startsWith("ok")) seen.push(label);
          }
          return seen;
        };
        const before = await snapshot();
        assert.deepEqual(
          {
            organizacao: await visible(org.actor),
            filialX: await visible(branchOnlyX.actor),
            legadoY: await visible(legacyY.actor),
            semConcessao: await visible(noGrant.actor),
            organizacaoT2: await visible(orgT2.actor),
          },
          { organizacao: ["A", "B", "C"], filialX: ["A", "B"], legadoY: ["C"], semConcessao: [], organizacaoT2: ["T2"] },
        );
        assert.equal(await outcome(() => scoped.getLive(orgT2.actor, p2)), `ok ${JSON.stringify(intent2)}`);
        assert.equal(await outcome(() => scoped.getLive(branchOnlyX.actor, pB)), `ok ${JSON.stringify(intentB)}`);
        assert.equal(await outcome(() => scoped.getLive(legacyY.actor, pC)), `ok ${JSON.stringify(intentC)}`);
        assert.equal(await outcome(() => scoped.create(noGrant.actor, qA, body)), "404 process_not_found");
        assert.equal(await snapshot(), before);
      });

      await t.test("T-F01-NO-READER-DB · serviço Prisma sem leitor de recorte → 503 nas 3 portas antes de qualquer consulta", async () => {
        const calls: string[] = [];
        const real = new paymentRepo.RlsPrismaImpoundPaymentRepository(role.client as never);
        const spy = new Proxy(real, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver);
            if (typeof value !== "function") return value;
            return (...args: unknown[]) => {
              calls.push(String(property));
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
        const readerless = new paymentService.ImpoundPaymentService(spy as never, openPorts.connections, openPorts.gate);
        const before = await snapshot();
        assert.deepEqual(
          {
            getLive: await outcome(() => readerless.getLive(org.actor, pA)),
            list: await outcome(() => readerless.list(org.actor, pA)),
            create: await outcome(() => readerless.create(org.actor, qA, body)),
          },
          { getLive: "503 scope_reader_unavailable", list: "503 scope_reader_unavailable", create: "503 scope_reader_unavailable" },
        );
        assert.deepEqual(calls, [], "nenhuma consulta delegada antes do 503");
        assert.equal(await snapshot(), before);
      });
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'",
      );
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const { table_name } of tables) {
            if (table_name === "roles") continue;
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        });
      }
      delete (globalThis as { prisma?: unknown }).prisma;
      await role.drop();
      await admin.$disconnect();
    }
  });
}
