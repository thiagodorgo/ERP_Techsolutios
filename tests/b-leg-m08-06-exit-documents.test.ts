import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";

// B-LEG-M08-06 (§7.1) — documentos de saída contra o app REAL em memória (T-U1..T-U16). O backend é a
// autoridade: permissão, guarda por estado, isolamento entre organizações, a máscara de dado pessoal e o
// registro append-only de cada impressão são medidos aqui pela resposta HTTP, nunca por dublê do produto.
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const [
  { createApp },
  { CoreSaasRegistry },
  { MemoryCoreSaasAdapter },
  { InMemoryCoreSaasStore },
  { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests },
  { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests },
  { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests },
  { createMemoryProcessPartyService, resetProcessPartyRuntimeForTests },
  { getMemoryProcessDocumentPrintRepositoryForTests, resetProcessDocumentRuntimeForTests },
  { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests },
  { maskDocument, maskEmail, maskName, maskText },
  { EXIT_DOCUMENT_LABELS },
  { REGISTERABLE_PROCESS_PARTY_ROLES },
] = await Promise.all([
  import("../src/app.js"),
  import("../src/modules/core-saas/services/core-saas.service.js"),
  import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
  import("../src/modules/core-saas/store/core-saas.store.js"),
  import("../src/modules/impound/impound.service.js"),
  import("../src/modules/charging/charge.service.js"),
  import("../src/modules/parties/party.service.js"),
  import("../src/modules/parties/process-party.service.js"),
  import("../src/modules/parties/process-document.service.js"),
  import("../src/modules/release/release.service.js"),
  import("../src/modules/parties/party.dto.js"),
  import("../src/modules/parties/process-document.types.js"),
  import("../src/modules/parties/process-party.types.js"),
]);

const MS_PER_DAY = 86_400_000;
// §2.8 / allowlist: nada de tenant, token, path, bucket, storage key ou base64 em resposta pública.
const ALLOWLIST_PATTERN = /tenant|token|"path"|bucket|storageKey|base64/i;
// §2.8 / A10: as respostas do registro de impressão (201 e listagem) não carregam NENHUM campo de
// pessoa — nome, documento ou contato ficam fora do DTO; só IDs, papel e flags.
const PERSON_FIELD_PATTERN =
  /displayName|tradeName|"document"|documentCountry|phone|email|street|number|complement|neighborhood|city|state|postalCode/i;
// §4.1 — o corpo do 201 (e de cada linha da listagem) tem EXATAMENTE estas 11 chaves.
const PRINT_DTO_KEYS = [
  "documentType",
  "documentTypeLabel",
  "id",
  "partyId",
  "partyRole",
  "partyRoleLabel",
  "partyRoleId",
  "printedAt",
  "printedBy",
  "processId",
  "withPersonalData",
];

// Oráculo INDEPENDENTE (§3.3 do plano): os 14 estados do ERP e o que cada documento aceita. Escrito de
// propósito a partir do plano, não lido do produto — senão a prova seria tautológica.
const ESTADOS = [
  "IN_REMOVAL",
  "RECEPTION",
  "ACTIVE_CUSTODY",
  "RELEASE_IN_PROGRESS",
  "RELEASED_FOR_REPAIR",
  "RELEASED",
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
  "AUCTIONED",
  "AUCTION_CLOSED",
  "DIRECT_RECYCLING",
  "JUDICIAL_HOLD",
  "TRANSFERRED_OUT",
  "CLOSED",
] as const;
const PERMITIDOS: Record<string, readonly string[]> = {
  "transport-authorization": [
    "ACTIVE_CUSTODY",
    "RELEASE_IN_PROGRESS",
    "RELEASED",
    "AUCTION_ELIGIBLE",
    "AUCTION_PREP",
    "LOTTED",
    "AUCTIONED",
    "AUCTION_CLOSED",
  ],
  "driver-term": ["ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"],
  "repair-shop-term": [
    "ACTIVE_CUSTODY",
    "RELEASE_IN_PROGRESS",
    "AUCTION_ELIGIBLE",
    "AUCTION_PREP",
    "LOTTED",
    "RELEASED_FOR_REPAIR",
  ],
};
const DOCUMENTOS = ["transport-authorization", "driver-term", "repair-shop-term"] as const;

type Seed = { tenantA: Tenant; tenantB: Tenant; adminA: User; managerA: User; auditorA: User; adminB: User };
type Api = { baseUrl: string; seed: Seed };
type Who = { tenant: Tenant; user: User; role: string; extra?: Record<string, string> };
type Json = any;

const headers = (who: Who) => ({ "x-tenant-id": who.tenant.id, "x-user-id": who.user.id, "x-role": who.role, ...who.extra });

async function requestJson(
  baseUrl: string,
  route: string,
  options: { method?: string; who?: Who; body?: unknown } = {},
): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...(options.who ? headers(options.who) : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const documentRoute = (processId: string, segment: string) =>
  `/api/v1/impound-processes/${processId}/exit-documents/${segment}`;

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  resetProcessDocumentRuntimeForTests();
  resetReleaseRuntimeForTests();
}

// Sobe o app real (src/app.ts) com o adapter de memória, no padrão de tests/parties/process-party-routes.test.ts.
async function withApi(run: (api: Api) => Promise<void>): Promise<void> {
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização Sintética A", modules: ["customers"] });
  const tenantB = core.createTenant({ name: "Organização Sintética B", modules: ["customers"] });
  const user = (tenant: Tenant, suffix: string, role: string): User =>
    core.createUser({
      tenantId: tenant.id,
      name: `Usuário Sintético ${suffix}`,
      email: `usuario-${suffix.toLowerCase()}@example.invalid`,
      roles: [role],
    });
  const seed: Seed = {
    tenantA,
    tenantB,
    adminA: user(tenantA, "A1", "tenant_admin"),
    managerA: user(tenantA, "G1", "manager"),
    auditorA: user(tenantA, "AU1", "auditor"),
    adminB: user(tenantB, "B1", "tenant_admin"),
  };
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run({ baseUrl, seed });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}

const admin = (api: Api): Who => ({ tenant: api.seed.tenantA, user: api.seed.adminA, role: "tenant_admin" });
const manager = (api: Api): Who => ({ tenant: api.seed.tenantA, user: api.seed.managerA, role: "manager" });
const auditor = (api: Api): Who => ({ tenant: api.seed.tenantA, user: api.seed.auditorA, role: "auditor" });
const adminB = (api: Api): Who => ({ tenant: api.seed.tenantB, user: api.seed.adminB, role: "tenant_admin" });
// #743 (E5.11) pôs parties:read_personal no papel manager do catálogo; o ator do caso mascarado
// preserva a intenção do plano (T-U2/T-U13) pela interseção de x-permissions, mesma costura de
// tests/release-term.test.ts.
const SEM_PESSOAL: Record<string, string> = {
  "x-permissions": ROLE_PERMISSIONS.manager.filter((permission) => permission !== "parties:read_personal").join(","),
};
const maskedManager = (api: Api): Who => ({ ...manager(api), extra: SEM_PESSOAL });

const VEHICLE = {
  vehiclePlate: "SYN0A01",
  vehicleChassis: "9BWZZZ377VT004251",
  vehicleRenavam: "12345678901",
  vehicleBrand: "Marca Sintética",
  vehicleModel: "Modelo Sintético",
  vehicleColor: "Prata",
  vehicleYear: 2019,
  vehicleCategory: "PASSAGEIRO",
};

// Semeia o processo direto no repositório de memória (mesma costura de tests/impound-list.test.ts): a guarda
// por estado é o objeto da prova, e o caminho até cada um dos 14 estados passa por portões de outros blocos.
function seedProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const process = {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    unidentifiedReason: null,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Sintética",
    authorityCaseNumber: "AUTO-SINT-0001",
    incidentReportNumber: "BO-SINT-0001",
    legalBasis: "Art. 271",
    yardId: null,
    custodySeqHead: 0,
    enteredAt: now,
    createdAt: now,
    updatedAt: now,
    ...VEHICLE,
    ...overrides,
  } as ImpoundProcess;
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  return process;
}
async function createParty(api: Api, who: Who, body: Json): Promise<Json> {
  const response = await requestJson(api.baseUrl, "/api/v1/parties", { method: "POST", who, body });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data;
}

// Cadastro de transportador autorizado (M08-07) — é dele que sai a Autorização de Transporte.
async function createTransporter(api: Api, who: Who, name: string, document: string): Promise<Json> {
  const response = await requestJson(api.baseUrl, "/api/v1/parties/authorized-transporters", {
    method: "POST",
    who,
    body: {
      display_name: name,
      document_type: "CPF",
      document,
      contacts: [
        { kind: "PHONE", source: "LEGACY", phone: "11911110000" },
        { kind: "EMAIL", source: "LEGACY", email: "transportador.sintetico@example.invalid" },
        { kind: "ADDRESS", source: "LEGACY", street: "Rua Sintética", number: "10", city: "Cidade Sintética", state: "SP", postal_code: "01001000" },
      ],
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data;
}

async function registerRole(api: Api, who: Who, processId: string, body: Json) {
  return requestJson(api.baseUrl, `/api/v1/impound-processes/${processId}/parties`, { method: "POST", who, body });
}

// Semeia o papel pelo serviço real (a mesma função que a rota chama) quando o caso não é sobre a rota de
// pessoas: 14 estados × 2 papéis passariam a prova pela costura de cadastro, não pelo objeto medido.
const seedingActor = (tenantId: string) =>
  ({
    tenantId,
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["impound:read", "impound:update", "parties:read", "parties:create", "parties:read_personal"],
  }) as never;

function seedRole(tenantId: string, processId: string, body: Json) {
  return createMemoryProcessPartyService().register(seedingActor(tenantId), processId, body);
}

const DRIVER_BODY = {
  role: "DRIVER",
  display_name: "Condutor Sintético",
  document_type: "CPF",
  document: "58401073014",
  contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11944440000" }],
};
const SHOP_BODY = {
  role: "REPAIR_SHOP_CONTACT",
  display_name: "Oficina Sintética",
  document_type: "CNPJ",
  document: "11222333000181",
  contacts: [{ kind: "PHONE", source: "LEGACY", phone: "1135550000" }],
};

function releaseActor(tenantId: string): ReleaseActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "impound:allocate", "release:process", "release:approve", "charging:settle"],
  };
}

// Processo em ACTIVE_CUSTODY pelo caminho REAL (remoção → recepção → custódia), que é o que a saída para
// reparo exige: espelha makeActiveProcess de tests/release-for-repair.test.ts.
async function makeProcessForRelease(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const now = new Date();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: now,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: now, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: now, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId: randomUUID(),
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  return process.id;
}

// Monta o dossiê FOR_REPAIR, aprova e dispara a saída (o processo vai a RELEASED_FOR_REPAIR e o dossiê
// permanece AUTHORIZED = liberação em curso, que é o que o Termo da Oficina mostra).
async function exitForRepair(tenantId: string, processId: string) {
  const release = createMemoryReleaseService();
  const who = releaseActor(tenantId);
  await release.startForRepair(who, processId, {
    repair_deadline: new Date(Date.now() + 30 * MS_PER_DAY).toISOString(),
    recipient_name: "Oficina Sintética",
  });
  await release.approve(who, processId, { authority_reference: "OFICIO-SINT-2026-01" });
  return release.startForRepair(who, processId, {});
}

const accessesOf = (partyId: string) => getMemoryPartyRepositoryForTests().accesses.filter((row) => row.partyId === partyId);
async function printsOf(tenantId: string, processId: string) {
  const result = await getMemoryProcessDocumentPrintRepositoryForTests().listByProcess({ tenantId, processId, limit: 100 });
  return result.rows;
}
const printCount = (tenantId: string, processId: string) =>
  getMemoryProcessDocumentPrintRepositoryForTests().countByProcess(tenantId, processId);

// ── T-U1 · Autorização de Transporte completa para quem pode ver dado pessoal ─────────────────────────
test("T-U1 — Autorização de Transporte: veículo completo e transportador autorizado sem máscara", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const transporter = await createTransporter(api, who, "Transportador Sintético Um", "52998224725");
    const response = await requestJson(
      api.baseUrl,
      `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`,
      { who },
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const data = response.body.data;
    assert.equal(data.documentType, "TRANSPORT_AUTHORIZATION");
    assert.equal(data.documentTypeLabel, EXIT_DOCUMENT_LABELS.TRANSPORT_AUTHORIZATION);
    assert.equal(data.personalData, true);
    assert.equal(data.process.vehiclePlate, "SYN0A01");
    assert.equal(data.process.vehicleChassis, "9BWZZZ377VT004251");
    assert.equal(data.process.vehicleRenavam, "12345678901");
    assert.equal(data.process.vehicleBrand, "Marca Sintética");
    assert.equal(data.process.vehicleModel, "Modelo Sintético");
    assert.equal(data.process.vehicleColor, "Prata");
    assert.equal(data.process.statusLabel, "Custódia ativa");
    assert.equal(data.party.id, transporter.id);
    assert.equal(data.party.displayName, "Transportador Sintético Um");
    assert.equal(data.party.document, "52998224725");
    assert.deepEqual(
      data.party.contacts.filter((contact: Json) => contact.kind === "PHONE").map((contact: Json) => contact.phone),
      ["11911110000"],
    );
    assert.equal(data.release, null);
  });
});

// ── T-U2 · a máscara é decidida NO SERVIDOR e é a mesma função de party.dto.ts ────────────────────────
test("T-U2 — sem parties:read_personal a resposta já sai mascarada do servidor, com as máscaras de party.dto", async () => {
  await withApi(async (api) => {
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const transporter = await createTransporter(api, admin(api), "Transportador Sintético Um", "52998224725");
    const route = `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`;
    // manager SEM parties:read_personal via x-permissions (interseção com o catálogo — costura do
    // #743/E5.11, mesma de tests/release-term.test.ts): tem release:process e impound:read → mascarado.
    const response = await requestJson(api.baseUrl, route, { who: maskedManager(api) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const data = response.body.data;
    assert.equal(data.personalData, false);
    assert.equal(data.party.displayName, maskName("Transportador Sintético Um"));
    assert.equal(data.party.document, maskDocument("52998224725"));
    const phone = data.party.contacts.find((contact: Json) => contact.kind === "PHONE");
    const email = data.party.contacts.find((contact: Json) => contact.kind === "EMAIL");
    const address = data.party.contacts.find((contact: Json) => contact.kind === "ADDRESS");
    assert.equal(phone.phone, maskDocument("11911110000"));
    assert.equal(email.email, maskEmail("transportador.sintetico@example.invalid"));
    assert.equal(address.street, maskText("Rua Sintética"));
    assert.equal(address.city, maskText("Cidade Sintética"));
    assert.equal(address.postalCode, maskDocument("01001000"));
    assert.equal(address.number, null);
    assert.equal(address.state, null);
    // Servir mascarado NÃO grava trilha de acesso a dado pessoal (A11).
    assert.equal(accessesOf(transporter.id).length, 0);
  });
});

// ── T-U13 · trilha de acesso a dado pessoal ───────────────────────────────────────────────────────────
test("T-U13 — dado completo grava 1 acesso por pessoa (purpose exit_document) e mascarado não grava nada", async () => {
  await withApi(async (api) => {
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const transporter = await createTransporter(api, admin(api), "Transportador Sintético Um", "52998224725");
    const route = `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`;
    const full = await requestJson(api.baseUrl, route, { who: admin(api) });
    assert.equal(full.status, 200, JSON.stringify(full.body));
    const logged = accessesOf(transporter.id);
    assert.equal(logged.length, 1);
    assert.equal(logged[0].purpose, "exit_document");
    assert.equal(logged[0].fieldClass, "PERSONAL_DATA");
    assert.equal(logged[0].tenantId, api.seed.tenantA.id);
    // Emitir de novo completa mais um acesso; a leitura mascarada não acrescenta nenhum.
    await requestJson(api.baseUrl, route, { who: admin(api) });
    assert.equal(accessesOf(transporter.id).length, 2);
    await requestJson(api.baseUrl, route, { who: maskedManager(api) });
    assert.equal(accessesOf(transporter.id).length, 2);
  });
});
// ── T-U19 · NG-3 da junta do PR #828 — o registro de quem imprime mascarado ─────────────────────────
test("T-U19 — quem imprime mascarado registra with_personal_data=false (MJ2: true fixo fica vermelho)", async () => {
  await withApi(async (api) => {
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const printed = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, {
      method: "POST",
      who: maskedManager(api),
    });
    assert.equal(printed.status, 201, JSON.stringify(printed.body));
    assert.equal(printed.body.data.withPersonalData, false, "a emissão mascarada não saiu com dado pessoal");
    const rows = await printsOf(tenantId, process.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.withPersonalData, false, "o registro gravado reflete a máscara da emissão");
    const trilhaDaEmissao = accessesOf(rows[0]!.partyId).filter((row) => row.purpose === "exit_document");
    assert.equal(trilhaDaEmissao.length, 0, "emissão mascarada não grava trilha de acesso (o cadastro do papel tem trilha própria, de outro propósito)");
    const full = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, {
      method: "POST",
      who: admin(api),
    });
    assert.equal(full.status, 201, JSON.stringify(full.body));
    assert.equal(full.body.data.withPersonalData, true, "controle positivo: quem tem parties:read_personal registra true");
    const depois = await printsOf(tenantId, process.id);
    assert.equal(depois.length, 2);
    assert.equal(depois.find((row) => row.id === full.body.data.id)!.withPersonalData, true);
  });
});
// ── T-U3 · Termo do Condutor sai do RETRATO do papel ──────────────────────────────────────────────────
test("T-U3 — Termo do Condutor traz o contato do retrato (o cadastro tem outro) e sem papel ativo recusa", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    // Cadastro semeado de propósito com OUTRO telefone: o documento tem de trazer o do retrato.
    await createParty(api, who, {
      kind: "PERSON",
      display_name: "Condutor Sintético",
      document_type: "CPF",
      document: "58401073014",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11933330000" }],
    });
    const registered = await registerRole(api, who, process.id, DRIVER_BODY);
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const response = await requestJson(api.baseUrl, documentRoute(process.id, "driver-term"), { who });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const data = response.body.data;
    assert.equal(data.documentType, "DRIVER_TERM");
    assert.equal(data.documentTypeLabel, EXIT_DOCUMENT_LABELS.DRIVER_TERM);
    assert.equal(data.party.role, "DRIVER");
    assert.equal(data.party.partyRoleId, registered.body.data.id);
    assert.equal(data.party.displayName, "Condutor Sintético");
    assert.deepEqual(
      data.party.contacts.map((contact: Json) => contact.phone),
      ["11944440000"],
    );
    assert.ok(!JSON.stringify(data.party.contacts).includes("11933330000"), "o contato do cadastro não entra no termo");
    // Sem papel DRIVER ativo no processo → 422 PROCESS_PARTY_ROLE_MISSING.
    const empty = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const missing = await requestJson(api.baseUrl, documentRoute(empty.id, "driver-term"), { who });
    assert.equal(missing.status, 422, JSON.stringify(missing.body));
    assert.equal(missing.body.error.code, "PROCESS_PARTY_ROLE_MISSING");
  });
});

// ── T-U4 · Termo da Oficina e a liberação FOR_REPAIR em curso ─────────────────────────────────────────
test("T-U4 — Termo da Oficina traz a liberação FOR_REPAIR em curso e fica null quando não há liberação", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const processId = await makeProcessForRelease(tenantId);
    await seedRole(tenantId, processId, SHOP_BODY);
    const exited = await exitForRepair(tenantId, processId);
    assert.equal(exited.view.release.kind, "FOR_REPAIR");
    const response = await requestJson(api.baseUrl, documentRoute(processId, "repair-shop-term"), { who });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const data = response.body.data;
    assert.equal(data.documentType, "REPAIR_SHOP_TERM");
    assert.equal(data.process.status, "RELEASED_FOR_REPAIR");
    assert.equal(data.process.statusLabel, "Liberado para reparo");
    assert.equal(data.party.role, "REPAIR_SHOP_CONTACT");
    assert.equal(data.release.kind, "FOR_REPAIR");
    assert.equal(data.release.kindLabel, "Saída para reparo");
    assert.equal(data.release.repairDeadline, exited.view.release.repairDeadline?.toISOString());
    assert.ok(data.release.repairDeadline, "o prazo de reparo vem do dossiê real");
    // releasedAt só existe quando o ato de saída o registra; o DTO nunca inventa valor (D-007).
    assert.ok("releasedAt" in data.release);
    assert.equal(
      data.release.releasedAt,
      exited.view.release.releasedAt ? exited.view.release.releasedAt.toISOString() : null,
    );
    // Sem liberação em curso → release null.
    const idle = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, idle.id, SHOP_BODY);
    const idleResponse = await requestJson(api.baseUrl, documentRoute(idle.id, "repair-shop-term"), { who });
    assert.equal(idleResponse.status, 200, JSON.stringify(idleResponse.body));
    assert.equal(idleResponse.body.data.release, null);
  });
});

// ── T-U5 · responsável da oficina sem documento ───────────────────────────────────────────────────────
test("T-U5 — responsável da oficina com documentType NONE não gera o termo (422)", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const registered = await registerRole(api, who, process.id, {
      role: "REPAIR_SHOP_CONTACT",
      display_name: "Oficina Sem Documento",
      document_type: "NONE",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "1136660000" }],
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const response = await requestJson(api.baseUrl, documentRoute(process.id, "repair-shop-term"), { who });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error.code, "REPAIR_SHOP_DOCUMENT_REQUIRED");
    assert.equal(response.body.error.reason, "repair_shop_document_required");
    assert.equal(await printCount(api.seed.tenantA.id, process.id), 0);
  });
});

// ── T-U6 · guardas por estado nos três documentos (de-para do §3.3) ───────────────────────────────────
test("T-U6 — cada estado permitido sai 200 e cada estado recusado sai 409 com o estado na reason", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const transporter = await createTransporter(api, who, "Transportador Sintético Um", "52998224725");
    const routeFor = (processId: string, segment: string) =>
      segment === "transport-authorization"
        ? `${documentRoute(processId, segment)}?party_id=${transporter.id}`
        : documentRoute(processId, segment);
    for (const status of ESTADOS) {
      const process = seedProcess(tenantId, { status: status as ImpoundStatus });
      await seedRole(tenantId, process.id, DRIVER_BODY);
      await seedRole(tenantId, process.id, SHOP_BODY);
      for (const segment of DOCUMENTOS) {
        const response = await requestJson(api.baseUrl, routeFor(process.id, segment), { who });
        if (PERMITIDOS[segment].includes(status)) {
          assert.equal(response.status, 200, `${segment} em ${status} devia ser permitido: ${JSON.stringify(response.body)}`);
        } else {
          assert.equal(response.status, 409, `${segment} em ${status} devia ser recusado: ${JSON.stringify(response.body)}`);
          assert.equal(response.body.error.code, "DOCUMENT_STATUS_NOT_ALLOWED");
          assert.equal(response.body.error.reason, `status_${status.toLowerCase()}`);
        }
      }
    }
    // Os cinco sempre recusados valem para os três documentos (paridade com o velho).
    for (const status of ["IN_REMOVAL", "RECEPTION", "JUDICIAL_HOLD", "DIRECT_RECYCLING", "CLOSED"]) {
      for (const segment of DOCUMENTOS) assert.ok(!PERMITIDOS[segment].includes(status), `${segment} não aceita ${status}`);
    }
    // Entrada não confirmada (o ve_confirmado == 'S' do velho) recusa os três, mesmo em estado permitido.
    const unconfirmed = seedProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: undefined });
    await seedRole(tenantId, unconfirmed.id, DRIVER_BODY);
    await seedRole(tenantId, unconfirmed.id, SHOP_BODY);
    for (const segment of DOCUMENTOS) {
      const response = await requestJson(api.baseUrl, routeFor(unconfirmed.id, segment), { who });
      assert.equal(response.status, 409, `${segment} sem entrada confirmada: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.error.code, "DOCUMENT_STATUS_NOT_ALLOWED");
      assert.equal(response.body.error.reason, "entry_not_confirmed");
    }
  });
});
// ── T-U7 · permissão: emitir exige release:process, listar exige só impound:read ──────────────────────
test("T-U7 — auditor (impound:read, sem release:process) leva 403 na emissão e 200 na lista de impressões", async () => {
  await withApi(async (api) => {
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    const transporter = await createTransporter(api, admin(api), "Transportador Sintético Um", "52998224725");
    const getRoute = `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`;
    const deniedGet = await requestJson(api.baseUrl, getRoute, { who: auditor(api) });
    assert.equal(deniedGet.status, 403, JSON.stringify(deniedGet.body));
    const deniedPost = await requestJson(api.baseUrl, `${documentRoute(process.id, "transport-authorization")}/prints`, {
      method: "POST",
      who: auditor(api),
      body: { party_id: transporter.id },
    });
    assert.equal(deniedPost.status, 403, JSON.stringify(deniedPost.body));
    assert.equal(await printCount(tenantId, process.id), 0, "403 não registra impressão");
    const allowedList = await requestJson(api.baseUrl, documentRoute(process.id, "prints"), { who: auditor(api) });
    assert.equal(allowedList.status, 200, JSON.stringify(allowedList.body));
    assert.deepEqual(allowedList.body.data, []);
    // release:process (manager) emite de verdade: o 403 acima é da permissão, não do estado.
    const allowed = await requestJson(api.baseUrl, getRoute, { who: manager(api) });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  });
});

// ── T-U8 · isolamento entre organizações ──────────────────────────────────────────────────────────────
test("T-U8 — processo ou pessoa de outra organização devolve 404 nas três rotas (nunca 403)", async () => {
  await withApi(async (api) => {
    const tenantId = api.seed.tenantA.id;
    const foreignProcess = seedProcess(api.seed.tenantB.id, { status: "ACTIVE_CUSTODY" });
    const foreignTransporter = await createTransporter(api, adminB(api), "Transportador Sintético B", "30639151060");
    const localProcess = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, localProcess.id, DRIVER_BODY);
    await seedRole(tenantId, localProcess.id, SHOP_BODY);
    for (const route of [
      `${documentRoute(foreignProcess.id, "transport-authorization")}?party_id=${foreignTransporter.id}`,
      documentRoute(foreignProcess.id, "driver-term"),
      documentRoute(foreignProcess.id, "repair-shop-term"),
      documentRoute(foreignProcess.id, "prints"),
    ]) {
      const response = await requestJson(api.baseUrl, route, { who: admin(api) });
      assert.equal(response.status, 404, `${route} devia dar 404: ${JSON.stringify(response.body)}`);
    }
    const deniedPost = await requestJson(api.baseUrl, `${documentRoute(foreignProcess.id, "driver-term")}/prints`, {
      method: "POST",
      who: admin(api),
    });
    assert.equal(deniedPost.status, 404, JSON.stringify(deniedPost.body));
    // party_id de outra organização num processo daqui → 404, e nada é gravado.
    const crossGet = await requestJson(
      api.baseUrl,
      `${documentRoute(localProcess.id, "transport-authorization")}?party_id=${foreignTransporter.id}`,
      { who: admin(api) },
    );
    assert.equal(crossGet.status, 404, JSON.stringify(crossGet.body));
    const crossPost = await requestJson(api.baseUrl, `${documentRoute(localProcess.id, "transport-authorization")}/prints`, {
      method: "POST",
      who: admin(api),
      body: { party_id: foreignTransporter.id },
    });
    assert.equal(crossPost.status, 404, JSON.stringify(crossPost.body));
    assert.equal(await printCount(tenantId, localProcess.id), 0);
    // A organização B enxerga o próprio processo com os mesmos ids.
    const own = await requestJson(
      api.baseUrl,
      `${documentRoute(foreignProcess.id, "transport-authorization")}?party_id=${foreignTransporter.id}`,
      { who: adminB(api) },
    );
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.data.party.id, foreignTransporter.id);
  });
});

// ── T-U9 · conteúdo do registro de impressão ──────────────────────────────────────────────────────────
test("T-U9 — o 201 traz exatamente as chaves do §4.1 e a linha gravada é da organização do ator", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const response = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, {
      method: "POST",
      who,
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual(Object.keys(response.body.data).sort(), [...PRINT_DTO_KEYS].sort());
    const data = response.body.data;
    assert.equal(data.processId, process.id);
    assert.equal(data.documentType, "DRIVER_TERM");
    assert.equal(data.documentTypeLabel, EXIT_DOCUMENT_LABELS.DRIVER_TERM);
    assert.equal(data.partyRole, "DRIVER");
    assert.equal(data.partyRoleLabel, "Condutor");
    assert.equal(data.withPersonalData, true);
    assert.equal(data.printedBy, api.seed.adminA.id);
    assert.ok(data.partyRoleId, "o id do papel vem junto com o papel");
    const stored = await printsOf(tenantId, process.id);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, data.id);
    assert.equal(stored[0].tenantId, tenantId);
    assert.equal(stored[0].documentType, "DRIVER_TERM");
    assert.equal(stored[0].partyRoleId, data.partyRoleId);
  });
});

// ── T-U10 · o POST re-executa as guardas (fail-closed) ────────────────────────────────────────────────
test("T-U10 — registro recusado por estado, por transportador ou por papel não grava nenhuma linha", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const closed = seedProcess(tenantId, { status: "CLOSED" });
    await seedRole(tenantId, closed.id, DRIVER_BODY);
    const byStatus = await requestJson(api.baseUrl, `${documentRoute(closed.id, "driver-term")}/prints`, {
      method: "POST",
      who,
    });
    assert.equal(byStatus.status, 409, JSON.stringify(byStatus.body));
    assert.equal(await printCount(tenantId, closed.id), 0);

    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    const plain = await createParty(api, who, {
      kind: "PERSON",
      display_name: "Pessoa Sem Credenciamento",
      document_type: "CPF",
      document: "26180243034",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11977770000" }],
    });
    const byTransporter = await requestJson(api.baseUrl, `${documentRoute(process.id, "transport-authorization")}/prints`, {
      method: "POST",
      who,
      body: { party_id: plain.id },
    });
    assert.equal(byTransporter.status, 422, JSON.stringify(byTransporter.body));
    assert.equal(byTransporter.body.error.code, "TRANSPORTER_NOT_AUTHORIZED");
    const byRole = await requestJson(api.baseUrl, `${documentRoute(process.id, "repair-shop-term")}/prints`, {
      method: "POST",
      who,
    });
    assert.equal(byRole.status, 422, JSON.stringify(byRole.body));
    assert.equal(byRole.body.error.code, "PROCESS_PARTY_ROLE_MISSING");
    assert.equal(await printCount(tenantId, process.id), 0);
    assert.equal(accessesOf(plain.id).length, 0, "tentativa recusada não grava trilha de acesso");
  });
});

// ── T-U11 · party_id divergente, ausente no transporte e tipo fora da tabela ──────────────────────────
test("T-U11 — party_id de outra pessoa dá 422, transporte sem party_id dá 400 e tipo inválido dá 400", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const other = await createParty(api, who, {
      kind: "PERSON",
      display_name: "Outra Pessoa Sintética",
      document_type: "CPF",
      document: "26180243034",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11977770000" }],
    });
    const mismatch = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}?party_id=${other.id}`, { who });
    assert.equal(mismatch.status, 422, JSON.stringify(mismatch.body));
    assert.equal(mismatch.body.error.code, "PARTY_ROLE_MISMATCH");
    const mismatchPost = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, {
      method: "POST",
      who,
      body: { party_id: other.id },
    });
    assert.equal(mismatchPost.status, 422, JSON.stringify(mismatchPost.body));
    assert.equal(mismatchPost.body.error.code, "PARTY_ROLE_MISMATCH");
    assert.equal(await printCount(tenantId, process.id), 0);

    const noParty = await requestJson(api.baseUrl, documentRoute(process.id, "transport-authorization"), { who });
    assert.equal(noParty.status, 400, JSON.stringify(noParty.body));
    assert.equal(noParty.body.error.code, "DOCUMENT_VALIDATION_ERROR");
    assert.equal(noParty.body.error.reason, "party_id");
    const badUuid = await requestJson(api.baseUrl, `${documentRoute(process.id, "transport-authorization")}?party_id=nao-e-uuid`, { who });
    assert.equal(badUuid.status, 400, JSON.stringify(badUuid.body));
    assert.equal(badUuid.body.error.reason, "party_id");
    const badType = await requestJson(api.baseUrl, documentRoute(process.id, "nota-fiscal"), { who });
    assert.equal(badType.status, 400, JSON.stringify(badType.body));
    assert.equal(badType.body.error.code, "DOCUMENT_VALIDATION_ERROR");
    assert.equal(badType.body.error.reason, "document_type");
  });
});

// ── T-U12 · transportador não autorizado ──────────────────────────────────────────────────────────────
test("T-U12 — pessoa sem o kind, inativa ou fundida não gera a Autorização de Transporte (422)", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    const emit = (partyId: string) =>
      requestJson(api.baseUrl, `${documentRoute(process.id, "transport-authorization")}?party_id=${partyId}`, { who });

    const plain = await createParty(api, who, {
      kind: "PERSON",
      display_name: "Pessoa Sem Credenciamento",
      document_type: "CPF",
      document: "26180243034",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11977770000" }],
    });
    const noKind = await emit(plain.id);
    assert.equal(noKind.status, 422, JSON.stringify(noKind.body));
    assert.equal(noKind.body.error.code, "TRANSPORTER_NOT_AUTHORIZED");

    const inactive = await createTransporter(api, who, "Transportador Sintético Inativo", "30639151060");
    const patched = await requestJson(api.baseUrl, `/api/v1/parties/${inactive.id}`, { method: "PATCH", who, body: { is_active: false } });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const inactiveResponse = await emit(inactive.id);
    assert.equal(inactiveResponse.status, 422, JSON.stringify(inactiveResponse.body));
    assert.equal(inactiveResponse.body.error.code, "TRANSPORTER_NOT_AUTHORIZED");

    const merged = await createTransporter(api, who, "Transportador Sintético Fundido", "58401073014");
    const row = await getMemoryPartyRepositoryForTests().findById(tenantId, merged.id);
    assert.ok(row);
    getMemoryPartyRepositoryForTests().replaceRow({ ...row, canonicalPartyId: plain.id, identityConfidence: "MERGED" });
    const mergedResponse = await emit(merged.id);
    assert.equal(mergedResponse.status, 422, JSON.stringify(mergedResponse.body));
    assert.equal(mergedResponse.body.error.code, "TRANSPORTER_NOT_AUTHORIZED");

    assert.equal(await printCount(tenantId, process.id), 0);
  });
});
// ── T-U14 · listagem das impressões ───────────────────────────────────────────────────────────────────
test("T-U14 — a lista sai em printed_at DESC id DESC, respeita limit e before e não traz nome nenhum", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const created: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, {
        method: "POST",
        who,
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      created.push(response.body.data.id);
    }
    const listRoute = documentRoute(process.id, "prints");
    // Quem só audita (impound:read) lê a lista.
    const all = await requestJson(api.baseUrl, listRoute, { who: auditor(api) });
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(
      all.body.data.map((row: Json) => row.id),
      [...created].reverse(),
    );
    assert.equal(all.body.meta.limit, 20);
    const stamps = all.body.data.map((row: Json) => row.printedAt);
    assert.deepEqual(stamps, [...stamps].sort().reverse(), "printed_at decrescente");
    for (const row of all.body.data) assert.deepEqual(Object.keys(row).sort(), [...PRINT_DTO_KEYS].sort());
    const serialized = JSON.stringify(all.body);
    assert.ok(!serialized.includes("Condutor Sintético"), "o nome da pessoa não entra na lista");
    assert.ok(!serialized.includes("Usuário Sintético"), "o nome de quem imprimiu não entra na lista");
    assert.ok(!serialized.includes("58401073014"), "o documento da pessoa não entra na lista");

    const page1 = await requestJson(api.baseUrl, `${listRoute}?limit=2`, { who: auditor(api) });
    assert.equal(page1.status, 200, JSON.stringify(page1.body));
    assert.deepEqual(
      page1.body.data.map((row: Json) => row.id),
      [created[2], created[1]],
    );
    assert.equal(page1.body.meta.limit, 2);
    assert.ok(page1.body.meta.nextBefore, "a página cheia traz o cursor");
    const page2 = await requestJson(
      api.baseUrl,
      `${listRoute}?limit=2&before=${encodeURIComponent(page1.body.meta.nextBefore)}`,
      { who: auditor(api) },
    );
    assert.equal(page2.status, 200, JSON.stringify(page2.body));
    assert.deepEqual(
      page2.body.data.map((row: Json) => row.id),
      [created[0]],
    );
    assert.equal(page2.body.meta.nextBefore, null);
    const badLimit = await requestJson(api.baseUrl, `${listRoute}?limit=0`, { who: auditor(api) });
    assert.equal(badLimit.status, 400, JSON.stringify(badLimit.body));
    assert.equal(badLimit.body.error.reason, "limit");
    const badBefore = await requestJson(api.baseUrl, `${listRoute}?before=ontem`, { who: auditor(api) });
    assert.equal(badBefore.status, 400, JSON.stringify(badBefore.body));
    assert.equal(badBefore.body.error.reason, "before");
  });
});

// ── T-U18 · NG-2 da junta do PR #828 — cursor composto no mesmo instante ─────────────────────────────
test("T-U18 — 3 impressões no mesmo instante, página de 2: todas aparecem uma vez só seguindo o cursor", async () => {
  await withApi(async (api) => {
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const prints = getMemoryProcessDocumentPrintRepositoryForTests();
    const instant = new Date("2026-12-11T10:00:00.123Z");
    const semeados = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of semeados) {
      prints.seedPrintForTests({
        id,
        tenantId,
        processId: process.id,
        documentType: "DRIVER_TERM",
        partyId: randomUUID(),
        partyRole: "DRIVER",
        partyRoleId: randomUUID(),
        withPersonalData: false,
        printedBy: randomUUID(),
        printedAt: instant,
      });
    }
    const listRoute = documentRoute(process.id, "prints");
    const page1 = await requestJson(api.baseUrl, `${listRoute}?limit=2`, { who: auditor(api) });
    assert.equal(page1.status, 200, JSON.stringify(page1.body));
    assert.equal(page1.body.data.length, 2, "a primeira página vem cheia");
    assert.ok(page1.body.meta.nextBefore, "página cheia traz cursor");
    const page2 = await requestJson(
      api.baseUrl,
      `${listRoute}?limit=2&before=${encodeURIComponent(page1.body.meta.nextBefore)}`,
      { who: auditor(api) },
    );
    assert.equal(page2.status, 200, JSON.stringify(page2.body));
    const vistos = [...page1.body.data, ...page2.body.data].map((row: Json) => row.id);
    assert.deepEqual([...vistos].sort(), [...semeados].sort(), "as 3 impressões do mesmo instante aparecem todas");
    assert.equal(new Set(vistos).size, 3, "nenhuma aparece duas vezes");
    assert.equal(page2.body.meta.nextBefore, null, "a última página não sinaliza próxima");
  });
});

// ── T-U15 · vocabulário registrável de papéis (§3.2) ──────────────────────────────────────────────────
test("T-U15 — REPAIR_SHOP_CONTACT e TRANSPORTER entram no cadastro; RECIPIENT e AUCTION_WINNER continuam fora", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const process = seedProcess(api.seed.tenantA.id, { status: "ACTIVE_CUSTODY" });
    const shop = await registerRole(api, who, process.id, {
      role: "REPAIR_SHOP_CONTACT",
      display_name: "Oficina Sintética",
      document_type: "CNPJ",
      document: "11222333000181",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "1135550000" }],
    });
    assert.equal(shop.status, 201, JSON.stringify(shop.body));
    assert.equal(shop.body.data.role, "REPAIR_SHOP_CONTACT");
    const transporter = await registerRole(api, who, process.id, {
      role: "TRANSPORTER",
      display_name: "Transportador Sintético Papel",
      document_type: "CPF",
      document: "52998224725",
      contacts: [{ kind: "PHONE", source: "LEGACY", phone: "11911110000" }],
    });
    assert.equal(transporter.status, 201, JSON.stringify(transporter.body));
    assert.equal(transporter.body.data.role, "TRANSPORTER");

    for (const role of ["RECIPIENT", "AUCTION_WINNER"]) {
      const denied = await registerRole(api, who, process.id, {
        role,
        display_name: "Papel Sintético",
        document_type: "CPF",
        document: "30639151060",
      });
      assert.equal(denied.status, 400, `${role}: ${JSON.stringify(denied.body)}`);
      assert.equal(denied.body.error.reason, "role");
      const message: string = denied.body.error.message;
      for (const allowed of REGISTERABLE_PROCESS_PARTY_ROLES) {
        assert.ok(message.includes(allowed), `a mensagem lista ${allowed}`);
      }
      assert.equal(message.includes("RECIPIENT"), false, "RECIPIENT não é registrável e não aparece");
      assert.equal(message.includes("AUCTION_WINNER"), false, "AUCTION_WINNER não é registrável e não aparece");
      assert.equal(REGISTERABLE_PROCESS_PARTY_ROLES.length, 7);
    }
    // Os dois papéis recém-liberados alimentam os documentos deste bloco.
    const term = await requestJson(api.baseUrl, documentRoute(process.id, "repair-shop-term"), { who });
    assert.equal(term.status, 200, JSON.stringify(term.body));
    assert.equal(term.body.data.party.role, "REPAIR_SHOP_CONTACT");
  });
});

// ── T-U16 · §2.8 nas três respostas (e na de erro) ────────────────────────────────────────────────────
test("T-U16 — nenhuma resposta nova carrega tenant, token, path, bucket, storage key ou base64", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    await seedRole(tenantId, process.id, SHOP_BODY);
    const transporter = await createTransporter(api, who, "Transportador Sintético Um", "52998224725");
    const bodies: Json[] = [
      (await requestJson(api.baseUrl, `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`, { who })).body,
      (await requestJson(api.baseUrl, documentRoute(process.id, "driver-term"), { who })).body,
      (await requestJson(api.baseUrl, documentRoute(process.id, "repair-shop-term"), { who })).body,
      (await requestJson(api.baseUrl, `${documentRoute(process.id, "driver-term")}/prints`, { method: "POST", who })).body,
      (await requestJson(api.baseUrl, documentRoute(process.id, "prints"), { who })).body,
    ];
    for (const body of bodies) {
      assert.ok(body, "a resposta existe");
      assert.doesNotMatch(JSON.stringify(body), ALLOWLIST_PATTERN);
    }
    // O 201 do registro e a listagem não vazam campo de pessoa (nome, documento, contato) — §2.8/A10.
    assert.doesNotMatch(JSON.stringify(bodies[3]), PERSON_FIELD_PATTERN, "o 201 do registro não carrega campo de pessoa");
    assert.doesNotMatch(JSON.stringify(bodies[4]), PERSON_FIELD_PATTERN, "a listagem de registros não carrega campo de pessoa");
    const missing = await requestJson(api.baseUrl, documentRoute(randomUUID(), "driver-term"), { who });
    assert.equal(missing.status, 404, JSON.stringify(missing.body));
    assert.doesNotMatch(JSON.stringify(missing.body), ALLOWLIST_PATTERN);
    // O registro de impressão não guarda nome, documento nem contato da pessoa (§2.8 / A10).
    const stored = await printsOf(tenantId, process.id);
    assert.equal(stored.length, 1);
    for (const row of stored) {
      assert.doesNotMatch(JSON.stringify(row.partyId), /Condutor/);
      assert.deepEqual(Object.keys(row).sort(), [
        "documentType",
        "id",
        "partyId",
        "partyRole",
        "partyRoleId",
        "printedAt",
        "printedBy",
        "processId",
        "tenantId",
        "withPersonalData",
      ]);
    }
  });
});

// ── T-IMP · molde do sistema velho (EM-GLOBAL-impressos-igual-legado-0512 §3.5, D-DONO-0512-IMPRESSOS-IGUAL-LEGADO) ──
// A-imp: cada um dos três documentos reproduz o molde do velho campo a campo, NA ORDEM, com os mesmos
// títulos e textos fixos. Modelo do velho: PAR/par-patio-entrada-saida.csv:41 (patio-entrada-saida-040 —
// Autorização de Transporte, Termo Condutor e Termo Oficina; pagInicial_Patio.php:1394, :1397, :1400,
// :12393) e PAR/par-vistoria-fotos-docs.csv:25 (vistoria-fotos-docs-024 — ImprimirTermoOficina /
// gerarPDFTermo2, pagInicial_Patio.php:12605-12625); o conteúdo por documento é o do plano §3.4, para o
// qual a emenda remete. T-imp compara a SEQUÊNCIA COMPLETA de campos, títulos e textos fixos do DTO de
// impressão que o servidor entrega à tela — não "contém algumas palavras".
const MOLDE = {
  raiz: ["documentType", "documentTypeLabel", "issuedAt", "personalData", "process", "party", "release"],
  processo: [
    "id",
    "status",
    "statusLabel",
    "vehiclePlate",
    "vehicleUnidentified",
    "unidentifiedReason",
    "vehicleChassis",
    "vehicleRenavam",
    "vehicleBrand",
    "vehicleModel",
    "vehicleColor",
    "vehicleYear",
    "vehicleCategory",
    "originAuthority",
    "authorityCaseNumber",
    "incidentReportNumber",
    "legalBasis",
    "yardId",
    "enteredAt",
  ],
  pessoa: [
    "id",
    "role",
    "roleLabel",
    "partyRoleId",
    "displayName",
    "tradeName",
    "documentType",
    "document",
    "documentCountry",
    "contacts",
  ],
  contato: ["kind", "street", "number", "complement", "neighborhood", "city", "state", "postalCode", "phone", "email"],
  liberacao: ["kind", "kindLabel", "releasedAt", "repairDeadline"],
  titulos: {
    TRANSPORT_AUTHORIZATION: "Autorização de Transporte",
    DRIVER_TERM: "Termo do Condutor",
    REPAIR_SHOP_TERM: "Termo da Oficina",
  },
  papeis: {
    DRIVER: "Condutor",
    REPAIR_SHOP_CONTACT: "Responsável pela oficina",
    TRANSPORTER: "Transportador",
  },
  estados: { ACTIVE_CUSTODY: "Custódia ativa", RELEASED_FOR_REPAIR: "Liberado para reparo" },
} as const;

// Comparação campo a campo e NA ORDEM: raiz, veículo/pátio/ato, pessoa e contatos, liberação e os textos
// fixos (título do documento, rótulo do papel, rótulo do estado e da liberação).
function assertMolde(data: Json, titulo: keyof typeof MOLDE.titulos): void {
  assert.deepEqual(Object.keys(data), [...MOLDE.raiz], `sequência da raiz — ${titulo}`);
  assert.equal(data.documentType, titulo, `código do documento — ${titulo}`);
  assert.equal(data.documentTypeLabel, MOLDE.titulos[titulo], `título fixo — ${titulo}`);
  assert.deepEqual(Object.keys(data.process), [...MOLDE.processo], `sequência de veículo/pátio/ato — ${titulo}`);
  assert.equal(
    data.process.statusLabel,
    MOLDE.estados[data.process.status as keyof typeof MOLDE.estados],
    `rótulo fixo do estado — ${titulo}`,
  );
  assert.deepEqual(Object.keys(data.party), [...MOLDE.pessoa], `sequência da pessoa — ${titulo}`);
  if (data.party.role !== null) {
    assert.equal(
      data.party.roleLabel,
      MOLDE.papeis[data.party.role as keyof typeof MOLDE.papeis],
      `rótulo fixo do papel — ${titulo}`,
    );
  } else {
    assert.equal(data.party.roleLabel, null, `papel ausente sai sem rótulo — ${titulo}`);
  }
  for (const contact of data.party.contacts) {
    assert.deepEqual(Object.keys(contact), [...MOLDE.contato], `sequência do contato — ${titulo}`);
  }
  if (data.release === null) return;
  assert.deepEqual(Object.keys(data.release), [...MOLDE.liberacao], `sequência da liberação — ${titulo}`);
  assert.equal(data.release.kindLabel, "Saída para reparo", `rótulo fixo da liberação — ${titulo}`);
}

test("T-IMP-1 — Autorização de Transporte: sequência de campos, títulos e textos fixos do molde do velho", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    const transporter = await createTransporter(api, who, "Transportador Sintético Um", "52998224725");
    const response = await requestJson(
      api.baseUrl,
      `${documentRoute(process.id, "transport-authorization")}?party_id=${transporter.id}`,
      { who },
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assertMolde(response.body.data, "TRANSPORT_AUTHORIZATION");
    // O veículo sai rebocado: os campos do veículo e do transportador vêm na ordem do velho, e quem
    // figura no documento é o transportador autorizado do cadastro (M08-07).
    assert.deepEqual(
      [
        response.body.data.process.vehiclePlate,
        response.body.data.process.vehicleChassis,
        response.body.data.process.vehicleRenavam,
      ],
      ["SYN0A01", "9BWZZZ377VT004251", "12345678901"],
    );
    assert.deepEqual(
      [response.body.data.party.displayName, response.body.data.party.document],
      ["Transportador Sintético Um", "52998224725"],
    );
    assert.equal(response.body.data.release, null, "o transporte não depende de liberação em curso");
  });
});

test("T-IMP-2 — Termo do Condutor: sequência de campos, títulos e textos fixos do molde do velho", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const process = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, process.id, DRIVER_BODY);
    const response = await requestJson(api.baseUrl, documentRoute(process.id, "driver-term"), { who });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assertMolde(response.body.data, "DRIVER_TERM");
    assert.equal(response.body.data.party.role, "DRIVER");
    assert.deepEqual(
      [response.body.data.party.displayName, response.body.data.party.documentType, response.body.data.party.document],
      ["Condutor Sintético", "CPF", "58401073014"],
    );
    assert.equal(response.body.data.release, null, "o termo do condutor não traz liberação");
  });
});

test("T-IMP-3 — Termo da Oficina: sequência de campos, títulos e textos fixos do molde do velho", async () => {
  await withApi(async (api) => {
    const who = admin(api);
    const tenantId = api.seed.tenantA.id;
    const processId = await makeProcessForRelease(tenantId);
    await seedRole(tenantId, processId, SHOP_BODY);
    const exited = await exitForRepair(tenantId, processId);
    assert.equal(exited.view.release.kind, "FOR_REPAIR");
    const response = await requestJson(api.baseUrl, documentRoute(processId, "repair-shop-term"), { who });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assertMolde(response.body.data, "REPAIR_SHOP_TERM");
    assert.equal(response.body.data.party.role, "REPAIR_SHOP_CONTACT");
    assert.deepEqual(
      [response.body.data.party.displayName, response.body.data.party.documentType, response.body.data.party.document],
      ["Oficina Sintética", "CNPJ", "11222333000181"],
    );
    // O ato que autorizou a saída vem depois da pessoa, na ordem do molde, com o prazo real do dossiê.
    assert.deepEqual(
      [response.body.data.release.kind, response.body.data.release.kindLabel],
      ["FOR_REPAIR", "Saída para reparo"],
    );
    assert.equal(response.body.data.release.repairDeadline, exited.view.release.repairDeadline?.toISOString());
    // Sem ato de reparo em curso o bloco da liberação sai nulo (nada se inventa, D-007) e a sequência dos
    // demais campos não muda.
    const idle = seedProcess(tenantId, { status: "ACTIVE_CUSTODY" });
    await seedRole(tenantId, idle.id, SHOP_BODY);
    const idleResponse = await requestJson(api.baseUrl, documentRoute(idle.id, "repair-shop-term"), { who });
    assert.equal(idleResponse.status, 200, JSON.stringify(idleResponse.body));
    assertMolde(idleResponse.body.data, "REPAIR_SHOP_TERM");
    assert.equal(idleResponse.body.data.release, null);
  });
});
