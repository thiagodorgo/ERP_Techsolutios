import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-04 04c — comparação entrada × saída: indicadores que filtram, linha que abre o detalhe e fotos em faixa.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
Object.assign(URL, { createObjectURL: () => "blob:foto", revokeObjectURL: () => undefined });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { YardExitComparisonPanel } = await import("../src/modules/patios/processes/components/YardExitComparisonPanel");
const { releaseRequiresExitInspection } = await import("../src/modules/patios/processes/useYardExitComparison");
type ReleaseView = import("../src/modules/patios/release/release.types").ReleaseView;

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const COMPARISON = {
  entryRunId: "run-e", exitRunId: "run-s", entryStatus: "completed", exitStatus: "completed_with_divergence", state: "comparable",
  differences: [{ componentKey: "tires_ok", label: "Pneus em ordem", entryValue: "S", exitValue: "A" }],
  acknowledgementStatus: "pending", releaseId: "rel-1", recipientPartyId: "p-1", recipientName: "Pessoa de Exemplo", recipientVersion: 1,
  exitProofStatus: "acknowledgement_pending",
};
const photo = (id: string, label: string) => ({ id, label, stage: null, status: "available", takenAt: null });
let exitPhotoUnavailable = false;
let comparisonStatus = 200;
let comparisonBody: unknown = COMPARISON;
let urls: string[] = [];
const EXIT_RUN = {
  id: "exit-web", phase: "exit", role: "custody_exit", status: "in_progress", templateId: "template-exit",
  startedAt: "2026-12-29T12:00:00Z", relatedEntityType: "impound_process", relatedEntityId: "proc-1",
  reopenedFromRunId: null, supersededByRunId: null, currentRunId: null,
};
let loseExitResponse = false;
let storedExit: typeof EXIT_RUN | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, options?: RequestInit) => {
  const url = String(input);
  urls.push(url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.includes("yard-checklist-comparison")) return json(comparisonStatus === 200 ? { data: comparisonBody } : { error: { message: "interno" } }, comparisonStatus);
  if (url.endsWith("/impound-processes/proc-1/checklist-runs")) return json({ items: storedExit ? [storedExit] : [] });
  if (url.endsWith("/impound-processes/proc-1/yard-exit-checklist") && options?.method === "POST") {
    if (loseExitResponse) {
      if (storedExit) return json({ error: { reason: "yard_checklist_already_active" } }, 409);
      storedExit = EXIT_RUN;
      throw new TypeError("Resposta perdida depois da gravação");
    }
    return json({ data: EXIT_RUN }, 201);
  }
  if (url.includes("/download")) return new Response("x", { status: 200, headers: { "Content-Type": "image/png" } });
  if (url.includes("run-e/overview")) return json({ data: { runId: "run-e", photos: [photo("f1", "Frente")] } });
  return json({ data: { runId: "run-s", photos: [photo("f2", "Traseira"), { ...photo("f3", "Painel"), status: exitPhotoUnavailable ? "missing" : "available" }] } });
}) as typeof fetch;

const KEYS = ["impound:read", "checklist_runs:read"];

function CurrentLocation() {
  return React.createElement("output", null, useLocation().pathname);
}

async function mount(permissions: string[] = KEYS, runs?: readonly unknown[]) {
  urls = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(React.createElement(MemoryRouter, {}, [
    React.createElement(YardExitComparisonPanel, { key: "vista", processId: "proc-1", context: { permissions, tenantId: "org-1" }, ...(runs ? { runs: runs as never } : {}) }),
    React.createElement(CurrentLocation, { key: "rota" }),
  ])));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const click = async (node: MiniDomElement) => {
  await act(async () => (propsOf(node).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: node, currentTarget: node }));
  await settle();
};
const button = (root: MiniDomElement, name: RegExp) => elements(root, (el) => el.localName === "button" && name.test(`${propsOf(el)["aria-label"] ?? ""} ${text(el)}`))[0]!;
const captions = (root: MiniDomElement) => elements(root, (el) => el.localName === "figcaption").map(text);

test("a comparação só trata a vistoria como exigida quando a conferência da liberação é obrigatória", () => {
  const view = (required: boolean) => ({
    checks: [{ code: "YARD_EXIT_INSPECTION", required, satisfied: false }],
  }) as ReleaseView;
  assert.equal(releaseRequiresExitInspection(view(false)), false);
  assert.equal(releaseRequiresExitInspection(view(true)), true);
  assert.equal(releaseRequiresExitInspection(null), false);
});

test("a situação de cada lado vem da lista de vistorias e a versão substituída é dita como substituída", async () => {
  comparisonStatus = 200;
  comparisonBody = COMPARISON;
  const view = await mount(KEYS, [
    { id: "run-e", status: "completed", supersededByRunId: "run-e2" },
    { id: "run-s", status: "completed_with_divergence", supersededByRunId: null },
  ]);
  const card = (label: RegExp) => text(button(view.container, label));
  assert.match(card(/Fotos da entrada/), /Versão substituída/);
  assert.doesNotMatch(card(/Fotos da entrada/), /Concluíd/);
  assert.match(card(/Fotos da saída/), /Concluído com avarias/);
  assert.doesNotMatch(card(/Fotos da saída/), /substituída|Sem vistoria|registrada/);
  await view.unmount();
  const semLista = await mount();
  assert.match(text(button(semLista.container, /Fotos da entrada/)), /Vistoria registrada/);
  await semLista.unmount();
});

test("mostra as diferenças em português, a prova e as fotos das duas vistorias numa faixa", async () => {
  comparisonStatus = 200;
  comparisonBody = COMPARISON;
  const view = await mount();
  const said = text(view.container);
  assert.match(said, /Pneus em ordem/);
  assert.match(said, /Sim/);
  assert.match(said, /Avariado/);
  assert.match(said, /Falta a ciência de quem retira/);
  assert.doesNotMatch(said, /tires_ok|acknowledgement|run-e|rel-1|p-1/);
  assert.deepEqual(captions(view.container), ["Entrada: Frente", "Saída: Traseira", "Saída: Painel"]);
  assert.equal(elements(view.container, (el) => el.localName === "input").length, 0, "nenhuma busca no meio da página");
  await view.unmount();
});


test("esclarece quando a prova está completa, mas há imagem indisponível na galeria", async () => {
  comparisonStatus = 200;
  comparisonBody = { ...COMPARISON, exitProofStatus: "satisfied" };
  exitPhotoUnavailable = true;
  const view = await mount();
  try {
    assert.match(text(button(view.container, /Prova de retirada/)), /Completa/);
    assert.match(text(view.container), /A prova de retirada está completa\. Há imagens indisponíveis na galeria/);
  } finally {
    exitPhotoUnavailable = false;
    await view.unmount();
  }
});

test("indicador filtra a faixa e sai com um clique; a prova abre quem retira", async () => {
  comparisonStatus = 200;
  comparisonBody = COMPARISON;
  const view = await mount();
  await click(button(view.container, /Fotos da saída/));
  assert.deepEqual(captions(view.container), ["Saída: Traseira", "Saída: Painel"]);
  await click(button(view.container, /Limpar filtro/));
  assert.equal(captions(view.container).length, 3);
  assert.doesNotMatch(text(view.container), /Pessoa de Exemplo/);
  await click(button(view.container, /Prova de retirada/));
  assert.match(text(view.container), /Pessoa de Exemplo/);
  await view.unmount();
});

test("a ciência registrada mostra data, nome e observação sem expor o identificador do usuário", async () => {
  comparisonStatus = 200;
  comparisonBody = {
    ...COMPARISON,
    acknowledgementStatus: "acknowledged",
    exitProofStatus: "satisfied",
    acknowledgement: {
      acknowledgedAt: "2026-12-29T14:00:00.000Z",
      acknowledgedBy: "u-xyz",
      acknowledgedByName: "Operador de Exemplo",
      message: "Diferenças informadas na retirada",
      observation: "Pneu traseiro avariado",
    },
  };
  const view = await mount();
  try {
    assert.doesNotMatch(text(view.container), /Pneu traseiro avariado/);
    await click(button(view.container, /Prova de retirada/));
    const details = text(view.container);
    assert.match(details, /Última ciência registrada\s*29\/12\/2026/);
    assert.match(details, /Operador de Exemplo/);
    assert.match(details, /Diferenças informadas na retirada/);
    assert.match(details, /Pneu traseiro avariado/);
    assert.doesNotMatch(details, /u-xyz/);
  } finally {
    await view.unmount();
  }
});

test("sem permissão nada é pedido; 403, erro, vazio e sem saída têm estados próprios", async () => {
  const blocked = await mount(["impound:read"]);
  assert.match(text(blocked.container), /Acesso não permitido/);
  assert.equal(urls.length, 0);
  await blocked.unmount();

  comparisonStatus = 403;
  const denied = await mount();
  assert.match(text(denied.container), /Acesso não permitido/);
  assert.doesNotMatch(text(denied.container), /interno/);
  await denied.unmount();

  comparisonStatus = 500;
  const failed = await mount();
  assert.match(text(failed.container), /Não foi possível carregar a comparação/);
  comparisonStatus = 200;
  comparisonBody = { ...COMPARISON, entryRunId: null, exitRunId: null, state: "missing_entry", differences: [], exitProofStatus: "missing_exit" };
  await click(button(failed.container, /Tentar novamente/));
  assert.match(text(failed.container), /Ainda sem vistoria de entrada ou de saída/);
  await failed.unmount();

  comparisonBody = { ...COMPARISON, exitRunId: null, exitStatus: null, state: "missing_exit", differences: [], exitProofStatus: "missing_exit" };
  const noExit = await mount();
  assert.match(text(noExit.container), /vistoria de saída ainda não foi feita/);
  assert.deepEqual(captions(noExit.container), ["Entrada: Frente"]);
  await noExit.unmount();
});

test("T-04W-1 o dossiê inicia a saída no processo só com a chave estreita", async () => {
  comparisonStatus = 200;
  comparisonBody = { ...COMPARISON, state: "missing_exit", exitRunId: null, exitProofStatus: "missing_exit", differences: [] };
  const readonly = await mount();
  try {
    assert.doesNotMatch(text(readonly.container), /Iniciar vistoria de saída/);
    assert.ok(urls.every((url) => !url.endsWith("/yard-exit-checklist")));
  } finally {
    await readonly.unmount();
  }
  const operator = await mount([...KEYS, "impound:yard_exit_checklist_execute"]);
  try {
    await click(button(operator.container, /Iniciar vistoria de saída/));
    assert.deepEqual(urls.filter((url) => url.endsWith("/yard-exit-checklist")), ["/api/v1/impound-processes/proc-1/yard-exit-checklist"]);
    assert.match(text(operator.container), /\/patios\/processos\/proc-1\/vistoria-saida\/exit-web/);
  } finally {
    await operator.unmount();
  }
});

test("T-04W-1 Tente novamente abre a saída gravada quando a resposta se perdeu", async () => {
  comparisonStatus = 200;
  comparisonBody = { ...COMPARISON, state: "missing_exit", exitRunId: null, exitProofStatus: "missing_exit", differences: [] };
  loseExitResponse = true;
  const operator = await mount([...KEYS, "impound:yard_exit_checklist_execute"]);
  try {
    await click(button(operator.container, /Iniciar vistoria de saída/));
    assert.ok(storedExit, "a primeira solicitação gravou a vistoria");
    assert.doesNotMatch(text(operator.container), /vistoria-saida\/exit-web/);
    const retry = button(operator.container, /^ Tente novamente$/);
    assert.ok(retry, "Tente novamente deve ser uma ação clicável");
    await click(retry);
    assert.match(text(operator.container), /\/patios\/processos\/proc-1\/vistoria-saida\/exit-web/);
    assert.equal(urls.filter((url) => url.endsWith("/yard-exit-checklist")).length, 1);
  } finally {
    loseExitResponse = false;
    storedExit = null;
    await operator.unmount();
  }
});
