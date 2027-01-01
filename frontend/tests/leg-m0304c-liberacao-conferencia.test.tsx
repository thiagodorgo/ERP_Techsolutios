// B-LEG-M03-04c — T-16 e T-47: a conferência do que o sistema antigo cobrou fecha os dois gestos da saída definitiva (iniciar e
// consumar) enquanto não está resolvida, e a tela diz qual é o motivo. Painel REAL com os provedores; só o fetch é dublê.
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
const { isLegacyBilledPeriodOpen } = await import("../src/modules/patios/release/release.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

const PID = "550e8400-e29b-41d4-a716-446655440000";
const PROCESS = {
  id: PID, vehiclePlate: "TST0A00", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1", status: "ACTIVE_CUSTODY", statusLabel: "Em custódia",
  enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
// Tudo pronto para concluir: a única coisa que pode faltar é a conferência.
const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "AUTHORIZED", authorityApprovedAt: "2026-12-20T12:00:00.000Z", authorityReference: "OF-1", recipientName: "Pessoa Um",
  recipientPartyId: "party-1", recipientDocument: "***001", recipientRelationship: "OWNER", invoiceRecipientRole: "OWNER", transportMode: "CONVENIADO", carrierPlate: null,
  recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo", recipientPostalCode: "50000-000", recipientNumber: "1", recipientNeighborhood: "Centro", recipientCity: "Cidade", recipientState: "UF",
  releasedAt: null, repairDeadline: null, settledTotal: "0.00", createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const STATEMENT = {
  // Cobrança lançada e quitada: sem ela o servidor também recusa a conclusão.
  processId: PID, currency: "BRL", lines: [{ id: "l1", kind: "REMOVAL", kindLabel: "Remoção", periodSeq: null, refDate: null, description: "Remoção", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", tariffId: null, adjustmentOfChargeId: null, settledAt: "2026-12-22T11:00:00.000Z" }], subtotals: [], total: "150.00", balance: "0.00", paidTotal: "0.00", cap: null, asOf: "2026-12-22T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
};

type Answer = number | "rede" | "espera" | string;
type Server = { answer: Answer; release: unknown; start: () => Response; calls: string[] };
function serve(answer: Answer, release: unknown = null): Server {
  const server: Server = { answer, release, start: () => json(200, { data: RELEASE, checks: [] }), calls: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0];
    server.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/legacy-billed-period")) {
      if (server.answer === "rede") throw new TypeError("sem rede");
      if (server.answer === "espera") return new Promise<Response>(() => undefined);
      if (typeof server.answer === "number") return refuse(server.answer, "x");
      return json(200, { data: { applies: server.answer !== "not_applicable", status: server.answer, checkedAt: null, legacyBilledThrough: null } });
    }
    if (path.endsWith("/release/start")) return server.start();
    if (path.endsWith("/release")) return server.release ? json(200, { data: server.release, checks: [] }) : refuse(404, "release_not_found");
    if (path.endsWith("/settlement-receipts")) return json(200, { data: [] });
    if (path.endsWith("/parties")) return json(200, { data: [{ id: "r1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, snapshot: { displayName: "Pessoa Um", document: "***001" } }] });
    return json(200, { data: [] });
  }) as typeof fetch;
  return server;
}

const KEYS = ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "screen:impound_charges", "parties:read_personal"];
async function mount(status: string) {
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["operator" as never], permissions: KEYS as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role: "operator", permissions: KEYS, enabledModules: [], scope: "tenant" }));
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  const panel = h(LiberacaoPanel, { process: { ...PROCESS, status } as never, statement: STATEMENT as never, context: {}, onDone: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, panel))))));
  await settle();
  return { host, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); } };
}
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && (el.getAttribute("aria-label") === label || text(el).trim() === label))[0];
const click = async (el: MiniDomElement) => { await act(async () => el.click()); await settle(); };
// F22 — a abertura pede quem retira antes de chamar o servidor.
const sendRetirador = async (root: MiniDomNode) => {
  for (const [name, value] of [["recipientName", "Pessoa Um"], ["recipientPhone", "81900000000"], ["recipientStreet", "Rua Exemplo"], ["recipientNumber", "1"], ["recipientCity", "Cidade"], ["recipientState", "PE"]] as const) {
    const input = elements(root, (el) => el.localName === "input" && propsOf(el).name === name)[0]!;
    await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value } }));
  }
  const form = elements(root, (el) => el.localName === "form" && el.getAttribute("data-retirador") !== null)[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }));
  await settle();
};

const FAILED = "Não foi possível confirmar a conferência do período já cobrado no sistema antigo. Tente de novo.";
const WAITING = "A liberação deste veículo aguarda a conferência do período já cobrado no sistema antigo.";
const READING = "Verificando a conferência do período cobrado no sistema antigo…";
const CLOSED: readonly (readonly [Answer, string])[] = [[404, FAILED], [503, FAILED], ["rede", FAILED], ["espera", READING], ["pending", WAITING], ["divergent", WAITING], ["outro", WAITING]];

test("T-16a iniciar a liberacao so aparece com a conferencia resolvida, e o motivo e dito", async () => {
  for (const [answer, reason] of CLOSED) {
    serve(answer);
    const view = await mount("ACTIVE_CUSTODY");
    assert.equal(button(view.host, "Iniciar liberação"), undefined, String(answer));
    assert.ok(text(view.host).includes(reason), `${answer}: ${reason}`);
    assert.equal(text(view.host).includes("Você não tem permissão"), false, "o motivo não é falta de permissão");
    await view.unmount();
  }
  for (const answer of ["not_applicable", "confirmed"]) {
    serve(answer);
    const view = await mount("ACTIVE_CUSTODY");
    assert.equal(propsOf(button(view.host, "Iniciar liberação")).disabled, false, answer);
    for (const reason of [FAILED, WAITING, READING]) assert.equal(text(view.host).includes(reason), false);
    await view.unmount();
  }
});

test("T-16b consumar a liberacao fica fechado nos mesmos estados, com a conferencia na lista do que falta", async () => {
  for (const [answer, reason] of CLOSED) {
    const server = serve(answer, RELEASE);
    const view = await mount("RELEASE_IN_PROGRESS");
    const consume = button(view.host, "Concluir liberação");
    assert.equal(propsOf(consume).disabled, true, String(answer));
    const row = elements(view.host, (el) => el.getAttribute("data-row-key") === "legacy_billed_period")[0];
    assert.ok(row && text(row).includes("Conferência do sistema antigo") && text(row).includes("Pendente"), String(answer));
    assert.ok(text(view.host).includes(reason), `${answer}: ${reason}`);
    assert.equal(server.calls.some((call) => call.endsWith("/consume")), false);
    await view.unmount();
  }
  for (const answer of ["not_applicable", "confirmed"]) {
    serve(answer, RELEASE);
    const view = await mount("RELEASE_IN_PROGRESS");
    assert.equal(propsOf(button(view.host, "Concluir liberação")).disabled, false, answer);
    assert.equal(text(view.host).includes("Conferência do sistema antigo"), false);
    await view.unmount();
  }
});

test("T-16c so nao se aplica e conferido abrem", () => {
  assert.equal(isLegacyBilledPeriodOpen(null), false);
  for (const [status, open] of [["not_applicable", true], ["confirmed", true], ["pending", false], ["divergent", false], ["outro", false]] as const) {
    assert.equal(isLegacyBilledPeriodOpen({ applies: true, status: status as never }), open, status);
  }
});

test("T-16d recusa do servidor depois do clique vira frase de negocio e a conferencia e relida", async () => {
  for (const [status, reason, expected] of [
    [409, "legacy_billed_period_unconfirmed", /Falta conferir o período que o sistema antigo já cobrou/],
    [503, "legacy_billed_period_unavailable", /A resposta do servidor não chegou|Não foi possível consultar a conferência/],
  ] as const) {
    const server = serve("confirmed");
    server.start = () => {
      server.answer = "pending";
      return refuse(status, reason);
    };
    const view = await mount("ACTIVE_CUSTODY");
    await click(button(view.host, "Iniciar liberação"));
    await sendRetirador(view.host);
    assert.match(text(view.host), expected);
    assert.equal(text(view.host).includes(reason), false, "sem código cru");
    if (status === 409) assert.equal(button(view.host, "Iniciar liberação"), undefined, "relida: agora está fechada");
    await view.unmount();
  }
});

test("T-47 falha e dita como falha, e tentar de novo rele e abre", async () => {
  const server = serve(503);
  const view = await mount("ACTIVE_CUSTODY");
  assert.ok(text(view.host).includes("Liberação bloqueada"));
  assert.equal(text(view.host).split(FAILED).length, 2, "o aviso sai uma vez só");
  server.answer = "not_applicable";
  await click(button(view.host, "Tentar de novo"));
  assert.ok(button(view.host, "Iniciar liberação"));
  assert.equal(text(view.host).includes("Liberação bloqueada"), false);
  await view.unmount();
});

test("T-47 quem espera a conferencia de outra pessoa verifica de novo sem recarregar a pagina", async () => {
  const server = serve("pending");
  const view = await mount("ACTIVE_CUSTODY");
  assert.ok(text(view.host).includes("Peça a conferência a quem cuida da liberação, ao supervisor do pátio ou ao gestor."));
  server.answer = "confirmed";
  await click(button(view.host, "Verificar de novo"));
  assert.ok(button(view.host, "Iniciar liberação"));
  assert.equal(text(view.host).includes("Saída bloqueada"), false, "o aviso e o botão contam a mesma história");
  await view.unmount();
});

test("a saida para reparo nao espera a conferencia", async () => {
  serve("pending");
  const view = await mount("ACTIVE_CUSTODY");
  const deadline = elements(view.host, (el) => el.localName === "input" && propsOf(el).type === "date")[0];
  await act(async () => (propsOf(deadline).onChange as (event: unknown) => void)({ target: { value: "2027-01-20" } }));
  assert.equal(propsOf(button(view.host, "Preparar saída para reparo")).disabled, false);
  await view.unmount();
});
