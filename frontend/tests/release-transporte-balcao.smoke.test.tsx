// B-LEG-M01-06b (EM-M0106-BALCAO-2112) — T-26 a T-28 e T-30: o balcão sabe da situação do reboque antes de autorizar e
// resolve na mesma liberação. Painel REAL com os provedores; só o fetch é dublê.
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
const { CARRIER_HELP_TEXT } = await import("../src/modules/patios/release/release.adapter");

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
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", role: "operator", permissions, enabledModules: [], scope: "tenant" }),
  );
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
const radio = (root: MiniDomNode, value: string) => all(root, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).value === value)[0];
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo esperado na tela");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
  await settle();
}
const pick = (el: MiniDomElement | undefined) => type(el, "");
const WITH_FLEET = [...OPERATOR, "provider_vehicles:read", "provider_vehicles:update"];

test("T-26 placa sem autorização avisa antes da aprovação e sem gravar", async () => {
  const server = serve({}, [vehicle("SEM0A00", null), vehicle("VEN0A00", "2026-12-21"), vehicle("BOA0A00", "2026-12-22"), vehicle("INA0A00", "2027-01-31", { isActive: false })]);
  const view = await mount(OPERATOR);
  const box = () => text(section(view.container, "transporte"));
  const plate = (value: string) => type(byId(view.container, "release-carrier-plate"), value);
  await pick(radio(view.container, "THIRD_PARTY"));
  for (const [value, message] of [
    ["SEM0A00", /Reboque sem autorização cadastrada/],
    ["VEN0A00", /Autorização do transportador vencida/],
    ["NAO0A00", /Transportador não autorizado/],
    ["INA0A00", /Transportador não autorizado/],
  ] as const) {
    await plate(value);
    assert.match(box(), message, value);
    assert.doesNotMatch(box(), /Autorizado até/, value);
  }
  await plate("BOA0A00");
  assert.match(box(), /Reboque autorizado.*Autorizado até 22\/12\/2026/, "o último dia vale inteiro");
  assert.equal(server.bodies.length, 0, "nada gravado");
  assert.match(text(gateRow(view.container, "authority_missing")), /Pendente/, "antes da autorização da autoridade");

  server.checkFails = true;
  await plate("SEM0A00");
  assert.match(box(), /Não foi possível conferir o reboque/);
  assert.doesNotMatch(box(), /Reboque autorizado|Autorizado até/, "erro nunca é autorizado");
  server.checkFails = false;
  await click(button(section(view.container, "transporte"), "Tentar novamente"), "Tentar novamente");
  assert.match(box(), /Reboque sem autorização cadastrada/);
  await view.unmount();

  // Reabertura: a liberação já declara terceiro; a consulta roda de novo, a lista e o cartão da autoridade avisam.
  const reopened = serve({ transportMode: "THIRD_PARTY", carrierPlate: "VEN0A00" }, [vehicle("VEN0A00", "2026-12-21")]);
  const again = await mount(OPERATOR);
  assert.equal(reopened.calls.filter((call) => call.includes("carrier-check?plate=VEN0A00")).length, 1, "uma consulta só, a mesma para o cartão e para a lista");
  assert.match(text(gateRow(again.container, "carrier_not_authorized")), /Pendente/);
  assert.match(text(section(again.container, "autoridade")), /Autorização do transportador vencida/);
  await fillApproval(again.container);
  assert.equal(disabled(button(again.container, "Registrar autorização da autoridade")), false, "avisa, não impede");
  await again.unmount();
});

test("T-26 a resposta de uma placa anterior que chega depois é descartada", async () => {
  const server = serve({}, [vehicle("BOA0A00", "2027-01-31"), vehicle("SEM0A00", null)]);
  let open!: () => void;
  server.holdCheck.set("BOA0A00", new Promise<void>((resolve) => (open = resolve)));
  const view = await mount(OPERATOR);
  const box = () => text(section(view.container, "transporte"));
  await pick(radio(view.container, "THIRD_PARTY"));
  await type(byId(view.container, "release-carrier-plate"), "BOA0A00");
  assert.match(box(), /Conferindo o reboque/);
  assert.doesNotMatch(box(), /Autorizado até/);
  await type(byId(view.container, "release-carrier-plate"), "SEM0A00");
  open();
  await settle();
  assert.match(box(), /Reboque sem autorização cadastrada/);
  assert.doesNotMatch(box(), /Autorizado até/);
  await view.unmount();
});

test("T-26 a lista vale pela placa salva, não pela digitada", async () => {
  serve({ transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" }, [vehicle("BOA0A00", "2027-01-31"), vehicle("SEM0A00", null)]);
  const view = await mount(OPERATOR);
  await type(byId(view.container, "release-carrier-plate"), "BOA0A00");
  assert.match(text(section(view.container, "transporte")), /Autorizado até 31\/01\/2027.*Alteração ainda não salva/);
  assert.match(text(gateRow(view.container, "carrier_not_authorized")), /Pendente/);
  await click(button(view.container, "Salvar transporte"), "Salvar transporte");
  assert.match(text(gateRow(view.container, "carrier_not_authorized")), /OK/);
  await view.unmount();
});

test("T-27 informar validade, trocar reboque ou conveniado na mesma liberação", async () => {
  const saved = { transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00", authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
  const server = serve(saved, [vehicle("SEM0A00", null)]);
  const view = await mount(WITH_FLEET);
  const box = () => text(section(view.container, "transporte"));
  const patches = () => server.calls.filter((call) => call.startsWith("PATCH "));
  const until = () => byId(view.container, "release-carrier-until");
  assert.equal(propsOf(until()).value, "", "sem data sugerida");
  assert.equal(disabled(button(view.container, "Informar validade do reboque")), true);

  // Data que já passou: a gravação dá certo, mas quem diz "autorizado" é a consulta, e ela diz vencida.
  await type(until(), "2026-12-01");
  await click(button(view.container, "Informar validade do reboque"), "Informar validade");
  assert.deepEqual(patches(), ["PATCH /provider-vehicles/v-SEM0A00"]);
  assert.match(box(), /Autorização do transportador vencida/);
  assert.doesNotMatch(box(), /Reboque autorizado/);

  const checks = () => server.calls.filter((call) => call.includes("carrier-check")).length;
  const before = checks();
  await type(until(), "2027-03-31");
  const press = propsOf(button(view.container, "Informar validade do reboque")).onClick as () => void;
  await act(async () => {
    press();
    press();
  });
  await settle();
  assert.equal(patches().length, 2, "clique duplo grava uma vez só");
  assert.deepEqual(server.bodies.at(-1), { path: "/provider-vehicles/v-SEM0A00", body: { authorizedUntil: "2027-03-31", expected_authorized_until: "2026-12-01" } });
  assert.equal(checks(), before + 1, "a consulta foi refeita");
  assert.match(box(), /Autorizado até 31\/03\/2027/);
  assert.match(text(gateRow(view.container, "carrier_not_authorized")), /OK/);
  assert.match(text(gateRow(view.container, "authority_missing")), /OK/, "a autorização da autoridade não se perde");
  assert.equal(disabled(button(view.container, "Consumar liberação")), false);
  await view.unmount();

  const other = serve(saved, [vehicle("SEM0A00", null), vehicle("BOA0A00", "2027-01-31")]);
  const second = await mount(OPERATOR);
  await click(button(second.container, "Escolher outro reboque"), "Escolher outro reboque");
  await type(byId(second.container, "release-carrier-plate"), "BOA0A00");
  await click(button(second.container, "Salvar transporte"), "Salvar transporte");
  assert.equal(other.release.carrierPlate, "BOA0A00");
  assert.equal(disabled(button(second.container, "Consumar liberação")), false);
  await second.unmount();

  const covenant = serve(saved, [vehicle("SEM0A00", null)]);
  const third = await mount(OPERATOR);
  await click(button(third.container, "Usar transporte conveniado"), "Usar transporte conveniado");
  assert.equal(covenant.bodies.length, 0, "só grava em Salvar transporte");
  await click(button(third.container, "Salvar transporte"), "Salvar transporte");
  assert.deepEqual(covenant.bodies.at(-1)!.body, { transport_mode: "CONVENIADO", expected_version: "rel-1:1" });
  assert.equal(gateRow(third.container, "carrier_not_authorized"), undefined);
  assert.equal(disabled(button(third.container, "Consumar liberação")), false);
  await third.unmount();
});

test("T-27 placa com 2 reboques pede qual; lista com erro não vira 'não achei'", async () => {
  const saved = { transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" };
  const server = serve(saved, [vehicle("SEM0A00", null, { id: "v-a" }), vehicle("SEM0A00", null, { id: "v-b", kind: "MUNK" }), vehicle("SEM0A00", null, { id: "v-c", isActive: false })]);
  const view = await mount(WITH_FLEET);
  await type(byId(view.container, "release-carrier-until"), "2027-03-31");
  assert.equal(disabled(button(view.container, "Informar validade do reboque")), true, "falta dizer qual");
  assert.equal(radio(view.container, "v-c"), undefined, "inativo não aparece");
  await pick(radio(view.container, "v-b"));
  await click(button(view.container, "Informar validade do reboque"), "Informar validade");
  assert.ok(server.calls.includes("PATCH /provider-vehicles/v-b"));
  await view.unmount();

  const failing = serve(saved, [vehicle("SEM0A00", null)]);
  failing.listFails = true;
  const broken = await mount(WITH_FLEET);
  assert.match(text(section(broken.container, "transporte")), /Não foi possível consultar o cadastro de Reboques/);
  failing.listFails = false;
  await click(button(section(broken.container, "transporte"), "Tentar novamente"), "Tentar novamente");
  assert.ok(byId(broken.container, "release-carrier-until"));
  await broken.unmount();
});

test("T-28 sem permissão não há campo de data e o texto diz a quem pedir", async () => {
  const saved = { transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" };
  for (const permissions of [OPERATOR, [...OPERATOR, "provider_vehicles:read"]]) {
    const server = serve(saved, [vehicle("SEM0A00", null)]);
    const view = await mount(permissions);
    assert.equal(byId(view.container, "release-carrier-until"), undefined);
    assert.ok(text(section(view.container, "transporte")).includes(CARRIER_HELP_TEXT));
    assert.equal(server.calls.some((call) => call.includes("/provider-vehicles")), false);
    assert.ok(button(view.container, "Escolher outro reboque"));
    assert.ok(button(view.container, "Usar transporte conveniado"));
    await view.unmount();
  }
  // Tem a permissão, mas o reboque é de um prestador que ela não vê: a lista volta vazia.
  serve(saved, [vehicle("SEM0A00", null)]);
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("/provider-vehicles") ? json(200, { data: { items: [] } }) : base(input, init)) as typeof fetch;
  const view = await mount(WITH_FLEET);
  assert.equal(byId(view.container, "release-carrier-until"), undefined);
  assert.ok(text(section(view.container, "transporte")).includes(CARRIER_HELP_TEXT));
  await view.unmount();
});

test("T-28 reboque fora do cadastro não pede data; o atalho só aparece para quem cadastra", async () => {
  const links = (root: MiniDomNode) => all(root, (el) => el.localName === "a" && el.getAttribute("href") === "/cadastros/reboques").length;
  for (const [permissions, expected] of [[WITH_FLEET, 0], [[...WITH_FLEET, "provider_vehicles:create"], 1]] as const) {
    serve({ transportMode: "THIRD_PARTY", carrierPlate: "NAO0A00" }, []);
    const view = await mount(permissions);
    assert.equal(byId(view.container, "release-carrier-until"), undefined);
    assert.equal(links(view.container), expected);
    assert.equal(text(section(view.container, "transporte")).includes(CARRIER_HELP_TEXT), expected === 0);
    await view.unmount();
  }
});

test("T-30 liberação antiga pede telefone e rua e não pede reboque", async () => {
  const server = serve({ recipientPhone: null, recipientStreet: null, recipientPartyId: null, authorityApprovedAt: "2026-12-22T12:00:00.000Z" });
  const view = await mount(OPERATOR);
  assert.match(text(gateRow(view.container, "recipient_contact_missing")), /Informe o telefone e a rua de quem retira.*Pendente/);
  assert.equal(gateRow(view.container, "carrier_not_authorized"), undefined);
  assert.equal(disabled(button(view.container, "Consumar liberação")), true);
  await type(byId(view.container, "release-contact-recipientPhone"), "(81) 90000-0000");
  await type(byId(view.container, "release-contact-recipientStreet"), "Rua Exemplo");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  assert.deepEqual(server.bodies.at(-1)!.body, { recipient_phone: "(81) 90000-0000", recipient_street: "Rua Exemplo", expected_version: "rel-1:1" }, "sem escolher a pessoa de novo");
  assert.match(text(gateRow(view.container, "recipient_contact_missing")), /OK/);
  assert.equal(disabled(button(view.container, "Consumar liberação")), false);
  await view.unmount();
});
