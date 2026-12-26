// F22 — quem retira o veículo é pedido uma vez, na abertura da liberação; a antiga se completa ali mesmo. Painel REAL;
// só o fetch é dublê.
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
  processId: PID, currency: "BRL", lines: [], subtotals: [], total: "0.00", balance: "0.00", paidTotal: "0.00", cap: null, asOf: "2026-12-22T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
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

const field = (root: MiniDomNode, name: string) => elements(root, (el) => el.localName === "input" && propsOf(el).name === name)[0];
const form = (root: MiniDomNode) => elements(root, (el) => el.localName === "form" && el.getAttribute("data-retirador") !== null)[0];
const submit = async (root: MiniDomNode) => {
  await act(async () => (propsOf(form(root)!).onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }));
  await settle();
};
const typeIn = async (root: MiniDomNode, name: string, value: string) => {
  await act(async () => (propsOf(field(root, name)!).onChange as (event: unknown) => void)({ target: { value } }));
};
const posts = (server: Server, suffix: string) => server.calls.filter((call) => call.startsWith("POST") && call.endsWith(suffix));

test("abertura: faltando campo nada vai ao servidor; completo vai com os dados de quem retira", async () => {
  const server = serve("confirmed");
  let body: Record<string, unknown> = {};
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/release/start")) body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return inner(input, init);
  }) as typeof fetch;
  const view = await mount("ACTIVE_CUSTODY");
  await click(button(view.host, "Iniciar liberação"));
  await submit(view.host);
  assert.equal(posts(server, "/release/start").length, 0);
  assert.ok(text(view.host).includes("Campo obrigatório."));
  await sendRetirador(view.host);
  assert.deepEqual(body, { recipient_name: "Pessoa Um", recipient_phone: "81900000000", recipient_street: "Rua Exemplo", recipient_number: "1", recipient_city: "Cidade", recipient_state: "PE" });
  await view.unmount();
});

test("recusa do servidor aparece no campo e o que foi digitado fica", async () => {
  const server = serve("confirmed");
  server.start = () => refuse(422, "recipient_phone_invalid");
  const view = await mount("ACTIVE_CUSTODY");
  await click(button(view.host, "Iniciar liberação"));
  await sendRetirador(view.host);
  assert.equal(propsOf(field(view.host, "recipientPhone")!)["aria-invalid"], true);
  assert.equal(propsOf(field(view.host, "recipientStreet")!).value, "Rua Exemplo");
  assert.equal(text(view.host).includes("recipient_phone_invalid"), false);
  await view.unmount();
});

test("liberacao antiga: pede so o que falta e grava com a versao", async () => {
  const server = serve("confirmed", { ...RELEASE, version: "v1", recipientPhone: null, recipientCity: null });
  let body: Record<string, unknown> = {};
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/release/recipient")) body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return inner(input, init);
  }) as typeof fetch;
  const view = await mount("RELEASE_IN_PROGRESS");
  await click(button(view.host, "Completar quem retira"));
  assert.equal(field(view.host, "recipientName"), undefined, "o nome gravado não é pedido de novo");
  assert.equal(field(view.host, "recipientStreet"), undefined, "o exigido já gravado não é pedido de novo");
  assert.ok(field(view.host, "recipientComplement"), "o opcional em branco pode ser informado");
  await typeIn(view.host, "recipientPhone", "81900000000");
  await typeIn(view.host, "recipientCity", "Cidade");
  await submit(view.host);
  assert.equal(posts(server, "/release/recipient").length, 1);
  assert.deepEqual(body, { expected_version: "v1", recipient_phone: "81900000000", recipient_city: "Cidade" });
  await view.unmount();
});
