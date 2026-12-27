import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = path.join(
  ROOT,
  "prisma",
  "migrations",
  "20261220212217_grant_operator_field_dispatch_create",
  "migration.sql",
);
const PREFIXO = "grv1026-eef3-";

type Resp = { s: number; j: any; text: string };
type Contagem = {
  despachos: number;
  eventos: number;
  atribuicoes: number;
  auditoria: number;
};

function bodyStatements(): string[] {
  return readFileSync(MIGRATION, "utf8")
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test("B-GRV-TESTES-1026 F1 exige DATABASE_URL em Postgres próprio", {
    skip: "Defina DATABASE_URL em uma base migrada para executar a suíte -db.",
  });
} else {
  test("B-GRV-TESTES-1026 F1 — arnês HTTP usa papel da organização e a concessão da migração", { timeout: 900_000 }, async (t) => {
    const sharedUrl = connectionString;
    const [{ createPrismaClient }, roleHelpers] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);
    const sharedAdmin = createPrismaClient(sharedUrl) as unknown as PrismaClient;
    let databaseName = "";
    let roleName = "";
    let roleUrl = "";
    let databaseAdmin: PrismaClient | undefined;
    let runtime: PrismaClient | undefined;
    let server: Server | undefined;
    let cleanupError: unknown;

    async function criarBasePropria(
      admin: PrismaClient,
      url: string,
    ): Promise<{ nome: string; url: string }> {
      const source = new URL(url);
      const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
      const nome = `${base}_grv1026_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
      assert.match(nome, /^[a-z0-9_]+$/, `nome de base inseguro: ${nome}`);
      await admin.$executeRawUnsafe(`CREATE DATABASE "${nome}" TEMPLATE template0`);
      const target = new URL(url);
      target.pathname = `/${nome}`;
      const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: target.toString() },
        stdio: "pipe",
        timeout: 900_000,
      });
      return { nome, url: target.toString() };
    }

    async function papelDaOrganizacao(
      db: PrismaClient,
      tenantId: string,
      key: string,
      semChaves: readonly string[],
    ): Promise<string> {
      const [{ id }] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $2, 'tenant') RETURNING id::text",
        tenantId,
        key,
      );
      const catalog = await import("../src/modules/core-saas/permissions/catalog.js");
      const permissions = [
        ...((catalog.ROLE_PERMISSIONS as Record<string, readonly string[]>)[key] ?? []),
      ].filter((permission) => !semChaves.includes(permission));
      assert.ok(permissions.length > 0, `papel ${key} sem permissões no catálogo`);
      await db.$executeRawUnsafe(
        "INSERT INTO permissions (key, description) SELECT k, k FROM unnest($1::text[]) k ON CONFLICT (key) DO NOTHING",
        permissions,
      );
      await db.$executeRawUnsafe(
        "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = ANY($2::text[]) ON CONFLICT (role_id, permission_id) DO NOTHING",
        id,
        permissions,
      );
      return id;
    }

    try {
      const propria = await criarBasePropria(sharedAdmin, sharedUrl);
      databaseName = propria.nome;
      databaseAdmin = createPrismaClient(propria.url) as unknown as PrismaClient;

      roleName = `grv1026_${Date.now()}_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
      const password = `grv1026-${randomUUID()}`;
      await roleHelpers.withRoleCatalogLock(sharedAdmin, async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE ROLE "${roleName}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`,
        );
      });
      await roleHelpers.withRoleCatalogLock(databaseAdmin, async (tx) => {
        await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
        await tx.$executeRawUnsafe(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`,
        );
        await tx.$executeRawUnsafe(
          `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`,
        );
      });
      roleUrl = roleHelpers.buildConnectionStringForRole(propria.url, roleName, password);
      runtime = createPrismaClient(roleUrl) as unknown as PrismaClient;
      const posture = await runtime.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(
        "SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(posture, [{ su: false, bypass: false }]);

      process.env.DATABASE_URL = roleUrl;
      process.env.CORE_SAAS_PERSISTENCE = "prisma";
      process.env.LOG_LEVEL = "silent";
      process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
      process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";
      (globalThis as { prisma?: unknown }).prisma = runtime;

      const sql = <T = Record<string, unknown>>(text: string, ...params: unknown[]) =>
        databaseAdmin!.$queryRawUnsafe<T[]>(text, ...params);
      const suffix = randomUUID().slice(0, 8);
      const tenant = async (tag: string) =>
        (await sql<{ id: string }>(
          "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['field_operations']::text[]) RETURNING id::text",
          `${PREFIXO}${tag}-${suffix}`,
        ))[0]!.id;
      const A = await tenant("a");
      const B = await tenant("b");

      const roles = new Map<string, string>();
      for (const tenantId of [A, B]) {
        for (const key of ["operator", "field_technician", "manager"]) {
          roles.set(
            `${tenantId}:${key}`,
            await papelDaOrganizacao(
              databaseAdmin,
              tenantId,
              key,
              key === "operator" ? ["field_dispatch:create"] : [],
            ),
          );
        }
      }

      const userData = new Map<string, { tenantId: string; email: string; keys: string[] }>();
      const user = async (tenantId: string, tag: string, keys: string[]) => {
        const email = `${PREFIXO}${tag}-${suffix}@example.com`;
        const [{ id }] = await sql<{ id: string }>(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text",
          tenantId,
          `Usuário ${tag}`,
          email,
        );
        for (const key of keys) {
          await sql(
            "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
            tenantId,
            id,
            roles.get(`${tenantId}:${key}`),
          );
        }
        userData.set(id, { tenantId, email, keys });
        return id;
      };
      const structure = async (tenantId: string, tag: string) => {
        const branch = await sql<{ id: string }>(
          "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $2) RETURNING id::text",
          tenantId,
          `F-${tag}-${suffix}`,
        );
        const yard = await sql<{ id: string }>(
          "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Sintético') RETURNING id::text",
          tenantId,
          branch[0]!.id,
          `P-${tag}-${suffix}`,
        );
        const unit = await sql<{ id: string }>(
          "INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES ($1::uuid, 'UOP', $2, $3::uuid) RETURNING id::text",
          tenantId,
          `U-${tag}-${suffix}`,
          yard[0]!.id,
        );
        return { branch: branch[0]!.id, yard: yard[0]!.id, unit: unit[0]!.id };
      };
      const A1 = await structure(A, "a1");
      const A2 = await structure(A, "a2");
      const B1 = await structure(B, "b1");
      const operatorA = await user(A, "operator-a", ["operator"]);
      const operatorB = await user(B, "operator-b", ["operator"]);
      const managerA = await user(A, "manager-a", ["manager"]);
      const technicianA = await user(A, "technician-a", ["field_technician"]);
      const technicianB = await user(B, "technician-b", ["field_technician"]);

      const scope = async (tenantId: string, userId: string, yardId: string | null) => {
        await sql(
          yardId
            ? "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)"
            : "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)",
          ...(yardId ? [tenantId, userId, yardId] : [tenantId, userId]),
        );
      };
      await scope(A, operatorA, A1.yard);
      await scope(B, operatorB, B1.yard);
      await scope(A, managerA, null);
      await scope(A, technicianA, A1.yard);
      await scope(B, technicianB, B1.yard);

      let sequence = 0;
      const workOrder = async (tenantId: string, unitId?: string | null) =>
        (await sql<{ id: string }>(
          "INSERT INTO work_orders (tenant_id, code, title, authority_unit_id) VALUES ($1::uuid, $2, 'OS sintética', $3::uuid) RETURNING id::text",
          tenantId,
          `GRV-${suffix}-${++sequence}`,
          unitId ?? null,
        ))[0]!.id;

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] =
        await Promise.all([
          import("../src/app.js"),
          import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
          import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
          import("../src/modules/core-saas/repositories/index.js"),
          import("../src/modules/auth/index.js"),
        ]);
      const core = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          runtime,
          new repos.TenantRepository(runtime),
          new repos.UserRepository(runtime),
          new repos.RoleRepository(runtime),
          new repos.UserRoleRepository(runtime),
          new repos.AuditLogRepository(runtime),
        ),
      );
      server = createApp(core).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const tokens = new Map<string, string>();
      const token = async (userId: string) => {
        if (tokens.has(userId)) return tokens.get(userId)!;
        const data = userData.get(userId)!;
        const signed = await signAccessToken({
          user_id: userId,
          tenant_id: data.tenantId,
          email: data.email,
          roles: data.keys as never,
        });
        tokens.set(userId, signed);
        return signed;
      };
      const http = async (method: string, route: string, userId: string, body: unknown): Promise<Resp> => {
        const response = await fetch(`${base}${route}`, {
          method,
          headers: {
            authorization: `Bearer ${await token(userId)}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        return { s: response.status, j: JSON.parse(text), text };
      };
      const dispatch = (actor: string, technician: string, order: string, status: "assigned" | "draft" = "assigned") =>
        http("POST", "/operations/dispatches", actor, {
          workOrderId: order,
          operatorUserId: technician,
          status,
        });
      const counts = async (tenantId: string): Promise<Contagem> =>
        (await sql<Contagem>(
          `SELECT (SELECT count(*) FROM field_dispatches WHERE tenant_id=$1::uuid)::int AS despachos,
                  (SELECT count(*) FROM field_dispatch_events WHERE tenant_id=$1::uuid)::int AS eventos,
                  (SELECT count(*) FROM work_order_assignments WHERE tenant_id=$1::uuid)::int AS atribuicoes,
                  (SELECT count(*) FROM audit_logs WHERE tenant_id=$1::uuid)::int AS auditoria`,
          tenantId,
        ))[0]!;
      const expect404WithoutWrite = async (
        tenantId: string,
        label: string,
        action: () => Promise<Resp>,
        code = "WORK_ORDER_NOT_FOUND",
      ) => {
        const before = await counts(tenantId);
        const response = await action();
        assert.equal(response.s, 404, `${label}: ${response.text}`);
        assert.equal(response.j?.error?.code, code, `${label}: ${response.text}`);
        assert.equal(response.j?.error?.reason, "not_found", `${label}: ${response.text}`);
        assert.deepEqual(await counts(tenantId), before, `${label}: houve escrita depois do 404`);
      };

      await t.test(
        "T-EEF3-DB-01 papel da organização recebe a chave pela migração e aloca no próprio pátio",
        async () => {
          const beforeBody = await dispatch(operatorA, technicianA, await workOrder(A, A1.unit));
          assert.equal(beforeBody.s, 403, beforeBody.text);
          assert.equal(beforeBody.j?.error?.reason, "permission_required", beforeBody.text);
          await databaseAdmin!.$transaction(
            bodyStatements().map((statement) => databaseAdmin!.$executeRawUnsafe(statement)),
          );
          const afterBody = await dispatch(operatorA, technicianA, await workOrder(A, A1.unit));
          assert.equal(afterBody.s, 201, afterBody.text);
        },
      );

      await t.test(
        "T-EEF3-DB-02 papel da organização fora do pátio, de outra organização ou sem unidade dá 404 sem escrita",
        async () => {
          await expect404WithoutWrite(A, "outro pátio", async () =>
            dispatch(operatorA, technicianA, await workOrder(A, A2.unit)),
          );
          const orderB = await workOrder(B, B1.unit);
          const beforeB = await counts(B);
          await expect404WithoutWrite(A, "outra organização", () =>
            dispatch(operatorA, technicianA, orderB),
          );
          assert.deepEqual(await counts(B), beforeB, "a organização B mudou no 404 de A");
          await expect404WithoutWrite(A, "sem unidade", async () =>
            dispatch(operatorA, technicianA, await workOrder(A, null)),
          );
          const draftOrder = await workOrder(A, A2.unit);
          const draft = await dispatch(managerA, technicianA, draftOrder, "draft");
          assert.equal(draft.s, 201, draft.text);
          await expect404WithoutWrite(
            A, "ativação fora do pátio",
            () => http("PATCH", `/operations/dispatches/${draft.j.data.id}/status`, operatorA, { status: "assigned" }),
            "FIELD_DISPATCH_NOT_FOUND",
          );
          const ownB = await dispatch(operatorB, technicianB, orderB);
          assert.equal(ownB.s, 201, ownB.text);
        },
      );
    } finally {
      try {
        if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
        await runtime?.$disconnect();
        await databaseAdmin?.$disconnect();
        if (databaseName) {
          await sharedAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
        }
        if (roleName) await roleHelpers.dropEphemeralRoleResilient(sharedAdmin, roleName);
      } catch (error) {
        cleanupError = error;
      }

      await t.test(
        "T-EEF3-DB-03 a base própria some e nada do teste fica na base compartilhada",
        async () => {
          const bases = databaseName
            ? await sharedAdmin.$queryRawUnsafe<Array<{ n: number }>>(
                "SELECT count(*)::int AS n FROM pg_database WHERE datname=$1",
                databaseName,
              )
            : [{ n: 0 }];
          const roles = roleName
            ? await sharedAdmin.$queryRawUnsafe<Array<{ n: number }>>(
                "SELECT count(*)::int AS n FROM pg_roles WHERE rolname=$1",
                roleName,
              )
            : [{ n: 0 }];
          const sharedRows = await sharedAdmin.$queryRawUnsafe<Array<{ n: number }>>(
            "SELECT count(*)::int AS n FROM tenants WHERE slug LIKE $1",
            `${PREFIXO}%`,
          );
          const observed = {
            database: bases[0]?.n ?? 0,
            role: roles[0]?.n ?? 0,
            sharedRows: sharedRows[0]?.n ?? 0,
          };
          if (observed.database > 0 && databaseName) {
            await sharedAdmin.$executeRawUnsafe(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
          }
          if (observed.role > 0 && roleName) {
            await roleHelpers.dropEphemeralRoleResilient(sharedAdmin, roleName);
          }
          assert.deepEqual(observed, { database: 0, role: 0, sharedRows: 0 });
          assert.equal(cleanupError, undefined, `teardown falhou: ${String(cleanupError)}`);
        },
      );
      await sharedAdmin.$disconnect();
    }
  });
}
