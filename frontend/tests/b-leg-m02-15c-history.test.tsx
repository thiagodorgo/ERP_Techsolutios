import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-15 15c-b — vistorias antigas na ficha do veículo: uma linha por vistoria, com as peças no detalhe.
//   T-15cb-V1 linha com data, etapa, tipo e situação; abre respostas e fotos da etapa; uma aberta por vez.
//   T-15cb-V2 foto sem arquivo mostra o quadro, sem pedido nem imagem.
//   T-15cb-V3 sem as 3 permissões nada é pedido; sem a de mídia não há fotos; recusa, erro e vazio.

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
let listStatus = 200;
let inspections: unknown[] = [];
let pieces: unknown[] = [];

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  urls.push(url);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/file")) return new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200, headers: { "Content-Type": "image/jpeg" } });
  if (url.endsWith("/legacy-photos")) return json(200, { data: [] });
  if (url.endsWith("/media")) return json(200, { data: { pieces, media_counters: [] } });
  if (url.endsWith("/inspections")) return listStatus === 200 ? json(200, { data: { inspections } }) : json(listStatus, { error: { message: "segredo interno" } });
  return json(404, {});
}) as typeof fetch;

const inspection = (patch: Record<string, unknown>) => ({
  id: "i1", run_id: "r1", epoch: "y2022", vehicle_kind: "CAR", direction: "E", role: "custody_yard",
  completed_at: "2022-03-10T15:00:00.000Z", items: [{ label: "Estepe", value: "S" }, { label: "Rádio", value: "A" }, { label: "Observações", value: "risco na porta" }], ...patch,
});
const piece = (patch: Record<string, unknown>) => ({ kind: "photo", stage: "ENTRY", position: "FRONT", availability: "disponivel", ...patch });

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
  listStatus = 200;
  inspections = [];
  pieces = [];
};
const rows = (container: MiniDomElement) => elements(container, (el) => el.localName === "tr" && String(propsOf(el).className ?? "").startsWith("pat-ab-row"));

test("T-15cb-V1 lista em português; a linha abre respostas e fotos da etapa", async () => {
  reset();
  inspections = [inspection({}), inspection({ id: "i2", role: "custody_exit", direction: "S", vehicle_kind: "MOTORCYCLE", completed_at: null, items: [] })];
  pieces = [piece({ id: "e1" }), piece({ id: "s1", stage: "EXIT", position: "PHOTO_02" })];
  const view = await mount();
  try {
    const content = text(view.container);
    assert.match(content, /Vistorias antigas/);
    assert.match(content, /10\/03\/2022/);
    assert.match(content, /Entrada/);
    assert.match(content, /Automóvel/);
    assert.match(content, /Saída/);
    assert.match(content, /Motocicleta/);
    assert.match(content, /Sem data/);
    assert.doesNotMatch(content, /custody|CAR\b|MOTORCYCLE|y2022|legad/);
    assert.equal(rows(view.container).length, 2);
    assert.doesNotMatch(content, /Estepe/);
    await click(rows(view.container)[0]);
    let open = text(view.container);
    assert.match(open, /Estepe\s*Sim/);
    assert.match(open, /Rádio\s*Avariado/);
    assert.match(open, /risco na porta/);
    assert.ok(urls.some((url) => url.endsWith("/media/e1/file")), "foto da entrada pela rota protegida");
    const detail = () => text(elements(view.container, (el) => String(propsOf(el).className ?? "") === "pat-ab-detail-row")[0]!);
    assert.match(detail(), /Frente/);
    assert.doesNotMatch(detail(), /Traseira/);
    await click(rows(view.container)[1]);
    open = text(view.container);
    assert.doesNotMatch(open, /Estepe/, "um detalhe por vez");
    assert.match(detail(), /Traseira/);
    assert.match(detail(), /Nenhuma resposta/);
  } finally {
    await view.unmount();
  }
});

test("T-15cb-V2 foto sem arquivo: quadro com o motivo, sem pedido nem imagem", async () => {
  reset();
  inspections = [inspection({})];
  pieces = [piece({ id: "x1", availability: "ausente" })];
  const view = await mount();
  try {
    await click(rows(view.container)[0]);
    const detail = elements(view.container, (el) => String(propsOf(el).className ?? "") === "pat-ab-detail-row")[0]!;
    assert.match(text(detail), /Arquivo ausente/);
    assert.equal(elements(detail, (el) => el.localName === "img" && String(propsOf(el).src ?? "").startsWith("blob:")).length, 0, "nenhuma imagem do arquivo");
    assert.equal(buttons(detail, /^Abrir/).length, 0);
    assert.ok(!urls.some((url) => url.endsWith("/x1/file")));
  } finally {
    await view.unmount();
  }
});

test("T-15cb-V3 permissões, recusa, erro com nova tentativa e vazio", async () => {
  reset();
  inspections = [inspection({})];
  pieces = [piece({ id: "e1" })];
  for (const missing of ALL.slice(0, 3)) {
    const view = await mount(ALL.filter((permission) => permission !== missing));
    assert.ok(!urls.some((url) => url.endsWith("/inspections")), `sem ${missing} nada é pedido`);
    assert.doesNotMatch(text(view.container), /Vistorias antigas/);
    await view.unmount();
  }

  const noMedia = await mount(ALL.slice(0, 3));
  await click(rows(noMedia.container)[0]);
  assert.match(text(noMedia.container), /Estepe/);
  assert.ok(!urls.some((url) => url.endsWith("/media")), "sem a chave de mídia as fotos não são pedidas");
  await noMedia.unmount();

  listStatus = 403;
  const denied = await mount();
  assert.match(text(denied.container), /Sem acesso às vistorias antigas/);
  assert.doesNotMatch(text(denied.container), /segredo/);
  await denied.unmount();

  listStatus = 503;
  const failed = await mount();
  assert.match(text(failed.container), /Não foi possível carregar as vistorias antigas/);
  listStatus = 200;
  await click(buttons(failed.container, /^Tentar de novo$/)[0]);
  assert.match(text(failed.container), /Automóvel/);
  await failed.unmount();

  reset();
  const empty = await mount();
  assert.doesNotMatch(text(empty.container), /Vistorias antigas/, "sem vistoria antiga a seção some, como as fotos");
  await empty.unmount();
});
