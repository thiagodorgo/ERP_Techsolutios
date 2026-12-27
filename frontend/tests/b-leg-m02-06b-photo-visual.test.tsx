import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-06b — conserto VISUAL da leva do PR #717 (diario-fix-pr717-a3-71, achados V1 e V2 da conferência visual).
//   V1 — o campo "Arquivo de imagem" era o input nativo do navegador ("Choose File / No file chosen", inglês).
//        Agora: input escondido acessível (sr-only, dentro do label, foco visível no botão) + botão do sistema
//        "Escolher arquivo" + o nome do arquivo (ou "Nenhum arquivo escolhido"), tudo em PT-BR.
//   V2 — o cartão FECHADO mostrava um corpo vazio alto: a causa raiz é o CSS — `.inspection-photos__list` é grid e,
//        com a coluna do resumo mais alta, o `align-content: stretch` padrão esticava as linhas fechadas. O JSX já
//        era condicional; o conserto é `align-content: start`. O teste do CSS fica VERMELHO sem ele; o teste de DOM
//        (só o cabeçalho no cartão fechado) prende a regressão do JSX.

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

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/inspection/photos/history")) {
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response(JSON.stringify({ error: { code: "SEM_ROTA", reason: "sem_rota", message: url } }), { status: 404, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const HOUR = 60 * 60 * 1000;
const ENTERED_AT = new Date(Date.now() - 14 * 24 * HOUR);
const at = (offsetMs: number) => new Date(ENTERED_AT.getTime() + offsetMs).toISOString();

const photo = (id: string, position: string, createdAt: string): PhotoItem => ({
  id,
  stage: "ENTRY",
  position,
  set: position,
  fileUrl: `/api/v1/impound-processes/process-test/inspection/photos/${id}/download`,
  status: "stored",
  createdAt,
  uploadedByName: "Agente de teste",
  duplicate: false,
});

const POSITIONS: InspectionView["positions"] = [
  { stage: "ENTRY", code: "FRONT", label: "Frente", howTo: "Fotografe a frente.", recommended: false, compareKey: "FRONT" },
  { stage: "ENTRY", code: "REAR", label: "Traseira", howTo: "Fotografe a traseira.", recommended: false, compareKey: "REAR" },
  { stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "Fotografe o teto.", recommended: false, compareKey: null },
  { stage: "ENTRY", code: "LEFT", label: "Lateral esquerda", howTo: "Fotografe a lateral.", recommended: false, compareKey: null },
];

function viewWith(photos: PhotoItem[]): InspectionView {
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
    requiredSets: ["FRONT", "REAR", "ROOF"],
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

async function mount(view: InspectionView) {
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
          context: { permissions: ALL_PERMISSIONS },
          processSummary: { status: "RECEPTION", enteredAt: ENTERED_AT.toISOString() },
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

test("V1-campo-ptbr: posição aberta tem botão do sistema Escolher arquivo que aciona o input escondido acessível, e o nome do arquivo em PT-BR (nunca o nativo em inglês)", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT", at(HOUR))]));
  try {
    await click(positionButton(view.container, "FRONT"));
    const fileInput = elements(view.container, (el) => el.localName === "input" && propsOf(el).type === "file")[0];
    assert.ok(fileInput, "o input de arquivo existe");
    assert.equal(propsOf(fileInput).className, "sr-only", "o input fica escondido pela classe sr-only, não como nativo visível");
    let ancestor = fileInput.parentElement;
    let insideLabel = false;
    while (ancestor) {
      if (ancestor.localName === "label") { insideLabel = true; break; }
      ancestor = ancestor.parentElement;
    }
    assert.ok(insideLabel, "o input tem label associado (está dentro do label do campo)");
    const pick = button(view.container, /Escolher arquivo/);
    assert.ok(pick, "o botão do sistema Escolher arquivo existe");
    let inputClicks = 0;
    (fileInput as unknown as { click: () => void }).click = () => { inputClicks += 1; };
    await act(async () => (propsOf(pick).onClick as () => void)());
    assert.equal(inputClicks, 1, "o botão aciona o input de arquivo");
    const content = text(view.container);
    assert.match(content, /Nenhum arquivo escolhido/);
    assert.doesNotMatch(content, /Choose File|No file chosen/, "a UI é PT-BR sempre");
    await act(async () => (propsOf(fileInput).onChange as (event: unknown) => void)({ currentTarget: { files: [{ name: "frente.jpg", size: 1024, type: "image/jpeg" }] } }));
    await settle();
    assert.match(text(view.container), /frente\.jpg/, "o nome do arquivo escolhido aparece");
    assert.equal(propsOf(button(view.container, /Enviar para esta posição/)).disabled, false, "com arquivo escolhido o envio libera");
  } finally {
    await view.unmount();
  }
});

test("V2-css-lista-nao-estica: a lista de posições usa align-content start (sem ele o grid estica o cartão fechado e cria o corpo vazio de ~100 px)", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
  const listRule = css.match(/\.inspection-photos__list\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(listRule, "a regra .inspection-photos__list existe");
  assert.match(listRule, /align-content:\s*start/, "a lista não estica as linhas fechadas para a altura da coluna do resumo");
});

test("V2-cartao-fechado-so-cabecalho: com as 4 posições fechadas cada cartão renderiza só a linha do cabeçalho; abrir mostra o corpo", async () => {
  const view = await mount(viewWith([photo("f1", "FRONT", at(HOUR))]));
  try {
    const articles = elements(view.container, (el) => el.localName === "article");
    assert.equal(articles.length, 4);
    for (const article of articles) {
      assert.equal(article.childNodes.length, 1, "cartão fechado: só o cabeçalho, sem corpo");
      assert.equal(article.childNodes[0]!.localName, "button");
    }
    assert.doesNotMatch(text(view.container), /Como fotografar/, "o corpo não existe com tudo fechado");
    await click(positionButton(view.container, "FRONT"));
    const opened = elements(view.container, (el) => el.localName === "article" && el.childNodes.length > 1);
    assert.equal(opened.length, 1, "só a posição aberta tem corpo");
    assert.match(text(view.container), /Como fotografar/);
  } finally {
    await view.unmount();
  }
});

test("Fotos do veículo: o título fica só no cartão; o painel traz o subtítulo", async () => {
  const view = await mount(viewWith([]));
  try {
    const heading = elements(view.container, (el) => el.getAttribute("class") === "inspection-photos__heading")[0]!;
    assert.match(text(heading), /^Organizadas por etapa e posição/);
    assert.equal(text(view.container).includes("Fotos do veículo"), false);
  } finally {
    await view.unmount();
  }
  for (const file of ["pages/ProcessoDossiePage.tsx", "components/VehicleDossieModal.tsx"]) {
    const source = readFileSync(fileURLToPath(new URL(`../src/modules/patios/processes/${file}`, import.meta.url)), "utf8");
    assert.match(source, /<Card title="Fotos do veículo">\s*<InspectionPhotosPanel/, `${file}: o cartão dá o título`);
  }
});

test("visualizador: a foto deixa lugar para a fila de miniaturas dentro da janela", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
  const reserve = /\.inspection-photos__gallery > img \{[^}]*max-height: max\(160px, min\(65vh, calc\(92vh - (\d+)px\)\)\)/.exec(css)?.[1];
  // Medido no navegador: cabeçalho, ações, miniaturas e respiros somam 280px; a barra de rolagem da fila, mais 16px.
  assert.ok(Number(reserve) >= 296, `reserva: ${reserve}`);
});
