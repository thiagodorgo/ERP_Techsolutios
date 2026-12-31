import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// Consertos do financeiro (Books 08 e 11): vírgula no item avulso da OS, listas lidas em páginas de 100, quantidade de
// cheques e nomes de categoria. DOM mínimo antes de qualquer import de React.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { FinancialTab } = await import("../src/modules/work-orders/components/tabs/FinancialTab");
const { readAllPages } = await import("../src/services/api/read-all-pages");
const { chequeCount } = await import("../src/modules/finance/cheques/components/cheques.shared");
const { categoryLabel } = await import("../src/modules/finance/accounts/account-statement.text");

const act = (React as unknown as { act: (run: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const CONTEXT = { tenantId: "org-1", token: "tok" };
const PERMISSIONS = ["work_order_financials:read", "work_order_financials:create", "work_order_financials:update"];

test("Book 08 D1: item avulso da OS aceita vírgula no valor e na quantidade e recusa texto ilegível", async () => {
  const posts: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "POST") posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ data: [], items: [], pagination: { total: 0, limit: 100, offset: 0 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(() => root.render(React.createElement(FinancialTab, { workOrderId: "os-1", context: CONTEXT, permissions: PERMISSIONS })));
  await settle();
  const press = async (label: string) => {
    const button = elements(container, (el) => el.localName === "button" && text(el).trim() === label).at(-1);
    assert.ok(button, `botão ${label}`);
    await act(async () => { (propsOf(button).onClick as (event: unknown) => void)({ preventDefault() {} }); });
    await settle();
  };
  const type = async (label: string, value: string) => {
    const field = elements(container, (el) => el.localName === "label" && text(el).startsWith(label))[0];
    assert.ok(field, `campo ${label}`);
    const input = elements(field, (el) => el.localName === "input")[0]!;
    await act(async () => { (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }); });
  };
  try {
    await press("Item avulso");
    await type("Descrição", "Guincho extra");
    await type("Valor unitário", "1.250,75");
    await type("Quantidade", "abc");
    await press("Lançar");
    assert.equal(posts.length, 0, "quantidade ilegível não vira 1 em silêncio");
    assert.match(text(container), /Confira a quantidade/);
    await type("Quantidade", "1,5");
    await press("Lançar");
    assert.equal(posts.length, 1, text(container));
    const sent = JSON.stringify(posts[0]);
    assert.match(sent, /:1250\.75[,}]/);
    assert.match(sent, /:1\.5[,}]/);
  } finally {
    await act(() => root.unmount());
  }
});

test("Book 11 O3: a lista vem inteira, de 100 em 100, e uma página que falha não passa por lista completa", async () => {
  const rows = Array.from({ length: 230 }, (_, index) => ({ id: `r-${index}` }));
  const asked: { limit: number; offset: number }[] = [];
  const read = async ({ limit, offset }: { limit: number; offset: number }) => {
    asked.push({ limit, offset });
    return { items: rows.slice(offset, offset + limit), pagination: { total: rows.length }, source: "api" };
  };
  assert.equal((await readAllPages(read)).items.length, 230);
  assert.deepEqual(asked, [{ limit: 100, offset: 0 }, { limit: 100, offset: 100 }, { limit: 100, offset: 200 }]);
  const broken = await readAllPages(async (page) => page.offset === 0 ? read(page) : { items: [], pagination: { total: 0 }, source: "fallback" });
  assert.deepEqual([broken.source, broken.items.length], ["fallback", 0]);
});

// As únicas rotas com teto de 200 no servidor: remoções da autoridade e as duas impressões de relatório.
const SERVER_ACCEPTS_200 = ["audit/financial-adjustments.ts", "patios/requests/requests.service.ts", "process-reports/process-reports.service.ts"];

test("Book 11 O3: nenhuma outra tela pede mais de 100 por página", () => {
  const root = fileURLToPath(new URL("../src/modules/", import.meta.url));
  const files = (readdirSync(root, { recursive: true }) as string[]).map((file) => file.replaceAll("\\", "/")).filter((file) => /\.tsx?$/.test(file));
  const over = files.filter((file) => /limit(?:=|: ?)[2-9]\d{2}\b|(?:FETCH|PAGE)_LIMIT = [2-9]\d{2}\b/.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(over.sort(), SERVER_ACCEPTS_200);
});

test("Book 08 D5 e D7: categoria de cheque em português e quantidade no singular", () => {
  assert.equal(categoryLabel("cheque_clearing"), "Compensação de cheque");
  assert.equal(categoryLabel("cheque_bounce"), "Devolução de cheque");
  assert.deepEqual([chequeCount(0), chequeCount(1), chequeCount(2)], ["0 cheques", "1 cheque", "2 cheques"]);
});

test("Book 02 D01: sem UOP de filial, a abertura diz de onde a lista vem em vez de negar a unidade cadastrada", () => {
  const source = readFileSync(new URL("../src/modules/patios/processes/components/NovoProcessoModal.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Este pátio não tem UOP/);
  assert.match(source, /só as UOPs do cadastro de Filiais\. As unidades de Órgãos e unidades não aparecem aqui/);
});

test("Book 11 O3: as telas que escolhem ou nomeiam pátio leem a lista até o fim", async () => {
  const { useYardOptions } = await import("../src/modules/account/useYardOptions");
  const offsets: number[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const query = new URL(String(url), "http://local").searchParams;
    const offset = Number(query.get("offset") ?? 0);
    offsets.push(offset);
    const items = Array.from({ length: Math.max(0, Math.min(100, 130 - offset)) }, (_, index) => ({ id: `yard-${offset + index}`, name: `Pátio ${offset + index}` }));
    return new Response(JSON.stringify({ items, pagination: { total: 130, limit: 100, offset } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  let read: ReturnType<typeof useYardOptions> | undefined;
  const context = { tenantId: "org-1", token: "tok" } as Parameters<typeof useYardOptions>[0];
  const access = { organizationWide: true, yards: [] } as unknown as Parameters<typeof useYardOptions>[1];
  function Probe() {
    read = useYardOptions(context, access, true);
    return null;
  }
  const root = createRoot(dom.doc.createElement("div") as unknown as Element);
  await act(() => root.render(React.createElement(Probe)));
  await settle();
  await act(() => root.unmount());
  assert.equal(read?.items.length, 130);
  assert.deepEqual(offsets, [0, 100]);

  const modules = fileURLToPath(new URL("../src/modules/", import.meta.url));
  for (const file of [
    "account/useYardOptions.ts", "checklists/components/ApplicabilitySection.tsx", "finance/commissions/components/PolicyFormModal.tsx",
    "finance/pages/InvoicesPage.tsx", "finance/settlement-batch/BaixaAgrupadaModal.tsx", "patios/auction/useAuctionPickups.ts",
    "patios/processes/pages/ExitQueueScreen.tsx", "patios/processes/pages/ProcessosPage.tsx", "patios/release/pages/LiberacoesPage.tsx",
  ]) {
    const source = readFileSync(join(modules, file), "utf8");
    const reads = source.match(/listYardsFromApi\(/g)?.length;
    assert.ok(reads, file);
    assert.equal(source.match(/readAllPages\(\(page\) => listYardsFromApi\(/g)?.length, reads, file);
  }
});
