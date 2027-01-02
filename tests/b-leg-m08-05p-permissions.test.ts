import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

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
import {
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import type { NavigationItem } from "../src/modules/navigation/navigation.types.js";
import { withPersonalReadLog } from "../src/modules/parties/party-personal-read-log.js";
import { InMemoryPartyRepository, type PartyRepository } from "../src/modules/parties/party.repository.js";
import { PartyService } from "../src/modules/parties/party.service.js";
import { createMemoryProcessPartyService, getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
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
  super_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:bank_account_manage", "parties:screen_authorized_transporters", "parties:update_address", "screen:registry.parties"],
  tenant_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:bank_account_manage", "parties:screen_authorized_transporters", "parties:update_address", "screen:registry.parties"],
  manager: ["parties:read", "parties:read_personal", "parties:external_lookup", "screen:registry.parties"],
  field_dispatcher: [], technician: [], viewer: [],
  platform_admin: ["parties:read", "parties:read_personal", "parties:create", "parties:update", "parties:merge", "parties:external_lookup", "parties:bank_account_manage", "parties:screen_authorized_transporters", "parties:update_address", "screen:registry.parties"],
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
  legacy_complement_transport_authorizations: ["parties:screen_authorized_transporters"], legacy_complement_management_reports: [],
  organization_view: [],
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

// ── T-C9 (E5.5) — a carta completa do Gestor. Arnês e funções de cena COPIADOS do molde
// `tests/b-leg-m08-05-notification-dispatch-routes.test.ts` (elas não são exportadas lá); o corpo é o do molde e os
// nomes levam o prefixo `carta` onde este arquivo já usava o identificador. Sentinelas próprias do 05P (sintéticas).
const CARTA_MS_PER_DAY = 86_400_000;
type CartaHeaders = Record<string, string>;
type CartaReply = { status: number; json: any; reason: string; text: string };
let cartaServer: Server | undefined;
let cartaListening: Promise<void> = Promise.resolve();

function abrirCartaApp(): void {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const cartaApp = express();
  cartaApp.use(express.json());
  cartaApp.use("/api/v1", createImpoundRouter());
  cartaServer = cartaApp.listen(0, "127.0.0.1");
  cartaListening = new Promise<void>((resolve) => cartaServer!.once("listening", () => resolve()));
}

async function fecharCartaApp(): Promise<void> {
  const server = cartaServer;
  cartaServer = undefined;
  if (!server) return;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function cartaCall(method: string, urlPath: string, headers: CartaHeaders, body?: unknown): Promise<CartaReply> {
  await cartaListening;
  const { port } = cartaServer!.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: response.status, json, reason: json?.error?.reason ?? json?.reason ?? "", text };
}

// Ator do modo memória (cabeçalhos do contrato local). `permissions` troca o conjunto do papel por uma lista exata.
function cartaHeadersFor(tenantId: string, userId: string, options: { role?: string; permissions?: readonly string[] } = {}): CartaHeaders {
  const headers: CartaHeaders = {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": options.role ?? "tenant_admin",
  };
  if (options.permissions) headers["x-permissions"] = options.permissions.join(",");
  return headers;
}

// Processo em RECEPÇÃO (cadeia válida) no repositório de memória do impound.
async function makeCartaProcess(tenantId: string, plate?: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 40 * CARTA_MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
    ...(plate ? { vehiclePlate: plate } : {}),
  } as Parameters<typeof impound.openFromRemovalAtomic>[0]);
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  return process.id;
}

async function dueCartaNotification(
  tenantId: string,
  processId: string,
  kind: ProcessNotification["kind"] = "OWNER_INITIAL",
): Promise<ProcessNotification> {
  const result = await getMemoryNotificationRepositoryForTests().markDue({
    tenantId,
    processId,
    kind,
    dueAt: new Date(Date.now() - 3 * CARTA_MS_PER_DAY),
    occurredAt: new Date(Date.now() - 3 * CARTA_MS_PER_DAY),
  });
  assert.ok(result.created && result.notification);
  return result.notification;
}

function cartaReset(): void {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
}

const cartaBase = (processId: string, notificationId: string) => `/impound-processes/${processId}/notifications/${notificationId}`;
const cartaItemsOf = (reply: CartaReply): any[] => reply.json?.items ?? reply.json?.data?.items ?? reply.json?.data ?? [];
const cartaHoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

// O número tem letra fora do hexadecimal: só com dígitos, coincidia às vezes com um trecho de UUID do registro.
const CARTA_SENTINELS = {
  name: "Sentinela Nominal Carta05P",
  street: "Rua Sentinela Carta05P",
  number: "5015S",
  neighborhood: "Bairro Sentinela Carta05P",
  city: "Cidade Sentinela Carta05P",
  postalCode: "98765-050",
  email: "sentinela.carta05p@exemplo.test",
} as const;
const cartaSentinelHits = (value: unknown, keys: readonly (keyof typeof CARTA_SENTINELS)[] = Object.keys(CARTA_SENTINELS) as (keyof typeof CARTA_SENTINELS)[]) =>
  keys.filter((key) => JSON.stringify(value ?? null).includes(CARTA_SENTINELS[key]));

// Pessoa com TODAS as sentinelas no cadastro (endereço completo e e-mail) e papel ativo no processo.
async function makeCartaSentinelPerson(
  tenantId: string,
  processId: string,
  userId: string,
  role: "OWNER" | "BUYER" = "OWNER",
  identity: { name: string; street: string } = CARTA_SENTINELS,
) {
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: identity.name,
    documentType: "NONE",
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [
      {
        kind: "ADDRESS",
        source: "test",
        street: identity.street,
        number: CARTA_SENTINELS.number,
        neighborhood: CARTA_SENTINELS.neighborhood,
        city: CARTA_SENTINELS.city,
        state: "SP",
        postalCode: CARTA_SENTINELS.postalCode,
      },
      { kind: "EMAIL", source: "test", email: CARTA_SENTINELS.email },
    ],
    kinds: [],
    createdBy: userId,
    updatedBy: userId,
  });
  const created = await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId,
    processId,
    partyId: party.id,
    role,
    snapshot: { displayName: "x", documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
    source: "test",
  });
  return { roleId: created.id, partyId: party.id, contactId: party.contacts.find((c) => c.kind === "ADDRESS")!.id };
}

// Processo com notificação OWNER_INITIAL emitida pela rota à pessoa das sentinelas; devolve os ids e o envio nº 1.
async function seedCartaScene(tenantId: string, userId: string, options: { identity?: { name: string; street: string } } = {}) {
  const admin = cartaHeadersFor(tenantId, userId);
  const processId = await makeCartaProcess(tenantId);
  const person = await makeCartaSentinelPerson(tenantId, processId, userId, "OWNER", options.identity ?? CARTA_SENTINELS);
  const notification = await dueCartaNotification(tenantId, processId);
  const root = cartaBase(processId, notification.id);
  const issued = await cartaCall("POST", `${root}/issue`, admin, {
    channel: "POSTAL",
    recipient_role_id: person.roleId,
    issued_at: cartaHoursAgo(72),
  });
  assert.equal(issued.status, 200, issued.text);
  const [dispatch] = cartaItemsOf(await cartaCall("GET", `${root}/dispatches`, admin));
  assert.ok(dispatch?.id);
  return { admin, processId, notificationId: notification.id, root, person, dispatchId: dispatch.id as string };
}

const cartaAccessLogs = (tenantId: string) => getMemoryPartyRepositoryForTests().accesses.filter((row) => row.tenantId === tenantId);

test("T-C9: Gestor recebe a carta completa, igual à do supervisor, e a abertura fica registrada", async () => {
  abrirCartaApp();
  try {
    cartaReset();
    getMemoryPartyRepositoryForTests().reset();
    const tenantId = randomUUID();
    const scene = await seedCartaScene(tenantId, randomUUID());

    // 1 — pré-condição escrita no caso: o papel do Gestor no catálogo tem as duas chaves.
    for (const permission of ["impound:notify", "parties:read_personal"] as const) {
      assert.ok(ROLE_PERMISSIONS.manager.includes(permission), `o Gestor do catálogo tem ${permission}`);
    }

    // 6 — herança da fixture do molde (§3.4): as linhas da 21A alimentadas pela pessoa, na ordem.
    const { CARTA_LEGADO_LINHAS_21A } = await import("../frontend/tests/fixtures/notificacao-proprietario-legado.ts");
    assert.deepEqual(
      CARTA_LEGADO_LINHAS_21A.filter((linha) => (linha.campo ?? "").startsWith("pessoa.")).map((linha) => linha.bloco),
      ["destinatario-valor", "endereco-valor"],
      "as linhas do molde que vêm da pessoa",
    );

    const gestorId = randomUUID();
    const supervisorId = randomUUID();
    for (const body of [{ dispatch_id: scene.dispatchId }, { recipient_role_id: scene.person.roleId }]) {
      // 2 — pela rota real, a carta do Gestor é a completa, com as sentinelas e sem o e-mail.
      const antes = cartaAccessLogs(tenantId).length;
      const doGestor = await cartaCall("POST", `${scene.root}/letter`, cartaHeadersFor(tenantId, gestorId, { role: "manager" }), body);
      assert.equal(doGestor.status, 200, doGestor.text);
      const data = doGestor.json.data;
      assert.equal(data.restricted, false, "a carta do Gestor não é restrita");
      assert.equal(data.restrictedReason, undefined);
      assert.equal(data.recipient.name, CARTA_SENTINELS.name);
      assert.deepEqual(
        {
          street: data.recipient.address.street,
          number: data.recipient.address.number,
          neighborhood: data.recipient.address.neighborhood,
          city: data.recipient.address.city,
          postalCode: data.recipient.address.postalCode,
        },
        {
          street: CARTA_SENTINELS.street,
          number: CARTA_SENTINELS.number,
          neighborhood: CARTA_SENTINELS.neighborhood,
          city: CARTA_SENTINELS.city,
          postalCode: CARTA_SENTINELS.postalCode,
        },
        "o endereço é o semeado",
      );
      assert.deepEqual(cartaSentinelHits(doGestor.json, ["email"]), [], "a carta não traz e-mail");

      // 3 — exatamente uma linha de acesso na chamada, com a classe e o propósito vigentes e sem valor pessoal.
      const linhas = cartaAccessLogs(tenantId).slice(antes);
      assert.equal(linhas.length, 1, "uma linha de acesso por chamada");
      assert.deepEqual(
        { partyId: linhas[0]!.partyId, actorId: linhas[0]!.actorId, fieldClass: linhas[0]!.fieldClass, purpose: linhas[0]!.purpose },
        { partyId: scene.person.partyId, actorId: gestorId, fieldClass: "NOTIFICATION_LETTER_PERSONAL", purpose: "print_notification_letter" },
      );
      assert.deepEqual(cartaSentinelHits(linhas), [], "o registro de acesso não guarda valor pessoal");

      // 4 — o mesmo DTO, campo a campo, do papel que já recebia a carta completa.
      const doSupervisor = await cartaCall("POST", `${scene.root}/letter`, cartaHeadersFor(tenantId, supervisorId, { role: "legacy_yard_supervisor" }), body);
      assert.equal(doSupervisor.status, 200, doSupervisor.text);
      assert.deepEqual(doSupervisor.json.data, data, "o Gestor recebe a mesma carta do supervisor de pátio");

      // 5 — contrato com o molde: as chaves que o documento consome (NotificationLetter).
      assert.deepEqual(Object.keys(data.recipient).sort(), ["address", "documentNumber", "documentType", "hasAddress", "label", "name", "phone", "roleLabel"]);
      assert.deepEqual(Object.keys(data.recipient.address).sort(), ["city", "complement", "neighborhood", "number", "postalCode", "state", "street"]);

      // 6 (continuação) — para o Gestor, o dado que alimenta cada linha da pessoa está preenchido.
      assert.ok((data.recipient.name ?? "").trim().length > 0, "destinatario-valor tem o dado que o alimenta");
      assert.ok((data.recipient.address?.street ?? "").trim().length > 0, "endereco-valor tem o dado que o alimenta");
    }

    // 7 — controle negativo no mesmo caso: só impound:notify recebe a carta restrita e não abre registro.
    const antesNegativo = cartaAccessLogs(tenantId).length;
    const restrita = await cartaCall("POST", `${scene.root}/letter`, cartaHeadersFor(tenantId, randomUUID(), { permissions: ["impound:notify"] }), { dispatch_id: scene.dispatchId });
    assert.equal(restrita.status, 200, restrita.text);
    assert.equal(restrita.json.data.restricted, true, "sem parties:read_personal a carta é restrita");
    assert.equal(restrita.json.data.recipient.name, null);
    assert.equal(restrita.json.data.recipient.address, null);
    assert.equal(cartaAccessLogs(tenantId).length, antesNegativo, "a carta restrita não registra acesso a dado pessoal");
  } finally {
    await fecharCartaApp();
    cartaReset();
    getMemoryPartyRepositoryForTests().reset();
  }
});
test("T-C11: tabela fixa dos 32 papéis impede qualquer delta lateral", () => {
  assert.equal(DEFAULT_ROLES.length, 32);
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

test("T-FPARTES-R8 e R5/R6: vínculo e escrita de pessoa exigem registro da resposta completa", async (context) => {
  await context.test("R8: falha da trilha impede o vínculo e permite repetir o cadastro", async (subtest) => {
    resetPartyRuntimeForTests();
    resetImpoundRuntimeForTests();
    resetProcessPartyRuntimeForTests();
    const repository = getMemoryPartyRepositoryForTests();
    const tenantId = randomUUID();
    const manager = actor(tenantId, "manager");
    const person = await seed(repository, tenantId, "Pessoa R8");
    const process = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
      tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
      unidentifiedReason: "Vistoria", completedAt: new Date(), actorId: manager.userId,
    });
    const append = repository.accesses.push;
    const restoreAudit = () => { repository.accesses.push = append; };
    subtest.after(restoreAudit);
    repository.accesses.push = () => { throw new Error("access log unavailable"); };
    const service = createMemoryProcessPartyService();
    const body = { role: "OWNER", party_id: person.id };

    await assert.rejects(service.register(manager, process.id, body), { code: "PARTY_ACCESS_LOG_FAILED" });
    assert.equal((await getMemoryProcessPartyRoleRepositoryForTests().listByProcess(tenantId, process.id)).length, 0);
    await assert.rejects(service.register(manager, process.id, {
      role: "PAYER", display_name: "Pessoa nova de R8", document_type: "NONE",
      document_absence_reason: "Não apresentado",
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    }), { code: "PARTY_ACCESS_LOG_FAILED" });
    assert.deepEqual((await repository.list({ tenantId })).map(({ id }) => id), [person.id]);
    restoreAudit();

    const result = await service.register(manager, process.id, body);
    assert.equal(result.party.id, person.id);
    assert.deepEqual(repository.accesses.map(({ partyId, actorId, purpose }) => [partyId, actorId, purpose]),
      [[person.id, manager.userId, "process_party_register"]]);
  });

  await context.test("R5/R6: erro da trilha mantém o cadastro anterior e oculta os dados", async (subtest) => {
    resetPartyRuntimeForTests();
    const repository = getMemoryPartyRepositoryForTests();
    const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
    const tenant = core.createTenant({ name: "Organização R5/R6", modules: ["customers"] });
    const admin = core.createUser({ tenantId: tenant.id, name: "Administração", email: "r5r6@example.invalid", roles: ["tenant_admin"] });
    const person = await seed(repository, tenant.id, "Cadastro anterior");
    const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties`;
    const headers = { "x-tenant-id": tenant.id, "x-user-id": admin.id, "x-role": "tenant_admin", "content-type": "application/json" };
    const create = () => fetch(base, {
      method: "POST", headers, body: JSON.stringify({
        kind: "PERSON", display_name: "Pessoa criada", document_type: "NONE", document_absence_reason: "Não apresentado",
        contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
      }),
    });
    const update = () => fetch(`${base}/${person.id}`, {
      method: "PATCH", headers, body: JSON.stringify({ display_name: "Cadastro corrigido" }),
    });
    const append = repository.accesses.push;
    const restoreAudit = () => { repository.accesses.push = append; };
    subtest.after(restoreAudit);
    repository.accesses.push = () => { throw new Error("access log unavailable"); };
    try {
      const responses = [await create(), await update()];
      assert.deepEqual(responses.map(({ status }) => status), [500, 500]);
      for (const response of responses) {
        const payload = await response.text();
        assert.doesNotMatch(payload, /Pessoa criada|Cadastro corrigido|access log unavailable/);
        assert.equal(JSON.parse(payload).error.reason, "personal_access_not_recorded");
      }
      assert.deepEqual((await repository.list({ tenantId: tenant.id })).map(({ displayName }) => displayName), ["Cadastro anterior"]);
      restoreAudit();

      const created = await create();
      assert.equal(created.status, 201);
      const createdParty = (await created.json()).data;
      assert.equal(createdParty.displayName, "Pessoa criada");
      const updated = await update();
      assert.equal(updated.status, 200);
      assert.equal((await updated.json()).data.displayName, "Cadastro corrigido");
      assert.deepEqual(repository.accesses.map(({ partyId, actorId, purpose }) => [partyId, actorId, purpose]), [
        [createdParty.id, admin.id, "party_create"], [person.id, admin.id, "party_update"],
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      resetPartyRuntimeForTests();
    }
  });

  await context.test("R5/R6: sem permissão para ver dados pessoais, a escrita não registra abertura", async () => {
    const repository = new InMemoryPartyRepository();
    const service = new PartyService(repository);
    const manager = actor(randomUUID(), "manager");
    const ordinary = { ...manager, permissions: manager.permissions.filter((permission) => permission !== "parties:read_personal") };
    const body = {
      kind: "PERSON", display_name: "Cadastro comum", document_type: "NONE", document_absence_reason: "Não apresentado",
      contacts: [{ kind: "PHONE", phone: "11999990000", source: "operator" }],
    };
    const person = await service.create(ordinary, body, "party_create");
    await service.update(ordinary, person.id, { display_name: "Cadastro editado" }, true);
    assert.deepEqual(repository.accesses, []);
  });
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
