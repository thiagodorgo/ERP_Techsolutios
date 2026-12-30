import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEILAO-ENVIO-E-RETORNO FA2 — "Fotos do sistema antigo" na aba Fotos do dossiê (web).
//   T-FA2-01 as fotos são listadas por etapa e posição, carregadas pela rota protegida e abertas no visualizador de sempre.
//   T-FA2-02 sem foto do antigo a seção some; erro mostra "Tentar de novo"; recusa do servidor mostra "sem acesso".
//   T-FA2-03 foto não disponível não é buscada; nenhum caminho, chave ou campo estranho aparece na tela.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let blobs = 0;
URL.createObjectURL = () => `blob:foto-${++blobs}`;
URL.revokeObjectURL = () => undefined;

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
const { LegacyPhotosSection } = await import("../src/modules/patios/processes/components/LegacyPhotosSection");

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

const urls: string[] = [];
let listStatus = 200;
let listData: unknown[] = [];
let fileStatus = 200;

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  urls.push(url);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/file")) {
    return fileStatus === 200 ? new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 }) : json(fileStatus, { error: { message: "x" } });
  }
  if (url.endsWith("/legacy-photos")) return listStatus === 200 ? json(200, { data: listData }) : json(listStatus, { error: { message: "segredo interno" } });
  return json(404, {});
}) as typeof fetch;

async function mount(permissions: string[] = ["impound:read"]) {
  dom.storage.clear();
  urls.length = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const context = { permissions };
  await act(async () => {
    root.render(React.createElement(AuthProvider, null, React.createElement(LegacyPhotosSection, { processId: "process-test", context } as never)));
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

const buttons = (container: MiniDomElement, label: RegExp) => elements(container, (el) => el.localName === "button" && label.test(String(propsOf(el)["aria-label"] ?? text(el))));
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => (propsOf(el).onClick as () => void)());
  await settle();
}
const images = (container: MiniDomElement) => elements(container, (el) => el.localName === "img");

test("T-FA2-01 lista por etapa e posição, pela rota protegida, e abre no visualizador", async () => {
  listStatus = 200;
  fileStatus = 200;
  listData = [
    { id: "a1", stage: "ENTRY", position: "FRONT", available: true, storage_key: "tenant/x/segredo.jpg" },
    { id: "a2", stage: "EXIT", position: "PHOTO_02", available: true },
  ];
  const view = await mount();
  try {
    const content = text(view.container);
    assert.match(content, /Fotos do sistema antigo/);
    assert.match(content, /Veio do sistema antigo/);
    assert.match(content, /Entrada/);
    // D-DONO-2712-FOTOS-LEGENDA-E-DESENHO: a legenda é a posição; a etapa já é o título do grupo.
    assert.match(content, /Entrada\s*Frente\s*Saída\s*Traseira/);
    assert.ok(urls.some((url) => url.endsWith("/impound-processes/process-test/legacy-photos/a1/file")), "imagem pela rota protegida");
    assert.equal(images(view.container).length, 2);
    assert.ok(images(view.container).every((image) => String(propsOf(image).src).startsWith("blob:")), "nunca o caminho direto");
    assert.doesNotMatch(content, /segredo|tenant\/|FRONT|PHOTO_02|ENTRY|impound-processes/);
    const strips = elements(view.container, (el) => el.localName === "ul" && propsOf(el)["aria-label"] === "Fotos do sistema antigo");
    assert.equal(strips.length, 1, "entrada e saída dividem uma única faixa deslizante");

    await click(buttons(view.container, /^Abrir foto: Frente$/)[0]);
    const gallery = text(dom.doc.body as unknown as MiniDomElement);
    assert.match(gallery, /Frente · Entrada/);
    assert.match(gallery, /Veio do sistema antigo.*Foto 1 de 2/);
    await click(buttons(dom.doc.body as unknown as MiniDomElement, /^Próxima$/)[0]);
    assert.match(text(dom.doc.body as unknown as MiniDomElement), /Traseira · Saída.*Foto 2 de 2/);
  } finally {
    await view.unmount();
  }
});

test("T-FA2-02 vazio some; erro tenta de novo; recusa mostra sem acesso", async () => {
  listStatus = 200;
  listData = [];
  const empty = await mount();
  assert.equal(text(empty.container), "", "sem foto do antigo a seção some");
  await empty.unmount();

  listStatus = 500;
  const failed = await mount();
  assert.match(text(failed.container), /Não foi possível carregar as fotos do sistema antigo/);
  assert.doesNotMatch(text(failed.container), /segredo/);
  listStatus = 200;
  listData = [{ id: "a1", stage: "ENTRY", position: "REAR", available: true }];
  await click(buttons(failed.container, /^Tentar de novo$/)[0]);
  assert.match(text(failed.container), /EntradaTraseira$/);
  await failed.unmount();

  listStatus = 403;
  const denied = await mount();
  assert.match(text(denied.container), /Sem acesso às fotos do sistema antigo/);
  assert.equal(buttons(denied.container, /^Tentar de novo$/).length, 0);
  await denied.unmount();

  listStatus = 200;
  const noPermission = await mount([]);
  assert.match(text(noPermission.container), /Sem acesso às fotos do sistema antigo/);
  assert.equal(urls.length, 0, "sem permissão nada é pedido");
  await noPermission.unmount();
});

test("T-FA2-03 foto não disponível não é buscada; imagem com falha pode ser tentada de novo", async () => {
  listStatus = 200;
  fileStatus = 503;
  listData = [
    { id: "a1", stage: "ENTRY", position: "FRONT", available: false },
    { id: "a2", stage: "ENTRY", position: "REAR", available: true },
  ];
  const view = await mount();
  try {
    assert.match(text(view.container), /Foto não disponível/);
    assert.ok(!urls.some((url) => url.includes("/a1/file")), "indisponível não é buscada");
    assert.match(text(view.container), /Não foi possível carregar a foto/);
    fileStatus = 200;
    await click(buttons(view.container, /^Tentar carregar as fotos de novo$/)[0]);
    assert.equal(images(view.container).filter((image) => String(propsOf(image).src).startsWith("blob:")).length, 1);
  } finally {
    await view.unmount();
  }
});
