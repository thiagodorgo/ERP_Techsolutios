import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-15 15c-b (T-15cb-U4) — contador declarado × achado no detalhe do acervo.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { LegacyArchiveDetail } = await import("../src/modules/legacy-archive/components/LegacyArchiveDetail");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

type Reply = { readonly status: number; readonly counters?: readonly unknown[] };
let replies: Reply[] = [];
let urls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  urls.push(String(input));
  const reply = replies.shift() ?? { status: 200, counters: [] };
  const body = reply.status === 200 ? { data: { id: "rec-1", ...(reply.counters?.length ? { media_counters: reply.counters } : {}) } } : { error: { message: "segredo interno" } };
  return new Response(JSON.stringify(body), { status: reply.status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const KEYS = ["legacy_archive:read", "legacy_archive:read_yard"];
const record = (sourceTable = "vistoriacarro") => ({
  id: "rec-1", sourceTable, recordClass: "historical", periodState: "historical", businessDate: null, payloadSchemaVersion: "1", payload: { campo: "valor" }, importedAt: "2026-11-01T12:00:00.000Z",
});

async function mount(next: readonly Reply[], permissions: string[] = KEYS, sourceTable?: string) {
  replies = [...next];
  urls = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(React.createElement(LegacyArchiveDetail, { record: record(sourceTable), context: { permissions, tenantId: "org-1" } })));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

test("declarado maior que zero sem nenhum arquivo aparece em português, sem nome de coluna", async () => {
  const view = await mount([{ status: 200, counters: [{ counter_column: "vef_nome_foto_adicional", declared: 3, found: 0, difference: 3 }, { counter_column: "ve_qnt_foto_reparo", declared: 2, found: 1, difference: 1 }] }]);
  const said = text(view.container);
  assert.match(said, /Fotos adicionais: o sistema antigo declarava 3; foram achados 0 arquivos\./);
  assert.match(said, /Fotos de reparos: o sistema antigo declarava 2; foi achado 1 arquivo\./);
  assert.doesNotMatch(said, /vef_|ve_qnt|media_counters/);
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /\/legacy-archive\/records\/rec-1\?screen=yard&source_table=vistoriacarro&include_media_counters=true$/);
  await view.unmount();
});

test("estados: vazio, recusa e erro com nova tentativa", async () => {
  const empty = await mount([{ status: 200 }]);
  assert.match(text(empty.container), /Sem contagem de arquivos do sistema antigo/);
  await empty.unmount();

  const denied = await mount([{ status: 403 }]);
  assert.match(text(denied.container), /não tem permissão para consultar a contagem/);
  assert.doesNotMatch(text(denied.container), /segredo interno|Sem contagem/);
  await denied.unmount();

  const failed = await mount([{ status: 500 }, { status: 200, counters: [{ counter_column: "x", declared: 1, found: 0 }] }]);
  assert.match(text(failed.container), /Não foi possível carregar a contagem/);
  const retry = elements(failed.container, (el: MiniDomElement) => el.localName === "button" && /Tentar de novo/.test(text(el)))[0]!;
  await act(async () => (propsOf(retry).onClick as () => void)());
  await settle();
  assert.match(text(failed.container), /Outros arquivos: o sistema antigo declarava 1/);
  await failed.unmount();
});

test("sem as duas chaves, ou fora das vistorias antigas, nada é pedido", async () => {
  for (const [permissions, source] of [[["legacy_archive:read"], undefined], [KEYS, "status_veiculos"]] as const) {
    const view = await mount([], [...permissions], source);
    assert.equal(urls.length, 0);
    assert.doesNotMatch(text(view.container), /contagem|declarava/);
    await view.unmount();
  }
});
