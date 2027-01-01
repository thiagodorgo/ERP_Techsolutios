// B-LEG-M06-05 (F2) — retirada pelo arrematante na ficha: autorizar, corrigir, ordem judicial e registrar a saída.
// A leitura sai dos DTOs reais do servidor. Arnês: tests/leilao-segregacao.test.tsx.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";

import { toAuctionPickupProjectionDto, toAuctionViewDto } from "../../src/modules/auction/auction.dto";
import type { AuctionPickupState, AuctionView as ServerAuctionView } from "../../src/modules/auction/auction.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuctionPanel } = await import("../src/modules/patios/auction/components/AuctionPanel");
const { AuctionReceiptImportAction } = await import("../src/modules/patios/auction/components/AuctionReceiptImportAction");
const { VehicleDossieView } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { deriveActiveHold } = await import("../src/modules/patios/processes/processes.adapter");
const service = await import("../src/modules/patios/auction/auction.service");
const { auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const at = new Date("2026-12-20T12:00:00.000Z");
const ORG = "org-retirada";
const WINNER = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const THIRD = "33333333-3333-4333-8333-333333333333";
const AUTH_ID = "44444444-4444-4444-8444-444444444444";
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

type Sent = { method: string; path: string; body: unknown };
type Refusal = { status: number; reason: string } | "rede";
type Fake = {
  status: ServerAuctionView["status"];
  pickupState?: AuctionPickupState;
  samePerson?: boolean;
  pickupReplacementBlockedForReader?: boolean;
  accounting?: Record<string, unknown>;
  saleWinner?: ServerAuctionView["saleWinner"];
  parties: unknown[];
  events: { id: string; payload: Record<string, unknown>; occurredAt: string }[];
  registry: unknown[];
  sent: Sent[];
  refuse?: Refusal;
  failRead?: number;
  onWrite?: (sent: Sent) => void;
  documentsStatus?: number;
  documentReads?: string[];
  waitDocuments?: Promise<void>;
  documentsEmpty?: boolean;
};

const person = (partyId: string, name: string, role: string, roleLabel: string) => ({
  id: `papel-${partyId}-${role}`, processId: "proc-1", partyId, role, roleLabel, source: "MANUAL", effectiveAt: at.toISOString(), endedAt: null,
  snapshot: { displayName: name, document: null }, party: { displayName: name, document: null }, recordedByName: null,
});
const OWNER_PERSON = person(OWNER, "Dona do Carro", "OWNER", "Proprietário");

function authorizationState(overrides: Record<string, unknown> = {}, pickedUp = false): AuctionPickupState {
  return {
    versionCount: 1,
    authorization: {
      id: AUTH_ID, tenantId: ORG, processId: "proc-1", soldRound: 1, winnerPartyId: WINNER, collectorPartyId: WINNER, collectorRelationship: null,
      authorizationDocumentReference: null, transport: { modality: "TOWED", plate: "XYZ9K88", carrierName: null }, restrictionAlerts: [], observation: null,
      supersedesId: null, authorizedAt: at, authorizedBy: "autor-interno", termTemplateVersion: "v1", ...overrides,
    },
    pickup: pickedUp ? { id: "saida-1", processExitId: "saida-2", authorizationId: AUTH_ID, pickedUpAt: at, termTemplateVersion: "v1" } : undefined,
  } as unknown as AuctionPickupState;
}

const fake = (overrides: Partial<Fake> = {}): Fake => ({ status: "AUCTION_CLOSED", pickupReplacementBlockedForReader: false, saleWinner: { partyId: WINNER, blockedForReader: false }, parties: [OWNER_PERSON], events: [], registry: [], sent: [], ...overrides });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function installFetch(server: Fake) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname.replace(/^\/api\/v1/, "");
    const method = init?.method ?? "GET";
    if (method === "GET" && path.includes("/documents")) {
      server.documentReads?.push(path);
      await server.waitDocuments;
      if (server.documentsStatus) return json(server.documentsStatus, { error: { message: "recusado" } });
      const document = { processId: "proc-1", documentId: "termo-1", documentType: "AUCTION_COMMITMENT_TERM", version: 3, issuedAt: at.toISOString() };
      if (path.endsWith("/documents")) return json(200, { items: server.documentsEmpty ? [] : [document] });
      const fixture = JSON.parse(readFileSync(new URL("./fixtures/impressos/auction-commitment.json", import.meta.url), "utf8"));
      return json(200, { data: { ...document, payload: { snapshot: fixture.snapshot } } });
    }
    if (path === "/parties/registry/search") return json(200, { data: { rows: server.registry, total: server.registry.length, page: 1, pageSize: 25 } });
    if (method === "GET" && path.endsWith("/auction/accounting")) return json(200, { data: server.accounting ?? { dueCents: 0, currency: "BRL", defaultReceivedOn: "2026-12-20", accountConfigured: false, canReceive: false, receipts: [] } });
    if (method !== "GET") {
      const sent = { method, path, body: JSON.parse(String(init?.body)) };
      server.sent.push(sent);
      if (server.refuse === "rede") throw new TypeError("rede");
      if (server.refuse) return json(server.refuse.status, { error: { code: "AUCTION_CONFLICT", reason: server.refuse.reason, message: "recusado" } });
      server.onWrite?.(sent);
      return json(201, { data: {} });
    }
    if (path.endsWith("/parties") || path.endsWith("/parties/insights")) return json(200, { data: path.endsWith("insights") ? [] : server.parties });
    if (path.endsWith("/auction")) {
      if (server.failRead) return json(server.failRead, { error: { code: "X", reason: "x", message: "x" } });
      const base = { tenantId: ORG, processId: "proc-1", createdAt: at, updatedAt: at };
      const view = {
        attempts: [{ ...base, id: "at-1", roundNumber: 1, outcome: "SOLD", soldAmount: "9000.00", winnerRef: "ARREMATANTE-1", saleNoteReference: "NOTA-1" }],
        edicts: [], strikeCount: 0, maxAttempts: 2, status: server.status, resalePending: false, custodySeq: 9, closeBlockedReason: null, samePersonExceptionAvailable: server.samePerson, saleWinner: server.saleWinner,
        pickupReplacementBlockedForReader: server.pickupReplacementBlockedForReader,
      } as unknown as ServerAuctionView;
      return json(200, { ...toAuctionViewDto(view, false), ...toAuctionPickupProjectionDto(server.pickupState) });
    }
    return json(200, { data: null });
  }) as typeof fetch;
}

const processOf = (server: Fake) => ({
  id: "proc-1", vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1", status: server.status, statusLabel: "Leilão encerrado",
  enteredAt: at.toISOString(), frozenAt: null, originAuthority: "Autoridade municipal", custodySeqHead: 9, createdAt: at.toISOString(), updatedAt: at.toISOString(),
  vehicleChassis: null, vehicleRenavam: null, vehicleBrand: "Fiat", vehicleModel: "Uno", vehicleColor: null, vehicleYear: null,
}) as never;

const OPERATOR = ["impound:read", "impound:transition", "auction:pickup", "parties:read"];
const GRANTED = [...OPERATOR, "auction:pickup_authorization_revoke", "impound:hold"];

async function mount(server: Fake, permissions: string[] = OPERATOR, render?: (context: never) => React.ReactNode) {
  dom.storage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: ORG, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant",
  }));
  installFetch(server);
  const context = { tenantId: ORG, branchId: "fil-1", permissions } as never;
  let refresh = () => {};
  function Host() {
    const [, setTick] = React.useState(0);
    refresh = () => setTick((tick) => tick + 1);
    return h(AuctionPanel, { process: processOf(server), activeHold: deriveActiveHold(server.events as never), context, onDone: () => refresh() });
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, render ? render(context) : h(Host)))))));
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const button = (root: MiniDomNode, name: string) => elements(root, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? text(el).trim()) === name)[0];
const dialogOf = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];

function field(root: MiniDomNode, label: string): MiniDomElement {
  const found = elements(root, (el) => el.localName === "label" && text(el).trim().startsWith(label))[0];
  assert.ok(found, `campo ${label}`);
  return elements(found, (el) => ["input", "select", "textarea"].includes(el.localName))[0];
}

async function press(root: MiniDomNode, name: string) {
  const target = button(root, name);
  assert.ok(target, `botão ${name}`);
  assert.notEqual(propsOf(target).disabled, true, `botão ${name} ligado`);
  await act(async () => target.click());
  await settle();
}

async function fill(root: MiniDomNode, label: string, value: string) {
  await act(async () => (propsOf(field(root, label)).onChange as (event: unknown) => void)({ target: { value, checked: value === "sim" } }));
}

async function submit(root: MiniDomNode) {
  const form = elements(dialogOf(root), (el) => el.localName === "form")[0];
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

async function key(name: string, shiftKey = false) {
  let prevented = false;
  await act(async () => void dom.win.dispatchEvent({ type: "keydown", key: name, shiftKey, preventDefault: () => { prevented = true; } } as never));
  return prevented;
}

test("T-B01 — o serviço envia só os campos do contrato, nunca organização, autor ou hora", async () => {
  const server = fake();
  installFetch(server);
  const context = { tenantId: ORG } as never;
  const extra = { tenantId: "outra", authorizedAt: "2020-01-01", authorizedBy: "x" };
  await service.authorizeAuctionPickup(context, "p/1", { ...extra, winnerPartyId: WINNER, collectorPartyId: THIRD, collectorRelationship: " procurador ", authorizationDocumentReference: "doc 1", transportModality: "TOWED", transportPlate: "ABC1D23", transportCarrierName: " ", observation: "" } as never);
  await service.replaceAuctionPickupAuthorization(context, "p/1", AUTH_ID, { ...extra, winnerPartyId: WINNER, collectorPartyId: WINNER, reason: " errado " } as never);
  await service.recordAuctionPickup(context, "p/1");
  await service.recordAuctionPickup(context, "p/1", " sozinho hoje ");
  assert.deepEqual(server.sent, [
    { method: "POST", path: "/impound-processes/p%2F1/auction/pickup-authorization", body: { winner_party_id: WINNER, collector_party_id: THIRD, collector_relationship: "procurador", authorization_document_reference: "doc 1", transport: { modality: "TOWED", plate: "ABC1D23" } } },
    { method: "POST", path: `/impound-processes/p%2F1/auction/pickup-authorizations/${AUTH_ID}/replace`, body: { winner_party_id: WINNER, collector_party_id: WINNER, reason: "errado" } },
    { method: "POST", path: "/impound-processes/p%2F1/auction/pickup", body: {} },
    { method: "POST", path: "/impound-processes/p%2F1/auction/pickup", body: { same_person_reason: "sozinho hoje" } },
  ]);
});

test("T-B02 — a tela segue o servidor: autorizar, autorizado e retirado", async () => {
  const server = fake({ registry: [{ party: { id: WINNER, displayName: "Comprador Exemplo", document: "***.111" }, processCount: 0, activeProcessCount: 0 }] });
  server.onWrite = ({ path }) => {
    if (path.endsWith("/pickup-authorization")) {
      server.pickupState = authorizationState({ restrictionAlerts: [{ type: "ADMIN", label: "Restrição administrativa", ref: "r1" }] });
      server.parties = [OWNER_PERSON, person(WINNER, "Comprador Exemplo", "AUCTION_WINNER", "Arrematante")];
    } else if (path.endsWith("/pickup")) {
      server.pickupState = authorizationState({}, true);
      server.status = "TRANSFERRED_OUT";
    }
  };
  const screen = await mount(server);
  try {
    assert.equal(button(screen.container, "Registrar retirada"), undefined, "sem autorização não há saída");
    await press(screen.container, "Autorizar retirada");
    const dialog = dialogOf(screen.container);
    await fill(dialog, "Pessoa fora das listas?", "Comprador");
    await press(dialog, "Buscar");
    await fill(dialog, "Arrematante *", WINNER);
    await fill(dialog, "Como sai do pátio", "TOWED");
    await fill(dialog, "Placa do transporte", "xyz9k88");
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1)?.body, { winner_party_id: WINNER, collector_party_id: WINNER, transport: { modality: "TOWED", plate: "XYZ9K88" } });
    assert.equal(dialogOf(screen.container), undefined, "a janela fecha");
    const authorized = text(screen.container);
    assert.match(authorized, /Comprador Exemplo/);
    assert.match(authorized, /XYZ\*+/, "placa mascarada como o servidor manda");
    assert.doesNotMatch(authorized, /XYZ9K88/);
    assert.match(authorized, /Restrição administrativa\. Não impedem a retirada/);
    assert.equal(button(screen.container, "Autorizar retirada"), undefined);
    await press(screen.container, "Registrar retirada");
    assert.equal(propsOf(button(dialogOf(screen.container), "Confirmar retirada")).disabled, true, "sem a conferência, não confirma");
    await fill(dialogOf(screen.container), "Conferi o documento", "sim");
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1), { method: "POST", path: "/impound-processes/proc-1/auction/pickup", body: {} });
    const gone = text(screen.container);
    assert.match(gone, /Retirado pelo arrematante/);
    assert.doesNotMatch(gone, /Leilão indisponível/);
    assert.equal(button(screen.container, "Registrar retirada"), undefined);
    assert.doesNotMatch(gone, /tenant|autor-interno|pickup|AUCTION_/i);
  } finally {
    await screen.unmount();
  }
});

test("T-B04 — a janela prende o foco, fecha com Escape e devolve o foco a quem abriu", async () => {
  const screen = await mount(fake());
  try {
    const opener = button(screen.container, "Autorizar retirada");
    await press(screen.container, "Autorizar retirada");
    const dialog = dialogOf(screen.container);
    assert.ok(dom.doc.activeElement === field(dialog, "Arrematante *"), "o foco entra no primeiro campo");
    assert.match(dialog.getAttribute("class") ?? "", /ui-modal--lg/, "janela em paisagem");
    const stops = elements(dialog, (el) => ["button", "input", "select", "textarea"].includes(el.localName)).filter((el) => propsOf(el).disabled !== true);
    stops.at(-1)!.focus();
    assert.equal(await key("Tab"), true);
    assert.ok(dom.doc.activeElement === stops[0], "foco no lugar certo");
    assert.equal(await key("Tab", true), true);
    assert.ok(dom.doc.activeElement === stops.at(-1), "foco no lugar certo");
    await key("Escape");
    assert.equal(dialogOf(screen.container), undefined);
    assert.ok(dom.doc.activeElement === opener, "foco no lugar certo");
  } finally {
    await screen.unmount();
  }
});

test("T-B05 — carregando, erro, sem permissão e desatualizado", async () => {
  const failing = fake({ failRead: 500 });
  const broken = await mount(failing);
  assert.match(text(broken.container), /Não foi possível carregar o leilão/);
  assert.equal(button(broken.container, "Autorizar retirada"), undefined, "erro não vira retirada por fazer");
  failing.failRead = undefined;
  await press(broken.container, "Tentar novamente");
  assert.ok(button(broken.container, "Autorizar retirada"), "depois de recarregar, a ação volta");
  // Já havia leitura boa: a falha seguinte mantém a tela e avisa.
  failing.failRead = 500;
  failing.refuse = { status: 409, reason: "pickup_authorization_conflict" };
  failing.parties = [person(WINNER, "Comprador Exemplo", "AUCTION_WINNER", "Arrematante")];
  await broken.unmount();
  failing.failRead = undefined;
  const again = await mount(failing);
  try {
    await press(again.container, "Autorizar retirada");
    failing.failRead = 500;
    await submit(again.container);
    assert.match(text(again.container), /Dados desatualizados/);
    assert.ok(dialogOf(again.container), "a janela continua aberta");
  } finally {
    await again.unmount();
  }
  const denied = await mount(fake({ failRead: 403 }));
  try {
    assert.match(text(denied.container), /Sem acesso ao leilão/);
  } finally {
    await denied.unmount();
  }
});

test("T-B06 — sem cada chave a ação some; a recusa do servidor prevalece e não apaga o que foi escrito", async () => {
  for (const missing of ["auction:pickup", "impound:transition"]) {
    for (const pickupState of [undefined, authorizationState()]) {
      const screen = await mount(fake({ pickupState }), GRANTED.filter((permission) => permission !== missing));
      try {
        for (const name of ["Autorizar retirada", "Registrar retirada", "Corrigir autorização"]) assert.equal(button(screen.container, name), undefined, `${name} sem ${missing}`);
      } finally {
        await screen.unmount();
      }
    }
  }
  const plain = await mount(fake({ pickupState: authorizationState() }));
  try {
    assert.ok(button(plain.container, "Registrar retirada"), "quem opera vê a saída");
    for (const name of ["Corrigir autorização", "Registrar ordem judicial"]) assert.equal(button(plain.container, name), undefined, `${name} exige a própria chave`);
  } finally {
    await plain.unmount();
  }
  const held = await mount(fake({ pickupState: authorizationState(), events: [{ id: "e1", payload: { action: "HOLD" }, occurredAt: at.toISOString() }] }));
  try {
    assert.equal(propsOf(button(held.container, "Registrar retirada")).disabled, true, "com ordem ativa a saída fica desligada");
  } finally {
    await held.unmount();
  }
  const server = fake({ parties: [person(WINNER, "Comprador Exemplo", "AUCTION_WINNER", "Arrematante")], refuse: { status: 403, reason: "self_pickup_forbidden" } });
  const refused = await mount(server);
  try {
    await press(refused.container, "Autorizar retirada");
    await fill(dialogOf(refused.container), "Observação", "Chega às 15h");
    await submit(refused.container);
    assert.match(text(dialogOf(refused.container)), /Você registrou este arremate\. A retirada/);
    assert.equal(propsOf(field(dialogOf(refused.container), "Observação")).value, "Chega às 15h");
    server.refuse = { status: 422, reason: "same_person_reason_required" };
    await submit(refused.container);
    assert.ok(field(dialogOf(refused.container), "Você registrou este arremate. Motivo"), "o motivo aparece quando o servidor o pede");
    const before = server.sent.length;
    await submit(refused.container);
    assert.equal(server.sent.length, before, "sem o motivo, nada é enviado");
    server.refuse = "rede";
    await fill(dialogOf(refused.container), "Você registrou este arremate. Motivo", "Não há outro gestor hoje");
    await submit(refused.container);
    assert.equal((server.sent.at(-1)?.body as { same_person_reason?: string }).same_person_reason, "Não há outro gestor hoje");
    assert.match(text(dialogOf(refused.container)), /Não foi possível confirmar se a ação foi gravada/);
  } finally {
    await refused.unmount();
  }
});

test("T-B06 — toda recusa da retirada tem frase própria, sem código", () => {
  const generic = new Set([409, 422, 403, 404].map((status) => auctionActionErrorMessage("razao_inexistente", status)));
  for (const reason of [
    "pickup_authorization_conflict", "pickup_requires_auction_closed", "pickup_sale_missing", "pickup_payment_unconfirmed", "pickup_winner_mismatch", "pickup_party_inactive",
    "pickup_authorization_missing", "pickup_role_inconsistent", "pickup_judicial_order_active", "pickup_already_recorded", "pickup_already_departed", "pickup_authorization_superseded",
    "pickup_revoke_grant_required", "self_revocation_forbidden", "same_person_reason_required", "replacement_reason_required", "replacement_reason_too_long", "winner_party_required",
    "winner_party_invalid", "collector_party_required", "collector_party_invalid", "collector_relationship_required", "collector_relationship_too_long", "authorization_document_required",
    "authorization_document_reference_too_long", "collector_document_required", "transport_invalid", "transport_modality_invalid", "transport_plate_too_long", "transport_carrier_name_too_long",
    "observation_too_long", "party_not_found", "permission_required", "exit_blocked_by_renajud",
  ]) {
    const message = auctionActionErrorMessage(reason, 409);
    assert.ok(!generic.has(message), reason);
    assert.doesNotMatch(message, /_|tenant/i);
  }
});

test("T-B07 — a ficha do veículo abre a retirada na aba Leilão, com a ordem lida da custódia, e preserva as abas", async () => {
  const server = fake({ pickupState: authorizationState(), events: [{ id: "e1", payload: { action: "HOLD" }, occurredAt: at.toISOString() }] });
  const noop = () => {};
  const screen = await mount(server, OPERATOR, (context) => h(VehicleDossieView, {
    canRead: true, loading: false, error: null, notFound: false, process: processOf(server), events: server.events as never, verify: null, inspection: null, yardName: "Pátio", currentSpot: null,
    statement: null, statementLoading: false, statementError: null, statementDenied: false, canCreateCharge: false, canTransition: false, canReadChecklist: false, checklistRuns: [],
    checklistLoading: false, checklistError: null, checklistDenied: false, historyItems: [], historyLoading: false, historyError: null, context, activeTab: "auction", onTabChange: noop,
    onReload: noop, onReloadStatement: noop, onReloadChecklist: noop, onReloadHistory: noop, onReloadAll: noop, onLaunchCharge: noop, onPrint: noop, printReady: true,
  }));
  try {
    assert.equal(elements(screen.container, (el) => el.getAttribute("role") === "tab").length, 8);
    assert.match(text(screen.container), /Retirada pelo arrematante/);
    assert.match(text(screen.container), /Ordem judicial ativa/);
  } finally {
    await screen.unmount();
  }
});

test("T-B08 — o proprietário nunca é apresentado como arrematante", async () => {
  const screen = await mount(fake());
  try {
    await press(screen.container, "Autorizar retirada");
    const winner = field(dialogOf(screen.container), "Arrematante *");
    assert.equal(propsOf(winner).value, "", "ninguém vem escolhido");
    assert.deepEqual(winner.options.map((option) => text(option)), ["Escolha a pessoa", "Dona do Carro · Proprietário"]);
    assert.equal(propsOf(button(dialogOf(screen.container), "Autorizar retirada")).disabled, true);
  } finally {
    await screen.unmount();
  }
});

test("T-B09 — corrigir, registrar e levantar a ordem judicial; o erro mantém a última versão", async () => {
  const server = fake({
    pickupState: authorizationState(),
    parties: [OWNER_PERSON, person(WINNER, "Comprador Exemplo", "AUCTION_WINNER", "Arrematante"), person(THIRD, "Procuradora Exemplo", "ATTORNEY", "Procurador")],
  });
  const screen = await mount(server, GRANTED);
  try {
    // Correção: exige motivo; terceiro exige relação e documento.
    await press(screen.container, "Corrigir autorização");
    await fill(dialogOf(screen.container), "Quem retira", THIRD);
    await fill(dialogOf(screen.container), "Relação com o arrematante", "procuradora");
    await fill(dialogOf(screen.container), "Documento da autorização", "procuração 1");
    assert.equal(propsOf(button(dialogOf(screen.container), "Salvar correção")).disabled, true, "sem motivo não salva");
    await fill(dialogOf(screen.container), "Motivo da correção", "Pessoa trocada");
    server.refuse = { status: 403, reason: "self_revocation_forbidden" };
    await submit(screen.container);
    assert.match(text(dialogOf(screen.container)), /A correção precisa ser feita por outra pessoa/);
    assert.match(text(screen.container), /O próprio arrematante/, "a versão em vigor continua na tela");
    server.refuse = undefined;
    server.onWrite = () => { server.pickupState = { ...authorizationState({ collectorPartyId: THIRD, collectorRelationship: "procuradora", authorizationDocumentReference: "procuração 1", supersedesId: "a0" }), versionCount: 2 } as AuctionPickupState; };
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1), {
      method: "POST", path: `/impound-processes/proc-1/auction/pickup-authorizations/${AUTH_ID}/replace`,
      body: { winner_party_id: WINNER, collector_party_id: THIRD, collector_relationship: "procuradora", authorization_document_reference: "procuração 1", transport: { modality: "TOWED" }, reason: "Pessoa trocada" },
    });
    assert.match(text(screen.container), /2ª, corrigida/);
    assert.equal((dom.doc.activeElement as MiniDomElement).getAttribute("data-painel"), "retirada-arrematante", "depois de gravar, o foco vai ao cartão");

    // Ordem judicial: registrar desliga a saída; levantar liga de novo.
    assert.equal(propsOf(button(screen.container, "Registrar retirada")).disabled, false);
    server.onWrite = () => { server.events = [{ id: "e1", payload: { action: "HOLD" }, occurredAt: at.toISOString() }]; };
    await press(screen.container, "Registrar ordem judicial");
    assert.ok(dom.doc.activeElement === field(dialogOf(screen.container), "Fundamento da ordem"), "foco no lugar certo");
    await fill(dialogOf(screen.container), "Fundamento da ordem", " Processo 1 ");
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1), { method: "POST", path: "/impound-processes/proc-1/hold", body: { foundation: "Processo 1" } });
    assert.equal(propsOf(button(screen.container, "Registrar retirada")).disabled, true);
    server.onWrite = () => { server.events = [...server.events, { id: "e2", payload: { action: "HOLD_RELEASE" }, occurredAt: at.toISOString() }]; };
    await press(screen.container, "Levantar ordem judicial");
    await fill(dialogOf(screen.container), "Motivo do levantamento", "Ordem cumprida");
    await fill(dialogOf(screen.container), "Documento que levanta", "Ofício 9");
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1), { method: "POST", path: "/impound-processes/proc-1/hold/release", body: { reason: "Ordem cumprida", document_reference: "Ofício 9" } });
    assert.equal(propsOf(button(screen.container, "Registrar retirada")).disabled, false);
  } finally {
    await screen.unmount();
  }
});

test("L16b — correção usa a janela irmã e some sem a permissão da rota", async () => {
  const ordinary = await mount(fake());
  try { assert.equal(button(ordinary.container, "Corrigir arrematante"), undefined); }
  finally { await ordinary.unmount(); }
  const server = fake({ parties: [person(WINNER, "Comprador Exemplo", "AUCTION_WINNER", "Arrematante")] });
  const screen = await mount(server, [...OPERATOR, "auction:record_result"]);
  try {
    await press(screen.container, "Corrigir arrematante");
    await fill(dialogOf(screen.container), "Arrematante correto *", WINNER);
    await fill(dialogOf(screen.container), "Motivo da correção *", " Conferência do documento ");
    await submit(screen.container);
    assert.deepEqual(server.sent.at(-1), { method: "POST", path: "/impound-processes/proc-1/auction/winner", body: { winner_party_id: WINNER, reason: "Conferência do documento" } });
    assert.equal(dialogOf(screen.container), undefined);
    assert.match(text(screen.container), /Arrematante corrigido/);
  } finally { await screen.unmount(); }
});

test("L16b — quem informou a pessoa vigente não vê ações de autorizar, trocar ou entregar", async () => {
  const screen = await mount(fake({ pickupState: authorizationState(), saleWinner: { partyId: WINNER, blockedForReader: true } }), GRANTED);
  try {
    for (const name of ["Autorizar retirada", "Registrar retirada", "Corrigir autorização"]) assert.equal(button(screen.container, name), undefined);
    assert.match(text(screen.container), /Você registrou o arrematante vigente/);
  } finally { await screen.unmount(); }
});

test("L19 — corrigir autorização exige outra pessoa confirmada pelo servidor", async () => {
  for (const blocked of [true, undefined, false]) {
    const server = fake({ pickupState: authorizationState(), pickupReplacementBlockedForReader: blocked });
    const screen = await mount(server, GRANTED);
    try {
      assert.equal(Boolean(button(screen.container, "Corrigir autorização")), blocked === false);
      assert.ok(button(screen.container, "Registrar retirada"));
      assert.equal(server.sent.length, 0);
    } finally { await screen.unmount(); }
  }
});

test("L15 — entrada em massa segue as permissões da rota e preserva os dados na recusa", async () => {
  const hidden = await mount(fake(), OPERATOR, (context) => h(AuctionReceiptImportAction, { context }));
  try { assert.equal(button(hidden.container, "Recebimentos de AR"), undefined); }
  finally { await hidden.unmount(); }
  const server = fake({ refuse: { status: 403, reason: "permission_required" } });
  const screen = await mount(server, ["impound:read", "impound:notify"], (context) => h(AuctionReceiptImportAction, { context }));
  try {
    await press(screen.container, "Recebimentos de AR");
    const input = "ABC1D23;AR-1;20/12/2026;Entregue";
    await fill(dialogOf(screen.container), "Dados dos avisos", input);
    await submit(screen.container);
    const sent = server.sent.at(-1)!;
    assert.equal(sent.path, "/auction-receipt-imports");
    assert.deepEqual((sent.body as { rows: unknown[] }).rows, [{ plate: "ABC1D23", ar_number: "AR-1", returned_at: "2026-12-20T12:00:00-03:00", result: "DELIVERED", note: "" }]);
    assert.match(text(dialogOf(screen.container)), /Você não tem permissão/);
    assert.equal(propsOf(field(dialogOf(screen.container), "Dados dos avisos")).value, input);
  } finally { await screen.unmount(); }
});


test("L17: ficha mostra o saldo do servidor e envia repasse sem calcular a divida na tela", async () => {
  const hidden = await mount(fake(), OPERATOR);
  try { assert.equal(button(hidden.container, "Registrar repasse"), undefined); }
  finally { await hidden.unmount(); }
  const money = ["impound:read", "impound:transition", "charging:read", "charging:settle"];
  const server = fake({ refuse: { status: 403, reason: "permission_required" }, accounting: { dueCents: 66667, currency: "BRL", defaultReceivedOn: "2026-12-20", accountConfigured: true, canReceive: true, receipts: [] } });
  const screen = await mount(server, money);
  try {
    assert.match(text(screen.container), /666,67/);
    await press(screen.container, "Registrar repasse");
    await fill(dialogOf(screen.container), "Referência da prestação", "PRESTACAO-1");
    await fill(dialogOf(screen.container), "Valor recebido", "333,33");
    await submit(screen.container);
    const sent = server.sent.at(-1)!;
    assert.equal(sent.path, "/impound-processes/proc-1/auction/accounting");
    const input = sent.body as Record<string, unknown>;
    assert.equal(input.received_cents, 33333);
    assert.equal(input.statement_reference, "PRESTACAO-1");
    assert.equal(input.received_at, "2026-12-20");
    assert.equal(Reflect.get(input, "debt_before_cents"), undefined);
    assert.equal(Reflect.get(input, "remaining_debt_cents"), undefined);
    assert.equal(propsOf(field(dialogOf(screen.container), "Valor recebido")).value, "333,33");
  } finally { await screen.unmount(); }
});

test("sem arrematante confirmado as acoes de retirada ficam ocultas", async () => {
  const screen = await mount(fake({ saleWinner: undefined }), [...GRANTED, "auction:record_result"]);
  try {
    for (const name of ["Autorizar retirada", "Registrar retirada", "Corrigir autoriza\u00e7\u00e3o"]) assert.equal(button(screen.container, name), undefined);
    assert.ok(button(screen.container, "Corrigir arrematante"));
  } finally { await screen.unmount(); }
});

const TERM_READER = ["impound:read", "parties:read_personal", "reports:money:read"];

test("gtermo T-1: retirada abre o compromisso emitido na versão exata, sem exigir permissão de operar", async () => {
  const server = fake({ documentReads: [] });
  const screen = await mount(server, TERM_READER);
  try {
    await press(screen.container, "Termo de compromisso");
    assert.equal(dialogOf(screen.container)?.getAttribute("aria-label"), "Termo de compromisso");
    assert.equal(elements(screen.container, (el) => el.getAttribute("data-auction-term-sheet") !== null).length, 1);
    assert.deepEqual(server.documentReads, ["/impound-processes/proc-1/documents", "/impound-processes/proc-1/documents/termo-1/versions/3"]);
    assert.equal(server.sent.length, 0, "abrir não emite nem grava termo");
    await press(screen.container, "Fechar");
    assert.equal(dialogOf(screen.container), undefined);
  } finally { await screen.unmount(); }
});

test("gtermo T-2: cada permissão ausente oculta o botão e não consulta documentos", async () => {
  for (const missing of TERM_READER) {
    const server = fake({ documentReads: [] });
    const screen = await mount(server, TERM_READER.filter((permission) => permission !== missing));
    try {
      assert.equal(button(screen.container, "Termo de compromisso"), undefined, missing);
      assert.deepEqual(server.documentReads, [], missing);
    } finally { await screen.unmount(); }
  }
});

test("gtermo T-3: erro na lista permite tentar de novo e recusa do servidor mostra sem acesso", async () => {
  const server = fake({ documentsStatus: 500, documentReads: [] });
  const screen = await mount(server, TERM_READER);
  try {
    assert.match(text(screen.container), /Não foi possível carregar os termos/);
    server.documentsStatus = undefined;
    await press(screen.container, "Tentar de novo");
    assert.ok(button(screen.container, "Termo de compromisso"));
    server.documentsStatus = 403;
    await press(screen.container, "Termo de compromisso");
    assert.match(text(dialogOf(screen.container)), /Acesso não permitido/);
    assert.equal(elements(screen.container, (el) => el.getAttribute("data-auction-term-sheet") !== null).length, 0);
  } finally { await screen.unmount(); }
});

test("gtermo T-4: coleção mostra carregamento, vazio e acesso recusado sem criar documento", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const server = fake({ waitDocuments: waiting, documentsEmpty: true });
  const screen = await mount(server, TERM_READER);
  try {
    assert.equal(elements(screen.container, (el) => el.getAttribute("aria-label") === "Carregando os termos de compromisso").length, 1);
    await act(async () => { release(); await waiting; });
    assert.match(text(screen.container), /Nenhum termo de compromisso emitido/);
    assert.equal(button(screen.container, "Termo de compromisso"), undefined);
    assert.deepEqual(server.sent, []);
  } finally { release(); await screen.unmount(); }
  const denied = await mount(fake({ documentsStatus: 403 }), TERM_READER);
  try {
    assert.match(text(denied.container), /Acesso não permitido/);
    assert.equal(button(denied.container, "Termo de compromisso"), undefined);
    assert.equal(button(denied.container, "Tentar de novo"), undefined);
  } finally { await denied.unmount(); }
});

test("gtermo T-5: termo fica na retirada após a venda consumada, inclusive após a saída", async () => {
  const beforeSale = fake({ status: "AUCTIONED", documentReads: [] });
  const before = await mount(beforeSale, TERM_READER);
  try {
    assert.equal(button(before.container, "Termo de compromisso"), undefined);
    assert.deepEqual(beforeSale.documentReads, []);
  } finally { await before.unmount(); }
  const afterPickup = await mount(fake({ pickupState: authorizationState({}, true) }), TERM_READER);
  try {
    assert.ok(button(afterPickup.container, "Termo de compromisso"));
    await press(afterPickup.container, "Termo de compromisso");
    assert.equal(dialogOf(afterPickup.container)?.getAttribute("aria-label"), "Termo de compromisso");
  } finally { await afterPickup.unmount(); }
});
