import assert from "node:assert/strict";
import test from "node:test";

import { textWidth } from "../src/lib/metrica-helvetica";
import type { PrintMark, RunPrint } from "../src/modules/checklists/run-print";
import { elements, installMiniDom, type MiniDomElement } from "./helpers/mini-dom";

// Folha impressa da vistoria de OS (P-VISTORIA-IMPRIMIR): o lugar de cada dado na A4, a quebra de página e o botão.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc } = installMiniDom();
const { layoutRunPrint, runPrintImageIds, PAGE_BOTTOM, PAGE_TOP } = await import("../src/modules/checklists/run-print");

const AT = "2026-12-30T12:00:00.000Z";
const LONG = "Texto corrido de exemplo com palavras suficientes para ocupar mais de uma linha na folha e provar o alinhamento dos dois lados. ".repeat(3).trim();
const photo = (id: string, extra = {}) => ({ id, label: `Foto ${id}`, stage: null, status: "available", takenAt: AT, ...extra }) as RunPrint["photos"][number];
const sheet = (extra: Partial<RunPrint> = {}): RunPrint => ({
  runId: "r1", title: "CHECKLIST DE COLETA DO VEÍCULO", checklistName: "Coleta padrão", typeLabel: "Guincho — Coleta", statusLabel: "Concluída",
  workOrderCode: "OS-0007", yardName: "Pátio Norte", inspectorName: "Técnica Exemplo", startedAt: AT, completedAt: null,
  letterhead: { yardId: "y1", legalName: "Empresa Exemplo Ltda.", document: "00000000000191", address: "Rua Exemplo, 100", phone: "11 0000-0000", email: "contato@example.com" },
  vehicle: { plate: "ABC1D23", model: "Modelo de Exemplo", color: "Branca" }, instruments: { odometerKm: 45210, fuelLevel: "half" },
  items: [{ label: "Pneus", answer: "Avariado" }, { label: "Chave", answer: null }],
  damages: [{ label: "Mapa de avarias", type: "Amassado", description: "Porta esquerda" }],
  photos: [photo("p1", { stage: "before" }), photo("p2", { status: "missing" })], missingPhotos: ["Traseira"],
  observations: [{ label: "Condições gerais", text: LONG }],
  acknowledgements: [{ name: "Gestora Exemplo", message: "Ciente.", observation: null, at: AT, signatureAttachmentId: "a1" }],
  signatures: [
    { label: "Assinatura do condutor", name: "Condutor Exemplo", status: "signed", attachmentId: "s1" },
    { label: "Assinatura do guincheiro", name: "Guincheiro Exemplo", status: "refused", attachmentId: null },
  ],
  ...extra,
});
const texts = (page: readonly PrintMark[]) => page.flatMap((mark) => (mark.kind === "text" ? [mark.text] : []));
const HEADINGS = ["Dados do Veículo", "Dados da Vistoria", "Itens da Vistoria", "Avarias", "Fotos", "Observações", "Ciência", "Assinaturas"];

test("IV-01 as partes saem na ordem dos impressos do pátio, com os dados da vistoria", () => {
  const [page, ...rest] = layoutRunPrint(sheet());
  assert.equal(rest.length, 0);
  const all = texts(page!);
  assert.deepEqual(all.filter((value) => HEADINGS.includes(value)), HEADINGS);
  for (const value of ["OS-0007", "ABC1D23", "45.210 km", "1/2", "Avariado", "Técnica Exemplo", "30/12/2026 09:00", "1. Amassado: Porta esquerda (Mapa de avarias).", "Foto p1 · Antes",
    "Fotos não registradas: Traseira.", "Condições gerais:", "Gestora Exemplo, em 30/12/2026 09:00", "Ciente.", "Assinatura do condutor:", "Condutor Exemplo", "Recusou-se a assinar"]) {
    assert.ok(all.includes(value), value);
  }
  assert.equal(all[all.indexOf("Chave:") + 1], "—", "o que não foi respondido sai com traço");
  assert.deepEqual(page!.flatMap((mark) => (mark.kind === "image" ? [mark.id] : [])), ["p1", null, "s1", "a1"]);
  assert.deepEqual(runPrintImageIds(sheet()), ["p1", "a1", "s1"]);
});

test("IV-02 o texto corrido ocupa a largura toda, menos na última linha", () => {
  const [page] = layoutRunPrint(sheet());
  const lines = page!.flatMap((mark) => (mark.kind === "text" && LONG.includes(mark.text) && mark.text.length > 20 ? [mark] : []));
  assert.ok(lines.length >= 3);
  for (const line of lines.slice(0, -1)) {
    assert.ok(Math.abs(textWidth(line.text, line.size) + line.wordSpacing * (line.text.split(" ").length - 1) - 540) < 0.01, line.text);
  }
  assert.equal(lines.at(-1)!.wordSpacing, 0);
  assert.equal(lines.map((line) => line.text).join(" "), LONG, "nenhuma palavra some na quebra");
});

test("IV-03 nada passa do pé da página, título não fica sozinho e nenhuma foto se perde", () => {
  for (let count = 1; count <= 24; count += 1) {
    const print = sheet({
      photos: Array.from({ length: count }, (_, index) => photo(`f${index}`)),
      items: Array.from({ length: count * 3 }, (_, index) => ({ label: `Item ${index}`, answer: "Sim" })),
      observations: [{ label: "Condições gerais", text: LONG.repeat(count) }],
    });
    const pages = layoutRunPrint(print);
    const marks = pages.flat();
    assert.deepEqual(marks.flatMap((mark) => (mark.kind === "image" && mark.id?.startsWith("f") ? [mark.id] : [])), print.photos.map((item) => item.id));
    assert.equal(texts(marks).filter((value) => /^Item \d+:$/.test(value)).length, print.items.length);
    for (const page of pages) {
      for (const mark of page) {
        const top = mark.kind === "text" ? mark.y - mark.size : mark.y;
        const bottom = mark.kind === "image" || mark.kind === "frame" ? mark.y + mark.height : mark.y;
        assert.ok(top >= PAGE_TOP && bottom <= PAGE_BOTTOM, `${count}: ${JSON.stringify(mark)}`);
      }
      const last = texts(page).at(-1)!;
      assert.ok(![...HEADINGS, "Condições gerais:"].includes(last), `${count}: "${last}" sozinho no pé`);
    }
  }
});

test("IV-04 vazio diz que está vazio, e sem campo de assinatura saem os dois quadros para o papel", () => {
  const all = texts(layoutRunPrint(sheet({ workOrderCode: null, items: [], damages: [], photos: [], missingPhotos: [], observations: [], acknowledgements: [], signatures: [], instruments: null })).flat());
  for (const value of ["Avulsa", "Nenhuma avaria registrada.", "Nenhuma foto registrada.", "Nenhuma observação registrada.", "Assinatura do Vistoriador:", "Assinatura do Condutor:"]) assert.ok(all.includes(value), value);
  for (const value of ["Itens da Vistoria", "Ciência", "Km:"]) assert.ok(!all.includes(value), value);
});

async function open(status = 200) {
  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChecklistRunPrintAction } = await import("../src/modules/checklists/components/ChecklistRunPrintAction");
  const asked: string[] = [];
  const pending: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    asked.push(url);
    if (url.endsWith("/print")) return new Response(JSON.stringify(status === 200 ? { data: sheet() } : { error: { message: "x" } }), { status, headers: { "Content-Type": "application/json" } });
    if (url.includes("/attachments/s1/")) return new Response("", { status: 404 });
    if (url.includes("/attachments/p1/")) await new Promise<void>((resolve) => pending.push(resolve));
    return new Response(new Blob(["x"], { type: "image/png" }), { status: 200, headers: { "Content-Type": "image/png" } });
  }) as typeof fetch;
  let prints = 0;
  (doc.body as unknown as { classList: unknown }).classList = { add() {}, remove() {} };
  const listeners = new Map<string, () => void>();
  Object.assign(window, {
    print: () => { prints += 1; },
    requestAnimationFrame: (callback: () => void) => (callback(), 1), cancelAnimationFrame() {},
    addEventListener: (name: string, callback: () => void) => listeners.set(name, callback), removeEventListener: (name: string) => listeners.delete(name),
  });
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const settle = async () => { for (let i = 0; i < 15; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); }); };
  const context = { tenantId: "org", role: "Gestor", permissions: ["checklist_runs:read"] };
  await act(async () => { root.render(<ChecklistRunPrintAction context={context as never} runId="r1" />); });
  const button = () => elements(container, (el: MiniDomElement) => el.localName === "button")[0]!;
  await act(async () => { button().click(); });
  await settle();
  const paper = () => elements(doc.body, (el: MiniDomElement) => el.getAttribute("data-print") === "vistoria")[0];
  return {
    act, settle, asked, pending, container, button, paper, prints: () => prints, finish: () => listeners.get("afterprint")!(),
    close: async () => { await act(async () => { root.unmount(); }); doc.body.removeChild(container); },
  };
}

test("IV-05 o botão espera as fotos, imprime uma vez com o que veio e tira a folha ao fim", async () => {
  const w = await open();
  assert.equal(w.prints(), 0, "a foto ainda não chegou");
  assert.match(w.button().textContent, /Preparando/);
  await w.act(async () => { for (const resolve of w.pending) resolve(); });
  await w.settle();
  assert.equal(w.prints(), 1);
  assert.ok(w.asked.includes("/checklist-runs/r1/print") && w.asked.includes("/branches/logo-by-yard/y1"));
  const paper = w.paper()!;
  assert.match(paper.textContent, /Página 01\/01/);
  assert.match(paper.textContent, /CHECKLIST DE COLETA DO VEÍCULO/);
  assert.match(paper.textContent, /Empresa Exemplo Ltda\./);
  assert.match(paper.textContent, /margin: 0;/);
  assert.equal(paper.textContent.split("Imagem indisponível").length - 1, 2, "a que falta e a que não carregou");
  const pictures = elements(paper, (el: MiniDomElement) => el.localName === "image");
  assert.ok(pictures.length === 3 && pictures.every((el) => el.getAttribute("preserveAspectRatio") === "xMidYMid meet"), "logo, foto e ciência, sem cortar");
  await w.act(async () => { w.finish(); });
  assert.equal(w.paper(), undefined);
  await w.close();
});

test("IV-06 a leitura que falha avisa e não imprime", async () => {
  const w = await open(500);
  assert.equal(w.prints(), 0);
  assert.match(w.container.textContent, /Não foi possível preparar a impressão/);
  assert.equal(w.button().textContent.trim(), "Imprimir vistoria");
  await w.close();
});
