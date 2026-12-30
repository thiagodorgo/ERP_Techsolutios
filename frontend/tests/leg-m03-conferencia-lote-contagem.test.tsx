import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ConferenciaLoteModal } = await import("../src/modules/patios/legacy-billing/ConferenciaLoteModal");
const { EMPTY_LEGACY_QUEUE } = await import("../src/modules/patios/legacy-billing/legacy-billing.types");
const act = (React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> }).act;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve)); });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => id(from + i));
type Page = { readonly ids: readonly string[]; readonly found: readonly string[]; readonly total?: number; readonly canReviewBatch?: boolean };
const reply = ({ ids, found, total = 150, canReviewBatch = true }: Page) => Response.json({
  data: ids.map((processId) => ({ processId, plate: "TST1A11", status: "pending" })),
  meta: {
    total, counts: { pending: total }, pendingByYard: [], canReviewBatch,
    ...(canReviewBatch ? { batchCandidates: found.map((processId) => ({
      processId, evidenceHash: "a".repeat(64), verdict: "nothing_billed", paidThrough: null, settledAmount: "0.00",
    })) } : {}),
  },
});

async function screen(run: (page: {
  readonly content: () => string;
  readonly press: (label: string) => Promise<void>;
  readonly has: (label: string) => boolean;
  readonly percent: () => unknown;
  readonly calls: { readonly url: URL; readonly signal?: AbortSignal | null; readonly answer: (response: Response) => Promise<void> }[];
}) => Promise<void>, canReviewBatch = true) {
  const calls: { url: URL; signal?: AbortSignal | null; answer: (response: Response) => Promise<void> }[] = [];
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelado", "AbortError")));
    calls.push({ url: new URL(String(url), "http://teste.invalid"), signal: init?.signal, answer: async (response) => { resolve(response); await settle(); } });
  });
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el) === label)[0];
  const preview = {
    context: { token: "sessao-de-teste", tenantId: "org-teste" }, data: { ...EMPTY_LEGACY_QUEUE, canReviewBatch, batchCandidates: [] },
    hasData: true, rows: "ready", stale: false, forbidden: false, lastUpdatedAt: null, refresh: async () => undefined,
  } as never;
  try {
    await act(async () => root.render(React.createElement(ConferenciaLoteModal, { preview, onEvidenceChanged: () => undefined, onClose: () => undefined }) as never));
    await run({
      calls,
      content: () => text(container),
      has: (label) => button(label) !== undefined,
      press: async (label) => {
        assert.ok(button(label), `botão "${label}" na tela: ${text(container)}`);
        await act(async () => { (propsOf(button(label)!).onClick as () => void)(); });
        await settle();
      },
      percent: () => propsOf(elements(container, (el) => el.getAttribute("role") === "progressbar")[0]!)["aria-valuenow"],
    });
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = fetchBefore;
  }
}

test("a contagem só começa no clique, anda página a página e não conta o mesmo veículo duas vezes", () => screen(async (page) => {
  assert.equal(page.calls.length, 0, "abrir a janela não conta nada");
  await page.press("Contar a fila inteira");
  assert.equal(page.calls.length, 1, "uma página por vez");
  assert.equal(page.percent(), 0);
  assert.match(page.content(), /O número pode mudar enquanto a contagem anda/);
  await page.calls[0]!.answer(reply({ ids: range(0, 100), found: [id(1), id(2)] }));
  assert.match(page.content(), /Até aqui: 100 de 150 veículos da fila, 2 para conferir em lote/);
  assert.equal(page.percent(), 67);
  // O veículo 2 voltou na segunda página.
  await page.calls[1]!.answer(reply({ ids: [id(2), ...range(100, 149)], found: [id(2), id(120)] }));
  assert.match(page.content(), /3 veículos para conferir em lote na fila inteira/);
  assert.match(page.content(), /149 veículos da fila lidos, em todos os pátios\. O número pode ter mudado/);
  assert.deepEqual(page.calls.map(({ url }) => url.pathname + url.search), [0, 100].map((offset) =>
    `/api/v1/impound-processes/legacy-billed-periods/queue?status=pending&limit=100&offset=${offset}&batch_candidates=1`));
}));

test("cancelar interrompe o pedido, guarda a parte lida e não a chama de total", () => screen(async (page) => {
  await page.press("Contar a fila inteira");
  await page.calls[0]!.answer(reply({ ids: range(0, 100), found: [id(1)] }));
  await page.press("Cancelar contagem");
  assert.equal(page.calls[1]!.signal?.aborted, true);
  assert.equal(page.calls.length, 2);
  assert.match(page.content(), /Contagem cancelada.*100 de 150 veículos.*Este não é o total da fila/);
  assert.ok(page.has("Contar de novo"));
}));

test("falha no meio mostra o que foi lido; contar de novo recomeça do início", () => screen(async (page) => {
  await page.press("Contar a fila inteira");
  await page.calls[0]!.answer(reply({ ids: range(0, 100), found: [id(1)] }));
  await page.calls[1]!.answer(Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 }));
  assert.match(page.content(), /A contagem parou no meio.*100 de 150 veículos.*Este não é o total da fila/);
  await page.press("Contar de novo");
  assert.equal(page.calls.at(-1)!.url.searchParams.get("offset"), "0");
  await page.calls.at(-1)!.answer(reply({ ids: [id(1)], found: [id(1)], total: 1 }));
  assert.match(page.content(), /1 veículo para conferir em lote na fila inteira/);
}));

test("sem permissão não há botão; acesso perdido durante a contagem vira acesso não permitido", async () => {
  await screen(async (page) => {
    assert.match(page.content(), /Acesso não permitido/);
    assert.equal(page.has("Contar a fila inteira"), false);
  }, false);
  for (const refusal of [Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 }), reply({ ids: [id(1)], found: [], canReviewBatch: false })]) {
    await screen(async (page) => {
      await page.press("Contar a fila inteira");
      await page.calls[0]!.answer(refusal);
      assert.match(page.content(), /Acesso não permitido/);
      assert.equal(page.has("Contar a fila inteira"), false);
    });
  }
});
