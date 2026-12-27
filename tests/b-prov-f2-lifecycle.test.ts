import assert from "node:assert/strict";
import { once } from "node:events";
import { mock, test } from "node:test";
import express from "express";
import type { PrismaClient } from "@prisma/client";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { env } from "../src/config/env.js";
import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { EnvVaultKeyProvider } from "../src/modules/subscription-billing/vault/vault-keys.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createProviderRouter } from "../src/modules/provider-connections/provider.routes.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const id = "00000000-0000-4000-8000-000000000003";
const alternateId = "00000000-0000-4000-8000-000000000004";
const routes = ["activate", "default", "retire"] as const;
let activeClient: PrismaClient;
const vaultKey = { key: Buffer.alloc(32, 17), version: 1 };
const fixtureToken = "aB01_.-+/=$cdEF23456";
type Route = typeof routes[number];
type Connection = {
  id: string;
  tenantId: string;
  kind: "payment" | "invoice";
  environment: "sandbox" | "production";
  status: "draft" | "active" | "retired";
  isDefault: boolean;
};

function fixture(options: Partial<Connection> & { roles?: Role[]; groupManager?: boolean; grant?: boolean; credential?: "api_token" | "webhook_secret"; defaultError?: unknown } = {}) {
  const { roles = ["tenant_admin"], groupManager, grant, credential, defaultError, ...overrides } = options;
  const row: Connection = { id, tenantId, kind: "payment", environment: "sandbox", status: "draft", isDefault: false, ...overrides };
  const alternate: Connection = { ...row, id: alternateId, status: "active", isDefault: false };
  const production: Connection = { ...alternate, environment: "production" };
  const credentials = credential ? [{
    id: alternateId, kind: credential, revokedAt: null,
    ...sealProviderCredential(fixtureToken, vaultKey, {
      tenantId, connectionId: id, kind: credential, rowId: alternateId,
    }),
  }] : [];
  const audits: unknown[] = [];
  const writes: unknown[][] = [];
  const tx = {
    user: { findFirst: async () => ({ id: userId }) },
    economicGroupMember: { findMany: async () => groupManager ? [{ group_id: "group" }] : [] },
    economicGroupManager: { findFirst: async () => groupManager ? { id: "mark" } : null },
    userPermissionGrant: { findFirst: async () => grant ? { id: "grant" } : null },
    userAccessScope: { findFirst: async () => null },
    auditLog: { create: async (event: unknown) => { audits.push(event); } },
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("auth_identity_links")) return [{ identity_id: "identity" }];
      if (sql.includes("FROM provider_connection_credentials")) {
        assert.deepEqual(values.slice(0, 2), [tenantId, id]);
        assert.match(sql, /revoked_at IS NULL/);
        return credentials.filter(item => item.kind === values[2] && item.revokedAt === null);
      }
      assert.match(sql, /FROM provider_connections\s+WHERE tenant_id = \?::uuid AND id = \?::uuid FOR UPDATE/);
      return values[0] === tenantId && values[1] === id ? [row] : [];
    },
    $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("set_config") && !sql.includes("provider_default")) return 0;
      writes.push([sql, ...values]);
      if (sql.includes("activated_by")) {
        assert.deepEqual(values, [userId, tenantId, id]);
        row.status = "active";
      } else if (sql.includes("retired_by")) {
        assert.deepEqual(values, [userId, tenantId, id]);
        row.status = "retired";
        row.isDefault = false;
      } else if (sql.includes("is_default = false")) {
        assert.deepEqual(values.slice(0, 2), [tenantId, row.kind]);
        for (const candidate of [alternate, production]) {
          if (values.length === 2 || candidate.environment === values[2]) candidate.isDefault = false;
        }
      } else if (sql.includes("is_default = true")) {
        if (defaultError) throw defaultError;
        row.isDefault = true;
      } else {
        assert.match(sql, /set_config/);
      }
      return 1;
    },
  };
  const client = { $transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const actor = { tenantId, userId, roles, authType: "jwt", email: "provider-test@example.invalid" } satisfies AuthenticatedActor;
  return { row, alternate, production, actor, client, audits, credentials, writes, grant };
}

async function withRoutes(
  data: ReturnType<typeof fixture>,
  run: (post: (route: Route, reason?: unknown, connectionId?: string) => Promise<{ status: number; body: unknown }>) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.actor = data.actor; next(); });
  app.use("/api/v1", createProviderRouter());
  const previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/unused";
  activeClient = data.client;
  const singleton = globalThis as { prisma?: unknown };
  const previousClient = singleton.prisma;
  singleton.prisma = {
    $transaction: (...args: Parameters<PrismaClient["$transaction"]>) => activeClient.$transaction(...args),
  };
  const key = mock.method(EnvVaultKeyProvider.prototype, "current", () => vaultKey);
  const previousMode = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  const authorization = mock.method(PersistentAuthorizationService.prototype, "resolveForActor", async () => ({
    source: "persistent_rbac" as const,
    roles: data.actor.roles,
    permissions: [...resolvePermissionsForRoles(data.actor.roles), ...(data.grant ? ["provider_connections:manage"] as const : [])],
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    await run(async (route, reason, connectionId = id) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-connections/${connectionId}/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reason === undefined ? {} : { reason }),
      });
      const payload = await response.text();
      let body: unknown = payload;
      if (response.headers.get("content-type")?.includes("application/json")) body = JSON.parse(payload);
      return { status: response.status, body };
    });
  } finally {
    server.close();
    authorization.mock.restore();
    env.CORE_SAAS_PERSISTENCE = previousMode;
    key.mock.restore();
    singleton.prisma = previousClient;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
}

function failure(status: number, error: string) {
  return { status, body: { error } };
}

test("F2 ativar sem credencial responde credential_missing", async () => {
  for (const credential of [undefined, "webhook_secret"] as const) {
    const data = fixture({ credential });
    await withRoutes(data, async post => assert.deepEqual(await post("activate"), failure(422, "credential_missing")));
    assert.equal(data.row.status, "draft");
    assert.deepEqual(data.writes, []);
    assert.deepEqual(data.audits, []);
  }
});

test("F2 ativar em teste com credencial muda para ativa e grava a trilha", async () => {
  const data = fixture({ credential: "api_token" });
  await withRoutes(data, async post => assert.deepEqual(await post("activate"), {
    status: 200, body: { id, status: "active", isDefault: false },
  }));
  assert.equal(data.row.status, "active");
  assert.deepEqual(data.audits, [audit("activated", ["tenant_admin"])]);
});

test("F2 ativar pagamento em produção pela rota direta responde second_confirmation_required e nada muda", async () => {
  for (const authority of [{}, { roles: ["operator"] as Role[], groupManager: true }]) {
    const data = fixture({ ...authority, environment: "production", credential: "api_token" });
    await withRoutes(data, async post => assert.deepEqual(await post("activate"), failure(422, "second_confirmation_required")));
    assert.equal(data.row.status, "draft");
    assert.deepEqual(data.writes, []);
    assert.deepEqual(data.audits, []);
  }
});

test("F2 aposentar tira o padrão, mantém a credencial e é terminal", async () => {
  const data = fixture({ status: "active", isDefault: true, credential: "api_token" });
  const credentials = data.credentials.map(item => ({ ...item }));
  await withRoutes(data, async post => {
    for (const reason of [undefined, "   ", 123]) {
      assert.deepEqual(await post("retire", reason), failure(422, "invalid_reason"));
    }
    assert.deepEqual(await post("retire", "  Contrato encerrado  "), {
      status: 200, body: { id, status: "retired", isDefault: false },
    });
    assert.deepEqual(await post("activate"), failure(422, "invalid_transition"));
    assert.deepEqual(await post("default"), failure(422, "connection_not_active"));
    assert.deepEqual(await post("retire", "Contrato encerrado"), failure(422, "invalid_transition"));
  });
  assert.equal(data.row.status, "retired");
  assert.equal(data.row.isDefault, false);
  assert.deepEqual(data.credentials, credentials);
  assert.deepEqual(data.audits, [audit("retired", ["tenant_admin"], "Contrato encerrado")]);
});

test("G1 rota de aposentadoria recusa chaves no motivo sem resposta sensível nem auditoria", async () => {
  const data = fixture({ status: "active", credential: "api_token" });
  await withRoutes(data, async post => {
    for (const secret of [fixtureToken, "sk_", "rk_x", "pk_x", "whsec_x", "$aact_x", "APP_USR-x"]) {
      assert.deepEqual(await post("retire", "Chave colada: (" + secret + ")"), failure(422, "invalid_reason"));
      assert.deepEqual(data.audits, []);
      assert.deepEqual(data.writes, []);
      assert.equal(data.row.status, "active");
    }
  });
});

test("G1 rota de aposentadoria aceita CNPJ, telefone, protocolo numérico e data no motivo", async () => {
  const reasons = [
    "Encerrado pelo CNPJ 12.345.678/0001-90",
    "Contato pelo telefone +55 (11) 91234-5678",
    "Protocolo 123456789012345678901234",
    "Contrato encerrado em 2026-12-27",
  ];
  for (const reason of reasons) {
    const data = fixture({ status: "active" });
    await withRoutes(data, async post => assert.deepEqual(await post("retire", reason), {
      status: 200, body: { id, status: "retired", isDefault: false },
    }));
    assert.deepEqual(data.audits, [audit("retired", ["tenant_admin"], reason)]);
  }
});

test("F2 transição fora da máquina responde invalid_transition", async () => {
  const data = fixture({ status: "active", credential: "api_token" });
  await withRoutes(data, async post => assert.deepEqual(await post("activate"), failure(422, "invalid_transition")));
  assert.deepEqual(data.writes, []);
  assert.deepEqual(data.audits, []);
});

test("F2 sem a permissão de gerir, as três rotas respondem 403, inclusive para quem só lê", async () => {
  for (const roles of [["auditor"], ["operator"]] satisfies Role[][]) {
    const data = fixture({ roles });
    await withRoutes(data, async post => {
      for (const route of routes) assert.deepEqual(await post(route), failure(403, "forbidden"));
    });
    assert.deepEqual(data.writes, []);
    assert.deepEqual(data.audits, []);
  }
});

test("F2 conexão de nota em produção ativa com credencial", async () => {
  const data = fixture({ kind: "invoice", environment: "production", credential: "api_token" });
  await withRoutes(data, async post => assert.deepEqual(await post("activate"), {
    status: 200, body: { id, status: "active", isDefault: false },
  }));
  assert.equal(data.row.status, "active");
});

test("F2 marcar como padrão conexão de pagamento em produção pela rota direta responde second_confirmation_required e o padrão fica igual", async () => {
  for (const authority of [{}, { roles: ["operator"] as Role[], groupManager: true }]) {
    const data = fixture({ ...authority, status: "active", environment: "production" });
    data.alternate.isDefault = true;
    await withRoutes(data, async post => assert.deepEqual(await post("default"), failure(422, "second_confirmation_required")));
    assert.equal(data.row.isDefault, false);
    assert.equal(data.alternate.isDefault, true);
    assert.deepEqual(data.writes, []);
    assert.deepEqual(data.audits, []);
  }
});

test("F2 aposentar a padrão deixa o tipo sem padrão no ambiente e nenhuma outra conexão vira padrão", async () => {
  const data = fixture({ status: "active", isDefault: true, environment: "production", credential: "api_token" });
  await withRoutes(data, async post => assert.equal((await post("retire", "Conta desativada")).status, 200));
  assert.equal(data.row.isDefault, false);
  assert.equal(data.alternate.isDefault, false);
  assert.equal(data.writes.length, 1);
});

test("F2 papel de plataforma somado a papel comum e delegado sem recorte de organização recebem 403 nas três rotas", async () => {
  for (const authority of [{ roles: ["platform_admin", "operator"] }, { roles: ["operator"], grant: true }] satisfies { roles: Role[]; grant?: boolean }[]) {
    const data = fixture({ ...authority, credential: "api_token" });
    await withRoutes(data, async post => {
      for (const route of routes) assert.deepEqual(await post(route), failure(403, "forbidden"));
    });
    assert.deepEqual(data.writes, []);
    assert.deepEqual(data.audits, []);
  }
});

test("F2 as três rotas tratam identificador inválido e conexão inexistente como a mesma ausência", async () => {
  const data = fixture();
  await withRoutes(data, async post => {
    for (const route of routes) {
      for (const connectionId of ["invalido", alternateId]) {
        assert.deepEqual(await post(route, undefined, connectionId), failure(404, "connection_not_found"));
      }
    }
  });
});

test("F2 troca o padrão do tipo e ambiente selecionados", async () => {
  const data = fixture({ status: "active" });
  data.alternate.isDefault = true;
  data.production.isDefault = true;
  await withRoutes(data, async post => assert.deepEqual(await post("default"), {
    status: 200, body: { id, status: "active", isDefault: true },
  }));
  assert.equal(data.alternate.isDefault, false);
  assert.equal(data.production.isDefault, true);
  assert.deepEqual(data.audits, [audit("default_changed", ["tenant_admin"])]);
});

test("F2 somente o conflito do índice de padrão recebe default_conflict", async () => {
  const conflicts = [
    { sqlstate: "PPC01", expected: failure(409, "default_conflict") },
    { sqlstate: "23505", expected: failure(500, "provider_storage_error") },
  ];
  for (const { sqlstate, expected } of conflicts) {
    const data = fixture({
      status: "active",
      defaultError: { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: sqlstate } } } },
    });
    await withRoutes(data, async post => assert.deepEqual(await post("default"), expected));
    assert.equal(data.row.isDefault, false);
    assert.deepEqual(data.audits, []);
  }
});

function audit(action: string, actorRoles: string[], reason?: string) {
  const name = `provider_connection.${action}`;
  return {
    data: {
      tenant_id: tenantId, actor_user_id: userId, entity: "provider_connection", entity_id: id,
      action: name, metadata: { action: name, connectionId: id, actorRoles, ...(reason ? { reason } : {}) },
    },
  };
}
