import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import {
  DEFAULT_ROLES,
  DELIBERATE_REVOCATIONS,
  ROLE_PERMISSIONS,
  TENANT_ASSIGNABLE_ROLES,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import type { NavigationItem } from "../src/modules/navigation/navigation.types.js";
import { withPersonalReadLog } from "../src/modules/parties/party-personal-read-log.js";
import { InMemoryPartyRepository, type PartyRepository } from "../src/modules/parties/party.repository.js";
import { PartyService } from "../src/modules/parties/party.service.js";
import { createMemoryProcessPartyService, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { PartyError, type PartyActor } from "../src/modules/parties/party.types.js";

const PERSONAL_ROLES = [
  "super_admin", "tenant_admin", "manager", "platform_admin", "legacy_yard_operator",
  "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager",
  "legacy_unit_authority_manager", "legacy_finance", "legacy_complement_notify_presentations",
] as const;

const READ_ROLES = [
  "super_admin", "tenant_admin", "manager", "platform_admin", "legacy_consultation",
  "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator",
  "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
  "legacy_finance", "legacy_complement_notify_presentations",
] as const;

const UPDATE_ROLES = [
  "super_admin", "tenant_admin", "platform_admin", "legacy_yard_supervisor",
  "legacy_unit_manager", "legacy_unit_authority_manager",
] as const;

const ADDRESS_ROLES = [...UPDATE_ROLES, "legacy_complement_notify_presentations"] as const;
const RELEVANT = (permissions: readonly Permission[]) => permissions.filter(
  (permission) => permission.startsWith("parties:") || permission === "screen:registry.parties",
);

const EXPECTED_PARTY_ACCESS: Readonly<Record<Role, readonly string[]>> = {
  super_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:update_address", "screen:registry.parties"],
  tenant_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:update_address", "screen:registry.parties"],
  manager: ["parties:read", "parties:read_personal", "screen:registry.parties"],
  field_dispatcher: [], technician: [], viewer: [],
  platform_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:update_address", "screen:registry.parties"],
  operator: ["parties:external_lookup"], finance: [], inventory: [], field_technician: [], auditor: [], support: [],
  legacy_consultation: ["screen:registry.parties", "parties:read"],
  legacy_management_consultation: ["screen:registry.parties", "parties:read"],
  legacy_yard_operator: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create", "parties:external_lookup"],
  legacy_release_operator: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create"],
  legacy_yard_supervisor: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:external_lookup", "parties:update_address"],
  legacy_unit_manager: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:update_address", "parties:merge"],
  legacy_unit_authority_manager: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:update_address", "parties:merge"],
  legacy_finance: ["screen:registry.parties", "parties:read", "parties:read_personal", "parties:create"],
  legacy_complement_void_impound: [], legacy_complement_revert_release: [],
  legacy_complement_issue_fiscal_document: [], legacy_complement_manage_fiscal_documents: [],
  legacy_complement_read_fiscal_documents: [], legacy_complement_manage_financial_titles: [],
  legacy_complement_manage_users: [],
  legacy_complement_notify_presentations: ["parties:read", "parties:read_personal", "parties:update_address"],
  legacy_complement_transport_authorizations: [], legacy_complement_management_reports: [],
};

function rolesWith(permission: Permission): string[] {
  return Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => permissions.includes(permission)).map(([role]) => role);
}

function actor(tenantId: string, role: Role): PartyActor {
  return { tenantId, userId: randomUUID(), roles: [role], permissions: ROLE_PERMISSIONS[role] };
}

async function seed(repository: InMemoryPartyRepository, tenantId: string, name: string) {
  return repository.create({
    tenantId, kind: "PERSON", displayName: name, documentType: "NONE", identityConfidence: "PROVISIONAL",
    isActive: true, documents: [], contacts: [], kinds: ["OWNER"], createdBy: randomUUID(), updatedBy: randomUUID(),
  });
}

function flatten(items: readonly NavigationItem[]): NavigationItem[] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}

test("T-C1: Gestor recebe as três chaves aprovadas de Pessoas", () => {
  for (const permission of ["parties:read", "parties:read_personal", "screen:registry.parties"] as const) {
    assert.ok(ROLE_PERMISSIONS.manager.includes(permission));
  }
});

test("T-C2: lista fixa de papéis com leitura pessoal", () => {
  assert.deepEqual(rolesWith("parties:read_personal"), [...PERSONAL_ROLES]);
});

test("T-C2b: lista fixa de papéis com leitura de Pessoas", () => {
  assert.deepEqual(rolesWith("parties:read"), [...READ_ROLES]);
});

test("T-C3: complemento conserva leitura e notificação, perde update amplo e recebe endereço", () => {
  const permissions = ROLE_PERMISSIONS.legacy_complement_notify_presentations;
  assert.equal(permissions.includes("parties:update"), false);
  for (const permission of ["parties:update_address", "parties:read", "parties:read_personal", "impound:notify", "impound:read_notifications"] as const) {
    assert.ok(permissions.includes(permission), permission);
  }
});

test("T-C4: revogação deliberada do update amplo está nomeada", () => {
  const entry = DELIBERATE_REVOCATIONS.find((item) => item.role === "legacy_complement_notify_presentations" && item.permission === "parties:update");
  assert.ok(entry);
  assert.ok(entry.decision.trim().length > 0);
});

test("T-C5: listas fixas de update amplo e update de endereço", () => {
  assert.deepEqual(rolesWith("parties:update"), [...UPDATE_ROLES]);
  assert.deepEqual(rolesWith("parties:update_address"), [...ADDRESS_ROLES]);
});

test("T-C6: cada papel atribuível obedece por HTTP à porta e, no legado, à tela classificada", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
  assert.ok(TENANT_ASSIGNABLE_ROLES.length >= 20);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Matriz", modules: ["customers", "patios", "finance", "suppliers"] });
  const users = new Map<Role, { id: string }>();
  for (const role of TENANT_ASSIGNABLE_ROLES) {
    users.set(role, core.createUser({ tenantId: tenant.id, name: `Papel ${role}`, email: `${role}@example.invalid`, roles: [role] }));
  }
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const id = randomUUID();
  const routes = [
    ["GET", "/parties", "parties:read", undefined, undefined, undefined],
    ["GET", "/parties/registry", "parties:read", undefined, "/cadastros/pessoas", "screen:registry.parties"],
    ["GET", `/parties/${id}`, "parties:read", undefined, undefined, undefined],
    ["GET", `/parties/${id}/personal-data`, "parties:read_personal", undefined, undefined, undefined],
    ["POST", "/parties", "parties:create", { kind: "PERSON", display_name: "Pessoa Matriz", document_type: "NONE" }, undefined, undefined],
    ["PATCH", `/parties/${id}`, "parties:update", { display_name: "Pessoa Matriz" }, undefined, undefined],
    ["GET", `/impound-processes/${id}/parties`, "impound:read", undefined, `/patios/processos/${id}`, "screen:patios.processDetail"],
    ["POST", `/impound-processes/${id}/parties`, "impound:update", { role: "OWNER", party_id: id }, `/patios/processos/${id}`, "screen:patios.processDetail"],
    ["PATCH", `/parties/${id}/address`, "parties:update_address", { street: "Rua Matriz", city: "São Paulo", state: "SP" }, undefined, undefined],
  ] as const;
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    for (const role of TENANT_ASSIGNABLE_ROLES) {
      const user = users.get(role)!;
      for (const [method, path, permission, body, screenPath, screenPermission] of routes) {
        const response = await fetch(`${base}${path}`, {
          method, headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, ...(screenPath ? { "x-screen-path": screenPath } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const responseText = await response.text();
        const legacyScreenDenied = role.startsWith("legacy_") && screenPermission !== undefined && !ROLE_PERMISSIONS[role].includes(screenPermission as Permission);
        const expectedDenied = !ROLE_PERMISSIONS[role].includes(permission) || legacyScreenDenied;
        assert.equal(response.status === 403, expectedDenied, `${role} ${method} ${path}: ${response.status} ${responseText}`);
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
  }
});

test("T-C8: dado pessoal exige purpose, registra o Gestor e permanece fechado aos oito negativos", async () => {
  const repository = new InMemoryPartyRepository(); const tenantId = randomUUID(); const manager = actor(tenantId, "manager");
  const created = await seed(repository, tenantId, "Pessoa C8"); const service = new PartyService(repository);
  assert.equal((await service.getPersonal(manager, created.id, "investigacao_operacional")).displayName, "Pessoa C8");
  assert.deepEqual(repository.accesses.map((row) => [row.fieldClass, row.purpose, row.actorId]), [["PERSONAL_DATA", "investigacao_operacional", manager.userId]]);
  repository.accesses.length = 0;
  await assert.rejects(service.getPersonal(manager, created.id, undefined), (error: unknown) => error instanceof PartyError && error.statusCode === 400);
  assert.equal(repository.accesses.length, 0);
  for (const role of ["operator", "finance", "viewer", "auditor", "field_technician", "support", "inventory"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("parties:read_personal"), false, role);
  }
});

test("T-C11: tabela fixa dos 31 papéis impede qualquer delta lateral", () => {
  assert.equal(DEFAULT_ROLES.length, 31);
  assert.deepEqual(Object.keys(EXPECTED_PARTY_ACCESS), [...DEFAULT_ROLES]);
  for (const role of DEFAULT_ROLES) assert.deepEqual(RELEVANT(ROLE_PERMISSIONS[role]), EXPECTED_PARTY_ACCESS[role], role);
});

test("T-C12 e T-C13: lista e detalhe completos registram antes de devolver", async () => {
  resetPartyRuntimeForTests();
  const repository = getMemoryPartyRepositoryForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização C12", modules: ["customers"] });
  const manager = core.createUser({ tenantId: tenant.id, name: "Gestor", email: "manager-c12@example.invalid", roles: ["manager"] });
  const yard = core.createUser({ tenantId: tenant.id, name: "Pátio", email: "yard-c12@example.invalid", roles: ["legacy_yard_operator"] });
  const consultation = core.createUser({ tenantId: tenant.id, name: "Consulta", email: "consultation-c12@example.invalid", roles: ["legacy_consultation"] });
  const tenantId = tenant.id;
  const [one, two] = await Promise.all([seed(repository, tenantId, "Um"), seed(repository, tenantId, "Dois")]);
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties`;
    const headers = (user: { id: string }, role: string) => ({ "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": role });
    const managerList = await fetch(base, { headers: headers(manager, "manager") });
    assert.equal(managerList.status, 200); assert.match(await managerList.text(), /\"displayName\":\"(Um|Dois)\"/);
    assert.deepEqual(repository.accesses.map((row) => [row.partyId, row.actorId, row.fieldClass, row.purpose]).sort(), [
      [one.id, manager.id, "PERSONAL_DATA", "party_list"], [two.id, manager.id, "PERSONAL_DATA", "party_list"],
    ].sort());
    repository.accesses.length = 0;
    assert.equal((await fetch(base, { headers: headers(yard, "legacy_yard_operator") })).status, 200);
    assert.equal(repository.accesses.length, 2, "papel legado pessoal também registra cada pessoa da lista");
    repository.accesses.length = 0;
    const detail = await fetch(`${base}/${one.id}`, { headers: headers(manager, "manager") });
    assert.equal(detail.status, 200); assert.match(await detail.text(), /\"displayName\":\"Um\"/);
    assert.deepEqual(repository.accesses.map((row) => [row.partyId, row.actorId, row.purpose]), [[one.id, manager.id, "party_detail"]]);
    repository.accesses.length = 0;
    const maskedList = await fetch(base, { headers: headers(consultation, "legacy_consultation") });
    const maskedDetail = await fetch(`${base}/${one.id}`, { headers: headers(consultation, "legacy_consultation") });
    assert.equal(maskedList.status, 200); assert.equal(maskedDetail.status, 200);
    assert.equal((await maskedList.text()).includes(`\"displayName\":\"Um\"`), false);
    assert.equal((await maskedDetail.text()).includes(`\"displayName\":\"Um\"`), false);
    assert.equal(repository.accesses.length, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve())); resetPartyRuntimeForTests();
  }
});

test("T-C7: pessoas do processo registram uma abertura por pessoa somente para papéis pessoais", async () => {
  resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const repository = getMemoryPartyRepositoryForTests(); const tenantId = randomUUID(); const admin = actor(tenantId, "tenant_admin");
  const created = await seed(repository, tenantId, "Pessoa C7");
  const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: admin.userId,
  });
  const service = createMemoryProcessPartyService();
  await service.register(admin, process.id, { role: "OWNER", party_id: created.id });
  repository.accesses.length = 0;
  const readable = DEFAULT_ROLES.filter((role) => ROLE_PERMISSIONS[role].includes("impound:read"));
  assert.ok(readable.length > 0);
  for (const role of readable) {
    const before = repository.accesses.length;
    const rows = await service.list(actor(tenantId, role), process.id);
    assert.equal(rows.length, 1, role);
    const expected = ROLE_PERMISSIONS[role].includes("parties:read_personal") ? 1 : 0;
    assert.equal(repository.accesses.length - before, expected, role);
  }
  resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
});

test("T-C14: cadastro no processo registra resposta completa e o negativo sintético não registra", async () => {
  resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const repository = getMemoryPartyRepositoryForTests(); const tenantId = randomUUID(); const manager = actor(tenantId, "manager");
  const [complete, masked] = await Promise.all([seed(repository, tenantId, "Pessoa Completa"), seed(repository, tenantId, "Pessoa Mascarável")]);
  const impound = getMemoryImpoundRepositoryForTests();
  const first = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: manager.userId });
  const second = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: manager.userId });
  const service = createMemoryProcessPartyService();
  const result = await service.register(manager, first.id, { role: "OWNER", party_id: complete.id });
  assert.equal(result.party.displayName, "Pessoa Completa");
  assert.deepEqual(repository.accesses.map((row) => [row.partyId, row.actorId, row.purpose]), [[complete.id, manager.userId, "process_party_register"]]);
  repository.accesses.length = 0;
  const withoutPersonal = { ...manager, permissions: manager.permissions.filter((permission) => permission !== "parties:read_personal") };
  await service.register(withoutPersonal, second.id, { role: "OWNER", party_id: masked.id });
  assert.equal(repository.accesses.length, 0);
  resetPartyRuntimeForTests(); resetImpoundRuntimeForTests(); resetProcessPartyRuntimeForTests();
});

test("T-C15: falha no registro impede lista e detalhe de devolver dado pessoal", async () => {
  const target = new InMemoryPartyRepository();
  const tenantId = randomUUID();
  const party = await seed(target, tenantId, "Falha fechada");
  const repository = new Proxy(target, {
    get(object, property) {
      if (property === "logAccess") return async () => { throw new Error("access log unavailable"); };
      const value = Reflect.get(object, property) as unknown;
      return typeof value === "function" ? value.bind(object) : value;
    },
  }) as PartyRepository;
  const service = await withPersonalReadLog(async () => new PartyService(repository))();
  const manager = actor(tenantId, "manager");
  await assert.rejects(service.list(manager, {}), /access log unavailable/);
  await assert.rejects(service.get(manager, party.id), /access log unavailable/);
});

test("T-C16: menu mostra Pessoas ao Gestor e não ao complemento", () => {
  const ids = (role: Role) => flatten(getMenuForCurrentUser({
    userId: "u", tenantId: "t", roles: [role], permissions: ROLE_PERMISSIONS[role], enabledModules: ["customers"],
  })).map((item) => item.id);
  assert.ok(ids("manager").includes("registry.parties"));
  assert.equal(ids("legacy_complement_notify_presentations").includes("registry.parties"), false);
});

test("T-X1: RBAC_MATRIX documenta literalmente cada conjunto parties vigente", () => {
  const text = readFileSync(new URL("../RBAC_MATRIX.md", import.meta.url), "utf8");
  for (const permission of ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:update_address"] as const) {
    const line = text.split(/\r?\n/).filter((candidate) => candidate.startsWith(`- \`${permission}\``)).at(-1);
    assert.ok(line, permission);
    const documented = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]).slice(1).filter((value) => value in ROLE_PERMISSIONS);
    assert.deepEqual(documented, rolesWith(permission), permission);
  }
});
