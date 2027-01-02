// B-LIBERACAO-VERSAO (F3) — a tela manda a versão que leu e quem decide é o servidor. O painel é o REAL, montado com os
// provedores; só o fetch é dublê, e a regra da versão do dublê é a do servidor (src/modules/release/release-version.ts).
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
const { ALL_CONTENT, RECIPIENT_GROUP, TRANSPORT_GROUP, ReleaseVersionConflictError, assertReleaseFresh, parseExpectedReleaseVersion, planContentWrite, releaseVersionToken } = await import("../../src/modules/release/release-version");
const { ReleaseError } = await import("../../src/modules/release/release.types");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

// ── Servidor de mentira COM estado e COM a regra da versão. Dados fictícios. ──────────────────────────────────
const PID = "550e8400-e29b-41d4-a716-446655440000";
const RID = "750e8400-e29b-41d4-a716-446655440001";
const BASE = `/impound-processes/${PID}/release`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string, details?: unknown) => json(status, { error: { code: "ERR", reason, message: reason, ...(details ? { details } : {}) } });
const person = (n: number, role: string, roleLabel: string, name: string) => ({ id: `r${n}`, partyId: `party-${n}`, role, roleLabel, endedAt: null, snapshot: { displayName: name, document: `***00${n}` } });
const PEOPLE = [person(1, "OWNER", "Proprietário", "Pessoa Um"), person(2, "DRIVER", "Condutor", "Pessoa Dois"), person(3, "ATTORNEY", "Procurador", "Pessoa Três")];
const REGISTRY_PHONE: Record<string, string> = { "party-1": "(81) 90000-0000", "party-2": "(81) 92222-2222", "party-3": "(81) 93333-3333" };
type Row = Record<string, unknown>;
const RELEASE: Row = {
  id: RID, processId: PID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null, recipientName: "Pessoa Um", recipientPartyId: "party-1",
  recipientRelationship: "OWNER", invoiceRecipientRole: "OWNER", transportMode: null, carrierPlate: null, recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo",
  releasedAt: null, repairDeadline: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z", contentVersion: 1, fieldVersions: {},
};
const ME = "user-1";
const OTHER = "user-2";
const camel = (key: string) => key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
const PERSONAL = RECIPIENT_GROUP.filter((field) => !["recipientPartyId", "recipientRelationship", "invoiceRecipientRole", "releaseDateInformed"].includes(field));
type Sent = { path: string; body: Row };
type Server = {
  release: Row;
  calls: string[];
  bodies: Sent[];
  vehicles: Row[];
  /** Quem está usando a tela pode ver dado pessoal? */
  readsPersonal: boolean;
  releaseStatus: number;
  /** Troca a resposta de uma gravação DEPOIS de ela ter sido aplicada (resposta perdida), uma vez só. */
  loseNextAnswer: boolean;
  /** Segura a próxima leitura da liberação já com o conteúdo daquele instante. */
  holdNextRead: Promise<void> | null;
  other: (body: Row) => void;
  sentTo: (suffix: string) => Row[];
};
function serve(release: Row = {}, options: { vehicles?: Row[]; readsPersonal?: boolean } = {}): Server {
  const dto = (): Row => {
    const { contentVersion, fieldVersions, ...rest } = server.release;
    const seen: Row = { ...rest, version: releaseVersionToken(server.release as never) };
    if (!server.readsPersonal) for (const field of PERSONAL) if (seen[field]) seen[field] = "•••";
    return seen;
  };
  /** Mesma ordem do servidor: confere a versão com a liberação de agora e só então grava. */
  const write = (kind: "recipient" | "transport", body: Row, expected: string, by: string): void => {
    const patch: Row = {};
    if (kind === "transport") {
      patch.transportMode = body.transport_mode;
      patch.carrierPlate = body.carrier_plate ?? null;
    } else {
      for (const [key, value] of Object.entries(body)) {
        if (key === "expected_version" || key === "recipient_authorization") continue;
        patch[key === "invoice_recipient" ? "invoiceRecipientRole" : camel(key)] = value;
      }
      const chosen = PEOPLE.find((item) => item.partyId === patch.recipientPartyId);
      if (chosen) {
        patch.recipientName = chosen.snapshot.displayName;
        patch.recipientPhone ??= REGISTRY_PHONE[chosen.partyId];
        patch.recipientStreet ??= null;
        patch.recipientNumber ??= null;
      }
    }
    const plan = planContentWrite(server.release as never, patch, expected, kind === "transport" ? TRANSPORT_GROUP : RECIPIENT_GROUP, { id: by, readsPersonal: by === ME ? server.readsPersonal : true });
    if (plan) server.release = { ...server.release, ...patch, ...plan };
  };
  const answer = (work: () => Response): Response => {
    try {
      return work();
    } catch (error) {
      if (error instanceof ReleaseVersionConflictError) return refuse(409, error.reason, { currentVersion: error.currentVersion, changedFields: error.changedFields });
      if (error instanceof ReleaseError) return refuse(error.statusCode, error.reason);
      throw error;
    }
  };
  const server: Server = {
    release: { ...RELEASE, ...release },
    calls: [],
    bodies: [],
    vehicles: options.vehicles ?? [],
    readsPersonal: options.readsPersonal ?? true,
    releaseStatus: 200,
    loseNextAnswer: false,
    holdNextRead: null,
    other: (body) => write("transport_mode" in body ? "transport" : "recipient", body, releaseVersionToken(server.release as never), OTHER),
    sentTo: (suffix) => server.bodies.filter((item) => item.path.endsWith(suffix)).map((item) => item.body),
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
    const path = url.pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
    server.calls.push(`${method} ${path}`);
    if (method !== "GET") server.bodies.push({ path, body });
    if (path === BASE) {
      const response = server.releaseStatus === 200 ? json(200, { data: dto(), checks: [] }) : refuse(server.releaseStatus, server.releaseStatus === 404 ? "release_not_found" : "x");
      const held = server.holdNextRead;
      server.holdNextRead = null;
      await held;
      return response;
    }
    if (path.endsWith("/legacy-billed-period")) return json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
    if (path === `/impound-processes/${PID}/parties`) return json(200, { data: PEOPLE });
    if (path === `${BASE}/carrier-check`) return json(200, { data: { registered: true, authorized: true, authorizedUntil: "2099-01-31T23:59:59.999-03:00", reason: null } });
    if (path === `${BASE}/transport` || path === `${BASE}/recipient`) {
      const response = answer(() => {
        write(path.endsWith("/transport") ? "transport" : "recipient", body, parseExpectedReleaseVersion(body), ME);
        return json(200, { data: dto() });
      });
      if (!server.loseNextAnswer) return response;
      server.loseNextAnswer = false;
      throw new TypeError("network");
    }
    if (path === `${BASE}/consume` || path === `${BASE}/for-repair/start`) {
      return answer(() => {
        assertReleaseFresh(server.release as never, parseExpectedReleaseVersion(body), ALL_CONTENT);
        server.release = { ...server.release, status: "COMPLETED", releasedAt: "2026-12-22T13:00:00.000Z" };
        return json(200, { data: dto(), checks: [] });
      });
    }
    if (path === `${BASE}/approve`) {
      server.release = { ...server.release, authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
      return json(200, { data: dto() });
    }
    if (path === "/provider-vehicles") return json(200, { data: { items: server.vehicles, pagination: { limit: 50, offset: 0, total: server.vehicles.length } } });
    if (path.startsWith("/provider-vehicles/") && method === "PATCH") {
      const found = server.vehicles.find((item) => item.id === path.split("/")[2])!;
      if ("expected_authorized_until" in body && body.expected_authorized_until !== found.authorizedUntil) return refuse(409, "authorization_changed");
      found.authorizedUntil = body.authorizedUntil;
      return json(200, { data: found });
    }
    return json(200, { data: [] });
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


const SAVE = "Salvar quem retira";
const SAVE_TRANSPORT = "Salvar transporte";
const OVERWRITE = "Gravar o que eu informei";
const KEEP = "Ficar com o que está gravado";
const field = (view: { container: MiniDomNode }, name: string) => byId(view.container, `release-contact-${name}`);
const shown = (view: { container: MiniDomNode }, name: string) => String(propsOf(field(view, name)).value ?? "");
const personRadio = (view: { container: MiniDomNode }, n: number) => all(view.container, (el) => el.localName === "input" && propsOf(el).name === "recipient-party")[n - 1];
const dialog = (view: { container: MiniDomNode }) => all(view.container, (el) => el.getAttribute("data-mudou-no-servidor") !== null)[0];
const windowText = (view: { container: MiniDomNode }) => {
  const box = dialog(view);
  assert.ok(box, `a janela do que mudou devia estar aberta; na tela: ${text(section(view.container, "quem-retira"))}`);
  return text(box);
};
/** A atualização automática do painel (um giro). */
async function tick() {
  await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
  await settle();
}
const press = (view: { container: MiniDomNode }, label: string) => click(button(view.container, label), label);
const READER = OPERATOR.filter((permission) => permission !== "parties:read_personal");

test("T-09 trocar quem retira não devolve a nota antiga", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await pick(personRadio(view, 2));
  // Outra pessoa muda quem recebe a nota enquanto esta escolhe quem retira.
  server.other({ invoice_recipient: "ATTORNEY" });
  await press(view, SAVE);
  assert.equal(server.release.recipientPartyId, "party-1", "nada gravado antes da confirmação");
  assert.match(windowText(view), /Quem recebe a nota.*Gravado agora: Procurador/);
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientPartyId, "party-2");
  assert.equal(server.release.invoiceRecipientRole, "ATTORNEY", "a nota do outro fica");
  for (const body of server.sentTo("/recipient")) assert.equal("invoice_recipient" in body, false, "a nota que esta pessoa não mudou não vai");
  assert.equal(dialog(view), undefined);
  await view.unmount();
});

test("T-10 ficar com o que está gravado não deixa contato de uma pessoa na outra", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await pick(personRadio(view, 2));
  server.other({ recipient_party_id: "party-3", recipient_relationship: "ATTORNEY" });
  await tick();
  // Só agora digita: o rascunho nasceu com a liberação da Pessoa Um, e é essa versão que vai.
  await type(field(view, "recipientPhone"), "(81) 92929-2929");
  await press(view, SAVE);
  assert.equal(server.release.recipientPartyId, "party-3");
  assert.equal(server.sentTo("/recipient")[0]?.expected_version, `${RID}:1`, "a versão do primeiro toque");
  assert.match(windowText(view), /Quem retira.*Gravado agora: Pessoa Três.*Você informou: Pessoa Dois/);
  await press(view, KEEP);
  assert.equal(shown(view, "recipientPhone"), "(81) 93333-3333", "o telefone digitado para a Pessoa Dois saiu do campo");
  assert.equal(disabled(button(view.container, SAVE)), true, "não sobrou nada a salvar");
  assert.equal(server.release.recipientPhone, "(81) 93333-3333");
  await view.unmount();
});

test("T-10 contato digitado para uma pessoa não se grava em outra: nem a opção aparece", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientPhone"), "(81) 91111-1111");
  server.other({ recipient_party_id: "party-3", recipient_relationship: "ATTORNEY" });
  await press(view, SAVE);
  assert.match(windowText(view), /era da pessoa anterior e não serve para esta/);
  assert.equal(button(view.container, OVERWRITE), undefined);
  await press(view, KEEP);
  assert.equal(server.release.recipientPhone, "(81) 93333-3333");
  assert.equal(shown(view, "recipientPhone"), "(81) 93333-3333");
  await view.unmount();
});

test("T-11 leitura atrasada não libera gravação por cima", async () => {
  // Contato: a leitura que sai antes da gravação do outro chega depois, e a tela segue mostrando o telefone velho.
  const server = serve();
  const view = await mount(OPERATOR);
  let release = () => {};
  server.holdNextRead = new Promise((resolve) => (release = resolve));
  await act(async () => { for (const interval of [...dom.intervals]) interval.fn?.(); });
  server.other({ recipient_phone: "(81) 98888-8888" });
  release();
  await settle();
  assert.equal(shown(view, "recipientPhone"), "(81) 90000-0000", "a leitura era a de antes");
  await type(field(view, "recipientPhone"), "(81) 97777-7777");
  await press(view, SAVE);
  assert.equal(server.release.recipientPhone, "(81) 98888-8888", "o telefone do outro continua");
  assert.match(windowText(view), /Telefone.*Gravado agora: \(81\) 98888-8888.*Você informou: \(81\) 97777-7777/);

  // Mudou DE NOVO com a janela aberta: gravar por cima é recusado e a janela mostra o valor novo.
  server.other({ recipient_phone: "(81) 96666-6666" });
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientPhone, "(81) 96666-6666");
  assert.match(windowText(view), /Gravado agora: \(81\) 96666-6666/);
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientPhone, "(81) 97777-7777", "com o valor de agora à vista, grava");
  assert.equal(dialog(view), undefined);
  await view.unmount();

  // Transporte: a atualização automática traz a placa nova por baixo do rascunho; a versão que vai é a do primeiro toque.
  const other = serve({ transportMode: "THIRD_PARTY", carrierPlate: "REB0A00" });
  const second = await mount(OPERATOR);
  await pick(radio(second.container, "CONVENIADO"));
  other.other({ transport_mode: "THIRD_PARTY", carrier_plate: "NOV0A00" });
  await tick();
  await press(second, SAVE_TRANSPORT);
  assert.equal(other.release.carrierPlate, "NOV0A00", "o reboque do outro continua");
  assert.match(windowText(second), /Como o veículo sai.*Gravado agora: Transporte por terceiro · NOV0A00.*Você informou: Transporte conveniado/);
  await press(second, OVERWRITE);
  assert.equal(other.release.transportMode, "CONVENIADO");
  await second.unmount();
});

test("T-11 leitura mais velha que a recusa: gravar por cima não usa a versão do que a janela não mostrou", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientPhone"), "(81) 97777-7777");
  server.other({ recipient_phone: "(81) 98888-8888" });
  const base = globalThis.fetch;
  // Entre a recusa e a releitura, o outro muda também a rua: a releitura é mais nova que a lista da recusa.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await base(input, init);
    if (response.status === 409 && server.release.recipientStreet === "Rua Exemplo") server.other({ recipient_street: "Rua do Outro" });
    return response;
  }) as typeof fetch;
  await press(view, SAVE);
  assert.doesNotMatch(windowText(view), /Rua do Outro/);
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientPhone, "(81) 98888-8888", "a rua mudou sem ser mostrada: não grava ainda");
  assert.match(windowText(view), /Rua.*Gravado agora: Rua do Outro/);
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientPhone, "(81) 97777-7777");
  assert.equal(server.release.recipientStreet, "Rua do Outro");
  await view.unmount();
});

test("T-12 quem não vê dado pessoal salva duas vezes sem conflito e sem mandar máscara", async () => {
  const server = serve({}, { readsPersonal: false });
  const view = await mount(READER);
  await type(field(view, "recipientNumber"), "100");
  await press(view, SAVE);
  assert.equal(shown(view, "recipientNumber"), "", "gravou: o rascunho sai do campo");
  await type(field(view, "recipientComplement"), "Fundos");
  await press(view, SAVE);
  assert.equal(dialog(view), undefined, "a própria gravação não vira conflito");
  assert.deepEqual(server.sentTo("/recipient"), [
    { recipient_number: "100", expected_version: `${RID}:1` },
    { recipient_complement: "Fundos", expected_version: `${RID}:2` },
  ]);
  assert.doesNotMatch(JSON.stringify(server.bodies), /•/);

  // Resposta perdida: repetir a própria gravação recebe a recusa (quem não lê dado pessoal não descobre se o valor é igual).
  server.loseNextAnswer = true;
  await type(field(view, "recipientNumber"), "200");
  await press(view, SAVE);
  assert.match(text(section(view.container, "quem-retira")), /A resposta do servidor não chegou/);
  assert.equal(shown(view, "recipientNumber"), "200", "o digitado continua");
  await press(view, SAVE);
  const words = windowText(view);
  assert.match(words, /Número.*Foi alterado depois que você abriu a tela/);
  assert.doesNotMatch(words, /outra pessoa|alguém|outro usuário/i, "a tela não culpa ninguém");
  assert.doesNotMatch(words, /•|Gravado agora/);
  await press(view, OVERWRITE);
  assert.equal(server.release.recipientNumber, "200");
  assert.equal(dialog(view), undefined);
  await view.unmount();
});

test("T-12 quem vê dado pessoal repete a gravação de resposta perdida e termina gravado, sem janela", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  server.loseNextAnswer = true;
  await type(field(view, "recipientNumber"), "200");
  await press(view, SAVE);
  await press(view, SAVE);
  assert.equal(dialog(view), undefined);
  assert.equal(server.release.contentVersion, 2, "gravou uma vez só");
  assert.equal(shown(view, "recipientNumber"), "200");
  assert.equal(disabled(button(view.container, SAVE)), true);
  await view.unmount();
});

test("rascunho e versão sobrevivem à releitura; fechar a janela sem escolher não grava nem perde o digitado", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientPhone"), "(81) 97777-7777");
  // Autorizar relê a liberação (o mesmo caminho de receber, quitar e desfazer).
  server.release = { ...server.release, authorityApprovedAt: "2026-12-22T12:00:00.000Z" };
  await tick();
  assert.equal(shown(view, "recipientPhone"), "(81) 97777-7777");
  server.other({ recipient_phone: "(81) 98888-8888" });
  await press(view, SAVE);
  const box = dialog(view);
  assert.ok(box, "a janela do que mudou devia estar aberta");
  let stopped = false;
  await act(async () => (propsOf(box).onKeyDown as (event: unknown) => void)({ key: "Escape", stopPropagation: () => (stopped = true), preventDefault() {} }));
  await settle();
  assert.equal(stopped, true);
  assert.equal(dialog(view), undefined);
  assert.equal(shown(view, "recipientPhone"), "(81) 97777-7777");
  await press(view, SAVE);
  assert.ok(dialog(view), "a versão do primeiro toque continua valendo");
  assert.equal(server.release.recipientPhone, "(81) 98888-8888");
  await view.unmount();
});

test("releitura que falha depois da recusa: a janela só oferece tentar de novo e nada é gravado", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientPhone"), "(81) 97777-7777");
  server.other({ recipient_phone: "(81) 98888-8888" });
  server.releaseStatus = 503;
  await press(view, SAVE);
  assert.match(windowText(view), /Não foi possível ler o que está gravado agora/);
  assert.equal(button(view.container, OVERWRITE), undefined);
  server.releaseStatus = 200;
  await click(button(dialog(view)!, "Tentar novamente"), "Tentar novamente");
  assert.match(windowText(view), /Gravado agora: \(81\) 98888-8888/);
  assert.equal(shown(view, "recipientPhone"), "(81) 97777-7777");
  await view.unmount();
});

test("concluir manda a versão lida: se mudou, diz o que mudou, relê e só conclui na segunda vez", async () => {
  const server = serve({ transportMode: "CONVENIADO", authorityApprovedAt: "2026-12-22T12:00:00.000Z" });
  const view = await mount(OPERATOR);
  server.other({ recipient_phone: "(81) 98888-8888" });
  await press(view, "Concluir liberação");
  await press(view, "Confirmar saída");
  assert.equal(server.release.status, "IN_PROGRESS", "não concluiu com dado que a pessoa não viu");
  assert.match(text(section(view.container, "pre-condicoes")), /Esta liberação foi alterada depois que você abriu a tela \(Telefone\)/);
  assert.equal(shown(view, "recipientPhone"), "(81) 98888-8888", "a tela releu");
  assert.equal(button(view.container, OVERWRITE), undefined, "concluir não tem gravar por cima");
  await press(view, "Concluir liberação");
  await press(view, "Confirmar saída");
  assert.equal(server.release.status, "COMPLETED");
  assert.deepEqual(server.sentTo("/consume"), [{ expected_version: `${RID}:1` }, { expected_version: `${RID}:2` }]);
  await view.unmount();
});

test("liberação encerrada e outra aberta: a frase diz isso e nada da antiga é gravado na nova", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientPhone"), "(81) 97777-7777");
  server.release = { ...RELEASE, id: "850e8400-e29b-41d4-a716-446655440002", recipientPhone: "(81) 95555-5555" };
  await press(view, SAVE);
  assert.match(text(view.container), /Esta liberação foi encerrada e outra foi aberta\. Confira a atual\./);
  assert.equal(server.release.recipientPhone, "(81) 95555-5555");
  assert.equal(shown(view, "recipientPhone"), "(81) 95555-5555", "o rascunho era da liberação encerrada");
  await view.unmount();
});

test("clique duplo no mesmo instante manda uma gravação só", async () => {
  const server = serve();
  const view = await mount(OPERATOR);
  await type(field(view, "recipientNumber"), "9");
  const save = propsOf(button(view.container, SAVE)).onClick as (event: unknown) => void;
  await act(async () => { save({}); save({}); });
  await settle();
  assert.equal(server.sentTo("/recipient").length, 1);
  await view.unmount();
});

test("validade do reboque: vai a data lida; se já é outra, nada é gravado e a atual aparece", async () => {
  const truck = { id: "v-1", plate: "SEM0A00", kind: "RAMPA", isActive: true, authorizedUntil: null as string | null };
  const server = serve({ transportMode: "THIRD_PARTY", carrierPlate: "SEM0A00" }, { vehicles: [truck] });
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("carrier-check")) return base(input, init);
    const until = truck.authorizedUntil;
    return json(200, { data: until ? { registered: true, authorized: true, authorizedUntil: `${until}T23:59:59.999-03:00`, reason: null } : { registered: true, authorized: false, authorizedUntil: null, reason: "authorization_missing" } });
  }) as typeof fetch;
  const view = await mount(WITH_FLEET);
  await type(byId(view.container, "release-carrier-until"), "2099-01-10");
  truck.authorizedUntil = "2099-06-30";
  await press(view, "Informar validade do reboque");
  assert.deepEqual(server.sentTo("/provider-vehicles/v-1"), [{ authorizedUntil: "2099-01-10", expected_authorized_until: null }]);
  assert.equal(truck.authorizedUntil, "2099-06-30");
  assert.match(text(section(view.container, "transporte")), /30\/06\/2099/);
  await view.unmount();
});
