// B-LEG-M05-08a — permissões de Veículos a apresentar (R-1866, em-1915, EMENDA 2 + R4/AMENDMENT): as 4 chaves nascem
// BLOQUEADAS para super_admin e platform_admin; tenant_admin foi LIBERADO por decisão do dono (decisoes-dono.md:1393,
// M05-08 = A) e recebe as 4 por lista explícita. Papel misto super/platform não contorna; grant individual não recompõe;
// deny vence. Memória + resolvedor persistente com repositórios stub. A camada -db vive em b-leg-m05-08a-born-block-grants-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";
import { presentationAct } from "./helpers/presentation-proof.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import {
  PRESENTATION_ADMIN_BORN_BLOCKED,
  PRESENTATION_BORN_BLOCKED_ROLES,
  ROLE_PERMISSIONS,
  applyPresentationBornBlock,
  isPresentationBornBlockedActor,
  resolvePermissionsForRoles,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

const KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const satisfies readonly Permission[];
const ADMINS = ["super_admin", "platform_admin"] as const satisfies readonly Role[];

// Matriz INDEPENDENTE do catálogo (PLANO/M05.md:330-352 + decisoes-dono.md:1393), escrita à mão: 11/6/4/11 = 32 pares.
const MATRIZ: Record<(typeof KEYS)[number], readonly Role[]> = {
  "presentation:read": ["tenant_admin", "manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
  "presentation:manage": ["tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
  "presentation:void": ["tenant_admin", "manager", "legacy_unit_manager", "legacy_unit_authority_manager"],
  "screen:patios.presentations": ["tenant_admin", "manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
};

const app = express();
app.use(express.json());
app.use("/api/v1", createImpoundRouter());
const server = app.listen(0, "127.0.0.1");
const listening = new Promise<void>((resolve) => server.once("listening", () => resolve()));
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

type Reply = { status: number; json: any };
async function call(method: string, urlPath: string, headers: Record<string, string>, body?: unknown): Promise<Reply> {
  await listening;
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${urlPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: response.status, json };
}
function headersFor(tenantId: string, role: string, permissions?: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": role };
  void getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: headers["x-user-id"], actorUserId: headers["x-user-id"], scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  if (permissions) headers["x-permissions"] = permissions.join(",");
  return headers;
}
function processRow(tenantId: string): ImpoundProcess {
  const now = new Date();
  return { id: randomUUID(), tenantId, vehiclePlate: "TST1A23", vehicleUnidentified: false, profileId: randomUUID(), status: "RELEASED_FOR_REPAIR", originAuthority: "Autoridade de teste", custodySeqHead: 0, createdAt: now, updatedAt: now };
}
function scene(repairDeadline = new Date(Date.now() + 86_400_000)) {
  resetPresentationRuntimeForTests(); resetNotificationRuntimeForTests(); resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const row = processRow(tenantId);
  getMemoryImpoundRepositoryForTests().seedProcessForTests(row);
  getMemoryPresentationRepositoryForTests().registerForRepairReleaseForTests({ id: randomUUID(), tenantId, processId: row.id, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline });
  return { tenantId, processId: row.id };
}
const base = (processId: string) => `/impound-processes/${processId}/presentations`;

// Resolvedor persistente com repositórios stub (montagem do construtor medida em persistent-authorization.service.ts).
type Grant = { effect: "allow" | "deny"; key: string; expiresAt?: Date | null };
function persistent(roleKeys: readonly string[], grants: readonly Grant[] = [], roleRows?: Record<string, readonly string[]>) {
  const rows = roleKeys.map((key) => ({ role: { id: `role-${key}`, key } }));
  const permissionsByRoleId = new Map(roleKeys.map((key) => [`role-${key}`, (roleRows?.[key] ?? ROLE_PERMISSIONS[key as Role] ?? []) as readonly string[]]));
  const now = new Date("2026-12-13T12:00:00.000Z");
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => rows },
    { listPermissionsByRoleId: async (id: string) => (permissionsByRoleId.get(id) ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants.map((grant) => ({ effect: grant.effect, starts_at: new Date("2026-01-01T00:00:00.000Z"), expires_at: grant.expiresAt ?? null, revoked_at: null, permission: { key: grant.key } })) },
    () => now,
  );
}
const resolve = (service: PersistentAuthorizationService) => service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });

test("M05-08a T-A12: catálogo e grants são exatamente os do plano (32 pares, tenant_admin liberado, super/platform fora, tela == leitura)", () => {
  for (const key of KEYS) {
    const holders = (Object.entries(ROLE_PERMISSIONS) as Array<[Role, readonly Permission[]]>).filter(([, permissions]) => permissions.includes(key)).map(([role]) => role).sort();
    assert.deepEqual(holders, [...MATRIZ[key]].sort(), `${key}: papéis com a chave`);
  }
  assert.equal(KEYS.reduce((sum, key) => sum + MATRIZ[key].length, 0), 32);
  assert.deepEqual([...MATRIZ["screen:patios.presentations"]].sort(), [...MATRIZ["presentation:read"]].sort(), "tela == read");
  for (const role of ["legacy_finance", "finance", "auditor", "inventory", "field_technician", "support"] as Role[]) {
    for (const key of KEYS) assert.equal(ROLE_PERMISSIONS[role].includes(key as never), false, `${role} sem ${key}`);
  }
  for (const admin of ADMINS) for (const key of KEYS) assert.equal((ROLE_PERMISSIONS[admin] as readonly string[]).includes(key), false, `${admin} nasce bloqueado em ${key}`);
// tenant_admin foi liberado pelo dono (decisoes-dono.md:1393): as 4 chaves entram por lista explícita.
  for (const key of KEYS) assert.equal((ROLE_PERMISSIONS.tenant_admin as readonly string[]).includes(key), true, `tenant_admin com ${key}`);
  assert.deepEqual([...PRESENTATION_ADMIN_BORN_BLOCKED].sort(), [...KEYS].sort());
  assert.deepEqual([...PRESENTATION_BORN_BLOCKED_ROLES].sort(), [...ADMINS].sort());
  assert.equal(ROLE_PERMISSIONS.super_admin.length > 400, true, "o born-block não esvaziou o resto do catálogo");
});

test("M05-08a T-A15: super_admin e platform_admin recebem 403 e zero escrita; tenant_admin cruza os portões", async () => {
  for (const admin of ADMINS) {
    const { tenantId, processId } = scene();
    const headers = headersFor(tenantId, admin);
    const presentationId = randomUUID();
    const list = await call("GET", "/impound-presentations", headers);
    assert.equal(list.status, 403, `${admin}: GET lista`);
    const create = await call("POST", base(processId), headers, {});
    assert.equal(create.status, 403, `${admin}: POST criação (terceiro portão presentation:read)`);
    const complete = await call("POST", `${base(processId)}/${presentationId}/complete`, headers, {});
    assert.equal(complete.status, 403, `${admin}: complete`);
    const voided = await call("POST", `${base(processId)}/${presentationId}/void`, headers, { reason: "Teste de bloqueio" });
    assert.equal(voided.status, 403, `${admin}: void`);
    const rows = await getMemoryPresentationRepositoryForTests().list({ tenantId, limit: 10, offset: 0, now: new Date() });
    assert.equal(rows.total, 0, `${admin}: zero escrita`);
  }
  // tenant_admin foi liberado (decisoes-dono.md:1393): lê a fila e cria a apresentação com sucesso.
  const ta = scene();
  assert.equal((await call("GET", "/impound-presentations", headersFor(ta.tenantId, "tenant_admin"))).status, 200, "tenant_admin: GET lista");
  const taCreate = await call("POST", base(ta.processId), headersFor(ta.tenantId, "tenant_admin"), {});
  assert.equal(taCreate.status, 201, `tenant_admin: POST criação -> ${JSON.stringify(taCreate.json)}`);
  assert.equal((await getMemoryPresentationRepositoryForTests().list({ tenantId: ta.tenantId, limit: 10, offset: 0, now: new Date() })).total, 1, "tenant_admin: escrita persiste");
});

test("M05-08a T-A10: criação mantém os dois portões antigos E exige presentation:read; baixas e anulação usam a matriz", async () => {
  // (a) legacy_release_operator (as 3 chaves) cria — regressão de quem cria hoje.
  const a = scene();
  const created = await call("POST", base(a.processId), headersFor(a.tenantId, "legacy_release_operator"), {});
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const presentationId = created.json.data?.id ?? created.json.id;
  assert.ok(presentationId);
  // (b) ator com os dois portões antigos e SEM presentation:read -> 403 (vermelho sem o terceiro portão).
  const b = scene();
  const semRead = await call("POST", base(b.processId), headersFor(b.tenantId, "manager", ["impound:transition", "release:process"]), {});
  assert.equal(semRead.status, 403);
  assert.equal((await getMemoryPresentationRepositoryForTests().list({ tenantId: b.tenantId, limit: 10, offset: 0, now: new Date() })).total, 0);
  // (c) ator só com presentation:read -> 403 (os dois portões antigos seguem exigidos).
  const c = scene();
  assert.equal((await call("POST", base(c.processId), headersFor(c.tenantId, "manager", ["presentation:read"]), {})).status, 403);
  // (d) baixas e anulação pela matriz: operator/yard_operator/release_operator não baixam (403, NG-6); supervisor baixa e não anula;
  // unit_manager baixa e anula.
  for (const [role, complete, void_] of [
    ["legacy_yard_operator", 403, 403], ["legacy_release_operator", 403, 403], ["operator", 403, 403],
    ["legacy_yard_supervisor", 200, 403], ["legacy_complement_notify_presentations", 200, 403],
    ["legacy_unit_manager", 200, 200], ["manager", 200, 200],
  ] as const) {
    const s = scene();
    const made = await call("POST", base(s.processId), headersFor(s.tenantId, "manager"), {});
    assert.equal(made.status, 201, `${role}: preparo`);
    const id = made.json.data?.id ?? made.json.id;
    const done = await call("POST", `${base(s.processId)}/${id}/complete`, headersFor(s.tenantId, role), await presentationAct(s.tenantId, id));
    assert.equal(done.status, complete, `${role}: complete -> ${JSON.stringify(done.json)}`);
    const s2 = scene();
    const made2 = await call("POST", base(s2.processId), headersFor(s2.tenantId, "manager"), {});
    const id2 = made2.json.data?.id ?? made2.json.id;
    const gone = await call("POST", `${base(s2.processId)}/${id2}/void`, headersFor(s2.tenantId, role), await presentationAct(s2.tenantId, id2));
    assert.equal(gone.status, void_, `${role}: void -> ${JSON.stringify(gone.json)}`);
  }
  // leitura: operator lê; auditor e finance não.
  const r = scene();
  assert.equal((await call("GET", "/impound-presentations", headersFor(r.tenantId, "operator"))).status, 200);
  assert.equal((await call("GET", "/impound-presentations", headersFor(r.tenantId, "auditor"))).status, 403);
  assert.equal((await call("GET", "/impound-presentations", headersFor(r.tenantId, "finance"))).status, 403);
});

test("M05-08a T-A16: grant individual não recompõe chave born-blocked (unitário, persistente, 2 papéis × 4 chaves)", async () => {
  const futuro = new Date("2027-01-01T00:00:00.000Z");
  for (const role of ADMINS) {
    for (const key of KEYS) {
      for (const expiresAt of [null, futuro]) {
        const result = await resolve(persistent([role], [{ effect: "allow", key, expiresAt }]));
        assert.equal(result.permissions.includes(key), false, `${role} + grant allow ${expiresAt ? "temporário" : "permanente"} de ${key} continua sem a chave`);
        assert.deepEqual(result.deniedPermissions, []);
      }
    }
  }
  // tenant_admin deixou de ser born-blocked (decisoes-dono.md:1393): as 4 chaves vêm da lista do papel; deny ainda remove.
  const tenant = await resolve(persistent(["tenant_admin"]));
  for (const key of KEYS) assert.equal(tenant.permissions.includes(key), true, `tenant_admin conserva ${key}`);
  const tenantDenied = await resolve(persistent(["tenant_admin"], [{ effect: "deny", key: "presentation:manage" }]));
  assert.equal(tenantDenied.permissions.includes("presentation:manage"), false);
  assert.deepEqual(tenantDenied.deniedPermissions, ["presentation:manage"]);
  assert.equal(tenantDenied.permissions.includes("presentation:read"), true);
  // Controle (i): papel não administrador fora da matriz com grant allow RECEBE a chave (o mecanismo de grant segue vivo).
  const auditor = await resolve(persistent(["auditor"], [{ effect: "allow", key: "presentation:read" }]));
  assert.equal(auditor.permissions.includes("presentation:read"), true, "auditor + grant allow -> chave entra");
  // Controle (ii): deny continua removendo.
  const denied = await resolve(persistent(["manager"], [{ effect: "deny", key: "presentation:manage" }]));
  assert.equal(denied.permissions.includes("presentation:manage"), false);
  assert.deepEqual(denied.deniedPermissions, ["presentation:manage"]);
  assert.equal(denied.permissions.includes("presentation:read"), true);
});

test("M05-08a T-A17: papel misto respeita o born-block absoluto (memória e persistente, com e sem grant)", async () => {
  for (const blocked of ADMINS) {
    // memória: a união com manager NÃO devolve nenhuma das 4 chaves.
    const memory = resolvePermissionsForRoles([blocked, "manager"]);
    for (const key of KEYS) assert.equal(memory.includes(key), false, `memória ${blocked}+manager sem ${key}`);
    assert.equal(memory.includes("impound:read"), true, "o resto da união segue intacto");
    // persistente sem grant.
    const persisted = await resolve(persistent([blocked, "manager"]));
    for (const key of KEYS) assert.equal(persisted.permissions.includes(key), false, `persistente ${blocked}+manager sem ${key}`);
    // persistente com grant allow vigente (permanente) de cada chave: segue ausente.
    for (const key of KEYS) {
      const withGrant = await resolve(persistent([blocked, "manager"], [{ effect: "allow", key }]));
      assert.equal(withGrant.permissions.includes(key), false, `${blocked}+manager + grant ${key}`);
    }
  }
  // tenant_admin deixou de ser born-blocked: a união tenant_admin+manager agora conserva as 4 chaves.
  const tenantMixed = await resolve(persistent(["tenant_admin", "manager"]));
  for (const key of KEYS) assert.equal(tenantMixed.permissions.includes(key), true, `tenant_admin+manager conserva ${key}`);
  // Controles: manager sozinho conserva as 4; ator não bloqueado com grant recebe-o; deny remove.
  const manager = await resolve(persistent(["manager"]));
  for (const key of KEYS) assert.equal(manager.permissions.includes(key), true, `manager sozinho com ${key}`);
  assert.equal(resolvePermissionsForRoles(["manager"]).includes("presentation:void"), true);
  assert.equal(isPresentationBornBlockedActor(["manager", "operator"]), false);
  assert.equal(isPresentationBornBlockedActor(["manager", "tenant_admin"]), false);
  assert.deepEqual(applyPresentationBornBlock(["presentation:read", "impound:read"], ["manager"]), ["presentation:read", "impound:read"]);
  assert.deepEqual(applyPresentationBornBlock(["presentation:read", "impound:read"], ["manager", "super_admin"]), ["impound:read"]);
  // Rota: tenant_admin + manager agora CRIA (a união não é mais bloqueada na origem).
  const s = scene();
  // Controle de arnês: a lista de papéis por vírgula é UNIÃO real (operator sozinho não cria; operator+manager cria).
  assert.equal((await call("POST", base(s.processId), headersFor(s.tenantId, "operator"), {})).status, 403);
  const union = scene();
  assert.equal((await call("POST", base(union.processId), headersFor(union.tenantId, "operator,manager"), {})).status, 201, "operator+manager cria: o cabeçalho com dois papéis é união");
  const mixedScene = scene();
  const mixed = await call("POST", base(mixedScene.processId), headersFor(mixedScene.tenantId, "tenant_admin,manager"), {});
  assert.equal(mixed.status, 201, JSON.stringify(mixed.json));
  assert.equal((await getMemoryPresentationRepositoryForTests().list({ tenantId: mixedScene.tenantId, limit: 10, offset: 0, now: new Date() })).total, 1);
});


test("M05-08a T-A09/T-A11: detalhe e histórico preservam a ordem e mascaram dados pessoais", async () => {
  const { tenantId, processId } = scene();
  const writer = headersFor(tenantId, "manager", ["impound:transition", "release:process", "presentation:read", "presentation:manage", "parties:read_personal"]);
  const created = await call("POST", base(processId), writer, {});
  assert.equal(created.status, 201);
  const path = `${base(processId)}/${created.json.data.id}`;
  const updated = await call("POST", `${path}/corrections`, writer, {
    expectedVersion: 1, reason: "Correção cadastrada", patch: { ownerPhone: "00000000000", vehicleColor: "Verde" },
  });
  assert.equal(updated.status, 200);
  const reader = headersFor(tenantId, "operator", ["presentation:read"]);
  const detail = await call("GET", path, reader);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.data.snapshot.vehicleColor, "Verde");
  assert.equal(detail.json.data.snapshot.ownerPhone, null);
  const history = await call("GET", `${path}/history`, reader);
  assert.equal(history.status, 200);
  assert.deepEqual(history.json.data.versions.map((item: { version: number; kind: string }) => [item.version, item.kind]), [[1, "ORIGINAL"], [2, "CORRECTION"]]);
  assert.equal(history.json.data.versions[1].snapshot.ownerPhone, null);
  assert.equal((await call("GET", `${path}/history`, writer)).json.data.versions[1].snapshot.ownerPhone, "00000000000");
  assert.equal((await call("GET", `${path}/history`, headersFor(tenantId, "auditor", ["impound:read"]))).status, 403);
});


test("M05-08: a procedência da importação nunca vem do corpo do pedido", async () => {
  const { tenantId, processId } = scene();
  const headers = headersFor(tenantId, "manager");
  const forged = {
    origin: "LEGACY_IMPORT", legacy_source_key: "9001", legacySourceKey: "9001",
    presentedAt: "2026-12-26T11:00:00Z", presented_at: "2026-12-26T11:00:00Z", voidedAt: "2026-12-26T11:00:00Z",
  };
  const created = await call("POST", base(processId), headers, forged);
  assert.equal(created.status, 201);
  const id = created.json.data.id;
  const stored = async () => (await getMemoryPresentationRepositoryForTests().findById(tenantId, processId, id))!;
  const openAndManual = async (step: string) => {
    const row = await stored();
    assert.equal(row.presentedAt, undefined, `${step}: segue aberta`);
    assert.equal(row.voidedAt, undefined, `${step}: segue aberta`);
    for (const key of ["origin", "legacy_source_key", "legacySourceKey"]) assert.equal(Object.hasOwn(row, key), false, `${step}: ${key} não entra`);
  };
  await openAndManual("criação");
  const path = `${base(processId)}/${id}`;
  assert.equal((await call("POST", `${path}/corrections`, headers, { expectedVersion: 1, reason: "Correção forjada", patch: { origin: "LEGACY_IMPORT" } })).status, 400);
  for (const act of ["complete", "void"]) {
    assert.equal((await call("POST", `${path}/${act}`, headers, { ...forged, occurredAt: "2026-12-26T11:00:00Z", reason: "Sem comprovante" })).status, 400, act);
  }
  await openAndManual("correção, baixa e anulação");
  // O repositório operacional pode ler a procedência, mas suas escritas não podem gravá-la.
  const operation = readFileSync("src/modules/impound/impound.presentation-prisma.repository.ts", "utf8");
  const writes = operation.split("\n  }").filter(method =>
    /impoundPresentation\.(?:create|update)|(?:INSERT INTO|UPDATE) impound_presentations/.test(method));
  assert.ok(writes.length > 0);
  for (const write of writes) {
    assert.doesNotMatch(write, /legacy_(?:source_key|payload_hash|notice_version_id|closure_version_id)|LEGACY_IMPORT|\borigin\b/);
  }
});

test("M05-08a T-E14-02: baixa exige comprovante da obrigação e o histórico T-A09 o recupera", async () => {
  const { tenantId, processId } = scene();
  const headers = headersFor(tenantId, "manager");
  const created = await call("POST", base(processId), headers, {});
  assert.equal(created.status, 201);
  const id = created.json.data.id;
  const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
  const attachments = getMemoryAttachmentRepositoryForTests();
  const makeProof = (entityId: string) => attachments.createAttachment({
    tenantId, entityId, entityType: "impound_presentation", fileUrl: "https://example.invalid/documento",
  });
  const proof = await makeProof(id);
  const unrelated = await makeProof(randomUUID());
  assert.ok(proof && unrelated);
  const complete = `${base(processId)}/${id}/complete`;
  const occurredAt = "2026-12-26T11:00:00Z";
  for (const body of [
    { occurredAt },
    { occurredAt, reason: " ", proofId: proof.id },
    { occurredAt, reason: "Veículo conferido", proofId: unrelated.id, expected_version: 1 },
    { occurredAt: "2026-11-31T11:00:00Z", reason: "Veículo conferido", proofId: proof.id, expected_version: 1 },
  ]) {
    assert.equal((await call("POST", complete, headers, body)).status, 400);
    assert.equal((await getMemoryPresentationRepositoryForTests().findById(tenantId, processId, id))?.presentedAt, undefined);
  }
  const result = await call("POST", complete, headers, { occurredAt, reason: " Veículo conferido ", proofId: proof.id, expected_version: 1 });
  assert.equal(result.status, 200);
  assert.equal(result.json.data.presentedAt, "2026-12-26T11:00:00.000Z");
  const history = await call("GET", `${base(processId)}/${id}/history`, headers);
  const [act] = history.json.data.acts.filter((entry: { kind: string }) => entry.kind === "PRESENTED");
  assert.equal(act.reason, "Veículo conferido");
  assert.equal(act.proofId, proof.id);
  assert.equal(JSON.stringify(history.json).includes("https://example.invalid"), false);
});


test("M05-08a T-A05: as duas entradas emitem uma vez e alimentam o histórico T-A09", async () => {
  const { createMemoryPresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
  const { createMemoryNotificationService, getMemoryNotificationRepositoryForTests } = await import("../src/modules/impound/impound.notifications.service.js");
  const { storedPresentationProof } = await import("./helpers/presentation-proof.js");
  for (const usePresentation of [true, false]) {
    const { tenantId, processId } = scene(new Date("2026-12-01T12:00:00Z"));
    const manager = headersFor(tenantId, "manager");
    const created = await call("POST", base(processId), manager, {});
    assert.equal(created.status, 201);
    const id = created.json.data.id;
    const presentations = createMemoryPresentationService(createMemoryNotificationService());
    await presentations.markOverdueTenant(tenantId, new Date("2026-12-02T12:00:00Z"));
    const notices = getMemoryNotificationRepositoryForTests();
    const [notice] = await notices.listNotifications({ tenantId, processId });
    assert.equal(notice.kind, "REPAIR_PRESENTATION_OVERDUE");
    const noticePath = `/impound-processes/${processId}/notifications/${notice.id}/issue`;
    const presentationPath = `${base(processId)}/${id}/notify`;
    const actor = headersFor(tenantId, "manager", usePresentation ? ["presentation:manage"] : ["impound:notify"]);
    const path = usePresentation ? presentationPath : noticePath;
    const otherPath = usePresentation ? noticePath : presentationPath;
    const issuedAt = "2026-12-03T12:00:00Z";
    const input = { notificationId: notice.id, channel: "IN_PERSON", occurredAt: issuedAt, issuedAt, reason: "Aviso documentado" };
    assert.equal((await call("POST", path, actor, input)).status, 400);
    assert.equal((await notices.findNotificationById(tenantId, notice.id))?.status, "DUE");
    assert.equal((await call("POST", otherPath, actor, input)).status, 403);
    const proofId = await storedPresentationProof(tenantId, notice.id, "process_notification");
    const invalidDate = "2026-11-31T23:00:00Z";
    assert.equal((await call("POST", path, actor, { ...input, proofId, occurredAt: invalidDate, issuedAt: invalidDate })).status, 400);
    assert.equal((await notices.findNotificationById(tenantId, notice.id))?.status, "DUE");
    assert.equal((await call("POST", path, actor, { ...input, proofId })).status, 200);
    assert.equal((await call("POST", path, actor, { ...input, proofId })).status, 409);
    const current = await notices.findNotificationById(tenantId, notice.id);
    assert.equal(current?.status, "ISSUED");
    assert.equal(current?.issueNote, "Aviso documentado");
    const history = (await call("GET", `${base(processId)}/${id}/history`, manager)).json.data;
    assert.equal(history.state, "NOTIFIED");
    assert.deepEqual(history.acts.map((act: { kind: string }) => act.kind), ["NOTIFIED"]);
    assert.equal(history.acts[0].proofId, proofId);
    const events = await getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId);
    assert.equal(events.filter(event => event.type === "NOTIFICATION" && (event.payload as { event: string }).event === "issued").length, 1);
  }
});

for (const action of ["complete", "void"] as const) {
  test(`J1-ATOS-VERSAO: ${action} exige a versão lida e preserva o estado na recusa`, async () => {
    const { tenantId, processId } = scene();
    const headers = headersFor(tenantId, "manager");
    const created = await call("POST", base(processId), headers, {});
    assert.equal(created.status, 201);
    const { id, version } = created.json.data;
    assert.equal(version, 1);
    const path = `${base(processId)}/${id}`;
    const corrected = await call("PATCH", path, headers, {
      due_at: new Date(Date.now() + 2 * 86400000).toISOString(), reason: "Prazo confirmado no termo", expected_version: version,
    });
    assert.equal(corrected.status, 200);
    assert.equal(corrected.json.data.version, 2);
    const { presentationAct } = await import("./helpers/presentation-proof.js");
    const evidence = await presentationAct(tenantId, id);
    const before = await call("GET", path + "/history", headers);
    const detailBefore = await call("GET", path, headers);
    assert.equal(before.status, 200);
    assert.equal(detailBefore.status, 200);
    const stale = await call("POST", path + "/" + action, headers, evidence);
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.reason, "presentation_version_conflict");
    assert.deepEqual((await call("GET", path + "/history", headers)).json, before.json);
    assert.deepEqual(await call("GET", path, headers), detailBefore);

    const current = await call("POST", path + "/" + action, headers, { ...evidence, expected_version: 2 });
    assert.equal(current.status, 200);
    const history = await call("GET", path + "/history", headers);
    assert.equal(history.json.data.acts.at(-1).proofId, evidence.proofId);
    assert.equal(history.json.data.acts.at(-1).kind, action === "complete" ? "PRESENTED" : "VOIDED");
  });
}
