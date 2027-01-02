import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import { fixtureNavigationMenu as getMockNavigationMenu } from "./helpers/fixture-menu";
// B-LEG-M01-06b (EM-M0106-UMA-APARENCIA-2112) — T-31 e T-32: cartões que levam ao que resolver e linhas que abrem o
// detalhe, lendo a mesma conta. Painel REAL com os provedores; só o fetch é dublê.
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
  const panel = h(LiberacaoPanel, { process: { ...PROCESS, ...options.process } as never, statement, context: {}, onDone: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  return {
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

test("T-31 cards da liberação mostram o estado do checklist e levam à seção", async () => {
  serve({ recipientPhone: null, transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" }, [vehicle("SEM0A00", null)]);
  const view = await mount(WITH_AMOUNTS, { statement: statementWith(null) });
  const pending = rows(view.container).filter((row) => text(row).includes("Pendente")).length;
  assert.equal(pending, 4, "débitos, autoridade, contato e reboque");
  assert.match(text(card(view.container, "Pendências")), /^4/);
  assert.match(text(card(view.container, "Débitos")), /Pendentes/);
  assert.match(text(card(view.container, "Autoridade")), /Pendente/);
  assert.match(text(card(view.container, "Quem retira e como sai")), /Incompleto/);

  await click(card(view.container, "Débitos"), "Débitos");
  assert.equal(focusedTitle(), "Quitação");
  await click(card(view.container, "Autoridade"), "Autoridade");
  assert.equal(focusedTitle(), "Autorização da saída");
  await click(card(view.container, "Quem retira e como sai"), "Quem retira e como sai");
  assert.equal(focusedTitle(), "Como o veículo sai", "leva à primeira parte que falta");

  await click(card(view.container, "Pendências"), "Pendências");
  assert.equal(focusedTitle(), "Pré-condições da liberação");
  assert.equal(card(view.container, "Pendências").getAttribute("aria-pressed"), "true");
  assert.equal(rows(view.container).length, 4);
  assert.match(text(view.container), /Filtro: só pendentes/);
  await click(button(view.container, "Limpar filtro"), "Limpar filtro");
  assert.equal(rows(view.container).length, 8, "inclui a cobrança lançada, exigida também pelo servidor");
  await view.unmount();

  // Guia de débitos indisponível nunca aparece como quitada.
  // D-DONO-2212-RODADA-1: operador de pátio com acesso de leitura vê os débitos na liberação.
  serve();
  const noStatement = await mount(WITH_AMOUNTS, { statement: null });
  assert.match(text(card(noStatement.container, "Débitos")), /Pendentes/);
  await noStatement.unmount();

  // D-DONO-0712-LOTE-18H mantém a escolha de transporte na saída para reparo.
  serve({ kind: "FOR_REPAIR", transportMode: "CONVENIADO", recipientPhone: null, recipientStreet: null });
  const repair = await mount(OPERATOR, { process: { status: "ACTIVE_CUSTODY" } });
  assert.equal(card(repair.container, "Pendências"), undefined);
  assert.equal(card(repair.container, "Débitos"), undefined);
  assert.match(text(card(repair.container, "Autoridade")), /Pendente/);
  assert.match(text(card(repair.container, "Quem retira e como sai")), /Completo/, "o reparo não cobra telefone e rua");
  assert.ok(section(repair.container, "transporte"));
  assert.ok(button(repair.container, "Efetivar saída para reparo"));
  await repair.unmount();
});

test("T-32 linha do checklist abre o detalhe e o filtro não libera a conclusão", async () => {
  const server = serve({ transportMode: "CONVENIADO" }, [vehicle("BOA0A00", "2027-01-31")]);
  const view = await mount(WITH_AMOUNTS);
  const authority = () => gateRow(view.container, "authority_missing");
  assert.equal(details(view.container).length, 0);
  await click(authority(), "linha da autoridade");
  assert.equal(details(view.container).length, 1);
  assert.match(text(details(view.container)[0]), /Registre a autorização da saída/);
  assert.equal(await key(gateRow(view.container, "debts_unsettled"), "Enter"), true);
  assert.equal(details(view.container).length, 1, "uma aberta por vez");
  assert.match(text(details(view.container)[0]), /débitos exigíveis estão quitados/);
  assert.equal(await key(authority(), " "), true, "Espaço abre sem rolar a página");
  await click(button(view.container, "Ir para a seção: Autorização da saída"), "Ir para a seção");
  assert.equal(focusedTitle(), "Autorização da saída");
  assert.equal(all(authority(), (el) => el.localName === "button").length, 0, "linha sem botão");

  await click(card(view.container, "Pendências"), "Pendências");
  assert.deepEqual(rows(view.container).map((row) => row.getAttribute("data-row-key")), ["authority_missing"]);
  assert.equal(disabled(button(view.container, "Concluir liberação")), true, "filtrar não muda o que a conclusão exige");
  await fillApproval(view.container);
  await click(button(view.container, "Registrar autorização da autoridade"), "Registrar autorização");
  assert.match(text(view.container), /Nenhuma pendência/);
  assert.equal(disabled(button(view.container, "Concluir liberação")), false);
  await click(button(view.container, "Concluir liberação"), "Concluir liberação");
  await click(button(view.container, "Confirmar saída"), "Confirmar saída");
  assert.ok(server.calls.includes(`POST ${BASE}/consume`));
  await view.unmount();
});
