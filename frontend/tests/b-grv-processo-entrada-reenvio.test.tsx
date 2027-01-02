import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F1) — T-11 (CA-07): "Novo processo" MONTADO, com o papel de verdade (permissões do catálogo do
// servidor) e um servidor de mentira. A chave do envio mora no rascunho da pessoa; a tela diz repetição, conflito, placa já
// aberta e falta de confirmação sem nunca dizer que falhou quando abriu. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog");
const { IMPOUND_STATUSES } = await import("../../src/modules/impound/impound.types");
const { ApiError, apiRequest } = await import("../src/services/api/client");
const { NovoProcessoModal } = await import("../src/modules/patios/processes/components/NovoProcessoModal");
const { EMPTY_PROCESS_DRAFT, processDraftKey, readProcessDraft, writeProcessDraft } = await import("../src/modules/patios/processes/processes.draft");

type Json = Record<string, any>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const VEHICLE_TYPE = "55555555-5555-4555-8555-555555555555";
const FIVE = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
const [OPERATOR] = FIVE;
const permissionsOf = (role: string) => [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!];
const ORG = "org-sintetica";
const ANA = "88888888-8888-4888-8888-888888888881";
const BIA = "88888888-8888-4888-8888-888888888882";
const YARD = "22222222-2222-4222-8222-222222222222";
const PROFILE = "11111111-1111-4111-8111-111111111111";
const OPENED = "77777777-7777-4777-8777-777777777777";
const OTHER = "77777777-7777-4777-8777-777777777778";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ITEM = { tariffId: "55555555-5555-4555-8555-555555555555", serviceCatalogId: "66666666-6666-4666-8666-666666666666", serviceCatalogName: "Remoção leve", kind: "REMOVAL", kindLabel: "Remoção", quantity: "1" };

type Answer = "queda" | { readonly status: number; readonly body: Json };
const created: Answer = { status: 201, body: { data: { id: OPENED, status: "IN_REMOVAL", vehiclePlate: "ABC1D23", warnings: [] } } };
const replayed: Answer = { status: 200, body: { ...created.body, replayed: true } };
const refusal = (reason: string, details?: Json): Answer => ({ status: 409, body: { error: { code: "IMPOUND_CONFLICT", reason, message: "recusado", ...(details ? { details } : {}) } } });
let answers: Answer[] = [];
let sent: Json[] = [];
let role: string = OPERATOR;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
  if ((init?.method ?? "GET") === "POST") {
    sent.push(JSON.parse(String(init!.body)));
    const answer = answers.shift() ?? created;
    if (answer === "queda") throw new TypeError("Failed to fetch");
    return reply(answer.status, answer.body);
  }
  if (path === "/impound-processes/entry-options") return reply(200, { data: { yards: [{ id: YARD, name: "Pátio Sintético" }], profiles: [{ id: PROFILE, name: "Convênio Sintético" }], vehicleTypes: [{ id: VEHICLE_TYPE, name: "Automóvel" }] } });
  if (path === "/impound-processes/branch-options") return reply(200, { data: { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null } });
  if (path === "/impound-processes/entry-charge-suggestion") return reply(200, { data: { items: [ITEM] } });
  if (path === "/impound-processes/entry-charge-preview" && permissionsOf(role).includes("charging:read")) {
    return reply(200, { data: { currency: "BRL", items: [{ ...ITEM, source: "PROFILE_REMOVAL", billingModeLabel: "Por valor", unitAmount: "180.00", totalAmount: "180.00" }], daily: null, warnings: [] } });
  }
  return reply(403, { error: { code: "FORBIDDEN", reason: "permission_denied", message: "Acesso não permitido." } });
}) as typeof fetch;

type Mounted = { readonly container: MiniDomElement; readonly created: string[]; readonly visited: string[]; unmount(): Promise<void> };
async function mount(options: { role?: string; userId?: string } = {}): Promise<Mounted> {
  role = options.role ?? OPERATOR;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  const mounted: Mounted = { container, created: [], visited: [], unmount: () => act(async () => root.unmount()) };
  const context = { tenantId: ORG, permissions: permissionsOf(role) };
  await act(async () => {
    root.render(
      <NovoProcessoModal
        context={context}
        userId={options.userId ?? ANA}
        onClose={() => undefined}
        onCreated={(process) => void mounted.created.push(process?.id ?? "")}
        onOpenProcess={(id) => void mounted.visited.push(id)}
      />,
    );
  });
  await settle();
  return mounted;
}
const storedDraft = (userId = ANA) => readProcessDraft(processDraftKey(ORG, userId));
function start(queue: Answer[], userId = ANA): void {
  answers = [...queue];
  sent = [];
  writeProcessDraft(processDraftKey(ORG, userId), {
    ...EMPTY_PROCESS_DRAFT, step: 2, plate: "ABC1D23", brand: "Fabricante", model: "Modelo", color: "Cor", ownerName: "Proprietário Sintético", profileId: PROFILE, yardId: YARD,
    originAuthority: "Autoridade Municipal", removalDocumentNumber: "REM-0001", vehicleTypeId: VEHICLE_TYPE,
  });
}
const button = (m: Mounted, label: string) => elements(m.container, (el) => el.localName === "button" && text(el).trim() === label)[0];
async function click(m: Mounted, label: string): Promise<void> {
  const target = button(m, label);
  assert.ok(target, `botão "${label}" na tela: ${text(m.container)}`);
  await act(async () => (propsOf(target).onClick as () => void)());
  await settle();
}
async function save(m: Mounted): Promise<void> {
  const form = elements(m.container, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const says = (m: Mounted, phrase: string) => assert.ok(text(m.container).includes(phrase), `esperava "${phrase}" em: ${text(m.container)}`);
const keys = () => sent.map((body) => body.client_action_id as string);

test("T-11 a tela guarda a chave no rascunho e mostra repetição, conflito, aviso e incerteza", async () => {
  start(["queda", { status: 503, body: { error: { code: "INDISPONIVEL", reason: "fora", message: "x" } } }, replayed]);
  let modal = await mount();
  assert.match(storedDraft()!.actionId, UUID, "a chave está no rascunho antes de qualquer envio");
  await save(modal);
  says(modal, "Não deu para confirmar se o processo foi aberto. Tente de novo aqui: ele não será aberto duas vezes.");
  assert.ok(!text(modal.container).includes("Não foi possível registrar"), "não diz que falhou");
  await save(modal);
  says(modal, "Não deu para confirmar se o processo foi aberto.");
  await modal.unmount();

  modal = await mount();
  await save(modal);
  says(modal, "Este processo já estava aberto; nada foi duplicado.");
  assert.equal(new Set(keys()).size, 1, "queda, nova tentativa e reabertura: a mesma chave");
  assert.deepEqual([sent.length, sent[0]!.warn_open_process, sent[0]!.confirm_open_process], [3, true, undefined]);
  assert.equal(storedDraft(), null, "gravado: o rascunho e a chave saem");
  await click(modal, "Abrir o processo");
  assert.deepEqual(modal.created, [OPENED]);
  await modal.unmount();
});

const input = (m: Mounted, label: string) => {
  const wrapper = elements(m.container, (el) => el.localName === "label" && text(el).includes(label))[0];
  assert.ok(wrapper, `campo "${label}" na tela`);
  return elements(wrapper, (el) => el.localName === "input")[0]!;
};
const fill = (m: Mounted, label: string, value: string) => act(async () => (propsOf(input(m, label)).onChange as (event: unknown) => void)({ target: { value } }));

test("fechar e reabrir: a hora que ninguém tocou volta a ser a de agora; a digitada e o resto ficam", async () => {
  const stale = "2026-01-02T03:04";
  for (const touched of [false, true]) {
    start([]);
    const key = processDraftKey(ORG, ANA);
    writeProcessDraft(key, { ...readProcessDraft(key)!, step: 1, enteredAt: stale, enteredAtTouched: touched });
    const modal = await mount();
    const shown = String(propsOf(input(modal, "Entrada (data e hora)")).value);
    if (touched) assert.equal(shown, stale);
    else assert.ok(Math.abs(new Date(shown).getTime() - Date.now()) < 120_000, `hora atual, veio ${shown}`);
    assert.equal(storedDraft()!.plate, "ABC1D23");
    await modal.unmount();
  }
  start([]);
  const modal = await mount();
  await click(modal, "Voltar");
  await fill(modal, "Entrada (data e hora)", stale);
  await modal.unmount();
  assert.deepEqual([storedDraft()!.enteredAt, storedDraft()!.enteredAtTouched], [stale, true]);
});

test("preencher o campo tira o erro dele, e só o dele", async () => {
  start([]);
  const key = processDraftKey(ORG, ANA);
  writeProcessDraft(key, { ...readProcessDraft(key)!, step: 0, plate: "", brand: "" });
  const modal = await mount();
  await save(modal);
  assert.ok(text(modal.container).includes("Informe a placa."), text(modal.container));
  const errors = () => elements(modal.container, (el) => el.getAttribute("aria-invalid") === "true").length;
  const before = errors();
  await fill(modal, "Placa", "ABC1D23");
  assert.ok(!text(modal.container).includes("Informe a placa."), "o erro da placa sai");
  assert.equal(errors(), before - 1, "os outros erros ficam");
  await modal.unmount();
});

test("T-11b salvar ou cancelar troca a chave", async () => {
  start([created]);
  let modal = await mount();
  await save(modal);
  assert.deepEqual(modal.created, [OPENED], "abertura nova segue direto para o processo");
  await modal.unmount();
  const first = keys()[0]!;
  start([]);
  modal = await mount();
  const second = storedDraft()!.actionId;
  await click(modal, "Cancelar");
  await modal.unmount();
  assert.equal(storedDraft(), null);
  modal = await mount();
  const third = storedDraft()!.actionId;
  await modal.unmount();
  assert.equal(new Set([first, second, third]).size, 3);
});

test("T-11c conflito com o processo da própria pessoa: abrir o processo ou, sendo outro veículo, abrir novo com outra chave", async () => {
  start([refusal("client_action_conflict", { processId: OPENED }), created]);
  const modal = await mount();
  await save(modal);
  says(modal, "Este envio já abriu um processo, com outros dados.");
  await click(modal, "Abrir o processo");
  assert.deepEqual(modal.visited, [OPENED]);
  await click(modal, "É outro veículo: abrir novo");
  const [first, second] = keys();
  assert.match(second!, UUID);
  assert.notEqual(second, first);
  assert.deepEqual(modal.created, [OPENED]);
  await modal.unmount();
});

test("T-11d conflito sem detalhes: a frase e Abrir novo, sem prometer processo nenhum", async () => {
  start([refusal("client_action_conflict"), "queda", created]);
  const modal = await mount();
  await save(modal);
  says(modal, "Este envio já abriu um processo, com outros dados.");
  assert.equal(button(modal, "Abrir o processo"), undefined);
  await click(modal, "Abrir novo");
  assert.notEqual(keys()[1], keys()[0]);
  assert.equal(storedDraft()!.actionId, keys()[1], "a chave nova está no rascunho: a queda seguinte não duplica");
  await save(modal);
  assert.equal(keys()[2], keys()[1], "e a nova tentativa usa a mesma chave nova");
  await modal.unmount();
});

test("T-11j o processo do envio foi anulado: a tela diz isso, nunca que já estava aberto, e abre outro com chave nova", async () => {
  start([refusal("open_process_voided"), created]);
  const modal = await mount();
  await save(modal);
  says(modal, "O processo aberto por este envio foi anulado.");
  assert.ok(!text(modal.container).includes("já estava aberto"));
  assert.equal(button(modal, "Abrir o processo"), undefined);
  await click(modal, "Abrir novo");
  assert.match(keys()[1]!, UUID);
  assert.notEqual(keys()[1], keys()[0]);
  assert.deepEqual(modal.created, [OPENED]);
  await modal.unmount();
});

test("T-11e placa já aberta: abrir o existente, ou abrir outro com a mesma chave e a confirmação", async () => {
  const openedAt = "2026-12-20T13:05:00.000Z";
  start([refusal("open_process_same_plate", { processes: [{ id: OPENED, status: "ACTIVE_CUSTODY", openedAt }, { id: OTHER, status: "RECEPTION", openedAt }] }), created]);
  const modal = await mount();
  await save(modal);
  says(modal, "Já existe processo aberto desta placa neste pátio");
  says(modal, "Custódia ativa, aberto em");
  await click(modal, "Abrir o existente");
  assert.deepEqual(modal.visited, [OPENED]);
  await click(modal, "Abrir outro mesmo assim");
  assert.equal(keys()[1], keys()[0], "a mesma chave");
  assert.equal(sent[1]!.confirm_open_process, true);
  await modal.unmount();

  start([refusal("open_process_same_plate")]);
  const hidden = await mount();
  await save(hidden);
  says(hidden, "Já existe processo aberto desta placa neste pátio");
  assert.equal(button(hidden, "Abrir o existente"), undefined);
  assert.ok(button(hidden, "Abrir outro mesmo assim"));
  await hidden.unmount();
});

test("T-11f os cinco perfis de pátio mandam a chave, inclusive quem não vê valores", async () => {
  for (const each of FIVE) {
    start([created]);
    const modal = await mount({ role: each });
    await save(modal);
    assert.match(keys()[0]!, UUID, each);
    assert.equal(sent[0]!.charge_items.length, 1, each);
    await modal.unmount();
  }
});

test("T-11g computador dividido: a segunda pessoa não herda dados nem chave, e o rascunho antigo da organização é apagado", async () => {
  const storage = (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage;
  const old = `erp:patios:novo-processo:rascunho:${ORG}`;
  start(["queda"]);
  storage.setItem(old, JSON.stringify({ ...storedDraft()!, ownerName: "Proprietário Antigo" }));
  let modal = await mount();
  await save(modal);
  await modal.unmount();
  const ana = storedDraft()!;
  assert.equal(storage.getItem(old), null, "o rascunho sem pessoa sai");

  modal = await mount({ userId: BIA });
  const bia = storedDraft(BIA)!;
  assert.deepEqual([bia.plate, bia.brand, bia.ownerName, bia.step], ["", "", "", 0]);
  assert.notEqual(bia.actionId, ana.actionId);
  assert.ok(!text(modal.container).includes("ABC1D23"));
  await modal.unmount();
  assert.deepEqual(storedDraft(), ana, "o rascunho da primeira pessoa continua dela");
});

async function failure(status: number, error: Json): Promise<InstanceType<typeof ApiError>> {
  answers = [{ status, body: { error } }];
  try {
    await apiRequest("/qualquer", { method: "POST", body: {} });
  } catch (caught) {
    assert.ok(caught instanceof ApiError);
    return caught;
  }
  throw new Error("era para recusar");
}

test("T-11h do 409 só passam identificador, situação conhecida e data; o resto não chega à tela", async () => {
  const openedAt = "2026-12-20T13:05:00.000Z";
  const extra = { ownerName: "Fulano Sintético", phone: "11999990000", vehiclePlate: "XYZ9Z99", totalAmount: "987.65" };
  const valid = { id: OPENED, status: "RECEPTION", openedAt };
  const processes = [{ ...valid, ...extra }, { ...valid, id: "1" }, { ...valid, status: "INVENTADA" }, { ...valid, openedAt: "ontem" }, null, "texto"];
  const samePlate = await failure(409, { code: "IMPOUND_CONFLICT", reason: "open_process_same_plate", message: "x", details: { processes, ...extra } });
  assert.deepEqual(samePlate.processes, [valid]);
  assert.equal(samePlate.details, undefined);
  const conflict = await failure(409, { code: "IMPOUND_CONFLICT", reason: "client_action_conflict", message: "x", details: { processId: OPENED, ...extra } });
  assert.deepEqual(conflict.processes, [{ id: OPENED }]);
  assert.equal((await failure(409, { reason: "client_action_conflict", details: { processId: "../outro" } })).processes, undefined);
  const many = await failure(409, { reason: "open_process_same_plate", details: { processes: Array.from({ length: 9 }, () => valid) } });
  assert.equal(many.processes?.length, 5);
  for (const status of IMPOUND_STATUSES) {
    assert.equal((await failure(409, { reason: "open_process_same_plate", details: { processes: [{ ...valid, status }] } })).processes?.length, 1, `situação do servidor: ${status}`);
  }

  start([refusal("open_process_same_plate", { processes: [{ ...valid, ...extra }], ...extra })]);
  const modal = await mount();
  await save(modal);
  says(modal, "Recepção, aberto em");
  for (const value of Object.values(extra)) assert.ok(!text(modal.container).includes(value), `${value} não aparece`);
  await modal.unmount();
});

test("T-11i os outros erros seguem iguais", async () => {
  const processes = [{ id: OPENED, status: "RECEPTION", openedAt: "2026-12-20T13:05:00.000Z" }];
  for (const [status, reason] of [[409, "duplicate"], [409, undefined], [422, "open_process_same_plate"], [500, "client_action_conflict"]] as const) {
    const error = await failure(status, { code: "X", ...(reason ? { reason } : {}), message: "x", details: { processId: OPENED, processes } });
    assert.deepEqual([error.status, error.reason, error.details, error.processes], [status, reason, undefined, undefined]);
  }
  const item = await failure(422, { code: "CHARGE_INVALID", reason: "x", field: "chargeItems", message: "x", details: { itemIndex: 2, serviceCatalogId: OTHER } });
  assert.deepEqual([item.details, item.field, item.processes], [{ itemIndex: 2, serviceCatalogId: OTHER }, "chargeItems", undefined]);
  // A abertura recusada por outro motivo continua dizendo que nada foi gravado, sem os avisos novos.
  start([{ status: 422, body: { error: { code: "IMPOUND_INVALID", reason: "entry_date_in_future", field: "enteredAt", message: "x" } } }]);
  const modal = await mount();
  await save(modal);
  says(modal, "Nada foi gravado.");
  assert.equal(button(modal, "Abrir novo"), undefined);
  await modal.unmount();
});
