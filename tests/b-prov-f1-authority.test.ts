import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ProviderStore } from "../src/modules/provider-connections/provider-store.js";

const actor = {
  tenantId: "organization", userId: "operator", roles: ["operator"],
  permissions: ["provider_connections:manage", "provider_connections:read"],
};
const input = { label: "A", kind: "payment", provider: "stripe", environment: "sandbox" };
function fixture(options: { grant?: boolean; scope?: boolean; mark?: boolean; group?: string; active?: boolean }) {
  const writes: unknown[] = [];
  const grants: any[] = [];
  const queries: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join("").includes("INSERT INTO")) writes.push(values);
    },
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => { queries.push({ sql: sql.join("?"), values }); return sql.join("").includes("auth_identity_links") ? [{ identity_id: "identity" }] : []; },
    user: { findFirst: async () => options.active === false ? null : { id: actor.userId } },
    economicGroupMember: { findMany: async () => options.group ? [{ group_id: options.group }] : [] },
    economicGroupManager: { findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      options.mark && where.group_id === "current" && where.identity_id === "identity" && where.revoked_at === null ? { id: "mark" } : null },
    userPermissionGrant: { findFirst: async (query: unknown) => { grants.push(query); return options.grant ? { id: "grant" } : null; } },
    userAccessScope: { findFirst: async () => options.scope ? { id: "scope" } : null },
    auditLog: { create: async (event: unknown) => writes.push(event) },
  };
  const client = { $transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  return { client, writes, grants, queries };
}

test("F1 origem da permissão, delegação vigente e recorte organizacional", async () => {
  for (const options of [{}, { grant: true }, { scope: true }, { scope: true, grant: true, active: false }]) {
    const { client, writes } = fixture(options);
    const store = new ProviderStore(client, actor);
    await assert.rejects(store.create(input), { status: 403 });
    await assert.rejects(store.rotate("id", { kind: "api_token", value: "x" }), { status: 403 });
    assert.equal(writes.length, 0);
  }
  const { client, writes } = fixture({ grant: true, scope: true });
  const draft = await new ProviderStore(client, actor).create(input);
  assert.equal(draft.status, "draft");
  assert.equal(writes.length, 2);
});

test("F1 plataforma isolada e somada a operador não herda gestão local", async () => {
  const { client } = fixture({});
  for (const roles of [["super_admin"], ["platform_admin", "operator"]]) {
    await assert.rejects(new ProviderStore(client, { ...actor, roles }).create(input), { status: 403 });
  }
  const admin = new ProviderStore(client, { ...actor, roles: ["tenant_admin", "platform_admin"] });
  assert.equal((await admin.create(input)).status, "draft");
});

test("F1 marca de gestor exige grupo vigente e identidade vinculada", async () => {
  for (const options of [{ group: "other", mark: true }, { group: "current", mark: false }, { mark: true }]) {
    const { client } = fixture(options);
    await assert.rejects(new ProviderStore(client, { ...actor, permissions: [] }).list(), { status: 403 });
  }
  const { client } = fixture({ group: "current", mark: true });
  const manager = new ProviderStore(client, { ...actor, permissions: [] });
  assert.equal((await manager.create(input)).status, "draft");
  assert.deepEqual(await manager.list(), []);
});

test("F1 gestão concedida autoriza catálogo mascarado sem liberar escrita fora do alcance", async () => {
  const { client, grants, queries } = fixture({ grant: true, scope: true });
  const manager = { ...actor, permissions: ["provider_connections:manage"] };
  assert.deepEqual(await new ProviderStore(client, manager).list(), []);
  assert.deepEqual(grants[0].where.permission.key.in, ["provider_connections:manage"]);
  assert.equal(grants[0].where.tenant_id, actor.tenantId);
  const lists = queries.filter(q => q.sql.includes("FROM provider_connection"));
  assert.equal(lists.length, 2);
  for (const query of lists) {
    assert.match(query.sql, /WHERE tenant_id = \?/);
    assert.equal(query.values[0], actor.tenantId);
  }
  await assert.rejects(new ProviderStore(fixture({}).client, { ...manager, roles: ["auditor"] }).list(), { status: 403 });
  const limited = new ProviderStore(fixture({ grant: true }).client, manager);
  assert.deepEqual(await limited.list(), []);
  await assert.rejects(limited.create(input), { status: 403 });
  for (const options of [{ scope: true }, { grant: true, scope: true, active: false }]) {
    await assert.rejects(new ProviderStore(fixture(options).client, manager).list(), { status: 403 });
  }
});
