import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

// FP-6 — bloco "Documentos de entrada" da recepção, com o serviço e o cliente HTTP reais contra um servidor dublado.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { RecepcaoPanel } = await import("../src/modules/patios/processes/components/RecepcaoPanel");

type Json = Record<string, any>;
const h = React.createElement as unknown as (type: unknown, props?: unknown) => never;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let round = 0; round < 10; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const ID = "00000000-0000-4000-8000-0000000000f6";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const viewOf = (present: readonly string[], extra: Json = {}) => {
  const items = ["crlv", "trv"].map((type) => ({ type, present: present.includes(type) }));
  return { items, paper: [], missing: [], missingCount: items.filter((item) => !item.present).length, version: 0, checkedBy: null, checkedAt: null, ...extra };
};

function createServer(initial: Json) {
  const server = { current: initial, posts: [] as Json[], gets: 0, getStatus: 200, postReply: undefined as undefined | (() => Response) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").split("?")[0]!;
    const base = `/impound-processes/${ID}/reception-documents`;
    if (path === base) {
      server.gets += 1;
      return server.getStatus === 200 ? json(200, { data: server.current }) : json(server.getStatus, { error: { reason: "x", message: "technical" } });
    }
    assert.equal(path, `${base}/confirm`);
    const body = JSON.parse(String(init?.body));
    server.posts.push(body);
    if (server.postReply) return server.postReply();
    server.current = viewOf(body.paper, { paper: body.paper, version: body.version + 1, checkedBy: "Pessoa de teste", checkedAt: "2026-12-20T13:00:00.000Z" });
    return json(200, { data: server.current });
  }) as typeof fetch;
  return server;
}

async function mount(canReceive = true, canTransition = canReceive) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () =>
    root.render(
      h(RecepcaoPanel, {
        processId: ID,
        context: { tenantId: "org-teste", role: "Operador de Pátio", permissions: [] },
        status: "RECEPTION",
        reading: { state: "read", view: null, message: null, refused: false, retry: () => {} },
        canInspect: false,
        canTransition,
        canReceive,
        canConfirmDocuments: canReceive,
        onOpen: () => {},
      }),
    ),
  );
  await settle();
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const visible = (root: MiniDomNode) => text(root).replace(/\s+/g, " ");
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label);
const boxes = (root: MiniDomNode) => elements(root, (el) => el.localName === "input");
const press = async (root: MiniDomNode, label: string) => {
  const found = button(root, label);
  assert.equal(found.length, 1, `botão ${label} em: ${visible(root)}`);
  await act(async () => found[0]!.click());
  await settle();
};
const check = async (root: MiniDomNode, index: number, checked: boolean) =>
  act(async () => (propsOf(boxes(root)[index]!).onChange as (event: unknown) => void)({ target: { checked } }));

test("faltando e presente: cada documento, o resumo e o aviso que não trava", async () => {
  createServer(viewOf(["trv"]));
  const page = await mount();
  const shown = visible(page.container);
  assert.match(shown, /Documentos de entrada/);
  assert.match(shown, /CRLV.*Faltando/);
  assert.match(shown, /Guia de recolhimento \(TRV\).*Presente/);
  assert.match(shown, /Falta 1 documento/);
  assert.match(shown, /pode receber o veículo mesmo assim/);
  assert.match(shown, /Ainda não conferido/);
  await page.unmount();
});

test("confirmar manda versão e o que veio em papel; mostra quando e por quem", async () => {
  const server = createServer(viewOf([]));
  const page = await mount();
  assert.match(visible(page.container), /Faltam 2 documentos/);
  await check(page.container, 1, true);
  await press(page.container, "Confirmar conferência");
  assert.deepEqual(server.posts, [{ version: 0, paper: ["trv"] }]);
  assert.match(visible(page.container), /Falta 1 documento/);
  assert.match(visible(page.container), /Conferido em .*2026.*por Pessoa de teste/);
  await page.unmount();
});

test("conferência anterior: o papel já marcado continua marcado ao confirmar de novo", async () => {
  const server = createServer(viewOf(["trv"], { paper: ["trv"], version: 2, checkedAt: "2026-12-20T13:00:00.000Z" }));
  const page = await mount();
  await press(page.container, "Confirmar conferência");
  assert.deepEqual(server.posts, [{ version: 2, paper: ["trv"] }]);
  await page.unmount();
});

test("a confirmação segue a chave de recepção mesmo sem transição geral", async () => {
  const server = createServer(viewOf([]));
  const receiver = await mount(true, false);
  try {
    await press(receiver.container, "Confirmar conferência");
    assert.deepEqual(server.posts, [{ version: 0, paper: [] }]);
  } finally {
    await receiver.unmount();
  }
  const transitionOnly = await mount(false, true);
  try {
    assert.equal(button(transitionOnly.container, "Confirmar conferência").length, 0);
  } finally {
    await transitionOnly.unmount();
  }
});

test("segunda conferência mantém anexo fora do papel", async () => {
  const server = createServer(viewOf(["crlv", "trv"], { paper: ["trv"], version: 2 }));
  const page = await mount();
  assert.equal(propsOf(boxes(page.container)[0]!).checked, false);
  assert.equal(propsOf(boxes(page.container)[1]!).checked, true);
  assert.match(visible(page.container), /CRLV.*Presente.*Anexado/);
  await press(page.container, "Confirmar conferência");
  assert.deepEqual(server.posts, [{ version: 2, paper: ["trv"] }]);
  await page.unmount();
});

test("409 de conferência alterada: relê e avisa", async () => {
  const server = createServer(viewOf([]));
  const page = await mount();
  server.postReply = () => {
    server.current = viewOf(["crlv"], { version: 1 });
    return json(409, { error: { reason: "reception_documents_changed", message: "technical" } });
  };
  await press(page.container, "Confirmar conferência");
  assert.equal(server.gets, 2);
  assert.match(visible(page.container), /mudou enquanto você conferia/);
  assert.match(visible(page.container), /CRLV.*Presente/);
  await page.unmount();
});

test("sem permissão de confirmar: só leitura", async () => {
  createServer(viewOf(["trv"]));
  const page = await mount(false);
  assert.match(visible(page.container), /Falta 1 documento/);
  assert.equal(button(page.container, "Confirmar conferência").length, 0);
  assert.equal(boxes(page.container).length, 0);
  await page.unmount();
});

test("erro tem tentar de novo; 403 é acesso não permitido; falha ao confirmar mantém a marcação", async () => {
  const server = createServer(viewOf([]));
  server.getStatus = 500;
  let page = await mount();
  assert.match(visible(page.container), /Não foi possível ler os documentos/);
  server.getStatus = 200;
  await press(page.container, "Ler os documentos de novo");
  server.postReply = () => json(500, { error: { reason: "x", message: "technical" } });
  await check(page.container, 0, true);
  await press(page.container, "Confirmar conferência");
  assert.match(visible(page.container), /Não foi possível confirmar a conferência/);
  assert.equal(propsOf(boxes(page.container)[0]!).checked, true);
  assert.doesNotMatch(visible(page.container), /technical/);
  await page.unmount();

  server.getStatus = 403;
  page = await mount();
  assert.match(visible(page.container), /Acesso não permitido/);
  assert.equal(button(page.container, "Ler os documentos de novo").length, 0);
  await page.unmount();
});
