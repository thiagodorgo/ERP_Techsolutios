import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-06b — conserto da VOLTA da conferência do PR #717 (diario-conf-pr717-gem-17, achados F1, F2 e F4).
// O painel REAL de fotos montado no mini-DOM do repositório, com o `fetch` como único dublê:
//   F1 (t1-10) — ao abrir a posição, o fluxo de invalidar avisa que a foto não é apagada e, quando é a ÚNICA foto válida de
//               uma posição obrigatória da entrada, que a custódia só ativa quando chegar outra; a ação real usa a foto certa.
//   F2 (t1-22) — o bloco "Fora do normal" mostra o processo parado em recepção com obrigatória pendente e a foto trocada
//               depois da entrada (só troca COMPROVADA pelo histórico), sem inventar duração nem troca.
//   F4 (t1-04) — a barra "Obrigatórias da entrada: X de Y · faltam A e B" conta só o conjunto obrigatório, só na Entrada.
// O limiar de "muito depois da entrada" NÃO foi decidido pelo dono: o destaque é factual, sem limiar (estudo-falha-pr717-2).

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
const { AuthProvider } = await import("../src/providers/AuthProvider");
const panelModule = await import("../src/modules/patios/processes/components/InspectionPhotosPanel");
const { InspectionPhotosPanel } = panelModule;

type InspectionView = NonNullable<import("../src/modules/patios/processes/processes.types").InspectionView>;
type PhotoItem = import("../src/modules/patios/processes/processes.types").InspectionPhotoItem;
type HistoryItem = import("../src/modules/patios/processes/processes.types").InspectionPhotoHistoryItem;
type Stage = import("../src/modules/patios/processes/processes.types").InspectionPhotoStage;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ---- o servidor de mentira ------------------------------------------------------------------------------------------
type Call = { readonly method: string; readonly url: string; readonly body: unknown };
let calls: Call[] = [];
let historyReply: unknown[] = [];
let failNextPhotoUpload = false;
let presentationsReply: unknown = { items: [], total: 0 };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const rawBody = init?.body;
  const call: Call = {
    method: init?.method ?? "GET",
    url: String(input),
    body: rawBody instanceof FormData ? rawBody : rawBody ? JSON.parse(String(rawBody)) : undefined,
  };
  calls.push(call);
  if (call.method === "GET" && call.url.includes("/inspection/photos/history")) {
    return new Response(JSON.stringify({ data: historyReply }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (call.method === "GET" && call.url.includes("/impound-presentations")) {
    return new Response(JSON.stringify(presentationsReply), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (call.method === "POST" && call.url.endsWith("/inspection/photos")) {
    if (failNextPhotoUpload) {
      failNextPhotoUpload = false;
      throw new TypeError("conexão interrompida");
    }
    return new Response(JSON.stringify({ data: null }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (call.method === "POST" && call.url.includes("/invalidate")) {
    return new Response(JSON.stringify({ data: null }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  // Prévia da foto: indisponível de propósito (o teste não depende da imagem).
  return new Response(JSON.stringify({ error: { code: "SEM_ROTA", reason: "sem_rota", message: call.url } }), { status: 404, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

// ---- dados de teste (fictícios) -------------------------------------------------------------------------------------
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ENTERED_AT = new Date(Date.now() - 14 * DAY - HOUR);
const at = (offsetMs: number) => new Date(ENTERED_AT.getTime() + offsetMs).toISOString();

const photo = (id: string, stage: Stage, position: string, createdAt: string): PhotoItem => ({
  id,
  stage,
  position,
  set: position,
  fileUrl: `/api/v1/impound-processes/process-test/inspection/photos/${id}/download`,
  status: "stored",
  createdAt,
  uploadedByName: "Agente de teste",
  duplicate: false,
});
const historyItem = (base: PhotoItem & { readonly presentationId?: string }, status: "stored" | "invalidated"): Record<string, unknown> => ({
  id: base.id,
  stage: base.stage,
  position: base.position,
  downloadPath: base.fileUrl,
  presentationId: base.presentationId,
  status,
  createdAt: base.createdAt,
  uploadedByName: base.uploadedByName,
  duplicate: false,
  invalidatedReason: status === "invalidated" ? "Foto de outro veículo" : null,
  invalidatedByName: status === "invalidated" ? "Gestor de teste" : null,
  invalidatedAt: status === "invalidated" ? at(3 * HOUR) : null,
});

const POSITIONS: InspectionView["positions"] = [
  { stage: "ENTRY", code: "FRONT", label: "Frente", howTo: "Fotografe a frente.", recommended: false, compareKey: "FRONT" },
  { stage: "ENTRY", code: "REAR", label: "Traseira", howTo: "Fotografe a traseira.", recommended: false, compareKey: "REAR" },
  { stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "Fotografe o teto.", recommended: false, compareKey: null },
  { stage: "ENTRY", code: "LEFT", label: "Lateral esquerda", howTo: "Fotografe a lateral.", recommended: false, compareKey: null },
  { stage: "EXIT", code: "PHOTO_01", label: "Foto 1", howTo: "Fotografe a saída.", recommended: false, compareKey: null },
];

function viewWith(photos: PhotoItem[], requiredSets: string[] = ["FRONT", "REAR", "ROOF"]): InspectionView {
  return {
    inspection: {
      id: "inspection-test",
      processId: "process-test",
      inspectedAt: ENTERED_AT.toISOString(),
      agentName: null,
      bodyworkState: null,
      paintState: null,
      tiresState: null,
      internalObjects: null,
      missingEquipment: null,
      odometerKm: null,
      observations: null,
      signerName: null,
      signatureStatus: "ABSENT",
      signatureStatusLabel: "Ausente",
      signedAt: null,
      completedAt: null,
    },
    photos,
    requiredSets,
    complete: false,
    stages: [
      { code: "ENTRY", label: "Entrada" },
      { code: "EXIT", label: "Saída" },
      { code: "DOCUMENTS", label: "Documentos" },
      { code: "REPAIRS", label: "Reparos" },
    ],
    positions: POSITIONS,
  };
}

const ALL_PERMISSIONS = ["impound:read", "impound:inspect", "screen:patios:processo:fotos", "screen:patios:processo:fotos:invalidar"];
const RECEPTION = { status: "RECEPTION" as const, enteredAt: ENTERED_AT.toISOString() };

type Mounted = { readonly container: MiniDomElement; readonly unmount: () => Promise<void> };
async function mount(
  view: InspectionView,
  history: unknown[],
  processSummary: { status: string; enteredAt: string | null } = RECEPTION,
  permissions: readonly string[] = ALL_PERMISSIONS,
): Promise<Mounted> {
  calls = [];
  historyReply = history;
  dom.storage.clear();
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(InspectionPhotosPanel, {
          processId: "process-test",
          view,
          context: { permissions },
          processSummary,
          onChanged: () => undefined,
        } as never),
      ),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const button = (container: MiniDomElement, label: RegExp) => elements(container, (el) => el.localName === "button" && label.test(text(el)))[0];
const positionButton = (container: MiniDomElement, code: string) => elements(container, (el) => el.getAttribute("data-photo-position") === code)[0];
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "botão ausente");
  await act(async () => (propsOf(el).onClick as () => void)());
  await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
}

const RETENTION = /A foto não é apagada\./;
const ONLY_REQUIRED = (label: string) => new RegExp(`${label} é obrigatória\\..*Esta é a única foto válida da posição: depois de invalidar, a custódia só ativa quando chegar outra\\.`);

// ---- F1 · t1-10 -------------------------------------------------------------------------------------------------------
test("F1-aviso-antes-de-invalidar: posição obrigatória com UMA foto válida (e uma no histórico) mostra os dois avisos antes de invalidar, e a ação usa a foto escolhida", async () => {
  const oldFront = photo("front-old", "ENTRY", "FRONT", at(10 * 60 * 1000));
  const newFront = photo("front-new", "ENTRY", "FRONT", at(2 * HOUR + 40 * 60 * 1000));
  const view = await mount(viewWith([newFront]), [historyItem(oldFront, "invalidated"), historyItem(newFront, "stored")]);
  try {
    assert.doesNotMatch(text(view.container), RETENTION, "o aviso só aparece com a posição aberta");
    await click(positionButton(view.container, "FRONT"));
    const content = text(view.container);
    assert.match(content, RETENTION);
    assert.match(content, /Sai da contagem e da galeria e fica no histórico/);
    assert.match(content, ONLY_REQUIRED("Frente"));
    const submit = button(view.container, /Invalidar foto selecionada/);
    assert.equal(propsOf(submit!).disabled, true, "motivo é obrigatório");
    const reasonInput = elements(view.container, (el) => el.localName === "input" && propsOf(el).maxLength === 500)[0];
    await type(reasonInput, "Placa não confere");
    await click(button(view.container, /Invalidar foto selecionada/));
    const post = calls.find((call) => call.method === "POST");
    assert.ok(post, "a invalidação foi pedida ao servidor");
    assert.match(post.url, /\/impound-processes\/process-test\/inspection\/photos\/front-new\/invalidate$/);
    assert.deepEqual(post.body, { reason: "Placa não confere" });
  } finally {
    await view.unmount();
  }
});

test("F1-controles: duas fotos válidas, posição opcional e etapa de saída não mostram o aviso de única obrigatória; todas mantêm o aviso de retenção", async () => {
  const twoValid = await mount(viewWith([photo("f1", "ENTRY", "FRONT", at(HOUR)), photo("f2", "ENTRY", "FRONT", at(2 * HOUR))]), []);
  try {
    await click(positionButton(twoValid.container, "FRONT"));
    assert.match(text(twoValid.container), RETENTION);
    assert.doesNotMatch(text(twoValid.container), /única foto válida/);
  } finally {
    await twoValid.unmount();
  }
  const optionalAndExit = await mount(viewWith([photo("l1", "ENTRY", "LEFT", at(HOUR)), photo("x1", "EXIT", "PHOTO_01", at(DAY))]), []);
  try {
    await click(positionButton(optionalAndExit.container, "LEFT"));
    assert.match(text(optionalAndExit.container), RETENTION);
    assert.doesNotMatch(text(optionalAndExit.container), /única foto válida/, "posição opcional não avisa");
    await click(elements(optionalAndExit.container, (el) => el.getAttribute("role") === "tab" && /Saída/.test(text(el)))[0]);
    await click(positionButton(optionalAndExit.container, "PHOTO_01"));
    assert.match(text(optionalAndExit.container), RETENTION);
    assert.doesNotMatch(text(optionalAndExit.container), /única foto válida/, "a saída não exige foto");
  } finally {
    await optionalAndExit.unmount();
  }
});

// ---- F2 · t1-22 -------------------------------------------------------------------------------------------------------
test("F2-painel: recepção com obrigatórias pendentes e troca comprovada pelo histórico aparecem em Fora do normal (o painel é o das duas superfícies; a prop processSummary é obrigatória no check de tipos)", async () => {
  const oldFront = photo("front-old", "ENTRY", "FRONT", at(10 * 60 * 1000));
  const newFront = photo("front-new", "ENTRY", "FRONT", at(2 * HOUR + 40 * 60 * 1000));
  const view = await mount(viewWith([newFront]), [historyItem(oldFront, "invalidated"), historyItem(newFront, "stored")]);
  try {
    const content = text(view.container);
    assert.match(content, /Fora do normal/);
    assert.match(content, /Em recepção há 14 dias, com 2 obrigatórias pendentes/);
    assert.match(content, /Frente trocada 2 h 40 min depois da entrada/);
  } finally {
    await view.unmount();
  }
});

test("F2-sem-falso-positivo no painel: fora da recepção e sem histórico de troca não há destaque", async () => {
  const lateFirst = photo("front-late", "ENTRY", "FRONT", at(5 * DAY));
  const view = await mount(viewWith([lateFirst]), [historyItem(lateFirst, "stored")], { status: "ACTIVE_CUSTODY", enteredAt: ENTERED_AT.toISOString() });
  try {
    const content = text(view.container);
    assert.doesNotMatch(content, /Fora do normal/);
    assert.doesNotMatch(content, /trocada/);
    assert.doesNotMatch(content, /Em recepção há/);
  } finally {
    await view.unmount();
  }
});

test("F2-regras (função pura com relógio explícito): sem data não inventa duração nem troca; troca exige histórico invalidado anterior na MESMA etapa e posição", () => {
  const build = panelModule.buildPhotoAbnormalHighlights;
  assert.equal(typeof build, "function", "o painel deriva os destaques de uma função pura");
  const entered = "2026-11-01T10:00:00.000Z";
  const now = new Date("2026-11-15T11:00:00.000Z");
  const oldFront = { ...photo("old", "ENTRY", "FRONT", "2026-11-01T10:10:00.000Z"), status: "invalidated", invalidatedReason: "x", invalidatedBy: null, invalidatedByName: null, invalidatedAt: "2026-11-01T13:00:00.000Z" } as HistoryItem;
  const newFront = photo("new", "ENTRY", "FRONT", "2026-11-01T12:40:00.000Z");
  const texts = (args: Parameters<typeof build>[0]) => build(args).map((item) => item.text);

  // recepção pendente com relógio fixo; a troca usa a hora da substituta, não a hora de abrir a tela
  assert.deepEqual(texts({ view: viewWith([newFront]), history: [oldFront], processSummary: { status: "RECEPTION", enteredAt: entered }, now }), [
    "Em recepção há 14 dias, com 2 obrigatórias pendentes",
    "Frente trocada 2 h 40 min depois da entrada",
  ]);
  // sem data de entrada: o fato de estar em recepção fica, sem duração; nenhuma troca é inventada
  assert.deepEqual(texts({ view: viewWith([newFront]), history: [oldFront], processSummary: { status: "RECEPTION", enteredAt: null }, now }), [
    "Em recepção com 2 obrigatórias pendentes",
  ]);
  // primeiro envio tardio, sem foto invalidada antes: não é troca
  assert.deepEqual(texts({ view: viewWith([newFront]), history: [], processSummary: { status: "ACTIVE_CUSTODY", enteredAt: entered }, now }), []);
  // invalidada em OUTRA posição ou OUTRA etapa: não é troca desta posição
  const otherPosition = { ...oldFront, position: "REAR", set: "REAR" } as HistoryItem;
  const otherStage = { ...oldFront, stage: "EXIT", position: "FRONT" } as HistoryItem;
  assert.deepEqual(texts({ view: viewWith([newFront]), history: [otherPosition, otherStage], processSummary: { status: "ACTIVE_CUSTODY", enteredAt: entered }, now }), []);
  // a foto invalidada foi enviada DEPOIS da válida: a válida não a substituiu
  const laterInvalid = { ...oldFront, createdAt: "2026-11-01T13:30:00.000Z" } as HistoryItem;
  assert.deepEqual(texts({ view: viewWith([newFront]), history: [laterInvalid], processSummary: { status: "ACTIVE_CUSTODY", enteredAt: entered }, now }), []);
  // recepção SEM obrigatória pendente: não é fora do normal
  const complete = [photo("a", "ENTRY", "FRONT", entered), photo("b", "ENTRY", "REAR", entered), photo("c", "ENTRY", "ROOF", entered)];
  assert.deepEqual(texts({ view: viewWith(complete), history: [], processSummary: { status: "RECEPTION", enteredAt: entered }, now }), []);
  // uma obrigatória: singular
  const oneMissing = [photo("a", "ENTRY", "FRONT", entered), photo("b", "ENTRY", "REAR", entered)];
  assert.deepEqual(texts({ view: viewWith(oneMissing), history: [], processSummary: { status: "RECEPTION", enteredAt: "2026-11-15T09:00:00.000Z" }, now }), [
    "Em recepção há 2 h, com 1 obrigatória pendente",
  ]);
});

// ---- F4 · t1-04 -------------------------------------------------------------------------------------------------------
test("F4-barra-obrigatorias-completa: conta só o conjunto obrigatório da entrada (não fotos nem posições), lista todas as faltantes e some fora da Entrada", async () => {
  const photos = [photo("f1", "ENTRY", "FRONT", at(HOUR)), photo("f2", "ENTRY", "FRONT", at(2 * HOUR)), photo("l1", "ENTRY", "LEFT", at(HOUR))];
  const view = await mount(viewWith(photos), [], { status: "ACTIVE_CUSTODY", enteredAt: ENTERED_AT.toISOString() });
  try {
    const content = text(view.container);
    assert.match(content, /Obrigatórias da entrada: 1 de 3/);
    assert.match(content, /faltam Traseira e Teto/);
    assert.match(content, /Fotos em vermelho são obrigatórias para ativar a custódia\./);
    const bar = elements(view.container, (el) => el.localName === "progress" && el.getAttribute("aria-label") === "Fotos obrigatórias da entrada")[0];
    assert.ok(bar, "a barra das obrigatórias existe");
    assert.equal(propsOf(bar).value, 1);
    assert.equal(propsOf(bar).max, 3);
    await click(elements(view.container, (el) => el.getAttribute("role") === "tab" && /Saída/.test(text(el)))[0]);
    assert.doesNotMatch(text(view.container), /Obrigatórias da entrada:/, "a barra é só da Entrada");
    assert.doesNotMatch(text(view.container), /Fotos em vermelho são obrigatórias/);
  } finally {
    await view.unmount();
  }
});

test("F4-variantes: todas completas e nenhuma exigida (sem dividir por zero nem simular pendência)", () => {
  const progress = panelModule.buildRequiredEntryProgress;
  assert.equal(typeof progress, "function", "o resumo das obrigatórias sai de uma função pura");
  const complete = [photo("a", "ENTRY", "FRONT", at(0)), photo("b", "ENTRY", "REAR", at(0)), photo("c", "ENTRY", "ROOF", at(0)), photo("d", "ENTRY", "FRONT", at(0))];
  assert.deepEqual(progress(viewWith(complete)), { required: 3, done: 3, missingLabels: [] });
  assert.deepEqual(progress(viewWith(complete, [])), { required: 0, done: 0, missingLabels: [] });
  assert.deepEqual(progress(viewWith([], ["FRONT", "REAR", "ROOF", "FRONT"])), { required: 3, done: 0, missingLabels: ["Frente", "Traseira", "Teto"] });
  const invalidatedFront = { ...photo("i", "ENTRY", "FRONT", at(0)), status: "invalidated" };
  assert.deepEqual(progress(viewWith([invalidatedFront, photo("r", "ENTRY", "REAR", at(0))])), { required: 3, done: 1, missingLabels: ["Frente", "Teto"] }, "foto invalidada não conta");
});

test("F4-completas no painel: mostra 3 de 3 e a liberação para ativar, sem o aviso do vermelho", async () => {
  const complete = [photo("a", "ENTRY", "FRONT", at(0)), photo("b", "ENTRY", "REAR", at(0)), photo("c", "ENTRY", "ROOF", at(0))];
  const view = await mount(viewWith(complete), [], { status: "ACTIVE_CUSTODY", enteredAt: ENTERED_AT.toISOString() });
  try {
    const content = text(view.container);
    assert.match(content, /Obrigatórias da entrada: 3 de 3/);
    assert.match(content, /completas: a custódia pode ser ativada/);
    assert.doesNotMatch(content, /Fotos em vermelho são obrigatórias/);
  } finally {
    await view.unmount();
  }
});

const REPAIRS_POSITIONS: InspectionView["positions"] = [
  ...POSITIONS,
  ...Array.from({ length: 18 }, (_, index) => ({
    stage: "REPAIRS" as const, code: `PHOTO_${String(index + 1).padStart(2, "0")}`,
    label: `Reparo ${index + 1}`, howTo: "Fotografe o reparo.", recommended: false, compareKey: null,
  })),
];
const repairsView = () => ({ ...viewWith([]), positions: REPAIRS_POSITIONS });
const repairsTab = (container: MiniDomElement) => elements(container, (el) => el.getAttribute("role") === "tab" && /Reparos/.test(text(el)))[0];
const fileInput = (container: MiniDomElement) => elements(container, (el) => el.localName === "input" && propsOf(el).type === "file")[0];
async function chooseRepairFile(container: MiniDomElement, name = "reparo.jpg") {
  const input = fileInput(container);
  assert.ok(input, "campo de arquivo ausente");
  await act(async () => {
    (propsOf(input).onChange as (event: unknown) => void)({
      currentTarget: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xdb])], name, { type: "image/jpeg" })] },
    });
  });
  await settle();
}

test("REPAIRS com obrigação aberta: o painel consulta a obrigação e envia presentation_id no multipart", async () => {
  presentationsReply = { items: [{ id: "obrigacao-test", processId: "process-test", presentedAt: null, voidedAt: null }], total: 1 };
  const view = await mount(repairsView(), [], { status: "RELEASED_FOR_REPAIR", enteredAt: ENTERED_AT.toISOString() });
  try {
    await click(repairsTab(view.container));
    assert.ok(calls.some((call) => call.url.includes("/impound-presentations")), "o painel consulta a obrigação de reapresentação");
    await click(positionButton(view.container, "PHOTO_01"));
    await chooseRepairFile(view.container);
    const send = button(view.container, /Enviar para esta posição/);
    assert.equal(propsOf(send!).disabled, false, "com obrigação aberta o envio fica disponível");
    await click(send);
    const post = calls.find((call) => call.method === "POST" && call.url.endsWith("/inspection/photos"));
    assert.ok(post, "o envio foi pedido ao servidor");
    const form = post.body as FormData;
    assert.equal(form.get("stage"), "REPAIRS");
    assert.equal(form.get("position"), "PHOTO_01");
    assert.equal(form.get("presentation_id"), "obrigacao-test");
  } finally {
    await view.unmount();
  }
});

test("REPAIRS sem obrigação aberta: o painel avisa, não deixa enviar e não chama o servidor", async () => {
  presentationsReply = { items: [], total: 0 };
  const view = await mount(repairsView(), [], { status: "RELEASED_FOR_REPAIR", enteredAt: ENTERED_AT.toISOString() });
  try {
    await click(repairsTab(view.container));
    assert.match(text(view.container), /Reparos sem obrigação aberta/);
    await click(positionButton(view.container, "PHOTO_01"));
    await chooseRepairFile(view.container);
    assert.equal(propsOf(button(view.container, /Enviar para esta posição/)!).disabled, true);
    assert.equal(calls.some((call) => call.method === "POST" && call.url.endsWith("/inspection/photos")), false);
  } finally {
    await view.unmount();
  }
});


test("T-RAP-CONSOLE-01 mantém arquivo e ação na posição após falha de conexão", async () => {
  presentationsReply = { items: [{ id: "obrigacao-test", processId: "process-test", presentedAt: null, voidedAt: null }], total: 1 };
  failNextPhotoUpload = true;
  const view = await mount(repairsView(), [], { status: "RELEASED_FOR_REPAIR", enteredAt: ENTERED_AT.toISOString() });
  try {
    await click(repairsTab(view.container));
    await click(positionButton(view.container, "PHOTO_18"));
    await chooseRepairFile(view.container);
    await click(button(view.container, /Enviar para esta posição/));
    await click(positionButton(view.container, "PHOTO_17"));
    assert.equal(propsOf(button(view.container, /Enviar para esta posição/)!).disabled, true);
    await chooseRepairFile(view.container, "outro-reparo.jpg");
    await click(button(view.container, /Enviar para esta posição/));
    await click(positionButton(view.container, "PHOTO_18"));
    assert.match(text(view.container), /reparo\.jpg/);
    await click(button(view.container, /Reenviar para esta posição/));
    const forms = calls.filter((call) => call.method === "POST" && call.url.endsWith("/inspection/photos")).map((call) => call.body as FormData);
    assert.deepEqual(forms.map((form) => form.get("position")), ["PHOTO_18", "PHOTO_17", "PHOTO_18"]);
    assert.deepEqual(forms.map((form) => form.get("presentation_id")), ["obrigacao-test", "obrigacao-test", "obrigacao-test"]);
    const [first, other, retry] = forms.map((form) => form.get("client_action_id"));
    assert.ok(typeof first === "string" && first.length > 0);
    assert.notEqual(other, first);
    assert.equal(retry, first);
    assert.deepEqual(forms.map((form) => (form.get("file") as File).name), ["reparo.jpg", "outro-reparo.jpg", "reparo.jpg"]);
  } finally {
    failNextPhotoUpload = false;
    await view.unmount();
  }
});

test("T-RAP-CONSOLE-02 conta as 18 posições e filtra as que ainda não têm foto válida", async () => {
  const presentationId = "obrigacao-test";
  presentationsReply = { items: [{ id: presentationId, processId: "process-test", presentedAt: null, voidedAt: null }], total: 1 };
  const valid = { ...photo("foto-corrigida", "REPAIRS", "PHOTO_01", at(4 * HOUR)), presentationId };
  const rejected = { ...photo("foto-recusada", "REPAIRS", "PHOTO_18", at(2 * HOUR)), presentationId };
  const oldVersion = { ...photo("foto-anterior", "REPAIRS", "PHOTO_01", at(1 * HOUR)), presentationId };
  const priorRepair = { ...photo("foto-de-outro-reparo", "REPAIRS", "PHOTO_18", at(0)), presentationId: "reapresentacao-anterior" };
  const view = await mount({ ...repairsView(), photos: [valid, priorRepair] }, [historyItem(rejected, "invalidated"), historyItem(oldVersion, "invalidated")]);
  try {
    await click(repairsTab(view.container));
    assert.equal(elements(view.container, (el) => el.hasAttribute("data-photo-position")).length, 18);
    const corrected = positionButton(view.container, "PHOTO_01");
    assert.match(text(corrected!), /1 foto/);
    await click(corrected);
    assert.match(text(view.container), /Foto invalidada.*Foto de outro veículo/s);
    await click(button(view.container, /Posições sem foto/));
    assert.equal(elements(view.container, (el) => el.hasAttribute("data-photo-position")).length, 17);
    assert.equal(positionButton(view.container, "PHOTO_01"), undefined);
    assert.ok(positionButton(view.container, "PHOTO_18"));
  } finally {
    await view.unmount();
  }
});

test("T-RAP-CONSOLE-03 oculta o envio de reparo quando a sessão pode somente consultar", async () => {
  presentationsReply = { items: [{ id: "obrigacao-test", processId: "process-test", presentedAt: null, voidedAt: null }], total: 1 };
  const view = await mount(repairsView(), [], RECEPTION, ["impound:read", "screen:patios:processo:fotos"]);
  try {
    await click(repairsTab(view.container));
    await click(positionButton(view.container, "PHOTO_01"));
    assert.equal(button(view.container, /Escolher arquivo|Enviar para esta posição/), undefined);
    assert.equal(fileInput(view.container), undefined);
    assert.match(text(view.container), /não tem permissão para enviar nesta etapa/);
    assert.equal(calls.some((call) => call.method === "POST"), false);
  } finally {
    await view.unmount();
  }
});

test("T-RAP-ESC: a galeria consome Escape antes das camadas externas", async () => {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const Gallery = panelModule.PhotoGallery;
  function OpenGallery() {
    const [open, setOpen] = React.useState(true);
    return open ? React.createElement(Gallery, {
      photos: [{
        id: "entry-front",
        fileUrl: "/api/v1/impound-processes/process-test/inspection/photos/entry-front/download",
        label: "Frente",
        stageLabel: "Entrada",
        note: "Foto de teste",
        side: null,
      }],
      index: 0,
      context: {},
      onIndex: () => undefined,
      onClose: () => setOpen(false),
    }) : null;
  }
  try {
    await act(async () => root.render(React.createElement(OpenGallery)));
    const dialogs = () => elements(container, (element) => element.getAttribute("role") === "dialog");
    assert.equal(dialogs().length, 1);
    const escape = new Event("keydown", { cancelable: true });
    Object.defineProperty(escape, "key", { value: "Escape" });
    await act(async () => { window.dispatchEvent(escape); });
    assert.equal(dialogs().length, 0);
    assert.ok(escape.defaultPrevented, "as camadas externas não devem tratar o mesmo Escape");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
