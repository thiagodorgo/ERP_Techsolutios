import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { mock, test, type TestContext } from "node:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import express from "express";
import { env } from "../src/config/env.js";
import { resolvePermissionsForRoles, type Permission, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { sealProviderCredential, openPendingProviderValue, openProviderCredential, pendingValueMac } from "../src/modules/provider-connections/provider-connections.vault.js";
import { createProviderRouter } from "../src/modules/provider-connections/provider.routes.js";
import { EnvVaultKeyProvider } from "../src/modules/subscription-billing/vault/vault-keys.js";
import { ProviderStore } from "../src/modules/provider-connections/provider-store.js";

// O roteador, o serviço e o repositório são os de produção. Só o cliente do banco é um dublê: ele guarda as linhas em
// memória, desfaz a transação que falha e põe as transações em fila, como a trava da linha do pedido faz no banco.
// A prova do SQL, dos CHECKs, da RLS e da corrida real é de b-prov-f3b-change-requests-db.test.ts.

const uuid = (n: number) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const org = uuid(1);
const otherOrg = uuid(2);
const admin = uuid(10);
const otherAdmin = uuid(11);
const manager = uuid(12);
const secondManager = uuid(13);
const auditor = uuid(14);
const delegate = uuid(15);
const operator = uuid(16);
const mixedRoles = uuid(17);
const foreignAdmin = uuid(18);
const platformActor = uuid(19);
const current = uuid(20);
const next = uuid(21);
const draft = uuid(22);
const unverifiable = uuid(23);
const invoice = uuid(24);
const sandbox = uuid(25);
const retired = uuid(26);
const emptyDraft = uuid(27);
const foreign = uuid(28);
const yardA = uuid(30);
const yardB = uuid(31);
const inactiveYard = uuid(32);
const foreignYard = uuid(33);
const reason = "Troca da conta combinada";
const decision = "Conferi os dados da conta";
const chars = "aBcDeFgHiJkLmNoPqRsT";
const liveKey = (mark: string) => ["sk", "live", mark + chars].join("_");
const key1 = { key: Buffer.alloc(32, 7), version: 1 };
const key2 = { key: Buffer.alloc(32, 8), version: 2 };
const key3 = { key: Buffer.alloc(32, 9), version: 3 };

type Row = Record<string, unknown>;
type Connection = { id: string; tenant: string; kind: string; environment: string; provider: string; status: string; isDefault: boolean; version: number };
type Credential = {
  id: string; tenant: string; connectionId: string; kind: string; revoked: boolean;
  ciphertext: Uint8Array; iv: Uint8Array; authTag: Uint8Array; keyVersion: number;
};
type Assignment = { id: string; tenant_id: string; yard_id: string; kind: string; environment: string; connection_id: string; ended_at: Date | null };
type RequestRow = Row & { id: string; tenant_id: string; status: string; proposed_by: string; client_action_id: string; expires_at: Date; operation: string; connection_id: string | null; credential_kind: string | null };
type Notice = { tenant_id: string; recipient_user_id: string; type: string; idempotency_key: string; metadata: Row; title: string; message: string; severity: string };
type State = {
  connections: Connection[]; credentials: Credential[]; assignments: Assignment[]; confirmers: Row[]; requests: RequestRow[]; audits: Row[]; platformAudits: Row[]; notices: Notice[];
};
type User = { roles: Role[]; tenant?: string; status?: string; grant?: boolean; yards?: string[]; organizationScope?: boolean; permissions?: Permission[] };

function seal(connectionId: string, tenant = org): Credential {
  const id = randomUUID();
  const sealed = sealProviderCredential(liveKey("Old1"), key1, { tenantId: tenant, connectionId, kind: "api_token", rowId: id });
  return { id, tenant, connectionId, kind: "api_token", revoked: false, ...sealed };
}

function initialState(): State {
  const connection = (id: string, extra: Partial<Connection>): Connection => ({
    id, tenant: org, kind: "payment", environment: "production", provider: "stripe", status: "active", isDefault: false, version: 1, ...extra,
  });
  return {
    connections: [
      connection(current, { isDefault: true }), connection(next, {}), connection(draft, { status: "draft" }),
      connection(unverifiable, { provider: "asaas", status: "draft" }), connection(invoice, { kind: "invoice", provider: "nfeio" }),
      connection(sandbox, { environment: "sandbox" }), connection(retired, { status: "retired" }),
      connection(emptyDraft, { status: "draft" }), connection(foreign, { tenant: otherOrg, status: "draft" }),
    ],
    credentials: [seal(current), seal(next), seal(draft), seal(unverifiable), seal(foreign, otherOrg)],
    assignments: [], confirmers: [], requests: [], audits: [], platformAudits: [], notices: [],
  };
}

let activeClient: Row;

async function fixture(t: TestContext) {
  const users: Record<string, User> = {
    [admin]: { roles: ["tenant_admin"] }, [otherAdmin]: { roles: ["tenant_admin"] },
    [manager]: { roles: ["operator"] }, [secondManager]: { roles: ["operator"] },
    [auditor]: { roles: ["auditor"] }, [operator]: { roles: ["operator"] },
    [delegate]: { roles: ["operator"], grant: true, yards: [yardA] },
    [mixedRoles]: { roles: ["platform_admin", "operator"] },
    [foreignAdmin]: { roles: ["tenant_admin"], tenant: otherOrg },
    [platformActor]: { roles: ["super_admin"], tenant: otherOrg },
  };
  const control = {
    state: initialState(), users, managers: new Set([manager, secondManager]), now: new Date("2027-01-10T12:00:00Z"),
    // Vínculos persistidos independentes do contexto de papéis já resolvido pela sessão.
    roleTenants: new Map(Object.entries(users).map(([id, row]) => [id, row.tenant ?? org])),
    afterRequestLock: null as (() => void) | null, beforeAppliedNotice: null as (() => void) | null,
    failOn: null as RegExp | null, afterAuthorize: null as (() => void) | null, statements: [] as string[], groupCurrent: true,
  };
  const yards = [{ id: yardA, tenant: org, active: true }, { id: yardB, tenant: org, active: true },
    { id: inactiveYard, tenant: org, active: false }, { id: foreignYard, tenant: otherOrg, active: true }];
  let queue: Promise<unknown> = Promise.resolve();

  function transaction(state: State) {
    const transactionStartedAt = control.now;
    const dbTime = (sql: string) => sql.includes("clock_timestamp()") ? control.now : transactionStartedAt;
    let tenant = "";
    let user = "";
    let defaultTarget = "";
    const run = (parts: TemplateStringsArray, args: unknown[]) => {
      const query = Prisma.sql(parts, ...(args as string[]));
      const text = query.sql.replace(/\s+/g, " ");
      control.statements.push(text);
      if (control.failOn?.test(text)) throw new Error("falha injetada");
      return { text, values: query.values as unknown[] };
    };
    const own = <T extends { tenant: string }>(rows: T[], id: unknown) => rows.filter(row => row.tenant === id);
    const clearPending = { pending_ciphertext: null, pending_iv: null, pending_auth_tag: null, pending_key_version: null };
    return {
      user: {
        findFirst: async ({ where }: { where: { id: string; tenant_id: string; role_assignments?: { some: { tenant_id: string } } } }) => {
          user = where.id;
          if (!users[user] || (users[user].tenant ?? org) !== where.tenant_id) return null;
          const assignment = where.role_assignments?.some;
          if (assignment && control.roleTenants.get(user) !== assignment.tenant_id) return null;
          if ("status" in where && users[user].status === "inactive") return null;
          return { id: user, status: users[user].status ?? "active" };
        },
        findMany: async ({ where }: { where: { tenant_id: string } }) => Object.entries(users)
          .filter(([, row]) => (row.tenant ?? org) === where.tenant_id && row.roles.includes("tenant_admin")).map(([id]) => ({ id })),
      },
      userAccessScope: {
        findFirst: async ({ where }: { where: { tenant_id: string; user_id: string; scope_type: string } }) => {
          const principal = users[where.user_id];
          return principal && (principal.tenant ?? org) === where.tenant_id &&
            where.scope_type === "ORGANIZATION" && principal.organizationScope ? { scope_type: "ORGANIZATION" } : null;
        },
        findMany: async ({ where }: { where: { tenant_id: string; user_id: string } }) => {
          const principal = users[where.user_id];
          if (!principal || (principal.tenant ?? org) !== where.tenant_id) return [];
          return principal.organizationScope ? [{ scope_type: "ORGANIZATION", yard_id: null }]
            : (principal.yards ?? []).map(yard_id => ({ scope_type: "YARD", yard_id }));
        },
      },
      economicGroupMember: { findMany: async () => [{ group_id: uuid(90) }] },
      economicGroupManager: { findFirst: async () => {
        const recognized = control.managers.has(user);
        control.afterAuthorize?.();
        return recognized ? { id: "marca" } : null;
      } },
      userPermissionGrant: { findFirst: async ({ where }: { where: { user_id: string } }) => (users[where.user_id]?.grant ? { id: "concessão" } : null) },
      auditLog: { create: async ({ data }: { data: Row }) => {
        if (control.failOn?.test(String(data.action))) throw new Error("falha injetada");
        state.audits.push(data);
      } },
      notification: { createMany: async ({ data }: { data: Notice[] }) => {
        if (data.some(row => row.type === "provider_change.applied")) control.beforeAppliedNotice?.();
        const fresh = data.filter(row => !state.notices.some(old => old.recipient_user_id === row.recipient_user_id
          && old.idempotency_key === row.idempotency_key));
        state.notices.push(...fresh);
        return { count: fresh.length };
      } },
      tenant: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === org || where.id === otherOrg ? { id: where.id } : null,
      },
      platformAuditLog: { create: async ({ data }: { data: Row }) => { state.platformAudits.push(data); } },
      providerChangeConfirmer: {
        findFirst: async ({ where }: { where: { tenant_id: string; id: string } }) =>
          state.confirmers.find(row => row.tenant_id === where.tenant_id && row.id === where.id),
        findMany: async ({ where }: { where: { tenant_id: string; revoked_at?: unknown } }) =>
          state.confirmers.filter(row => row.tenant_id === where.tenant_id &&
            (where.revoked_at === undefined || (row.revoked_at === null) === (where.revoked_at === null))),
      },
      yardProviderAssignment: {
        findMany: async ({ where }: { where: { tenant_id: string; kind: string; environment: string; yard_id: { in: string[] } } }) =>
          state.assignments.filter(row => row.tenant_id === where.tenant_id && row.ended_at === null && row.kind === where.kind
            && row.environment === where.environment && where.yard_id.in.includes(row.yard_id)).map(row => ({ ...row })),
        updateMany: async ({ where, data }: { where: { id: string }; data: { ended_at: Date } }) => {
          const row = state.assignments.find(item => item.id === where.id && item.ended_at === null);
          if (row) row.ended_at = data.ended_at;
          return { count: row ? 1 : 0 };
        },
      },
      $queryRaw: async (parts: TemplateStringsArray, ...args: unknown[]) => {
        const { text, values } = run(parts, args);
        if (text.includes("FOR SHARE") && (text.includes("FROM user_role_assignments") || text.includes("FROM user_permission_grants"))) return [];
        if (text.includes("FROM users") && text.includes("FOR SHARE")) {
          const principal = users[values[1] as string];
          return principal && (principal.tenant ?? org) === values[0] && principal.status !== "inactive" ? [{ id: values[1] }] : [];
        }
        if (text.includes("FROM provider_change_confirmers")) {
          return state.confirmers.filter(row => row.tenant_id === values[0] && row.user_id === values[1] && row.revoked_at === null
            && users[row.user_id as string]?.status !== "inactive")
            .map(row => ({ id: row.id, designatedGroupId: row.designated_group_id }));
        }
        if (text.includes("FROM economic_group_members")) return control.groupCurrent ? [{ id: uuid(90) }] : [];
        if (text.includes("INSERT INTO provider_change_confirmers")) {
          const [tenant_id, user_id, designated_basis, designated_by, designated_group_id, reason] = values;
          if (state.confirmers.some(row => row.tenant_id === tenant_id && row.user_id === user_id && row.revoked_at === null)) return [];
          const row = { id: randomUUID(), tenant_id, user_id, designated_basis, designated_by, designated_group_id, reason,
            designated_at: control.now, revoked_at: null, revoked_by: null, revoked_basis: null, revoke_reason: null };
          state.confirmers.push(row);
          return [row];
        }
        if (text.includes("UPDATE provider_change_confirmers")) {
          const [revoked_basis, revoked_by, revoke_reason, tenant_id, id] = values;
          const row = state.confirmers.find(entry => entry.tenant_id === tenant_id && entry.id === id && entry.revoked_at === null);
          return row ? [Object.assign(row, { revoked_at: control.now, revoked_basis, revoked_by, revoke_reason })] : [];
        }
        if (text.includes("FROM auth_identity_links")) return [{ identity_id: values[1] }];
        if (text.includes("FROM user_access_scopes")) {
          const principal = users[values[1] as string];
          return principal.organizationScope ? [{ scope_type: "ORGANIZATION", yard_id: null }]
            : (principal.yards ?? []).map(yard_id => ({ scope_type: "YARD", yard_id }));
        }
        if (text.includes("FROM yards")) return own(yards, values[0]).filter(row => values.includes(row.id));
        if (text.includes("UPDATE provider_change_requests SET status = 'expired'")) {
          const overdue = state.requests.filter(row => row.tenant_id === values[0] && row.status === "pending"
            && row.expires_at <= control.now && row.id !== values[2]);
          for (const row of overdue) Object.assign(row, clearPending, { status: "expired" });
          return structuredClone(overdue);
        }
        if (text.includes("INSERT INTO provider_change_requests")) {
          const head = values.slice(0, 6);
          const tail = values.slice(-13);
          const [id, tenant_id, operation, kind, environment, connection_id] = head as string[];
          const [credential_kind, pending_ciphertext, pending_iv, pending_auth_tag, pending_key_version, value_mac, value_mac_key_version,
            expected_state, state_hash, request_digest, client_action_id, requestReason, proposed_by] = tail as never[];
          if (state.requests.some(row => row.tenant_id === tenant_id && row.proposed_by === proposed_by
            && row.client_action_id === client_action_id)) return [];
          if (operation !== "assign_yards" && connection_id && state.requests.some(row => row.tenant_id === tenant_id && row.status === "pending"
            && row.operation === operation && row.connection_id === connection_id && row.credential_kind === credential_kind)) {
            throw Object.assign(new Error("unique"), { code: "P2010", meta: { code: "23505" } });
          }
          const row = {
            id, tenant_id, operation, kind, environment, connection_id, yard_ids: values.slice(6, -13), credential_kind,
            pending_ciphertext, pending_iv, pending_auth_tag, pending_key_version, value_mac, value_mac_key_version, expected_state,
            state_hash, request_digest, client_action_id, reason: requestReason, proposed_by, proposed_at: control.now,
            expires_at: new Date(control.now.getTime() + 86_400_000), status: "pending",
            approval_basis: null, decided_by: null, decided_at: null, decision_reason: null, confirmer_designation_id: null,
          } as unknown as RequestRow;
          state.requests.push(row);
          return [structuredClone(row)];
        }
        if (text.includes("FROM provider_change_requests")) {
          const rows = state.requests.filter(row => row.tenant_id === values[0]);
          if (text.includes("AS overdue")) {
            control.afterRequestLock?.();
            return structuredClone(rows.filter(row => row.id === values[1])).map(row => ({ ...row, overdue: row.expires_at <= dbTime(text) }));
          }
          if (text.includes("client_action_id = ?")) {
            return structuredClone(rows.filter(row => row.proposed_by === values[1] && row.client_action_id === values[2]));
          }
          return structuredClone(rows.filter(row => values[1] === null || row.status === values[1]));
        }
        if (text.includes("INSERT INTO provider_connection_credentials")) {
          const [id, tenantId, connectionId, kind, ciphertext, iv, authTag, keyVersion, last4] = values as never[];
          state.credentials.push({ id, tenant: tenantId, connectionId, kind, ciphertext, iv, authTag, keyVersion, revoked: false });
          return [{ last4, createdAt: control.now }];
        }
        if (text.includes("FROM provider_connection_credentials")) {
          return own(state.credentials, values[0]).filter(row => (values.length === 1 || row.connectionId === values[1]) && !row.revoked
            && (values.length < 3 || row.kind === values[2]));
        }
        if (text.includes("FROM provider_connections")) {
          const rows = own(state.connections, values[0]);
          const found = text.includes("AND is_default")
            ? rows.filter(row => row.kind === values[1] && row.environment === values[2] && row.isDefault)
            : values.length === 1 ? rows : rows.filter(row => row.id === values[1]);
          return found.map(row => ({ ...row, tenantId: row.tenant, updatedAt: String(row.version) }));
        }
        if (text.includes("INSERT INTO yard_provider_assignments")) {
          const [tenant_id, yard_id, kind, environment, connection_id] = values as string[];
          const id = randomUUID();
          state.assignments.push({ id, tenant_id, yard_id, kind, environment, connection_id, ended_at: null });
          return [{ id }];
        }
        assert.match(text, /FROM yard_provider_assignments/);
        return state.assignments.filter(row => row.tenant_id === values[0] && row.ended_at === null && row.kind === values[1]
          && row.environment === values[2] && values.includes(row.yard_id))
          .map(row => ({ id: row.id, yardId: row.yard_id, connectionId: row.connection_id }));
      },
      $executeRaw: async (parts: TemplateStringsArray, ...args: unknown[]) => {
        const { text, values } = run(parts, args);
        if (text.includes("pg_advisory_xact_lock(")) {
          assert.deepEqual(values, [`provider_default:${tenant}:payment:production`]);
          return 1;
        }
        if (text.includes("app.provider_default_target', ?")) defaultTarget = values[0] as string;
        if (text.includes("set_config")) {
          if (text.includes("current_tenant_id")) tenant = values[0] as string;
          return 1;
        }
        if (text.includes("UPDATE provider_change_requests")) {
          const [status] = values as string[];
          const [tenantId, id] = values.slice(-3) as string[];
          const row = state.requests.find(item => item.tenant_id === tenantId && item.id === id && item.status === "pending"
            && (status !== "applied" || item.expires_at > dbTime(text)));
          if (!row) return 0;
          const decided = values.slice(1, -3);
          Object.assign(row, clearPending, { status, updated_at: control.now });
          if (decided.length === 4) Object.assign(row, { approval_basis: decided[0], decided_by: decided[1], confirmer_designation_id: decided[2], decision_reason: decided[3], decided_at: control.now });
          if (decided.length === 1) Object.assign(row, { decided_by: decided[0], decided_at: control.now });
          return 1;
        }
        if (text.includes("UPDATE provider_connection_credentials")) {
          own(state.credentials, values[0]).find(row => row.id === values[1])!.revoked = true;
          return 1;
        }
        if (text.includes("DO $provider_default$")) {
          const row = own(state.connections, tenant).find(item => item.id === defaultTarget)!;
          Object.assign(row, { isDefault: true, version: row.version + 1 });
          return 0;
        }
        if (text.includes("SET is_default = false")) {
          for (const row of own(state.connections, values[0])) {
            if (row.isDefault && row.kind === values[1] && row.environment === values[2]) Object.assign(row, { isDefault: false, version: row.version + 1 });
          }
          return 1;
        }
        assert.match(text, /UPDATE provider_connections SET status = 'active'/);
        const row = own(state.connections, values[1]).find(item => item.id === values[2])!;
        Object.assign(row, { status: "active", version: row.version + 1 });
        return 1;
      },
    };
  }

  const client = {
    $transaction(work: (tx: unknown) => Promise<unknown>) {
      const next = queue.then(async () => {
        const working = structuredClone(control.state);
        const result = await work(transaction(working));
        control.state = working;
        return result;
      });
      queue = next.catch(() => undefined);
      return next;
    },
  };
  const previousUrl = process.env.DATABASE_URL;
  const previousMode = env.CORE_SAAS_PERSISTENCE;
  const singleton = globalThis as { prisma?: unknown };
  const previousClient = singleton.prisma;
  process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/unused";
  env.CORE_SAAS_PERSISTENCE = "prisma";
  activeClient = client as unknown as Row;
  singleton.prisma = { $transaction: (work: unknown) => (activeClient.$transaction as (work: unknown) => unknown)(work) };
  const vault = { current: key1 as typeof key1 | null, previous: null as typeof key1 | null };
  const mocks = [
    mock.method(EnvVaultKeyProvider.prototype, "current", () => vault.current),
    mock.method(EnvVaultKeyProvider.prototype, "previous", () => vault.previous),
    mock.method(PersistentAuthorizationService.prototype, "resolveForActor", async (actor: { userId: string }) => ({
      source: "persistent_rbac" as const, roles: users[actor.userId].roles,
      permissions: users[actor.userId].status === "inactive" ? [] : users[actor.userId].permissions ?? [...resolvePermissionsForRoles(users[actor.userId].roles),
        ...(users[actor.userId].grant ? ["provider_connections:manage"] as const : [])],
    })),
  ];
  const { createPlatformRouter } = await import("../src/modules/platform/platform.routes.js");
  const app = express().use(express.json()).use((req, _res, done) => {
    const userId = String(req.headers["x-user"]);
    req.actor = {
      tenantId: users[userId].tenant ?? org, userId, roles: users[userId].roles,
      permissions: resolvePermissionsForRoles(users[userId].roles), authType: req.headers["x-legacy"] ? "legacy_headers" : "jwt", email: "pessoa@example.invalid",
    } as typeof req.actor;
    done();
  }).use("/api/v1/platform", createPlatformRouter()).use("/api/v1", createProviderRouter());
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const item of mocks) item.mock.restore();
    singleton.prisma = previousClient;
    env.CORE_SAAS_PERSISTENCE = previousMode;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/api/v1/";
  const call = async (userId: string, path: string, body?: unknown, headers: Record<string, string> = {}, method = "POST") => {
    const response = await fetch(base + path, body === undefined ? { headers: { "x-user": userId } } : {
      method, headers: { "x-user": userId, "content-type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const raw = await response.text();
    return { status: response.status, body: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw, cache: response.headers.get("cache-control"), raw };
  };
  const path = "provider-change-requests";
  return Object.assign(control, {
    vault, call,
    list: (userId: string, query = "") => call(userId, path + query),
    create: (userId: string, change: Row, headers?: Record<string, string>) =>
      call(userId, path, { clientActionId: randomUUID(), reason, ...change }, headers),
    confirm: (userId: string, id: string, stateHash: unknown, extra: Row = {}) =>
      call(userId, path + "/" + id + "/confirm", { reason: decision, stateHash, ...extra }),
    cancel: (userId: string, id: string) => call(userId, path + "/" + id + "/cancel", { reason: decision }),
  });
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const target = ({ connections, credentials, assignments }: State) => structuredClone({ connections, credentials, assignments });
const outcome = ({ status, body }: { status: number; body: unknown }) => ({ status, body });
const refused = (status: number, error: string) => ({ status, body: { error } });
const actions = (f: Fixture) => f.state.audits.map(row => row.action);
const changes = {
  activate: { operation: "activate_connection", connectionId: draft },
  setDefault: { operation: "set_default", connectionId: next },
  rotate: { operation: "rotate_credential", connectionId: current, credentialKind: "api_token", value: liveKey("New1") },
  assign: { operation: "assign_yards", connectionId: next, yardIds: [yardB, yardA] },
  end: { operation: "end_assignments", yardIds: [yardA] },
} satisfies Record<string, Row>;

function assignLive(f: Fixture) {
  f.state.assignments.push({ id: uuid(80), tenant_id: org, yard_id: yardA, kind: "payment", environment: "production",
    connection_id: current, ended_at: null });
}

function assertApplied(f: Fixture, name: string) {
  const connection = (id: string) => f.state.connections.find(row => row.id === id)!;
  if (name === "activate") assert.equal(connection(draft).status, "active");
  if (name === "setDefault") assert.deepEqual([connection(current).isDefault, connection(next).isDefault], [false, true]);
  if (name === "rotate") {
    const rows = f.state.credentials.filter(row => row.connectionId === current);
    assert.deepEqual(rows.map(row => row.revoked), [true, false]);
    const live = rows[1];
    assert.equal(openProviderCredential({ ciphertext: Buffer.from(live.ciphertext), iv: Buffer.from(live.iv),
      authTag: Buffer.from(live.authTag), keyVersion: live.keyVersion }, key1,
    { tenantId: org, connectionId: current, kind: "api_token", rowId: live.id }).reveal(), liveKey("New1"));
  }
  const live = f.state.assignments.filter(row => row.ended_at === null).map(row => [row.yard_id, row.connection_id]).sort();
  if (name === "assign") assert.deepEqual(live, [[yardA, next], [yardB, next]]);
  if (name === "end") assert.deepEqual(live, []);
}

for (const [name, change] of Object.entries(changes)) {
  test(`F3b pedir e confirmar (${name}): nada muda no pedido; o gestor do grupo confirma e a mudança entra uma vez`, async t => {
    const f = await fixture(t);
    assignLive(f);
    const before = target(f.state);
    const created = await f.create(admin, change);
    assert.equal(created.status, 201, created.raw);
    assert.equal(created.cache, "no-store");
    assert.deepEqual(Object.keys(created.body).sort(), ["expiresAt", "id", "stateHash", "status"]);
    assert.equal(created.body.status, "pending");
    assert.equal(created.body.expiresAt, "2027-01-11T12:00:00.000Z");
    assert.deepEqual(target(f.state), before);
    assert.deepEqual(actions(f), ["provider_change.requested"]);
    assert.deepEqual((f.state.audits[0].metadata as Row).confirmationRecipientUserIds, []);
    assert.deepEqual(f.state.notices, []);

    const confirmed = await f.confirm(manager, created.body.id, created.body.stateHash);
    assert.deepEqual(outcome(confirmed), { status: 200, body: { id: created.body.id, status: "applied" } });
    assertApplied(f, name);
    const [request] = f.state.requests;
    assert.deepEqual([request.status, request.approval_basis, request.proposed_by, request.decided_by, request.decision_reason, request.pending_ciphertext],
      ["applied", "second_user", admin, manager, decision, null]);
    const acts = f.state.audits.slice(1);
    assert.equal(acts.at(-1)?.action, "provider_change.applied");
    assert.equal(acts.length, name === "assign" ? 3 : 2);
    for (const { metadata, actor_user_id } of acts) {
      const { changeRequestId, proposedBy, decidedBy, approvalBasis } = metadata as Row;
      assert.deepEqual([changeRequestId, proposedBy, decidedBy, approvalBasis, actor_user_id],
        [request.id, admin, manager, "second_user", manager]);
    }
    assert.deepEqual(f.state.notices.map(row => [row.recipient_user_id, row.type]),
      [[admin, "provider_change.applied"], [otherAdmin, "provider_change.applied"]]);
    assert.deepEqual(outcome(await f.confirm(secondManager, created.body.id, created.body.stateHash)), refused(409, "request_not_pending"));
    assert.equal(actions(f).filter(action => action === "provider_change.applied").length, 1);
  });

  test(`F3b o gestor do grupo aplica na criação (${name}), sem stateHash, com trilha e aviso`, async t => {
    const f = await fixture(t);
    assignLive(f);
    const created = await f.create(manager, change);
    assert.equal(created.status, 201, created.raw);
    assert.equal(created.body.status, "applied");
    assertApplied(f, name);
    const [request] = f.state.requests;
    assert.deepEqual([request.status, request.approval_basis, request.decided_by, request.pending_ciphertext],
      ["applied", "group_manager", manager, null]);
    assert.ok(!actions(f).includes("provider_change.requested"));
    assert.deepEqual(f.state.notices.map(row => [row.recipient_user_id, row.type, row.severity, row.metadata]), [admin, otherAdmin].map(id =>
      [id, "provider_change.applied_by_group_manager", "warning",
        { requestId: request.id, operation: change.operation, kind: "payment", environment: "production", approvalBasis: "group_manager" }]));
  });
}

test("F3b quem pede não confirma, e usuário comum não é segunda pessoa independente", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  const before = structuredClone(f.state);
  const confirm = (userId: string, hash = created.body.stateHash) => f.confirm(userId, created.body.id, hash);
  assert.deepEqual(outcome(await confirm(admin)), refused(409, "same_actor"));
  assert.deepEqual(outcome(await confirm(otherAdmin)), refused(403, "confirmer_not_independent"));
  f.users[delegate].organizationScope = true;
  assert.deepEqual(outcome(await confirm(delegate)), refused(403, "confirmer_not_independent"));
  for (const userId of [auditor, operator, mixedRoles]) assert.deepEqual(outcome(await confirm(userId)), refused(403, "permission_required"));
  assert.deepEqual(outcome(await confirm(manager, "0".repeat(64))), refused(409, "hash_mismatch"));
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, undefined)), refused(409, "hash_mismatch"));
  for (const bad of ["curto", "x".repeat(501), "motivo com " + liveKey("Leak")]) {
    assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash, { reason: bad })), refused(422, "invalid_reason"));
  }
  assert.deepEqual(f.state, before);
});

for (const situation of ["sem papel", "com papel só em outra organização"]) {
  test(`G-03: gestor ${situation} recebe 403 nas quatro portas antes de acessar segredos`, async t => {
    const f = await fixture(t);
    const pending = await f.create(admin, changes.rotate);
    assert.equal(pending.status, 201);
    const before = structuredClone(f.state);
    const start = f.statements.length;
    if (situation === "sem papel") {
      f.roleTenants.delete(manager);
      f.users[manager].roles = [];
    } else {
      f.roleTenants.set(manager, otherOrg);
    }
    const responses = [
      await f.create(manager, changes.activate),
      await f.list(manager),
      await f.confirm(manager, pending.body.id, pending.body.stateHash),
      await f.cancel(manager, pending.body.id),
    ];
    assert.deepEqual(responses.map(response => response.status), [403, 403, 403, 403]);
    assert.deepEqual(responses.map(outcome), [refused(403, "forbidden"), refused(403, "forbidden"),
      refused(403, "permission_required"), refused(403, "forbidden")]);
    assert.equal(f.statements.slice(start).some(sql => /provider_change_requests|provider_connection_credentials/.test(sql)), false);
    assert.deepEqual(f.state, before);
  });
}

test("G-03: papel retirado após o pedido impede confirmar mesmo com sessão antiga", async t => {
  const f = await fixture(t);
  const pending = await f.create(admin, changes.rotate);
  assert.equal(pending.status, 201);
  const before = structuredClone(f.state);
  f.roleTenants.delete(manager);
  assert.deepEqual(outcome(await f.confirm(manager, pending.body.id, pending.body.stateHash)), refused(403, "permission_required"));
  assert.deepEqual(f.state, before);
});

test("G-03: papel retirado durante a confirmação é relido na transação", async t => {
  const f = await fixture(t);
  const pending = await f.create(admin, changes.rotate);
  assert.equal(pending.status, 201);
  const before = structuredClone(f.state);
  f.afterAuthorize = () => { f.roleTenants.delete(manager); };
  assert.deepEqual(outcome(await f.confirm(manager, pending.body.id, pending.body.stateHash)), refused(403, "permission_required"));
  assert.deepEqual(f.state, before);
});

test("G-03: gestor com papel local cria, lista, confirma e cancela sem permissão nominal", async t => {
  const f = await fixture(t);
  assert.equal((await f.create(manager, changes.activate)).body.status, "applied");
  const pending = await f.create(admin, changes.rotate);
  assert.equal(pending.status, 201);
  assert.equal((await f.list(manager)).status, 200);
  assert.equal((await f.confirm(manager, pending.body.id, pending.body.stateHash)).status, 200);
  const other = await f.create(admin, changes.setDefault);
  assert.equal(other.status, 201);
  assert.equal((await f.cancel(manager, other.body.id)).status, 200);
  assert.deepEqual(f.state.requests.map(row => row.status), ["applied", "applied", "cancelled"]);
});

test("F3b a marca retirada durante a espera pela trava derruba a confirmação com 403", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  const before = structuredClone(f.state);
  f.afterAuthorize = () => { f.managers.delete(manager); };
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(403, "permission_required"));
  assert.deepEqual(f.state, before);
});

test("F3b pedido vencido: recusa, vira expirado, apaga o segredo e nada muda", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.rotate);
  const before = target(f.state);
  assert.ok(f.state.requests[0].pending_ciphertext);
  f.now = new Date(f.now.getTime() + 86_400_000);
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "request_expired"));
  assert.deepEqual([f.state.requests[0].status, f.state.requests[0].pending_ciphertext], ["expired", null]);
  assert.deepEqual(target(f.state), before);
  assert.deepEqual([actions(f).at(-1), f.state.audits.at(-1)?.actor_user_id], ["provider_change.expired", null]);
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "request_not_pending"));
});

test("F3b prazo real depois da trava do pedido expira antes de aplicar", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  const before = target(f.state);
  f.afterRequestLock = () => { f.now = new Date(created.body.expiresAt); };
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "request_expired"));
  assert.equal(f.state.requests[0].status, "expired");
  assert.deepEqual(target(f.state), before);
  assert.deepEqual(f.state.notices, []);
});

test("F3b prazo real atingido durante aplicação desfaz alvo, trilha e aviso", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  const before = structuredClone(f.state);
  f.beforeAppliedNotice = () => { f.now = new Date(created.body.expiresAt); };
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "request_not_pending"));
  assert.deepEqual(f.state, before);
});

test("F3b toda leitura encerra os vencidos da própria organização, uma vez", async t => {
  const f = await fixture(t);
  await f.create(admin, changes.rotate);
  f.now = new Date(f.now.getTime() + 86_400_001);
  const listed = await f.list(auditor);
  assert.deepEqual(listed.body.map((row: Row) => [row.status, "confirmationAvailability" in row]), [["expired", false]]);
  await f.list(auditor);
  assert.equal(f.state.requests[0].pending_ciphertext, null);
  assert.deepEqual(actions(f), ["provider_change.requested", "provider_change.expired"]);
});

test("F3b dois gestores confirmam ao mesmo tempo: um aplica e o outro recebe request_not_pending", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.setDefault);
  const responses = await Promise.all([manager, secondManager].map(id => f.confirm(id, created.body.id, created.body.stateHash)));
  assert.deepEqual(responses.map(row => row.status).sort(), [200, 409]);
  assert.deepEqual(responses.find(row => row.status === 409)?.body, { error: "request_not_pending" });
  assert.equal(actions(f).filter(action => action === "provider_connection.default_changed").length, 1);
  assert.equal(f.state.notices.length, 2);
});

test("G-01: confirmações de padrões distintos travam a escolha antes de ler o alvo e o padrão", async t => {
  const f = await fixture(t);
  f.state.connections.find(row => row.id === current)!.isDefault = false;
  const requests = [];
  for (const connectionId of [next, current]) {
    const answer = await f.create(admin, { operation: "set_default", connectionId });
    assert.equal(answer.status, 201);
    requests.push(answer.body);
  }

  const results = [];
  for (const [index, request] of requests.entries()) {
    const start = f.statements.length;
    results.push(outcome(await f.confirm(index === 0 ? manager : secondManager, request.id, request.stateHash)));
    const statements = f.statements.slice(start);
    const selection = statements.findIndex(sql => sql.includes("pg_advisory_xact_lock("));
    const connection = statements.findIndex(sql => sql.includes("FROM provider_connections") && sql.includes("FOR UPDATE"));
    const snapshot = statements.findIndex(sql => sql.includes("AND is_default") && sql.includes("FOR UPDATE"));
    assert.ok(selection >= 0 && connection > selection && snapshot > connection,
      "a escolha da organização deve ser travada antes das linhas do retrato");
  }

  assert.deepEqual(results, [
    { status: 200, body: { id: requests[0].id, status: "applied" } }, refused(409, "state_changed"),
  ]);
  assert.deepEqual(f.state.connections.filter(row => row.isDefault).map(row => row.id), [next]);
  assert.deepEqual(f.state.requests.map(row => row.status), ["applied", "stale"]);
  assert.equal(actions(f).filter(action => action === "provider_connection.default_changed").length, 1);
});

test("F3b alvo alterado depois do pedido: state_changed, pedido velho e nada aplicado", async t => {
  const alterations: [string, Row, (f: Fixture) => void][] = [
    ["conexão", changes.activate, f => { f.state.connections.find(row => row.id === draft)!.version += 1; }],
    ["credencial", changes.rotate, f => { f.state.credentials.find(row => row.connectionId === current)!.id = uuid(81); }],
    ["padrão", changes.setDefault, f => { f.state.connections.find(row => row.id === current)!.isDefault = false; }],
    ["atribuição", changes.end, f => { f.state.assignments[0].connection_id = next; }],
    ["padrão do lote", changes.assign, f => { f.state.connections.find(row => row.id === current)!.isDefault = false; }],
  ];
  for (const [label, change, alter] of alterations) {
    await t.test(label, async inner => {
      const f = await fixture(inner);
      assignLive(f);
      const created = await f.create(admin, change);
      alter(f);
      const before = target(f.state);
      assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "state_changed"));
      assert.deepEqual(target(f.state), before);
      assert.deepEqual([f.state.requests[0].status, f.state.requests[0].pending_ciphertext], ["stale", null]);
      assert.equal(actions(f).at(-1), "provider_change.stale");
      assert.deepEqual(f.state.notices, []);
    });
  }
});

test("F3b falha no meio da aplicação, ou depois do aviso, desfaz tudo e o pedido segue pendente", async t => {
  for (const failure of [/UPDATE provider_connections SET status = 'active'/, /provider_change\.applied/, /UPDATE provider_change_requests SET status = \?/]) {
    const f = await fixture(t);
    const created = await f.create(admin, changes.activate);
    const before = structuredClone(f.state);
    f.failOn = failure;
    assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(500, "provider_storage_error"));
    assert.deepEqual(f.state, before);
    f.failOn = null;
    assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  }
});

test("F3b mesma ação: mesmo corpo devolve o mesmo pedido; outro corpo é conflito; sem a ação responde 422", async t => {
  const f = await fixture(t);
  const clientActionId = randomUUID();
  const first = await f.create(admin, { ...changes.assign, clientActionId });
  const again = await f.create(admin, { ...changes.assign, yardIds: [yardA, yardB, yardA], clientActionId });
  assert.deepEqual(outcome(again), { status: 200, body: first.body });
  assert.deepEqual(outcome(await f.create(admin, { ...changes.assign, yardIds: [yardA], clientActionId })), refused(409, "idempotency_conflict"));
  assert.deepEqual(outcome(await f.create(admin, { ...changes.assign, clientActionId, reason: "Outro motivo qualquer" })), refused(409, "idempotency_conflict"));
  for (const missing of [undefined, "", "sem-formato"]) {
    assert.deepEqual(outcome(await f.create(admin, { ...changes.assign, clientActionId: missing })), refused(422, "client_action_id_required"));
  }
  assert.equal(f.state.requests.length, 1);
  assert.equal(f.state.audits.length, 1);
});

test("F3b mesma ação com outro segredo é conflito, com o pedido pendente e com o pedido aplicado", async t => {
  const f = await fixture(t);
  for (const userId of [admin, manager]) {
    const rotate = { ...changes.rotate, connectionId: userId === admin ? next : current, clientActionId: randomUUID() };
    const first = await f.create(userId, rotate);
    assert.equal(first.status, 201, first.raw);
    const before = structuredClone(f.state);
    assert.deepEqual(outcome(await f.create(userId, rotate)), { status: 200, body: first.body });
    for (const value of [liveKey("New2"), undefined, 7]) {
      assert.deepEqual(outcome(await f.create(userId, { ...rotate, value })), refused(409, "idempotency_conflict"));
    }
    assert.deepEqual(f.state, before);
  }
});

test("F3b a marca do valor usa chave do servidor e é ligada à ação; sem a chave da versão a repetição responde 503", async t => {
  const f = await fixture(t);
  const rotate = { ...changes.rotate, clientActionId: randomUUID() };
  await f.create(admin, rotate);
  await f.create(admin, { ...changes.rotate, connectionId: next });
  const macs = f.state.requests.map(row => Buffer.from(row.value_mac as Uint8Array).toString("hex"));
  assert.notEqual(macs[0], macs[1]);
  const binding = { tenantId: org, proposedBy: admin, clientActionId: rotate.clientActionId, connectionId: current, credentialKind: "api_token" as const };
  assert.equal(macs[0], pendingValueMac(key1, binding, rotate.value).toString("hex"));
  const frame = JSON.stringify([...Object.values(binding), rotate.value]);
  assert.notEqual(macs[0], createHash("sha256").update(frame).digest("hex"));
  assert.notEqual(macs[0], pendingValueMac(key1, { ...binding, clientActionId: randomUUID() }, rotate.value).toString("hex"));
  f.vault.current = key3;
  f.vault.previous = key2;
  assert.deepEqual(outcome(await f.create(admin, rotate)), refused(503, "vault_unavailable"));
});

test("F3b com a versão da chave fora do cofre, confirmar e repetir respondem 503 e o pedido segue pendente", async t => {
  const f = await fixture(t);
  const rotate = { ...changes.rotate, clientActionId: randomUUID() };
  const created = await f.create(admin, rotate);
  const before = structuredClone(f.state);
  for (const [currentKey, previous] of [[key3, key2], [null, null]] as const) {
    Object.assign(f.vault, { current: currentKey, previous });
    assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(503, "vault_unavailable"));
    assert.deepEqual(outcome(await f.create(admin, rotate)), refused(503, "vault_unavailable"));
  }
  assert.deepEqual(outcome(await f.create(admin, { ...changes.rotate, connectionId: next })), refused(503, "vault_unavailable"));
  assert.deepEqual(f.state, before);
  // Uma rotação só: a chave anterior ainda abre o pedido e a credencial nova sai com a chave atual.
  Object.assign(f.vault, { current: key2, previous: key1 });
  assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  assert.deepEqual(f.state.credentials.filter(row => row.connectionId === current && !row.revoked).map(row => row.keyVersion), [2]);
});

test("F3b texto cifrado de um pedido recolado em outro pedido não abre", async t => {
  const f = await fixture(t);
  await f.create(admin, changes.rotate);
  const created = await f.create(admin, { ...changes.rotate, connectionId: next });
  const [first, second] = f.state.requests;
  const stolen = { pending_ciphertext: first.pending_ciphertext, pending_iv: first.pending_iv, pending_auth_tag: first.pending_auth_tag };
  const sealed = { ciphertext: Buffer.from(first.pending_ciphertext as Uint8Array), iv: Buffer.from(first.pending_iv as Uint8Array),
    authTag: Buffer.from(first.pending_auth_tag as Uint8Array), keyVersion: 1 };
  const scope = { tenantId: org, requestId: first.id, connectionId: current, credentialKind: "api_token" as const };
  assert.equal(openPendingProviderValue(sealed, key1, scope).reveal(), changes.rotate.value);
  assert.throws(() => openPendingProviderValue(sealed, key1, { ...scope, requestId: second.id }));
  Object.assign(second, stolen);
  const before = structuredClone(f.state);
  assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(503, "vault_unavailable"));
  assert.deepEqual(f.state, before);
});

test("F3b segredo, marca e resumo ficam fora de resposta, trilha, aviso, log e estado esperado", async t => {
  const f = await fixture(t);
  const logged: unknown[] = [];
  const spies = (["log", "warn", "error", "info"] as const).map(method => mock.method(console, method, (...args: unknown[]) => { logged.push(args); }));
  t.after(() => { for (const spy of spies) spy.mock.restore(); });
  const created = await f.create(admin, changes.rotate);
  const [request] = f.state.requests;
  const mac = Buffer.from(request.value_mac as Uint8Array);
  const responses = [created.raw, (await f.list(admin)).raw,
    (await f.create(admin, { ...changes.rotate, clientActionId: request.client_action_id, value: liveKey("New2") })).raw,
    (await f.confirm(manager, created.body.id, created.body.stateHash)).raw, (await f.list(auditor)).raw].join("\n");
  const everything = [responses, request.expected_state, request.request_digest,
    ...[f.state.audits, f.state.notices, logged].map(value => JSON.stringify(value))].join("\n");
  for (const secret of [changes.rotate.value, changes.rotate.value.slice(-4), mac.toString("hex"), mac.toString("base64")]) {
    assert.ok(!everything.includes(secret), "vazou " + secret.length + " caracteres");
  }
  for (const hidden of ["valueMac", "requestDigest", "expectedState", "clientActionId", "tenant", "pending_"]) {
    assert.ok(!responses.includes(hidden), hidden);
  }
});

test("F3b lista: campos fechados, disponibilidade só no pendente, filtro e recorte do delegado", async t => {
  const f = await fixture(t);
  assignLive(f);
  const lot = await f.create(admin, changes.assign);
  await f.create(admin, changes.activate);
  const own = await f.create(delegate, changes.end);
  const all = await f.list(auditor);
  assert.equal(all.cache, "no-store");
  assert.equal(all.body.length, 3);
  assert.deepEqual(Object.keys(all.body[0]).sort(), ["approvalBasis", "canConfirm", "confirmationAvailability", "confirmedVia", "connectionId", "credentialKind",
    "decidedAt", "decidedBy", "decisionReason", "environment", "expiresAt", "id", "kind", "operation", "proposedAt", "proposedBy",
    "reason", "stateHash", "status", "yardIds"]);
  assert.ok(all.body.every((row: Row) => row.confirmationAvailability === "no_confirmer"));
  assert.deepEqual((await f.list(delegate)).body.map((row: Row) => row.id), [own.body.id]);
  assert.deepEqual((await f.list(admin, "?status=applied")).body, []);
  assert.deepEqual(outcome(await f.list(admin, "?status=outro")), refused(422, "invalid_status"));
  for (const userId of [operator, mixedRoles]) assert.deepEqual(outcome(await f.list(userId)), refused(403, "forbidden"));
  // Delegado com recorte de pátio: só propõe e cancela o que cabe no recorte.
  assert.deepEqual(outcome(await f.create(delegate, changes.assign)), refused(404, "yard_not_found"));
  assert.deepEqual(outcome(await f.create(delegate, changes.setDefault)), refused(403, "forbidden"));
  assert.deepEqual(outcome(await f.cancel(delegate, lot.body.id)), refused(404, "change_request_not_found"));
  assert.deepEqual(outcome(await f.confirm(delegate, lot.body.id, lot.body.stateHash)), refused(404, "change_request_not_found"));
  assert.deepEqual(outcome(await f.cancel(delegate, own.body.id)), { status: 200, body: { id: own.body.id, status: "cancelled" } });
});

test("F5 capacidade da lista acompanha a autoridade viva de quem lê", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  assert.equal(created.status, 201);
  const capability = async (userId: string) => {
    const result = await f.list(userId);
    assert.equal(result.status, 200);
    return result.body.find((row: Row) => row.id === created.body.id)?.canConfirm;
  };
  assert.deepEqual(await Promise.all([admin, otherAdmin, auditor, manager].map(capability)), [false, false, false, true]);
  f.managers.add(admin);
  assert.equal(await capability(admin), false);
  f.managers.delete(admin);
  const roles = f.users[manager].roles;
  f.users[manager].roles = ["tenant_admin"];
  f.managers.delete(manager);
  assert.equal(await capability(manager), false);
  f.managers.add(manager);
  f.users[manager].roles = roles;
  assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  assert.equal(await capability(manager), false);
});

test("F3b auditor só lê; sem poder, papel de plataforma somado e cabeçalho legado recebem 403", async t => {
  const f = await fixture(t);
  const created = await f.create(admin, changes.activate);
  const before = structuredClone(f.state);
  for (const userId of [auditor, operator, mixedRoles]) {
    assert.deepEqual(outcome(await f.create(userId, changes.setDefault)), refused(403, "forbidden"));
    assert.deepEqual(outcome(await f.cancel(userId, created.body.id)), refused(403, "forbidden"));
  }
  assert.deepEqual(outcome(await f.create(manager, changes.setDefault, { "x-legacy": "1" })), refused(403, "forbidden"));
  assert.deepEqual(f.state, before);
});

test("F3b dizer que é gestor do grupo no corpo não aplica: o pedido nasce pendente", async t => {
  const f = await fixture(t);
  f.managers.clear();
  const claims = { groupManager: true, approvalBasis: "group_manager", status: "applied", role: "group_manager", proposedBy: manager };
  const created = await f.create(admin, { ...changes.activate, ...claims }, { "x-group-manager": "true" });
  assert.deepEqual([created.status, created.body.status], [201, "pending"]);
  assert.deepEqual([f.state.requests[0].proposed_by, f.state.requests[0].approval_basis], [admin, null]);
  assert.equal(f.state.connections.find(row => row.id === draft)!.status, "draft");
});

test("F3b repetição de proposta respeita o recorte vigente", async t => {
  const f = await fixture(t);
  const proposal = { ...changes.assign, yardIds: [yardA], clientActionId: randomUUID() };
  const created = await f.create(delegate, proposal);
  assert.equal(created.status, 201);
  assert.deepEqual(outcome(await f.create(delegate, proposal)), { status: 200, body: created.body });

  f.users[delegate].yards = [yardB];
  const before = structuredClone(f.state);
  assert.deepEqual(outcome(await f.create(delegate, proposal)), refused(404, "change_request_not_found"));
  assert.deepEqual(f.state, before);
});

test("G-02: confirmação e cancelamento fora do recorte equivalem a pedido inexistente, sem escrita", async t => {
  const f = await fixture(t);
  const create = async () => {
    const answer = await f.create(admin, { operation: "assign_yards", connectionId: next, yardIds: [yardB] });
    assert.equal(answer.status, 201);
    return answer.body;
  };
  const pending = await create();
  const closed = await create();
  assert.equal((await f.cancel(admin, closed.id)).status, 200);
  const overdue = await create();
  const overdueRow = f.state.requests.find(row => row.id === overdue.id)!;
  overdueRow.proposed_at = new Date(overdueRow.proposed_at.getTime() - 25 * 60 * 60 * 1000);
  overdueRow.expires_at = new Date(overdueRow.expires_at.getTime() - 25 * 60 * 60 * 1000);
  const before = structuredClone(f.state);

  const decisions = {
    confirmar: (request: { id: string; stateHash: string }) => f.confirm(delegate, request.id, request.stateHash),
    cancelar: (request: { id: string }) => f.cancel(delegate, request.id),
  };
  for (const [name, decide] of Object.entries(decisions)) {
    await t.test(name, async () => {
      const start = f.statements.length;
      const missing = await decide({ id: randomUUID(), stateHash: pending.stateHash });
      assert.deepEqual(outcome(missing), refused(404, "change_request_not_found"));
      for (const [status, request] of [["pendente", pending], ["encerrado", closed], ["vencido", overdue]] as const) {
        assert.deepEqual(await decide(request), missing, status);
      }
      assert.deepEqual(f.state, before);
      assert.ok(!f.statements.slice(start).some(sql => sql.includes("UPDATE provider_change_requests")),
        "uma decisão recusada por alcance não executa a varredura nem fecha o pedido");
    });
  }
});

test("F3b cancelar: quem gere cancela o pendente, e o cancelado recusa a confirmação e o novo cancelamento", async t => {
  const f = await fixture(t);
  for (const userId of [admin, otherAdmin, manager]) {
    const created = await f.create(admin, changes.rotate);
    assert.equal(created.status, 201, created.raw);
    assert.deepEqual(outcome(await f.cancel(userId, created.body.id)), { status: 200, body: { id: created.body.id, status: "cancelled" } });
    const row = f.state.requests.at(-1)!;
    assert.deepEqual([row.status, row.decided_by, row.pending_ciphertext, row.approval_basis], ["cancelled", userId, null, null]);
    assert.equal(actions(f).at(-1), "provider_change.cancelled");
    assert.deepEqual(outcome(await f.confirm(manager, created.body.id, created.body.stateHash)), refused(409, "request_not_pending"));
    assert.deepEqual(outcome(await f.cancel(admin, created.body.id)), refused(409, "request_not_pending"));
  }
  assert.ok(f.state.credentials.every(row => !row.revoked));
});

test("F3b pedido, conexão e pátio de outra organização respondem o mesmo 404 de desconhecido", async t => {
  const f = await fixture(t);
  const created = await f.create(foreignAdmin, { operation: "activate_connection", connectionId: foreign });
  assert.equal(created.status, 201, created.raw);
  const before = structuredClone(f.state);
  for (const id of [created.body.id, randomUUID(), "sem-formato"]) {
    assert.deepEqual(outcome(await f.confirm(manager, id, created.body.stateHash)), refused(404, "change_request_not_found"));
    assert.deepEqual(outcome(await f.cancel(admin, id)), refused(404, "change_request_not_found"));
  }
  assert.deepEqual((await f.list(admin)).body, []);
  for (const connectionId of [foreign, randomUUID(), "x"]) {
    assert.deepEqual(outcome(await f.create(admin, { ...changes.activate, connectionId })), refused(404, "connection_not_found"));
  }
  for (const yard of [foreignYard, randomUUID()]) {
    assert.deepEqual(outcome(await f.create(admin, { ...changes.assign, yardIds: [yardA, yard] })), refused(404, "yard_not_found"));
  }
  assert.deepEqual(f.state, before);
});

test("F3b validações do pedido: o que não precisa de confirmação, estado, chave e lote", async t => {
  const f = await fixture(t);
  assignLive(f);
  const before = structuredClone(f.state);
  const rotate = (extra: Row) => ({ ...changes.rotate, ...extra });
  const cases: [string, Row, string][] = [
    ["nota fiscal", { operation: "set_default", connectionId: invoice }, "confirmation_not_required"],
    ["ambiente de teste", { operation: "set_default", connectionId: sandbox }, "confirmation_not_required"],
    ["chave em rascunho", rotate({ connectionId: draft }), "confirmation_not_required"],
    ["lote que nada muda", { ...changes.assign, connectionId: current, yardIds: [yardA] }, "confirmation_not_required"],
    ["encerrar sem atribuição viva", { ...changes.end, yardIds: [yardB] }, "confirmation_not_required"],
    ["já ativa", { ...changes.activate, connectionId: next }, "invalid_transition"],
    ["aposentada", { ...changes.activate, connectionId: retired }, "invalid_transition"],
    ["já é a padrão", { ...changes.setDefault, connectionId: current }, "invalid_transition"],
    ["padrão em rascunho", { ...changes.setDefault, connectionId: draft }, "connection_not_active"],
    ["lote para rascunho", { ...changes.assign, connectionId: draft }, "connection_not_active"],
    ["chave de aposentada", rotate({ connectionId: retired }), "connection_not_active"],
    ["sem credencial", { ...changes.activate, connectionId: emptyDraft }, "credential_missing"],
    ["provedor sem padrão de chave", { ...changes.activate, connectionId: unverifiable }, "environment_unverifiable"],
    ["chave de teste em produção", rotate({ value: ["sk", "test", chars].join("_") }), "credential_environment_mismatch"],
    ["chave curta", rotate({ value: "curta" }), "invalid_credential"],
    ["sem valor", rotate({ value: undefined }), "invalid_credential"],
    ["tipo de chave", rotate({ credentialKind: "senha" }), "invalid_credential"],
    ["pátio inativo", { ...changes.assign, yardIds: [inactiveYard] }, "yard_inactive"],
    ["lote vazio", { ...changes.assign, yardIds: [] }, "empty_yards"],
    ["lote grande", { ...changes.assign, yardIds: Array.from({ length: 201 }, (_, n) => uuid(500 + n)) }, "too_many_yards"],
    ["operação", { ...changes.activate, operation: "retire_connection" }, "invalid_operation"],
    ["motivo curto", { ...changes.activate, reason: "  curto  " }, "invalid_reason"],
    ["motivo curto em símbolos", { ...changes.activate, reason: "🚚🚚🚚🚚🚚" }, "invalid_reason"],
    ["motivo com chave", { ...changes.activate, reason: "nova chave " + liveKey("Leak") }, "invalid_reason"],
  ];
  for (const [label, change, code] of cases) {
    const result = await f.create(admin, change);
    assert.deepEqual([label, result.status, result.body], [label, 422, { error: code }]);
  }
  assert.deepEqual(f.state, before);
});

test("F3b um pendente por alvo; a rota direta segue recusando a mudança protegida, também para o gestor do grupo", async t => {
  const f = await fixture(t);
  assert.equal((await f.create(admin, changes.rotate)).status, 201);
  assert.deepEqual(outcome(await f.create(otherAdmin, { ...changes.rotate, value: liveKey("New2") })), refused(409, "request_already_pending"));
  assert.equal((await f.create(admin, { ...changes.rotate, credentialKind: "webhook_secret", value: "segredo-do-aviso-01" })).status, 201);
  assert.equal(f.state.requests.length, 2);
  const before = target(f.state);
  for (const userId of [admin, manager]) {
    for (const [route, body, method] of [
      [`provider-connections/${draft}/activate`, {}, "POST"], [`provider-connections/${next}/default`, {}, "POST"],
      [`provider-connections/${current}/credentials`, { kind: "api_token", value: liveKey("New3") }, "PUT"],
      ["provider-assignments", { kind: "payment", connectionId: next, yardIds: [yardA], reason }, "POST"],
    ] as const) {
      assert.deepEqual(outcome(await f.call(userId, route, body, {}, method)), refused(422, "second_confirmation_required"), route);
    }
  }
  assert.deepEqual(target(f.state), before);
});


const confirmerRefusal = (status: 403 | 409, reason: string) => ({
  status,
  body: { error: { code: status === 403 ? "FORBIDDEN" : "CONFLICT", reason, message: status === 403 ? "Forbidden." : "Conflict." } },
});

test("T-CDA-02/07: a rota permite designar e revogar ao gestor reconhecido, com trilha restrita", async t => {
  const f = await fixture(t);
  const path = "provider-change-confirmers";
  const payload = { userId: operator, reason };
  assert.deepEqual(outcome(await f.call(operator, path)), confirmerRefusal(403, "permission_required"));
  for (const userId of [admin, auditor, delegate, mixedRoles]) {
    assert.deepEqual(outcome(await f.call(userId, path, payload)), confirmerRefusal(403, "group_manager_required"));
  }
  assert.deepEqual(outcome(await f.call(manager, path, payload, { "x-legacy": "1" })), confirmerRefusal(403, "group_manager_required"));
  assert.deepEqual(f.state.audits, []);
  assert.deepEqual(outcome(await f.call(manager, path, { ...payload, userId: manager })), confirmerRefusal(409, "self_designation"));
  assert.deepEqual(outcome(await f.call(manager, path, { ...payload, userId: foreignAdmin })), refused(404, "user_not_found"));

  const created = await f.call(manager, path, payload);
  assert.equal(created.status, 201);
  assert.equal(created.body.designatedBy, manager);
  assert.equal(created.body.designatedBasis, "group_manager");
  assert.equal(created.body.userId, operator);
  assert.equal(created.body.revokedAt, null);
  assert.equal(created.cache, "no-store");
  assert.ok(!("designatedGroupId" in created.body));
  assert.deepEqual(outcome(await f.call(manager, path, payload)), confirmerRefusal(409, "already_designated"));
  assert.deepEqual((await f.call(auditor, path)).body, [created.body]);

  const revoke = path + "/" + created.body.id + "/revoke";
  assert.deepEqual(outcome(await f.call(admin, revoke, { reason: decision })), confirmerRefusal(403, "group_manager_required"));
  const revoked = await f.call(manager, revoke, { reason: decision });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.revokedBy, manager);
  assert.deepEqual(outcome(await f.call(manager, revoke, { reason: decision })), confirmerRefusal(409, "confirmer_not_live"));
  assert.deepEqual((await f.call(auditor, path + "?status=revoked")).body, [revoked.body]);
  assert.deepEqual(f.state.audits.map(audit => audit.metadata), [
    { confirmerId: created.body.id, confirmerUserId: operator, designatedBasis: "group_manager" },
    { confirmerId: created.body.id, confirmerUserId: operator, revokedBasis: "group_manager" },
  ]);

  const renewed = await f.call(manager, path, payload);
  assert.equal(renewed.status, 201);
  assert.notEqual(renewed.body.id, created.body.id);
  f.users[operator].grant = true;
  f.users[operator].organizationScope = true;
  const pending = await f.create(admin, { operation: "set_default", connectionId: next });
  assert.equal(pending.status, 201);
  const beforeConfirmation = structuredClone(f.state);
  assert.deepEqual(outcome(await f.confirm(operator, pending.body.id, pending.body.stateHash)),
    refused(403, "confirmer_not_independent"));
  assert.deepEqual(f.state, beforeConfirmation);
  assert.equal(f.state.requests[0].confirmer_designation_id, null);
});


test("T-CDA-02/T-CDB-01: a plataforma designa com autoridade da plataforma e o gestor local pode revogar", async t => {
  const f = await fixture(t);
  const collection = "platform/tenants/" + org + "/provider-change-confirmers";
  const payload = { userId: operator, reason };
  const refusedWrite = await f.call(admin, collection, payload);
  assert.equal(refusedWrite.status, 403);
  assert.equal(refusedWrite.body.error.reason, "platform_permission_required");
  assert.equal(f.state.confirmers.length, 0);

  const created = await f.call(platformActor, collection, payload);
  assert.equal(created.status, 201);
  assert.equal(created.body.designatedBasis, "platform");
  assert.equal(created.body.designatedBy, null);
  assert.equal(f.state.confirmers[0].designated_group_id, null);
  assert.deepEqual(f.state.platformAudits, [{
    tenant_id: org, actor_user_id: platformActor, action: "provider_change_confirmer.designated",
    entity: "provider_change_confirmer", entity_id: created.body.id, metadata: {},
  }]);
  assert.deepEqual(outcome(await f.call(platformActor, collection, payload)), confirmerRefusal(409, "already_designated"));
  assert.deepEqual((await f.call(platformActor, collection)).body, [created.body]);
  const unknown = "platform/tenants/" + uuid(404) + "/provider-change-confirmers";
  assert.deepEqual(outcome(await f.call(platformActor, unknown, payload)), refused(404, "organization_not_found"));

  f.users[platformActor].permissions = ["platform:tenants:read"];
  assert.equal((await f.call(platformActor, collection)).status, 200);
  const readOnlyWrite = await f.call(platformActor, collection, { userId: otherAdmin, reason });
  assert.equal(readOnlyWrite.status, 403);
  assert.equal(readOnlyWrite.body.error.reason, "platform_permission_required");

  const revoked = await f.call(manager, "provider-change-confirmers/" + created.body.id + "/revoke", { reason: decision });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.revokedBasis, "group_manager");
  assert.equal(f.state.platformAudits.length, 1);
});

test("T-CDB-02: a trilha organizacional da plataforma identifica o ator como sistema", async t => {
  const f = await fixture(t);
  const collection = "platform/tenants/" + org + "/provider-change-confirmers";
  const created = await f.call(platformActor, collection, { userId: operator, reason });
  assert.equal(created.status, 201);
  const revoke = collection + "/" + created.body.id + "/revoke";
  assert.equal((await f.call(platformActor, revoke, { reason: decision })).status, 200);
  assert.deepEqual(f.state.audits.map(audit => [audit.actor_user_id, audit.metadata]), [
    [null, { confirmerId: created.body.id, confirmerUserId: operator, designatedBasis: "platform", origin: "platform", actorType: "system" }],
    [null, { confirmerId: created.body.id, confirmerUserId: operator, revokedBasis: "platform", origin: "platform", actorType: "system" }],
  ]);
});

test("T-CDA-10: só o repositório de confirmadores grava no modelo em src", () => {
  const prismaWrite = /\bproviderChangeConfirmer\s*\.\s*(?:create(?:Many(?:AndReturn)?)?|update(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?)\s*\(/;
  const sqlWrite = /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:(?:"?\w+"?)\s*\.\s*)?"?provider_change_confirmers"?(?![\w])/i;
  const writers = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter(file => /\.[cm]?[jt]s$/.test(file))
    .map(file => file.replaceAll("\\", "/"))
    .filter(file => {
      const source = readFileSync("src/" + file, "utf8");
      return prismaWrite.test(source) || sqlWrite.test(source);
    });
  assert.deepEqual(writers, ["modules/provider-connections/provider-change-confirmers-prisma.repository.ts"]);
});

test("T-F1 catálogo mascarado é legível pelo delegado e informa apenas o alcance das ações", async t => {
  const f = await fixture(t);
  const catalog = await f.call(delegate, "provider-connections?includeAuthority=1");
  assert.equal(catalog.status, 200, catalog.raw);
  assert.deepEqual(catalog.body.manageYardIds, [yardA]);
  assert.ok(catalog.body.items.some((row: Row) => row.id === current));
  assert.equal(catalog.body.items.find((row: Row) => row.id === current).apiToken.configured, true);
  assert.equal(catalog.raw.includes(liveKey("Old1")), false);

  const legacy = await f.call(delegate, "provider-connections");
  assert.equal(legacy.status, 200);
  assert.deepEqual(legacy.body, catalog.body.items);
  assert.deepEqual(outcome(await f.call(delegate, "provider-connections", { kind: "payment", environment: "sandbox", provider: "stripe", label: "Conta teste" })), refused(403, "forbidden"));
  assert.deepEqual((await f.call(auditor, "provider-connections?includeAuthority=1")).body.manageYardIds, []);
  assert.equal((await f.call(manager, "provider-connections?includeAuthority=1")).body.manageYardIds, null);
});

function designateForCdc(f: Fixture, userId = delegate, extra: Row = {}) {
  const row: Row = { id: randomUUID(), tenant_id: org, user_id: userId, designated_basis: "platform",
    designated_group_id: null, revoked_at: null, ...extra };
  f.state.confirmers.push(row);
  return row;
}

for (const [name, change] of Object.entries(changes)) {
  test(`T-D01-01 somente gestor confirma ${name}, mesmo com designação e permissão`, async t => {
    const f = await fixture(t);
    f.users[delegate].organizationScope = true;
    designateForCdc(f);
    if (name === "end") assignLive(f);
    const created = await f.create(admin, change);
    assert.equal(created.status, 201);
    const before = structuredClone(f.state);
    assert.deepEqual(outcome(await f.confirm(delegate, created.body.id, created.body.stateHash)),
      refused(403, "confirmer_not_independent"));
    assert.deepEqual(f.state, before, "A recusa preserva pedido, alvo, auditoria e avisos");
    const listed = await f.list(delegate);
    assert.equal(listed.status, 200);
    assert.equal(listed.body[0].canConfirm, false);
  });
}

test("T-D01-02 designação não entrega pedido a quem não pode confirmar", async t => {
  const f = await fixture(t);
  f.users[delegate].organizationScope = true;
  designateForCdc(f);
  const created = await f.create(admin, changes.setDefault);
  assert.equal(created.status, 201);
  assert.deepEqual(f.state.notices, []);
  assert.deepEqual((f.state.audits[0].metadata as Row).confirmationRecipientUserIds, []);
  const listed = await f.list(admin);
  assert.equal(listed.body[0].confirmationAvailability, "no_confirmer");
  assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  assertApplied(f, "setDefault");
});

test("T-D01-03 serviço recusa designado mesmo com contexto de gestão anterior", async t => {
  const f = await fixture(t);
  f.users[delegate].organizationScope = true;
  designateForCdc(f);
  const created = await f.create(admin, changes.setDefault);
  assert.equal(created.status, 201);
  const before = structuredClone(f.state);
  const store = new ProviderStore((globalThis as unknown as { prisma: PrismaClient }).prisma, {
    tenantId: org, userId: delegate, roles: ["operator"], permissions: ["provider_connections:manage"],
  });
  await assert.rejects(() => store.withChangeRequests(service => service.confirm(created.body.id, {
    reason: decision, stateHash: created.body.stateHash,
  })), { status: 403, message: "confirmer_not_independent" });
  assert.deepEqual(f.state, before);
});

test("T-CDC-02/19 atualizado em 18/12: designação não confirma nem gera trilha de aplicação", async t => {
  const f = await fixture(t);
  f.users[delegate].organizationScope = true;
  designateForCdc(f);
  const created = await f.create(admin, changes.setDefault);
  assert.equal(created.status, 201);
  assert.deepEqual(f.state.notices, []);
  const listed = await f.call(delegate, "provider-change-requests?status=pending");
  assert.equal(listed.body[0].canConfirm, false);
  const before = structuredClone(f.state);
  assert.deepEqual(outcome(await f.confirm(delegate, created.body.id, created.body.stateHash)), refused(403, "confirmer_not_independent"));
  assert.deepEqual(f.state, before);
  assert.equal(f.state.requests[0].confirmer_designation_id, null);
  assert.deepEqual(actions(f), ["provider_change.requested"]);
  assert.ok(!JSON.stringify(f.state.audits).includes(liveKey("Old1")));
});

for (const situation of ["revogada", "usuário inativo", "grupo encerrado", "sem gerir", "permissão retirada", "outro pátio", "sem designação", "outra organização", "de outro usuário", "designação só no corpo", "próprio pedido"] as const) {
  test(`T-CDC rota recusa ${situation}, preserva pedido e oculta botão`, async t => {
    const f = await fixture(t);
    f.users[delegate].organizationScope = true;
    const designation = designateForCdc(f);
    if (situation === "de outro usuário" || situation === "designação só no corpo") designation.user_id = operator;
    if (situation === "grupo encerrado") Object.assign(designation, { designated_basis: "group_manager", designated_group_id: uuid(90) });
    const proposer = situation === "próprio pedido" ? delegate : admin;
    const change = situation === "outro pátio" ? changes.assign : changes.setDefault;
    const created = await f.create(proposer, change);
    assert.equal(created.status, 201);
    if (situation === "revogada") designation.revoked_at = new Date();
    // A transação da criação clonou as linhas: muda a linha persistida, como a rota de revogar.
    if (situation === "revogada") f.state.confirmers[0].revoked_at = new Date();
    if (situation === "usuário inativo") f.users[delegate].status = "inactive";
    if (situation === "grupo encerrado") f.groupCurrent = false;
    if (situation === "sem gerir" || situation === "permissão retirada") f.users[delegate].grant = false;
    if (situation === "outro pátio") f.users[delegate].organizationScope = false;
    if (situation === "sem designação") f.state.confirmers.length = 0;
    if (situation === "outra organização") f.state.confirmers[0].tenant_id = otherOrg;
    const before = structuredClone(f.state);
    const expected = situation === "próprio pedido" ? refused(409, "same_actor")
      : situation === "outro pátio" ? refused(404, "change_request_not_found")
      : ["sem gerir", "permissão retirada", "usuário inativo"].includes(situation) ? refused(403, "permission_required")
      : refused(403, "confirmer_not_independent");
    const extra = situation === "designação só no corpo" ? { confirmerDesignationId: designation.id, confirmedVia: "designated" } : {};
    assert.deepEqual(outcome(await f.confirm(delegate, created.body.id, created.body.stateHash, extra)), expected);
    assert.deepEqual(f.state, before);
    const listed = await f.call(delegate, "provider-change-requests?status=pending");
    if (listed.status === 200) assert.ok(listed.body.every((item: Row) => item.canConfirm === false));
  });
}

test("T-CDC-12/16/20: aviso exige designação, gerir e todos os pátios, e exclui o proponente", async t => {
  const f = await fixture(t);
  designateForCdc(f);
  designateForCdc(f, operator);
  designateForCdc(f, admin);
  const created = await f.create(admin, changes.assign);
  assert.equal(created.status, 201);
  assert.deepEqual(f.state.notices, []);
  assert.equal((await f.list(admin)).body[0].confirmationAvailability, "no_confirmer");
  assert.equal(f.state.requests[0].status, "pending");
});

test("T-CDC-09 atualizado em 18/12: recorte e designação não substituem o gestor", async t => {
  const f = await fixture(t);
  assignLive(f);
  designateForCdc(f);
  const created = await f.create(admin, changes.end);
  assert.equal(created.status, 201);
  assert.deepEqual(f.state.notices, []);
  assert.deepEqual((f.state.audits[0].metadata as Row).confirmationRecipientUserIds, []);
  const list = await f.list(delegate);
  assert.equal(list.body[0].canConfirm, false);
  assert.equal(list.body[0].confirmationAvailability, "no_confirmer");
  const before = structuredClone(f.state);
  assert.deepEqual(outcome(await f.confirm(delegate, created.body.id, created.body.stateHash)), {
    status: 403, body: { error: "confirmer_not_independent" },
  });
  assert.deepEqual(f.state, before);
  assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  assertApplied(f, "end");
  assert.equal(f.state.requests[0].confirmer_designation_id, null);
});

test("T-CDC-08/18: revogar preserva pendentes, gestor confirma e o prazo continua em 24 horas", async t => {
  const f = await fixture(t);
  f.users[delegate].organizationScope = true;
  designateForCdc(f);
  const created = await f.create(admin, changes.setDefault);
  f.state.confirmers[0].revoked_at = new Date();
  assert.equal(f.state.requests[0].status, "pending");
  const pending = await f.list(admin);
  assert.equal(pending.body[0].confirmationAvailability, "no_confirmer");
  assert.equal((await f.confirm(manager, created.body.id, created.body.stateHash)).status, 200);
  const expires = await f.create(admin, changes.rotate);
  assert.equal(expires.status, 201);
  f.now = new Date(f.now.getTime() + 86400001);
  assert.equal((await f.list(admin)).status, 200);
  assert.deepEqual(f.state.requests.map(row => [row.id, row.status]), [[created.body.id, "applied"], [expires.body.id, "expired"]]);
  assert.equal(f.state.requests[1].pending_ciphertext, null);
});

test("T-CDC-12/13/16/19 atualizado em 18/12: sem envio ao designado, replay conserva destinatários vazios", async t => {
  const f = await fixture(t);
  f.users[delegate].organizationScope = true;
  designateForCdc(f);
  designateForCdc(f, operator);
  designateForCdc(f, admin);
  const body = { clientActionId: randomUUID(), reason, ...changes.setDefault };
  const created = await f.call(admin, "provider-change-requests", body);
  assert.equal(created.status, 201);
  assert.equal((await f.call(admin, "provider-change-requests", body)).status, 200);
  assert.deepEqual(f.state.notices, []);
  assert.equal(f.state.audits.length, 1);
  assert.deepEqual((f.state.audits[0].metadata as Row).confirmationRecipientUserIds, []);
  const before = structuredClone(f.state);
  assert.deepEqual(outcome(await f.confirm(operator, created.body.id, created.body.stateHash)), refused(403, "permission_required"));
  assert.deepEqual(outcome(await f.confirm(otherAdmin, created.body.id, created.body.stateHash)), refused(403, "confirmer_not_independent"));
  assert.deepEqual(outcome(await f.confirm(admin, created.body.id, created.body.stateHash)), refused(409, "same_actor"));
  assert.deepEqual(f.state, before);
});

test("T-CDC-17 atualizado em 18/12: sem envio aos designados, cada organização lista o próprio pedido", async t => {
  const f = await fixture(t);
  const otherDelegate = uuid(200);
  f.users[delegate].organizationScope = true;
  f.users[otherDelegate] = { tenant: otherOrg, roles: ["operator"], grant: true, organizationScope: true };
  f.roleTenants.set(otherDelegate, otherOrg);
  designateForCdc(f);
  designateForCdc(f, otherDelegate, { tenant_id: otherOrg });
  const first = await f.create(admin, changes.setDefault);
  const second = await f.create(foreignAdmin, { operation: "activate_connection", connectionId: foreign });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.deepEqual(f.state.notices, []);
  assert.deepEqual((await f.list(delegate)).body.map((row: Row) => row.id), [first.body.id]);
  assert.deepEqual((await f.list(otherDelegate)).body.map((row: Row) => row.id), [second.body.id]);
});
