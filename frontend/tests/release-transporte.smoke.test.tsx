// B-LEG-M01-06b — T-13 a T-15: a área de liberação ajustada (dados do veículo, contato, transporte), a tradução das
// recusas e os estados, no painel REAL montado com os provedores; só o fetch é dublê.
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
const { useRelease } = await import("../src/modules/patios/release/useRelease");
const { deriveReleaseGate, isConsumeEnabled, releaseActionErrorMessage } = await import("../src/modules/patios/release/release.adapter");
// A regra da versão do servidor de mentira é a do servidor, nunca uma cópia.
const { RECIPIENT_GROUP, TRANSPORT_GROUP, ReleaseVersionConflictError, planContentWrite, releaseVersionToken } = await import("../../src/modules/release/release-version");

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
  contentVersion: 1, fieldVersions: {},
};
/** A leitura como o servidor a entrega: com `version` e sem os carimbos. */
const read = ({ contentVersion, fieldVersions, ...release }: Record<string, unknown>) => ({ ...release, version: releaseVersionToken({ id: String(release.id), contentVersion: Number(contentVersion) }) });
/** Grava um cartão pela regra do servidor; `null` = gravado, senão a recusa. */
function writeCard(server: { release: Record<string, unknown> }, patch: Record<string, unknown>, expected: string, by = "user-1"): Response | null {
  const group = "transportMode" in patch ? TRANSPORT_GROUP : RECIPIENT_GROUP;
  try {
    const plan = planContentWrite(server.release as never, patch, expected, group, { id: by, readsPersonal: true });
    if (plan) server.release = { ...server.release, ...patch, ...plan };
    return null;
  } catch (error) {
    if (!(error instanceof ReleaseVersionConflictError)) throw error;
    return json(409, { error: { code: "RELEASE_CONFLICT", reason: error.reason, message: error.reason, details: { currentVersion: error.currentVersion, changedFields: error.changedFields } } });
  }
}
/** Outra pessoa grava na mesma liberação, com a versão de agora. */
const otherSaves = (server: { release: Record<string, unknown> }, patch: Record<string, unknown>) => assert.equal(writeCard(server, patch, String(read(server.release).version), "user-2"), null);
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
    consume: () => json(200, { data: { ...read(server.release), status: "COMPLETED" }, checks: [] }),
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
    if (path === BASE) return server.releaseStatus === 200 ? json(200, { data: read(server.release), checks: [] }) : refuse(server.releaseStatus, server.releaseStatus === 404 ? "release_not_found" : "x");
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
      return writeCard(server, { transportMode: body.transport_mode, carrierPlate: body.carrier_plate ?? null }, String(body.expected_version)) ?? json(200, { data: read(server.release) });
    }
    if (path === `${BASE}/recipient`) {
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(body)) if (key !== "expected_version") patch[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
      return writeCard(server, patch, String(body.expected_version)) ?? json(200, { data: read(server.release) });
    }
    if (path === `${BASE}/approve`) {
      server.release = { ...server.release, authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
      return json(200, { data: read(server.release) });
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
      if (body.expected_authorized_until !== found.authorizedUntil) return refuse(409, "authorization_changed");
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

const STABLE_CONTEXT = {};
async function mount(permissions: readonly string[], options: { process?: Record<string, unknown>; statement?: unknown; node?: (process: Record<string, unknown>) => React.ReactElement } = {}) {
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", role: "operator", permissions, enabledModules: [], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const statement = ("statement" in options ? options.statement : PAID) as never;
  const render = (node: React.ReactElement) => act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  const go = async (process: Record<string, unknown> = {}) => {
    await render(options.node?.(process) ?? h(LiberacaoPanel, { process: { ...PROCESS, ...process } as never, statement, context: STABLE_CONTEXT, onDone: () => undefined }));
    await settle();
  };
  await go(options.process);
  return {
    container,
    go,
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

test("T-13 dados do veículo vêm do processo; transporte, contato e data têm campo e gravam pelo contrato", async () => {
  // Se a tela lesse estes dois da liberação, apareceria o valor errado.
  const server = serve({ sealNumber: "ERRADO", uopName: "ERRADA", recipientPhone: null, recipientStreet: null }, [vehicle("REB0A00", "2027-01-31")]);
  const view = await mount(OPERATOR);
  const data = text(all(view.container, (el) => el.getAttribute("aria-label") === "Dados do veículo")[0]);
  for (const value of ["LAC-17", "9XXEXEMPLO0000001", "00000000000", "DR-451", "Órgão de Exemplo", "UOP Exemplo"]) assert.ok(data.includes(value), value);
  assert.doesNotMatch(text(view.container), /ERRAD[OA]/, "nenhum destes dados sai da liberação");

  assert.match(text(section(view.container, "transporte")), /Forma de saída não informada/);
  assert.equal(byId(view.container, "release-carrier-plate"), undefined, "sem terceiro, sem placa");
  await pick(radio(view.container, "THIRD_PARTY"));
  await type(byId(view.container, "release-carrier-plate"), "reb0");
  await act(async () => (propsOf(byId(view.container, "release-carrier-plate")).onBlur as () => void)());
  assert.match(text(section(view.container, "transporte")), /A placa tem 7 letras e números/);
  assert.equal(server.calls.some((call) => call.includes("carrier-check")), false, "placa incompleta não consulta");
  await type(byId(view.container, "release-carrier-plate"), "reb-0a00");
  assert.match(text(section(view.container, "transporte")), /Autorizado até 31\/01\/2027/);
  assert.equal(server.bodies.length, 0, "nada gravado antes de salvar");
  await click(button(view.container, "Salvar transporte"), "Salvar transporte");
  assert.deepEqual(server.bodies.at(-1), { path: `${BASE}/transport`, body: { transport_mode: "THIRD_PARTY", carrier_plate: "REB0A00", expected_version: "rel-1:1" } });
  assert.match(text(section(view.container, "transporte")), /Transporte por terceiro · REB0A00/);

  await type(byId(view.container, "release-contact-recipientPhone"), "(81) 91111-1111");
  await type(byId(view.container, "release-contact-recipientStreet"), "Rua Nova");
  await type(byId(view.container, "release-contact-releaseDateInformed"), "2026-12-21");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  const sent = server.bodies.at(-1)!.body;
  assert.equal(sent.recipient_phone, "(81) 91111-1111");
  assert.equal(sent.recipient_street, "Rua Nova");
  assert.equal(sent.release_date_informed, "2026-12-21");
  await view.unmount();
});

test("T-13 trocar de pessoa limpa o contato: o telefone da anterior não vai para a nova", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  const phone = () => String(propsOf(byId(view.container, "release-contact-recipientPhone")).value);
  assert.equal(phone(), "(81) 90000-0000");
  await type(byId(view.container, "release-contact-recipientNumber"), "55");
  const people = all(view.container, (el) => el.localName === "input" && propsOf(el).name === "recipient-party");
  await pick(people[1]);
  assert.equal(phone(), "", "contato limpo na tela");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  const sent = server.bodies.at(-1)!.body;
  assert.equal(sent.recipient_party_id, "party-2");
  assert.equal("recipient_phone" in sent || "recipient_street" in sent || "recipient_number" in sent, false, "nada da pessoa anterior");
  await view.unmount();
});

test("T-13 sem mudança não há o que salvar: a pessoa e o contato gravados não são reenviados", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  assert.equal(disabled(button(view.container, "Salvar quem retira")), true);
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  assert.equal(server.bodies.length, 0);
  await view.unmount();
});

test("T-13 dado mascarado não entra no campo nem volta ao servidor", async () => {
  const server = serve({ recipientPhone: "*********00", recipientStreet: "R." });
  const view = await mount(OPERATOR.filter((permission) => permission !== "parties:read_personal"));
  assert.equal(propsOf(byId(view.container, "release-contact-recipientPhone")).value, "");
  assert.equal(propsOf(byId(view.container, "release-contact-recipientStreet")).value, "");
  assert.match(text(section(view.container, "quem-retira")), /Telefone e rua já informados/);
  await type(byId(view.container, "release-contact-recipientNumber"), "100");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  assert.deepEqual(server.bodies.at(-1)!.body, { recipient_number: "100", expected_version: "rel-1:1" }, "só o que a pessoa digitou");
  await view.unmount();
});

test("T-14 as pré-condições novas têm motivo em texto e a conclusão só habilita com tudo atendido", () => {
  const release = { ...RELEASE, authorityApprovedAt: "2026-12-22T12:00:00.000Z", transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" };
  const gate = (state?: string, extra: object = {}) => deriveReleaseGate({ ...release, ...extra } as never, [], PAID as never, state as never);
  const carrier = (state?: string) => gate(state).find((item) => item.key === "carrier_not_authorized")!;
  assert.equal(isConsumeEnabled(gate("authorized")), true);
  assert.match(carrier("not_registered").detail, /Transportador não autorizado/);
  assert.match(carrier("authorization_missing").detail, /Reboque sem autorização cadastrada/);
  assert.match(carrier("authorization_expired").detail, /Autorização do transportador vencida/);
  for (const state of [undefined, "none", "checking", "unverified", "not_registered", "authorization_missing", "authorization_expired"]) {
    assert.equal(isConsumeEnabled(gate(state)), false, `${state}`);
  }
  for (const extra of [{ recipientPhone: null }, { recipientStreet: null }]) {
    const rows = gate("authorized", extra);
    assert.equal(isConsumeEnabled(rows), false);
    assert.match(rows.find((item) => item.key === "recipient_contact_missing")!.detail, /Informe (o telefone|a rua) de quem retira/);
  }
  for (const mode of [null, "CONVENIADO"]) {
    assert.equal(gate(undefined, { transportMode: mode }).some((item) => item.key === "carrier_not_authorized"), false, `${mode} não pede reboque`);
  }
});

test("T-14 toda recusa da liberação tem frase própria em português", () => {
  const generic = new Set([undefined, 400, 404, 409, 422, 503].map((status) => releaseActionErrorMessage("motivo_desconhecido", status)));
  for (const reason of [
    "carrier_not_registered", "carrier_authorization_missing", "carrier_authorization_expired", "carrier_plate_missing", "invalid_carrier_plate", "invalid_transport_mode",
    "recipient_contact_missing", "recipient_phone_invalid", "release_date_informed_future", "release_date_informed_invalid", "release_completed", "release_not_active",
    "field_too_long", "procuracao_required", "third_party_authorization_required", "invoice_recipient_role_missing", "yard_exit_inspection_pending",
    "yard_exit_acknowledgement_pending", "yard_exit_refusal_incomplete", "legacy_billed_period_unconfirmed", "legacy_billed_period_unavailable", "concurrent_custody_append",
    "recipient_party_not_found", "screen_permission_required",
  ]) {
    const message = releaseActionErrorMessage(reason, 409);
    assert.equal(generic.has(message), false, `${reason} caiu na frase genérica`);
    assert.doesNotMatch(message, /[a-z]+_[a-z]+|tenant|carrier/i, reason);
  }
});

test("T-14 autorização que vence no meio: a recusa diz o motivo, a lista é relida e mostra as saídas", async () => {
  const server = serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00", authorityApprovedAt: "2026-12-22T12:00:00.000Z" }, [vehicle("REB0A00", "2026-12-22")]);
  const view = await mount(WITH_FLEET);
  assert.match(text(gateRow(view.container, "carrier_not_authorized")), /OK/);
  assert.equal(disabled(button(view.container, "Concluir liberação")), false);
  server.consume = () => {
    server.vehicles[0].authorizedUntil = "2026-12-21";
    return refuse(409, "carrier_authorization_expired");
  };
  const reads = server.calls.filter((call) => call === `GET ${BASE}`).length;
  await click(button(view.container, "Concluir liberação"), "Concluir liberação");
  await click(button(view.container, "Confirmar saída"), "Confirmar saída");
  assert.match(text(section(view.container, "pre-condicoes")), /Não foi possível concluir a liberação.*Autorização do transportador vencida/);
  assert.doesNotMatch(text(view.container), /O estado do processo mudou/);
  assert.match(text(gateRow(view.container, "carrier_not_authorized")), /Pendente/, "a linha não segue dizendo autorizado");
  assert.equal(disabled(button(view.container, "Concluir liberação")), true);
  assert.ok(server.calls.filter((call) => call === `GET ${BASE}`).length > reads, "a liberação foi relida");
  assert.ok(button(section(view.container, "transporte"), "Usar transporte conveniado"), "as saídas aparecem");
  await view.unmount();
});

test("T-15 estados da área preservados e textos sem termo técnico", async () => {
  serve().releaseStatus = 404;
  const start = await mount(OPERATOR, { process: { status: "ACTIVE_CUSTODY" } });
  assert.ok(button(start.container, "Iniciar liberação"));
  assert.equal(section(start.container, "transporte"), undefined, "antes de iniciar não há cartões");
  await start.unmount();

  const broken = serve();
  broken.releaseStatus = 500;
  const failed = await mount(OPERATOR);
  assert.match(text(failed.container), /Não foi possível carregar a liberação/);
  broken.releaseStatus = 200;
  await click(button(failed.container, "Tentar novamente"), "Tentar novamente");
  assert.ok(section(failed.container, "transporte"));
  await failed.unmount();

  serve().releaseStatus = 403;
  const denied = await mount(OPERATOR);
  assert.match(text(denied.container), /Sem acesso à liberação/);
  await denied.unmount();

  // Quem só consulta: a consulta do reboque seria recusada, então nem é feita, e não aparece erro.
  const readOnly = serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" }, [vehicle("REB0A00", null)]);
  const reader = await mount(["impound:read"]);
  assert.equal(readOnly.calls.some((call) => call.includes("carrier-check")), false);
  assert.match(text(section(reader.container, "transporte")), /Transporte por terceiro · REB0A00/);
  assert.equal(button(reader.container, "Salvar transporte"), undefined);
  assert.doesNotMatch(text(reader.container), /Não foi possível conferir|tenant|carrier|\bgate\b/i);
  await reader.unmount();

  // Depois da saída para reparo o transporte é só leitura.
  serve({ kind: "FOR_REPAIR", status: "AUTHORIZED", transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" });
  const out = await mount(OPERATOR, { process: { status: "RELEASED_FOR_REPAIR" } });
  assert.match(text(out.container), /o transporte não muda mais/);
  assert.equal(button(out.container, "Salvar transporte"), undefined);
  assert.ok(button(out.container, "Registrar retorno do reparo"));
  await out.unmount();
});

test("T-15 trocar de reboque devolve o foco ao campo da placa", async () => {
  serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" }, [vehicle("REB0A00", null)]);
  const view = await mount(OPERATOR);
  await click(button(view.container, "Escolher outro reboque"), "Escolher outro reboque");
  const plate = byId(view.container, "release-carrier-plate");
  assert.equal(propsOf(plate).value, "");
  assert.equal(dom.doc.activeElement, plate);
  await view.unmount();
});

test("T-15 operação não liberada na tela: o motivo aparece em português e nada diz que está tudo atendido", async () => {
  const DENIED = /Seu perfil não tem esta operação liberada nesta tela/;
  const blocked = (paths: RegExp) => {
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      paths.test(`${init?.method ?? "GET"} ${String(input)}`) ? refuse(403, "screen_permission_required") : base(input, init)) as typeof fetch;
  };
  serve();
  blocked(/GET .*\/release$/);
  const unread = await mount(OPERATOR);
  assert.match(text(unread.container), DENIED);
  assert.doesNotMatch(text(unread.container), /satisfeitas|Quitados|Completo/);
  await unread.unmount();

  serve({ authorityApprovedAt: "2026-12-22T12:00:00.000Z" });
  blocked(/POST /);
  const view = await mount(OPERATOR);
  await click(button(view.container, "Concluir liberação"), "Concluir liberação");
  await click(button(view.container, "Confirmar saída"), "Confirmar saída");
  assert.match(text(section(view.container, "pre-condicoes")), DENIED);
  assert.doesNotMatch(text(section(view.container, "pre-condicoes")), /Todas as pré-condições estão satisfeitas/);
  await type(byId(view.container, "release-contact-recipientNumber"), "9");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  assert.match(text(section(view.container, "quem-retira")), DENIED);
  await pick(radio(view.container, "CONVENIADO"));
  await click(button(view.container, "Salvar transporte"), "Salvar transporte");
  assert.match(text(section(view.container, "transporte")), DENIED);
  assert.match(text(section(view.container, "transporte")), /Alteração ainda não salva/, "o que a pessoa escolheu não se perde");
  await view.unmount();

  serve({ transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" }, [vehicle("SEM0A00", null)]);
  blocked(/PATCH /);
  const fleet = await mount(WITH_FLEET);
  await type(byId(fleet.container, "release-carrier-until"), "2027-03-31");
  await click(button(fleet.container, "Informar validade do reboque"), "Informar validade");
  assert.match(text(section(fleet.container, "transporte")), DENIED);
  assert.doesNotMatch(text(section(fleet.container, "transporte")), /Reboque autorizado/);
  await fleet.unmount();
});

// ── Navegação de um processo para outro sem recarregar a página (volta do 2º revisor no #1098) ──────────────────
const PID_B = "660e8400-e29b-41d4-a716-446655440000";
const RELEASE_B = { ...RELEASE, id: "rel-2", processId: PID_B, recipientName: "Pessoa Bê", recipientPhone: "(81) 92222-2222", recipientStreet: "Rua Bê", carrierPlate: null, transportMode: null };
/** Segura as leituras da liberação de cada processo até o teste mandar abrir. */
function holdReleases(held: readonly string[]) {
  const base = globalThis.fetch;
  const open = new Map<string, () => void>();
  const gates = new Map(held.map((id) => [id, new Promise<void>((resolve) => open.set(id, resolve))]));
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/api\/v1/, "")}`);
    const id = /impound-processes\/([^/]+)\/release$/.exec(url)?.[1];
    if (id) await gates.get(id);
    if (id === PID_B) return json(200, { data: RELEASE_B, checks: [] });
    if (url.includes(PID_B)) return url.endsWith("/parties") ? json(200, { data: PEOPLE }) : json(200, { data: [] });
    return base(input, init);
  }) as typeof fetch;
  return { calls, open: async (id: string) => { open.get(id)!(); await settle(); } };
}
const inputValues = (root: MiniDomNode) => all(root, (el) => el.localName === "input").map((el) => String(propsOf(el).value ?? ""));

test("T-13 de um processo para outro: nada da liberação anterior aparece nem se salva no novo", async () => {
  serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" }, [vehicle("REB0A00", "2027-01-31")]);
  const net = holdReleases([PID_B]);
  const view = await mount(WITH_FLEET);
  assert.ok(inputValues(view.container).includes("(81) 90000-0000"), "o processo A mostra o contato dele");
  await view.go({ id: PID_B });
  assert.equal(inputValues(view.container).some((value) => value === "(81) 90000-0000" || value === "Rua Exemplo"), false, "contato do processo A no processo B");
  assert.doesNotMatch(text(view.container), /Pessoa Um|REB0A00/);
  assert.equal(button(view.container, "Salvar quem retira"), undefined, "nada a salvar enquanto a liberação do B não chega");
  assert.equal(net.calls.some((call) => call.includes(`${PID_B}/release/carrier-check`)), false, "placa do A consultada no B");
  await net.open(PID_B);
  assert.ok(inputValues(view.container).includes("(81) 92222-2222"));
  await view.unmount();
});

test("T-13 de um processo para outro: rascunho e recusa do anterior não acompanham", async () => {
  serve();
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (init?.method === "POST" ? refuse(422, "recipient_phone_invalid") : base(input, init))) as typeof fetch;
  holdReleases([]);
  const view = await mount(OPERATOR);
  await type(byId(view.container, "release-contact-recipientPhone"), "123");
  await click(button(view.container, "Salvar quem retira"), "Salvar quem retira");
  assert.match(text(view.container), /Telefone inválido/);
  await view.go({ id: PID_B });
  assert.doesNotMatch(text(view.container), /Telefone inválido/, "a recusa era do processo A");
  assert.ok(inputValues(view.container).includes("(81) 92222-2222"));
  assert.equal(inputValues(view.container).includes("123"), false);
  await view.unmount();
});

test("T-13 leitura da liberação: a do processo anterior não vale para o novo, nem chegando atrasada", async () => {
  serve();
  const net = holdReleases([PID, PID_B]);
  const seen: (string | null)[] = [];
  function Probe({ id }: { readonly id: string }) {
    const state = useRelease(id);
    seen.push(state.release?.recipientPhone ?? null);
    return h("output", null, `${state.release?.recipientPhone ?? "nada"}|${state.loaded}`);
  }
  const view = await mount(OPERATOR, { node: (process) => h(Probe, { id: String(process.id ?? PID) }) });
  await view.go({ id: PID_B });
  await net.open(PID_B);
  assert.equal(text(view.container), "(81) 92222-2222|true");
  await net.open(PID);
  assert.equal(text(view.container), "(81) 92222-2222|true", "a resposta atrasada do A não substitui a do B");
  seen.length = 0;
  await view.go({ id: PID });
  assert.equal(seen[0], null, "no primeiro desenho do outro processo não há dado do anterior");
  await view.unmount();
});

test("T-15 queda momentânea na atualização automática avisa e não apaga o que foi digitado", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(byId(view.container, "release-contact-recipientNumber"), "777");
  server.releaseStatus = 503;
  const tick = async () => {
    await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
    await settle();
  };
  const before = server.calls.filter((call) => call === `GET ${BASE}`).length;
  await tick();
  assert.ok(server.calls.filter((call) => call === `GET ${BASE}`).length > before, "a atualização automática leu de novo");
  assert.ok(byId(view.container, "release-contact-recipientNumber"), "o formulário continua na tela");
  assert.equal(propsOf(byId(view.container, "release-contact-recipientNumber")).value, "777", "o digitado continua");
  assert.match(text(view.container), /desatualizad/i);
  server.releaseStatus = 200;
  await tick();
  assert.doesNotMatch(text(view.container), /desatualizad/i);
  assert.equal(propsOf(byId(view.container, "release-contact-recipientNumber")).value, "777");
  await view.unmount();
});

test("T-15 'Total quitado' só aparece para quem consulta valores", async () => {
  for (const [permissions, visible] of [[OPERATOR, false], [[...OPERATOR, "charging:read"], true]] as const) {
    serve({ status: "COMPLETED", releasedAt: "2026-12-22T13:00:00.000Z", settledTotal: "150.00" });
    const view = await mount(permissions, { process: { status: "RELEASED" } });
    assert.match(text(view.container), /Restituição definitiva concluída/);
    assert.equal(/Total quitado|150,00/.test(text(view.container)), visible);
    await view.unmount();
  }
});

test("T-15 sem nenhuma leitura boa, a falha automática continua sendo erro, nunca 'sem liberação'", async () => {
  serve().releaseStatus = 503;
  const view = await mount(OPERATOR);
  assert.match(text(view.container), /Não foi possível carregar a liberação/);
  await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
  await settle();
  assert.match(text(view.container), /Não foi possível carregar a liberação/);
  await view.unmount();
});

// ── Duas pessoas na mesma liberação (medido pelo julgador do #1098: S2d e S4) ─────────────────────────────────
const NEW_PHONE = "(81) 98888-8888";
const SAVE = "Salvar quem retira";
const typeNumber = (view: { container: MiniDomNode }, value = "99") => type(byId(view.container, "release-contact-recipientNumber"), value);
const recipientBodies = (server: Server) => server.bodies.filter((item) => item.path === `${BASE}/recipient`).map((item) => item.body);

test("T-13 duas pessoas: mudar só o número não desfaz o telefone que outra pessoa gravou", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await typeNumber(view);
  otherSaves(server, { recipientPhone: NEW_PHONE });
  await click(button(view.container, SAVE), SAVE);
  assert.equal(server.release.recipientNumber, undefined, "o cartão mudou: nada gravado antes de a pessoa ver");
  await click(button(view.container, "Gravar o que eu informei"), "Gravar");
  assert.equal(server.release.recipientPhone, NEW_PHONE, "o telefone novo continua gravado");
  assert.equal(server.release.recipientNumber, "99");
  assert.deepEqual(recipientBodies(server).map(({ expected_version, ...body }) => body), [{ recipient_number: "99" }, { recipient_number: "99" }], "só vai o que esta pessoa mudou");
  await view.unmount();
});

test("T-13 com 'Dados desatualizados', o servidor confere a versão; sem conseguir reler, nada é gravado e o digitado fica", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await typeNumber(view);
  server.releaseStatus = 503;
  await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
  await settle();
  assert.match(text(view.container), /Dados desatualizados/);
  otherSaves(server, { recipientPhone: NEW_PHONE });
  await click(button(view.container, SAVE), SAVE);
  assert.equal(server.release.recipientNumber, undefined, "nada gravado");
  const card = () => section(view.container, "quem-retira");
  assert.match(text(card()), /Não foi possível ler o que está gravado agora/);
  assert.equal(button(card(), "Gravar o que eu informei"), undefined, "sem ver o que está gravado não se grava por cima");
  assert.equal(propsOf(byId(view.container, "release-contact-recipientNumber")).value, "99");
  server.releaseStatus = 200;
  await click(button(card(), "Tentar novamente"), "Tentar novamente");
  assert.ok(text(card()).includes(NEW_PHONE));
  await click(button(card(), "Gravar o que eu informei"), "Gravar");
  assert.equal(server.release.recipientPhone, NEW_PHONE);
  assert.equal(server.release.recipientNumber, "99");
  await view.unmount();
});

test("T-13 o mesmo campo mudado por duas pessoas: mostra os dois valores e só grava com confirmação", async () => {
  for (const overwrite of [true, false]) {
    const server = serve();
    const view = await mount(OPERATOR);
    await type(byId(view.container, "release-contact-recipientPhone"), "(81) 97777-7777");
    otherSaves(server, { recipientPhone: NEW_PHONE });
    await click(button(view.container, SAVE), SAVE);
    assert.equal(server.release.recipientPhone, NEW_PHONE, "nada gravado antes da confirmação");
    const card = text(section(view.container, "quem-retira"));
    assert.ok(card.includes(NEW_PHONE) && card.includes("(81) 97777-7777"), "os dois valores aparecem");
    await click(button(view.container, overwrite ? "Gravar o que eu informei" : "Ficar com o que está gravado"), "escolha");
    assert.equal(server.release.recipientPhone, overwrite ? "(81) 97777-7777" : NEW_PHONE);
    assert.equal(propsOf(byId(view.container, "release-contact-recipientPhone")).value, server.release.recipientPhone);
    await view.unmount();
  }
});

test("T-13 outra pessoa trocou quem retira: a troca não é desfeita e o contato da anterior não vai para a nova", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await typeNumber(view);
  otherSaves(server, { recipientPartyId: "party-2", recipientName: "Pessoa Dois", recipientRelationship: "DRIVER", recipientPhone: NEW_PHONE });
  await click(button(view.container, SAVE), SAVE);
  assert.equal(server.release.recipientNumber, undefined);
  assert.match(text(section(view.container, "quem-retira")), /Gravado agora: Pessoa Dois/);
  assert.equal(button(view.container, "Gravar o que eu informei"), undefined);
  await click(button(view.container, "Ficar com o que está gravado"), "Ficar");
  assert.equal(server.release.recipientPartyId, "party-2");
  assert.equal(disabled(button(view.container, SAVE)), true, "não sobrou rascunho da pessoa anterior");
  await view.unmount();
});

test("T-13 transporte mudado por outra pessoa: mostra o que está gravado e só troca com confirmação", async () => {
  for (const overwrite of [true, false]) {
    const server = serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" }, [vehicle("REB0A00", "2027-01-31"), vehicle("NOV0A00", "2027-01-31")]);
    const view = await mount(OPERATOR);
    await pick(radio(view.container, "CONVENIADO"));
    otherSaves(server, { transportMode: "THIRD_PARTY", carrierPlate: "NOV0A00" });
    await click(button(view.container, "Salvar transporte"), "Salvar transporte");
    assert.equal(server.release.transportMode, "THIRD_PARTY", "nada gravado antes da confirmação");
    assert.match(text(section(view.container, "transporte")), /Gravado agora: Transporte por terceiro · NOV0A00.*Você informou: Transporte conveniado/);
    await click(button(view.container, overwrite ? "Gravar o que eu informei" : "Ficar com o que está gravado"), "escolha");
    assert.equal(server.release.transportMode, overwrite ? "CONVENIADO" : "THIRD_PARTY");
    assert.equal(server.release.carrierPlate, overwrite ? null : "NOV0A00");
    await view.unmount();
  }
});

test("T-13 validade do reboque informada por outra pessoa não é gravada por cima em silêncio", async () => {
  const server = serve({ transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" }, [vehicle("SEM0A00", null)]);
  const view = await mount(WITH_FLEET);
  await type(byId(view.container, "release-carrier-until"), "2027-01-10");
  server.vehicles[0].authorizedUntil = "2027-06-30";
  await click(button(view.container, "Informar validade do reboque"), "Informar validade");
  assert.equal(server.vehicles[0].authorizedUntil, "2027-06-30", "a data da outra pessoa continua");
  assert.deepEqual(server.bodies.at(-1)!.body, { authorizedUntil: "2027-01-10", expected_authorized_until: null }, "vai a data que estava na tela, e o servidor recusa");
  assert.match(text(section(view.container, "transporte")), /Autorizado até 30\/06\/2027/);
  await view.unmount();
});

test("T-15 acesso retirado durante a atualização automática: os dados saem da tela, não viram 'desatualizados'", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  assert.ok(inputValues(view.container).includes("(81) 90000-0000"));
  server.releaseStatus = 403;
  await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
  await settle();
  assert.match(text(view.container), /Sem acesso à liberação/);
  assert.doesNotMatch(text(view.container), /Dados desatualizados|Pessoa Um/);
  assert.equal(inputValues(view.container).includes("(81) 90000-0000"), false);
  await view.unmount();
});

test("T-15 resposta perdida ao concluir: relê a situação e não oferece concluir de novo o que já foi concluído", async () => {
  for (const recorded of [true, false]) {
    const server = serve({ authorityApprovedAt: "2026-12-22T12:00:00.000Z" });
    const view = await mount(OPERATOR);
    server.consume = () => {
      // Gravou (ou não) e a conexão caiu antes da resposta; a leitura seguinte também cai.
      server.releaseStatus = 503;
      throw new TypeError("network");
    };
    await click(button(view.container, "Concluir liberação"), "Concluir liberação");
    await click(button(view.container, "Confirmar saída"), "Confirmar saída");
    assert.match(text(view.container), /A resposta do servidor não chegou.*Não dá para saber se o ato foi registrado/);
    assert.equal(disabled(button(view.container, "Concluir liberação")), true, "sem saber o que houve, não oferece de novo");
    server.releaseStatus = recorded ? 404 : 200;
    await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
    await settle();
    if (recorded) assert.equal(button(view.container, "Concluir liberação"), undefined, "já concluída");
    else assert.equal(disabled(button(view.container, "Concluir liberação")), false, "não foi registrada: pode tentar");
    assert.equal(server.calls.filter((call) => call === `POST ${BASE}/consume`).length, 1);
    await view.unmount();
  }
});
