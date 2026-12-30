import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-15 15c (tela) — fotos e documentos da vistoria antiga na ficha do veículo.
//   T-15c-T1 lista por etapa e posição em português, com contadores; foto abre no visualizador de sempre.
//   T-15c-T2 arquivo não conferido aparece com o rótulo do servidor, sem link e sem pedido.
//   T-15c-T3 documento abre em janela própria pela rota protegida.
//   T-15c-T4 sem as 4 permissões nada é pedido; recusa do servidor, erro e vazio.
//   T-15c-T5 foto já mostrada em "Fotos do sistema antigo" não aparece duas vezes.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let blobs = 0;
URL.createObjectURL = () => `blob:arquivo-${++blobs}`;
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

const ALL = ["impound:read", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_media"];
const urls: string[] = [];
let mediaStatus = 200;
let pieces: unknown[] = [];
let counters: unknown[] = [];
let oldPhotos: unknown[] = [];
let fileType = "image/jpeg";

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  urls.push(url);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/file")) return new Response(new Blob(["x"], { type: fileType }), { status: 200, headers: { "Content-Type": fileType } });
  if (url.endsWith("/legacy-photos")) return json(200, { data: oldPhotos });
  if (url.endsWith("/media")) return mediaStatus === 200 ? json(200, { data: { pieces, media_counters: counters } }) : json(mediaStatus, { error: { message: "segredo interno" } });
  if (url.endsWith("/inspections")) return json(200, { data: { inspections: [] } });
  return json(404, {});
}) as typeof fetch;

const piece = (patch: Record<string, unknown>) => ({ kind: "photo", source_column: "coluna_interna", stage: "ENTRY", position: "FRONT", availability: "disponivel", size_bytes: 10, ...patch });

async function mount(permissions: string[] = ALL) {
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
const body = () => dom.doc.body as unknown as MiniDomElement;
const reset = () => {
  mediaStatus = 200;
  pieces = [];
  counters = [];
  oldPhotos = [];
  fileType = "image/jpeg";
};

test("T-15c-T1 etapa, posição e contadores em português; foto abre no visualizador", async () => {
  reset();
  pieces = [
    piece({ id: "m1", storage_key: "tenant/x/segredo.jpg" }),
    piece({ id: "m2", stage: "DOCUMENTS", position: "PHOTO_02" }),
    piece({ id: "m3", stage: null, position: null, kind: "signature" }),
  ];
  counters = [
    { counter_column: "vef_nome_foto_adicional", declared: 7, found: 1, difference: 6 },
    { counter_column: "ve_qnt_foto_docto", declared: 2, found: 2, difference: 0 },
    { counter_column: "coluna_nova", declared: 1, found: 1, difference: 0 },
  ];
  const view = await mount();
  try {
    const content = text(view.container);
    assert.match(content, /Fotos e documentos da vistoria antiga/);
    assert.equal(urls.filter((url) => url.endsWith("/media")).length, 1, "a lista é pedida uma vez");
    assert.match(content, /Fotos adicionais: 1 de 7, faltam 6/);
    assert.match(content, /Fotos de documentos: 2 de 2/);
    assert.match(content, /Outros arquivos: 1 de 1/);
    assert.match(content, /Entrada\s*Frente/);
    assert.match(content, /Documentos\s*Documento 2/);
    assert.match(content, /Sem etapa\s*Assinatura/);
    assert.doesNotMatch(content, /segredo|tenant\/|FRONT|PHOTO_02|ENTRY|DOCUMENTS|vef_|ve_qnt|coluna_interna|legacy/);
    assert.ok(urls.some((url) => url.endsWith("/legacy-archive/processes/process-test/media/m1/file")), "imagem pela rota protegida");
    await click(buttons(view.container, /^Abrir foto: Frente$/)[0]);
    assert.match(text(body()), /Frente/);
    assert.match(text(body()), /Foto 1 de 2/);
    await click(buttons(body(), /^Fechar$/)[0]);
    await click(buttons(view.container, /^Abrir Assinatura$/)[0]);
    assert.match(text(body()), /Assinatura · Sem etapa/);
  } finally {
    await view.unmount();
  }
});

test("T-15c-T2 não conferido: rótulo do servidor, sem link e sem pedido", async () => {
  reset();
  pieces = [
    piece({ id: "p1", availability: "indisponivel", safe_message: "Arquivo indisponível." }),
    piece({ id: "p2", position: "REAR", availability: "ausente" }),
    piece({ id: "p3", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01", availability: "indisponivel" }),
    piece({ id: "p4", kind: "legacy_base64", stage: null, position: null, availability: "indisponivel", safe_message: "Arquivo indisponível." }),
  ];
  const view = await mount();
  try {
    const content = text(view.container);
    assert.match(content, /Arquivo indisponível\./);
    assert.match(content, /Arquivo ausente/);
    assert.match(content, /Arquivo indisponível/);
    assert.doesNotMatch(content, /legacy_base64/);
    assert.equal(buttons(view.container, /^Abrir/).length, 0, "sem link");
    assert.equal(urls.filter((url) => url.endsWith("/file")).length, 0, "não conferido não é buscado");
  } finally {
    await view.unmount();
  }
});

test("as fotos da vistoria antiga ficam na mesma faixa, com a posição e a etapa de cada uma", async () => {
  reset();
  pieces = [piece({ id: "entrada" }), piece({ id: "saida", stage: "EXIT", position: "PHOTO_02" })];
  const view = await mount();
  try {
    const tracks = elements(view.container, (el) => el.localName === "ul" && propsOf(el)["aria-label"] === "Fotos da vistoria antiga");
    assert.equal(tracks.length, 1);
    assert.match(text(tracks[0]!), /Entrada\s*Frente.*Saída\s*Traseira/);
    await click(buttons(view.container, /^Abrir foto: Frente$/)[0]);
    assert.match(text(body()), /Foto 1 de 2/);
    await click(buttons(body(), /^Próxima$/)[0]);
    assert.match(text(body()), /Foto 2 de 2/);
  } finally {
    await view.unmount();
  }
});

test("T-15c-T3 documento abre em janela própria, pela rota protegida", async () => {
  reset();
  fileType = "application/pdf";
  pieces = [piece({ id: "d1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01" })];
  const view = await mount();
  try {
    assert.equal(urls.filter((url) => url.endsWith("/file")).length, 0, "documento só é buscado ao abrir");
    await click(buttons(view.container, /^Abrir documento: Documento 1$/)[0]);
    assert.ok(urls.some((url) => url.endsWith("/media/d1/file")));
    const frames = elements(body(), (el) => el.localName === "iframe");
    assert.equal(frames.length, 1);
    assert.ok(String(propsOf(frames[0]!).src).startsWith("blob:"));
    assert.equal(elements(body(), (el) => el.localName === "a" && /Baixar/.test(text(el))).length, 1);
    await click(buttons(body(), /^Fechar$/)[0]);
    assert.equal(elements(body(), (el) => el.localName === "iframe").length, 0);
  } finally {
    await view.unmount();
  }
});

test("T-15c-T4 sem permissão nada é pedido; recusa, erro com nova tentativa e vazio", async () => {
  reset();
  pieces = [piece({ id: "m1" })];
  for (const missing of ALL.slice(1)) {
    const view = await mount(ALL.filter((permission) => permission !== missing));
    assert.ok(!urls.some((url) => url.endsWith("/media")), `sem ${missing} nada é pedido`);
    assert.equal(text(view.container), "");
    await view.unmount();
  }

  mediaStatus = 403;
  const denied = await mount();
  assert.match(text(denied.container), /Sem acesso às fotos e documentos da vistoria antiga/);
  assert.doesNotMatch(text(denied.container), /segredo/);
  assert.equal(buttons(denied.container, /^Tentar de novo$/).length, 0);
  await denied.unmount();

  mediaStatus = 503;
  const failed = await mount();
  assert.match(text(failed.container), /Não foi possível carregar as fotos e documentos da vistoria antiga/);
  assert.doesNotMatch(text(failed.container), /segredo/);
  mediaStatus = 200;
  await click(buttons(failed.container, /^Tentar de novo$/)[0]);
  assert.match(text(failed.container), /Frente/);
  await failed.unmount();

  reset();
  const empty = await mount();
  assert.equal(text(empty.container), "", "sem arquivo do antigo a seção some");
  await empty.unmount();
});

test("T-15c-T5 foto já mostrada nas fotos do sistema antigo não se repete", async () => {
  reset();
  oldPhotos = [{ id: "m1", stage: "ENTRY", position: "FRONT", available: true }];
  pieces = [piece({ id: "m1" }), piece({ id: "d1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01" })];
  const view = await mount();
  try {
    assert.equal(buttons(view.container, /^Abrir foto: Frente$/).length, 1);
    assert.match(text(view.container), /1 foto já aparece em Fotos do sistema antigo/);
    assert.equal(buttons(view.container, /^Abrir documento: Documento 1$/).length, 1);
  } finally {
    await view.unmount();
  }
});
