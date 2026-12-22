import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-FECHA-VISTORIA-FOTOS · fatia F2 — "Selecionar itens" e invalidação em lote das fotos da vistoria (web).
// Foto NUNCA é apagada: é invalidada com motivo (D-MIG-FOTO-INVALIDA-NAO-APAGA). Nenhuma rota nova: o lote chama,
// em sequência, a rota por id que já existe.
//   T-FVF-01 (CA-03) só as fotos VÁLIDAS das posições marcadas, com o mesmo motivo, e nada de "Apagar" na tela.
//   T-FVF-02 (CA-04) sem permissão o botão some; falha parcial mostra quantas foram e quais ficaram, mantém só elas
//                    marcadas; 404 "photo_not_found" é "já estava invalidada"; obrigatória nomeada antes do envio.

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
const { InspectionPhotosPanel } = await import("../src/modules/patios/processes/components/InspectionPhotosPanel");
const selection = await import("../src/modules/patios/processes/inspection-photos.selection");

type InspectionView = NonNullable<import("../src/modules/patios/processes/processes.types").InspectionView>;
type PhotoItem = import("../src/modules/patios/processes/processes.types").InspectionPhotoItem;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let index = 0; index < 8; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

type Call = { readonly photoId: string; readonly reason: unknown };
const calls: Call[] = [];
/** Resposta por foto; sem entrada = 200. */
const outcomes = new Map<string, { status: number; reason?: string; saved?: boolean }>();
/** Fotos cuja resposta se perde (a conexão cai); `saved` = o servidor gravou antes de a conexão cair. */
const dropped = new Map<string, { saved: boolean }>();
const savedInvalid = new Set<string>();
const historyState = { down: false };

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/inspection/photos/history")) {
    if (historyState.down) throw new TypeError("Failed to fetch");
    const data = [...savedInvalid].map((id) => ({ id, stage: "ENTRY", position: "FRONT", fileUrl: `/api/v1/x/${id}/download`, status: "invalidated", createdAt: "2026-01-01T00:00:00.000Z" }));
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  const invalidate = url.match(/\/inspection\/photos\/([^/]+)\/invalidate$/);
  if (invalidate && init?.method === "POST") {
    const photoId = invalidate[1]!;
    const body = JSON.parse(String(init.body ?? "{}")) as { reason?: unknown };
    calls.push({ photoId, reason: body.reason });
    const drop = dropped.get(photoId);
    if (drop) {
      if (drop.saved) savedInvalid.add(photoId);
      throw new TypeError("Failed to fetch");
    }
    const outcome = outcomes.get(photoId);
    if (outcome && outcome.status >= 400) {
      if (outcome.saved) savedInvalid.add(photoId);
      return new Response(
        JSON.stringify({ error: { code: "ERRO_TESTE", reason: outcome.reason ?? "erro_teste", message: "erro de teste" } }),
        { status: outcome.status, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response(JSON.stringify({ error: { code: "SEM_ROTA", reason: "sem_rota", message: url } }), { status: 404, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const ENTERED_AT = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

const photo = (id: string, position: string, status = "stored"): PhotoItem => ({
  id,
  stage: "ENTRY",
  position,
  set: position,
  fileUrl: `/api/v1/impound-processes/process-test/inspection/photos/${id}/download`,
  status,
  createdAt: ENTERED_AT,
  uploadedByName: "Agente de teste",
  duplicate: false,
});

const POSITIONS: InspectionView["positions"] = [
  { stage: "ENTRY", code: "FRONT", label: "Frente", howTo: "Fotografe a frente.", recommended: false, compareKey: null },
  { stage: "ENTRY", code: "REAR", label: "Traseira", howTo: "Fotografe a traseira.", recommended: false, compareKey: null },
  { stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "Fotografe o teto.", recommended: false, compareKey: null },
  { stage: "ENTRY", code: "LEFT", label: "Lateral esquerda", howTo: "Fotografe a lateral.", recommended: false, compareKey: null },
];

function viewWith(photos: PhotoItem[]): InspectionView {
  return {
    inspection: {
      id: "inspection-test",
      processId: "process-test",
      inspectedAt: ENTERED_AT,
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
    requiredSets: ["FRONT", "REAR", "ROOF"],
    complete: false,
    stages: [{ code: "ENTRY", label: "Entrada" }, { code: "EXIT", label: "Saída" }, { code: "DOCUMENTS", label: "Documentos" }, { code: "REPAIRS", label: "Reparos" }],
    positions: POSITIONS,
  };
}

const WITH_INVALIDATE = ["impound:read", "impound:inspect", "screen:patios:processo:fotos", "screen:patios:processo:fotos:invalidar"];
const WITHOUT_INVALIDATE = ["impound:read", "impound:inspect", "screen:patios:processo:fotos"];

async function mount(view: InspectionView, permissions: string[], onChanged: () => void = () => undefined, options: { historyDown?: boolean } = {}) {
  dom.storage.clear();
  calls.length = 0;
  outcomes.clear();
  dropped.clear();
  savedInvalid.clear();
  historyState.down = options.historyDown === true;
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
          processSummary: { status: "RECEPTION", enteredAt: ENTERED_AT },
          onChanged,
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
const checkboxes = (container: MiniDomElement) => elements(container, (el) => el.localName === "input" && propsOf(el).type === "checkbox");
const checkboxFor = (container: MiniDomElement, label: string) => checkboxes(container).find((el) => propsOf(el)["aria-label"] === label);
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => (propsOf(el).onClick as () => void)());
  await settle();
}
async function mark(container: MiniDomElement, label: string) {
  const box = checkboxFor(container, label);
  assert.ok(box, `caixa "${label}" ausente`);
  await act(async () => (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: true }, currentTarget: { checked: true } }));
  await settle();
}
async function typeReason(container: MiniDomElement, value: string) {
  const input = elements(container, (el) => el.localName === "input" && propsOf(el)["aria-label"] === "Motivo da invalidação em lote")[0];
  assert.ok(input, "campo de motivo do lote ausente");
  await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}
const checkedLabels = (container: MiniDomElement) => checkboxes(container).filter((el) => propsOf(el).checked === true).map((el) => String(propsOf(el)["aria-label"]));

test("T-FVF-01 Selecionar itens: invalida só as fotos válidas das posições marcadas, com o mesmo motivo", async () => {
  const photos = [photo("f1", "FRONT"), photo("f2", "FRONT"), photo("f-velha", "FRONT", "invalidated"), photo("r1", "REAR"), photo("l1", "LEFT")];
  let changed = 0;
  const view = await mount(viewWith(photos), WITH_INVALIDATE, () => { changed += 1; });
  try {
    assert.ok(button(view.container, /^Selecionar itens$/), "quem pode invalidar vê o botão Selecionar itens");
    assert.equal(checkboxes(view.container).length, 0, "fora do modo de seleção não há caixa de marcar");
    await click(button(view.container, /^Selecionar itens$/));
    const boxes = checkboxes(view.container);
    assert.equal(boxes.length, 4, "uma caixa por posição da etapa");
    assert.equal(propsOf(checkboxFor(view.container, "Selecionar Teto")!).disabled, true, "posição sem foto válida não é marcável");
    assert.equal(propsOf(checkboxFor(view.container, "Selecionar Frente")!).disabled, false);

    await mark(view.container, "Selecionar Frente");
    await mark(view.container, "Selecionar Traseira");
    const content = text(view.container);
    assert.match(content, /2 posições · 3 fotos selecionadas/, "a barra conta posições e fotos válidas (a invalidada não conta)");
    assert.match(content, /A foto não é apagada/);
    assert.doesNotMatch(content, /\bApagar\b/, "a palavra Apagar não aparece como ação");

    assert.equal(propsOf(button(view.container, /^Invalidar selecionadas$/)!).disabled, true, "sem motivo o botão fica desabilitado");
    await typeReason(view.container, "Foto fora de foco");
    assert.equal(propsOf(button(view.container, /^Invalidar selecionadas$/)!).disabled, false);
    await click(button(view.container, /^Invalidar selecionadas$/));
    assert.match(text(view.container), /Invalidar 3 fotos de 2 posições\?/, "confirmação antes de enviar");
    assert.equal(calls.length, 0, "nada é enviado antes de confirmar");
    await click(button(view.container, /^Confirmar invalidação$/));

    assert.deepEqual(calls.map((call) => call.photoId), ["f1", "f2", "r1"], "só as válidas das posições marcadas, na ordem da tela");
    assert.ok(calls.every((call) => call.reason === "Foto fora de foco"), "o mesmo motivo em todas");
    assert.ok(!calls.some((call) => call.photoId === "f-velha" || call.photoId === "l1"));
    assert.match(text(view.container), /3 invalidadas/);
    assert.ok(changed >= 1, "a vistoria e o histórico são recarregados");
  } finally {
    await view.unmount();
  }
});

test("T-FVF-02 Selecionar itens: sem permissão some; falha parcial mantém só as falhas; 404 é já invalidada; obrigatória nomeada", async () => {
  const semPermissao = await mount(viewWith([photo("f1", "FRONT")]), WITHOUT_INVALIDATE);
  try {
    assert.equal(button(semPermissao.container, /Selecionar itens/), undefined, "sem a permissão de invalidar o botão não aparece");
  } finally {
    await semPermissao.unmount();
  }

  const photos = [photo("f1", "FRONT"), photo("r1", "REAR"), photo("l1", "LEFT")];
  let changed = 0;
  const view = await mount(viewWith(photos), WITH_INVALIDATE, () => { changed += 1; });
  try {
    await click(button(view.container, /^Selecionar itens$/));
    await mark(view.container, "Selecionar Frente");
    await mark(view.container, "Selecionar Traseira");
    await mark(view.container, "Selecionar Lateral esquerda");
    const antes = text(view.container);
    assert.match(antes, /Frente e Traseira/, "as obrigatórias que ficam sem foto são nomeadas antes do envio");
    assert.match(antes, /a custódia só ativa quando chegarem outras/);
    assert.doesNotMatch(antes, /Lateral esquerda[^.]*custódia só ativa/, "posição opcional não entra no aviso");
    await typeReason(view.container, "Foto errada");
    outcomes.set("r1", { status: 500 });
    outcomes.set("l1", { status: 404, reason: "photo_not_found" });
    await click(button(view.container, /^Invalidar selecionadas$/));
    await click(button(view.container, /^Confirmar invalidação$/));

    assert.deepEqual(calls.map((call) => call.photoId), ["f1", "r1", "l1"], "a falha do meio não interrompe o resto");
    const depois = text(view.container);
    assert.match(depois, /1 invalidada/);
    assert.match(depois, /1 já estava invalidada/, "404 photo_not_found não é erro");
    assert.match(depois, /1 não invalidada/);
    assert.match(depois, /Traseira: /, "diz QUAL posição ficou e por quê");
    assert.deepEqual(checkedLabels(view.container), ["Selecionar Traseira"], "só a que falhou continua marcada para tentar de novo");
    assert.equal(propsOf(elements(view.container, (el) => el.localName === "input" && propsOf(el)["aria-label"] === "Motivo da invalidação em lote")[0]!).value, "Foto errada", "o motivo não se perde");
    assert.ok(changed >= 1, "o que foi invalidado recarrega a vistoria mesmo com falha parcial");
  } finally {
    await view.unmount();
  }
});

test("T-FVF-02b helpers puros: 404 de outro motivo é falha; posição sem foto válida nunca é marcável", async () => {
  const rows = [
    { position: { code: "A", label: "Frente" }, required: true, photos: [photo("a1", "A"), photo("a2", "A", "invalidated")] },
    { position: { code: "B", label: "Teto" }, required: true, photos: [photo("b1", "B", "invalidated")] },
  ];
  assert.deepEqual(selection.selectablePositions(rows), ["A"]);
  assert.deepEqual(selection.photosToInvalidate(rows, new Set(["A", "B"])).map((item) => item.photoId), ["a1"]);
  assert.deepEqual(selection.requiredLeftEmpty(rows, new Set(["A", "B"]), "ENTRY"), ["Frente"]);
  assert.deepEqual(selection.requiredLeftEmpty(rows, new Set(["A"]), "EXIT"), []);
  const summary = await selection.invalidateInSequence(
    [{ photoId: "a1", position: "A", positionLabel: "Frente" }],
    async () => { throw Object.assign(new Error("processo não encontrado"), { status: 404, reason: "process_not_found" }); },
  );
  assert.equal(summary.alreadyInvalid, 0);
  assert.equal(summary.failed.length, 1, "404 de outro motivo não vira 'já invalidada'");
});

async function runBatch(view: { container: MiniDomElement }, labels: string[], reason: string) {
  await click(button(view.container, /^Selecionar itens$/));
  for (const label of labels) await mark(view.container, `Selecionar ${label}`);
  await typeReason(view.container, reason);
  await click(button(view.container, /^Invalidar selecionadas$/));
  await click(button(view.container, /^Confirmar invalidação$/));
}

test("T-FVF-03 conexão cai DEPOIS de o servidor gravar: a releitura mostra invalidada e a tela não diz que falhou", async () => {
  let changed = 0;
  const view = await mount(viewWith([photo("f1", "FRONT"), photo("f2", "FRONT")]), WITH_INVALIDATE, () => { changed += 1; });
  try {
    dropped.set("f1", { saved: true });
    dropped.set("f2", { saved: true });
    await runBatch(view, ["Frente"], "Foto errada");
    const content = text(view.container);
    assert.match(content, /2 invalidadas/, "pelo estado relido, as 2 estão invalidadas");
    assert.doesNotMatch(content, /não invalidada|Failed to fetch|sem confirmação/, "nada de falha nem texto em inglês");
    assert.deepEqual(checkedLabels(view.container), [], "nada fica marcado para repetir");
    assert.ok(changed >= 1, "a vistoria é relida na tela");
  } finally {
    await view.unmount();
  }
});

test("T-FVF-04 conexão cai ANTES de gravar: a releitura confirma que a foto continua válida e ela fica marcada", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT"), photo("r1", "REAR")]), WITH_INVALIDATE);
  try {
    dropped.set("f1", { saved: false });
    await runBatch(view, ["Frente", "Traseira"], "Foto errada");
    const content = text(view.container);
    assert.match(content, /1 invalidada/);
    assert.match(content, /1 não invalidada/, "confirmado pela releitura: esta continua válida");
    assert.match(content, /Frente: /);
    assert.doesNotMatch(content, /Failed to fetch/);
    assert.deepEqual(checkedLabels(view.container), ["Selecionar Frente"]);
  } finally {
    await view.unmount();
  }
});

test("T-FVF-05 a releitura também cai: diz que não deu para confirmar, oferece Conferir de novo e nunca afirma falha", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT")]), WITH_INVALIDATE);
  try {
    dropped.set("f1", { saved: true });
    historyState.down = true;
    await runBatch(view, ["Frente"], "Foto errada");
    let content = text(view.container);
    assert.match(content, /não deu para confirmar/);
    assert.match(content, /1 sem confirmação/);
    assert.doesNotMatch(content, /não invalidada|Failed to fetch/, "sem releitura não se afirma que falhou");
    assert.deepEqual(checkedLabels(view.container), ["Selecionar Frente"], "a seleção não se perde");
    assert.ok(button(view.container, /^Conferir de novo$/));
    historyState.down = false;
    await click(button(view.container, /^Conferir de novo$/));
    content = text(view.container);
    assert.match(content, /1 invalidada/, "conferindo de novo, o estado relido manda");
    assert.equal(button(view.container, /^Conferir de novo$/), undefined);
  } finally {
    await view.unmount();
  }
});

test("T-FVF-06 Conferir de novo clicado em OUTRA etapa não marca nada lá e devolve a marcação à etapa de origem", async () => {
  const base = viewWith([photo("f1", "FRONT")]);
  const docPhoto: PhotoItem = { ...photo("d1", "FRONT"), stage: "DOCUMENTS" };
  const view = await mount(
    { ...base, photos: [...base.photos, docPhoto], positions: [...base.positions, { stage: "DOCUMENTS", code: "FRONT", label: "Documento da frente", howTo: "Fotografe.", recommended: false, compareKey: null }] },
    WITH_INVALIDATE,
  );
  try {
    dropped.set("f1", { saved: false });
    historyState.down = true;
    await runBatch(view, ["Frente"], "Foto errada");
    assert.match(text(view.container), /não deu para confirmar/);
    await click(button(view.container, /^Documentos/));
    historyState.down = false;
    await click(button(view.container, /^Conferir de novo$/));
    assert.deepEqual(checkedLabels(view.container), [], "na etapa Documentos ninguém escolheu nada");
    await click(button(view.container, /^Entrada/));
    assert.deepEqual(checkedLabels(view.container), ["Selecionar Frente"], "a marcação volta na etapa de origem");
  } finally {
    await view.unmount();
  }
});

test("T-FVF-07 resposta 502, 503 e 504 é resultado desconhecido: relê antes de afirmar", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT"), photo("r1", "REAR"), photo("l1", "LEFT")]), WITH_INVALIDATE);
  try {
    outcomes.set("f1", { status: 502, saved: true });
    outcomes.set("r1", { status: 503, saved: true });
    outcomes.set("l1", { status: 504, saved: true });
    await runBatch(view, ["Frente", "Traseira", "Lateral esquerda"], "Foto errada");
    const content = text(view.container);
    assert.match(content, /3 invalidadas/, "pelo estado relido, as 3 estão invalidadas");
    assert.doesNotMatch(content, /não invalidada|Falha no servidor/);
  } finally {
    await view.unmount();
  }
});

test("T-FVF-08 histórico indisponível: texto em português, nunca Failed to fetch, e Tentar de novo refaz", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT")]), WITH_INVALIDATE, () => undefined, { historyDown: true });
  try {
    const content = text(view.container);
    assert.match(content, /Histórico indisponível/);
    assert.doesNotMatch(content, /Failed to fetch/);
    historyState.down = false;
    await click(button(view.container, /^Tentar de novo$/));
    assert.doesNotMatch(text(view.container), /Histórico indisponível/, "com a rede de volta o aviso some");
  } finally {
    await view.unmount();
  }
});
