import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import { fixtureNavigationMenu as getMockNavigationMenu } from "./helpers/fixture-menu";
// Ensaio de 02/01 (D11, D12, D13, D15, D21, D22): a liberação diz o que já foi informado, conta a forma de saída como
// pendência, trava a quitação sem valor a receber e confirma a saída. Painel REAL com os provedores; só o fetch é dublê.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { releaseActionErrorMessage } = await import("../src/modules/patios/release/release.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

// ── Servidor de mentira COM estado: a única borda trocada é o fetch. Dados fictícios. ─────────────────────────
const PID = "550e8400-e29b-41d4-a716-446655440000";
const BASE = `/impound-processes/${PID}/release`;
const TODAY = "2026-12-22";
type Vehicle = { id: string; plate: string; kind: string; isActive: boolean; authorizedUntil: string | null };
const vehicle = (plate: string, authorizedUntil: string | null, extra: Partial<Vehicle> = {}): Vehicle => ({ id: `v-${plate}`, plate, kind: "RAMPA", isActive: true, authorizedUntil, ...extra });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });
const PEOPLE = [
  { id: "r1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, snapshot: { displayName: "Pessoa Um", document: "***001" } },
  { id: "r2", partyId: "party-2", role: "DRIVER", roleLabel: "Condutor", endedAt: null, snapshot: { displayName: "Pessoa Dois", document: "***002" } },
];
const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: "Pessoa Um", recipientPartyId: "party-1",
  recipientRelationship: "OWNER", invoiceRecipientRole: "OWNER", transportMode: null, carrierPlate: null, recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo",
  releasedAt: null, repairDeadline: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
  version: "rel-1:1",
};
type Server = {
  release: Record<string, unknown>;
  vehicles: Vehicle[];
  calls: string[];
  bodies: { path: string; body: Record<string, unknown> }[];
  checkFails: boolean;
  listFails: boolean;
  releaseStatus: number;
  consume: () => Response;
  holdCheck: Map<string, Promise<void>>;
};
let allowedScreens: string[] = [];
function serve(release: Record<string, unknown> = {}, vehicles: Vehicle[] = []): Server {
  const server: Server = {
    release: { ...RELEASE, ...release },
    vehicles,
    calls: [],
    bodies: [],
    checkFails: false,
    listFails: false,
    releaseStatus: 200,
    holdCheck: new Map(),
    consume: () => json(200, { data: { ...server.release, status: "COMPLETED" }, checks: [] }),
  };
  const checkOf = (plate: string) => {
    const rows = server.vehicles.filter((item) => item.isActive && item.plate === plate);
    const best = rows.map((item) => item.authorizedUntil ?? "").sort().at(-1);
    if (best === undefined) return { registered: false, authorized: false, authorizedUntil: null, reason: "not_registered" };
    if (!best) return { registered: true, authorized: false, authorizedUntil: null, reason: "authorization_missing" };
    const ok = best >= TODAY;
    return { registered: true, authorized: ok, authorizedUntil: `${best}T23:59:59.999-03:00`, reason: ok ? null : "authorization_expired" };
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
    const path = url.pathname;
    if (method === "GET" && path === "/navigation/menu") return json(200, { data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: allowedScreens } });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    server.calls.push(`${method} ${path}${url.search}`);
    if (method !== "GET") server.bodies.push({ path, body });
    if (path === BASE) return server.releaseStatus === 200 ? json(200, { data: server.release, checks: [], approval: APPROVAL }) : refuse(server.releaseStatus, server.releaseStatus === 404 ? "release_not_found" : "x");
    if (path.endsWith("/legacy-billed-period")) return json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
    if (path === `/impound-processes/${PID}/parties`) return json(200, { data: PEOPLE });
    if (path === `/impound-processes/${PID}/parties/insights`) return json(200, { data: [] });
    if (path === `${BASE}/carrier-check`) {
      const plate = url.searchParams.get("plate") ?? "";
      const answer = checkOf(plate);
      await server.holdCheck.get(plate);
      return server.checkFails ? refuse(503, "unavailable") : json(200, { data: answer });
    }
    if (path === `${BASE}/transport`) {
      server.release = { ...server.release, transportMode: body.transport_mode, carrierPlate: body.carrier_plate ?? null };
      return json(200, { data: server.release });
    }
    if (path === `${BASE}/recipient`) {
      const next: Record<string, unknown> = { ...server.release };
      for (const [key, value] of Object.entries(body)) next[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
      server.release = next;
      return json(200, { data: next });
    }
    if (path === `${BASE}/approve`) {
      server.release = { ...server.release, authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
      return json(200, { data: server.release });
    }
    if (path === `${BASE}/consume`) return server.consume();
    if (path === "/provider-vehicles") {
      if (server.listFails) return refuse(503, "unavailable");
      const items = server.vehicles.filter((item) => item.plate.includes(url.searchParams.get("search") ?? ""));
      return json(200, { data: { items, pagination: { limit: 50, offset: 0, total: items.length } } });
    }
    if (path.startsWith("/provider-vehicles/") && method === "PATCH") {
      const found = server.vehicles.find((item) => item.id === path.split("/")[2]);
      if (!found) return refuse(404, "not_found");
      found.authorizedUntil = String(body.authorizedUntil);
      return json(200, { data: found });
    }
    return refuse(404, "not_found");
  }) as typeof fetch;
  return server;
}

const PROCESS = {
  id: PID, vehiclePlate: "FIC1A23", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
  sealNumber: "LAC-17", vehicleChassis: "9XXEXEMPLO0000001", vehicleRenavam: "00000000000", removalDocumentNumber: "DR-451", uopName: "UOP Exemplo",
};
const line = (settledAt: string | null) => ({
  id: "l1", kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: null, description: "Remoção", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00",
  currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt,
});
const statementWith = (settledAt: string | null) => ({
  processId: PID, currency: "BRL", lines: [line(settledAt)], subtotals: [], total: "150.00", cap: null, asOf: "2026-12-22T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
});
const PAID = statementWith("2026-12-22T11:00:00.000Z");

const OPERATOR = ["impound:read", "impound:transition", "release:process", "release:approve", "parties:read_personal"];

async function mount(permissions: readonly string[], options: { process?: Record<string, unknown>; statement?: unknown } = {}) {
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", role: "operator", permissions, enabledModules: [], scope: "tenant" }),
  );
  allowedScreens = permissions.filter((key) => key.startsWith("screen:"));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const statement = ("statement" in options ? options.statement : PAID) as never;
  const draw = async (process: Record<string, unknown> = {}) => {
    const panel = h(LiberacaoPanel, { process: { ...PROCESS, ...process } as never, statement, context: {}, onDone: () => undefined });
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
    await settle();
  };
  await draw(options.process);
  return {
    rerender: draw,
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byId = (root: MiniDomNode, id: string) => all(root, (el) => el.getAttribute("id") === id)[0];
const section = (root: MiniDomNode, name: string) => all(root, (el) => el.getAttribute("data-liberacao-secao") === name)[0];
const button = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label))[0];
const gateRow = (root: MiniDomNode, key: string) => all(root, (el) => el.getAttribute("data-row-key") === key)[0];
const disabled = (el: MiniDomElement | undefined) => {
  assert.ok(el, "controle esperado na tela");
  return Boolean(propsOf(el).disabled);
};
// O documento guardado que a autorização da saída exige (B-SUPERVISOR-AUTORIZA-SAIDA).
const APPROVAL = { documentType: "oficio", documents: [{ id: "doc-1", documentType: "oficio", uploadedAt: "2026-12-20T10:00:00.000Z", uploadedByName: null }], checkedLegacy: false, samePersonReason: null };
async function fillApproval(root: MiniDomNode) {
  const change = async (el: MiniDomElement | undefined, value: string) => {
    assert.ok(el, "campo da autorização");
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
  };
  await change(all(root, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).name === "release-document")[0], "doc-1");
  await change(byId(root, "release-authority-reference"), "OF-1");
  await settle();
}
async function click(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}

const card = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && (el.getAttribute("class") ?? "").includes("pat-kpi") && text(el).includes(label))[0];
const focusedTitle = () => text(dom.doc.activeElement);
const rows = (root: MiniDomNode) => all(root, (el) => el.getAttribute("data-row-key") !== null);
const details = (root: MiniDomNode) => all(root, (el) => el.getAttribute("class") === "pat-ab-detail-row");
async function key(el: MiniDomElement, name: string) {
  let prevented = false;
  await act(async () => (propsOf(el).onKeyDown as (event: unknown) => void)({ key: name, preventDefault: () => (prevented = true) }));
  await settle();
  return prevented;
}

const WITH_AMOUNTS = [...OPERATOR, "charging:read", "screen:impound_charges"];

test("D11 quem retira digitado na abertura aparece como já informado, e a nota diz onde cadastrar a pessoa", async () => {
  const people = PEOPLE.splice(0);
  serve({ recipientPartyId: null });
  const typed = await mount(WITH_AMOUNTS);
  const card = text(section(typed.container, "quem-retira"));
  assert.match(card, /Já informado na abertura: Pessoa Um\./);
  assert.doesNotMatch(card, /Registre a pessoa no cartão/);
  assert.match(card, /A nota precisa de uma pessoa cadastrada: inclua no cartão Pessoas do processo, nesta ficha\./);
  await typed.unmount();
  serve({ recipientPartyId: null, recipientName: null });
  const empty = await mount(WITH_AMOUNTS);
  assert.match(text(section(empty.container, "quem-retira")), /Registre a pessoa no cartão Pessoas do processo antes de indicar quem retira/);
  await empty.unmount();
  PEOPLE.push(...people);
});

test("D12 forma de saída entra na lista e no contador, sem travar a conclusão", async () => {
  serve({ recipientPhone: null });
  const view = await mount(WITH_AMOUNTS, { statement: statementWith(null) });
  assert.match(text(card(view.container, "Pendências")), /^4/, "débitos, autoridade, contato e forma de saída");
  const row = gateRow(view.container, "transport_mode_missing");
  assert.match(text(row), /Forma de saída.*Pendente/);
  await click(row, "linha da forma de saída");
  await click(button(view.container, "Ir para a seção: Forma de saída"), "Ir para a seção");
  assert.equal(text(dom.doc.activeElement), "Como o veículo sai");
  assert.match(text(card(view.container, "Quem retira e como sai")), /falta: telefone e rua de quem retira; forma de saída/);
  await view.unmount();

  serve({ authorityApprovedAt: "2026-12-22T12:00:00.000Z" });
  const ready = await mount(WITH_AMOUNTS);
  assert.match(text(card(ready.container, "Pendências")), /^1/);
  assert.equal(disabled(button(ready.container, "Concluir liberação")), false, "a trava continua sendo a do servidor");
  assert.match(text(ready.container), /A liberação pode ser concluída\. Ainda falta informar: forma de saída\./);
  await ready.unmount();

  serve({ authorityApprovedAt: "2026-12-22T12:00:00.000Z", transportMode: "CONVENIADO" });
  const complete = await mount(WITH_AMOUNTS);
  assert.equal(gateRow(complete.container, "transport_mode_missing"), undefined);
  assert.match(text(card(complete.container, "Pendências")), /^0/);
  await complete.unmount();
});

test("D15 já quitado: registrar quitação trava com o motivo; isento, dívida aberta e acerto pendente não travam", async () => {
  const settling = [...WITH_AMOUNTS, "charging:settle", "screen:impound_settlement"];
  const paid = { ...PAID, balance: "0.00", paidTotal: "150.00" };
  for (const [name, statement, locked] of [
    ["quitado", paid, true],
    ["isento", { ...paid, exemption: { reason: "Motivo fictício", authorName: "Pessoa", registeredAt: "2026-12-22T11:00:00.000Z" } }, false],
    ["isento sem pagamento", { ...PAID, balance: "0.00", paidTotal: "0.00", exemption: { reason: "Motivo fictício", authorName: "Pessoa", registeredAt: "2026-12-22T11:00:00.000Z" } }, false],
    ["em aberto", { ...statementWith(null), balance: "150.00", paidTotal: "0.00" }, false],
    ["linha zerada a encerrar", { ...statementWith(null), balance: "0.00", paidTotal: "150.00" }, false],
    ["acerto pendente", { ...paid, reconciliationPending: true, overAccruedDailies: 1 }, false],
    ["saldo não informado", { ...paid, balance: null }, false],
  ] as const) {
    serve();
    const view = await mount(settling, { statement });
    assert.equal(disabled(button(view.container, "Registrar quitação")), locked, name);
    assert.equal(/Este veículo já está quitado\. Não há valor a receber\./.test(text(view.container)), locked, name);
    await view.unmount();
  }
});

test("D21 concluir pede confirmação com placa e quem retira, e avisa o sucesso à vista", async () => {
  const server = serve({ authorityApprovedAt: "2026-12-22T12:00:00.000Z", transportMode: "CONVENIADO" });
  const consumed = () => server.calls.filter((call) => call === `POST ${BASE}/consume`).length;
  server.consume = () => {
    server.release = { ...server.release, status: "COMPLETED", releasedAt: "2026-12-22T13:00:00.000Z" };
    return json(200, { data: server.release, checks: [] });
  };
  const view = await mount(WITH_AMOUNTS);
  const dialog = () => all(view.container, (el) => el.getAttribute("role") === "dialog")[0];
  await click(button(view.container, "Concluir liberação"), "Concluir liberação");
  assert.equal(consumed(), 0, "nada sai antes da confirmação");
  assert.match(text(dialog()), /FIC1A23.*Pessoa Um/);
  await click(button(dialog()!, "Voltar"), "Voltar");
  assert.equal(dialog(), undefined);
  assert.equal(consumed(), 0);
  await click(button(view.container, "Concluir liberação"), "Concluir liberação");
  await click(button(dialog()!, "Confirmar saída"), "Confirmar saída");
  assert.equal(consumed(), 1);
  await view.rerender({ status: "RELEASED" });
  assert.equal(dialog(), undefined);
  assert.match(text(view.container), /Liberação concluída.*O veículo FIC1A23 foi liberado para Pessoa Um\./);
  assert.match(text(dom.doc.activeElement), /Liberação concluída/, "o aviso recebe o foco");
  await view.unmount();
});

test("D13 textos da liberação e da guia sem jargão", async () => {
  const samples: string[] = [];
  const { getDailyModelLabel } = await import("../src/modules/patios/charges/charges.adapter");
  samples.push(getDailyModelLabel("ROLLING_24H"));
  for (const reason of ["release_freeze_retroactive", "release_reconciliation_pending"]) samples.push(releaseActionErrorMessage(reason, 409));
  for (const over of [0, 2]) {
    serve();
    const view = await mount(WITH_AMOUNTS, { statement: { ...PAID, overAccruedDailies: over, reconciliationPending: over > 0 } });
    samples.push(text(view.container));
    await view.unmount();
  }
  serve().releaseStatus = 404;
  const start = await mount(WITH_AMOUNTS, { process: { status: "ACTIVE_CUSTODY" } });
  assert.match(text(start.container), /o total a pagar fica fechado para a quitação/);
  samples.push(text(start.container));
  await start.unmount();
  for (const sample of samples) assert.doesNotMatch(sample, /motor|janela rolante|congela/i);
});
