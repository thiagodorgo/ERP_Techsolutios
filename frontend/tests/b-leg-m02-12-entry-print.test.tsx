import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { RecepcaoPanel } = await import("../src/modules/patios/processes/components/RecepcaoPanel");
const { adaptInspectionResponse } = await import("../src/modules/patios/processes/processes.adapter");

const processId = "00000000-0000-4000-8000-000000000121";
const documentId = "00000000-0000-4000-8000-000000000122";
const tenantId = "00000000-0000-4000-8000-000000000123";
const permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
const documentType = "ENTRY_INSPECTION_TERM";
const issuedAt = "2026-12-20T14:00:00.000Z";
const example = (version: number) => ({
  documentId, version, issuedAt, documentType,
  payload: { documentFields: { print: {
    title: "CHECKLIST DE ENTRADA DO VEÍCULO", paper: "A4", pages: 2,
    header: { logoPosition: { x: 20, y: 15, width: 70, height: 70 }, company: "Filial congelada" },
    vehicle: { title: "Dados do Veículo", fields: Array.from({ length: 19 }, (_, i) =>
      ({ x: 30, y: 150 + i, valueX: 75, label: `Veículo ${i}`, value: `Dado v${version}` })) },
    inspection: { title: "Dados da Vistoria", legend: "S = Sim", legacyItems: Array.from({ length: 62 }, (_, i) =>
      ({ x: 30, y: 260 + i, valueX: 110, label: `Campo ${i}:`, value: version === 1 ? "A" : "N" })) },
    photos: Array.from({ length: 11 }, (_, i) => ({ page: i < 2 ? 1 : 2, x: 30, y: 430, width: 230, height: 150 })),
    signatures: [
      { label: "Assinatura do Vistoriador", position: { x: 45, y: 740, width: 200, height: 35 } },
      { label: "Assinatura do Condutor", position: { x: 340, y: 740, width: 200, height: 35 } },
    ],
  } } },
});

function historicalExample() {
  const row = example(1);
  const print = row.payload.documentFields.print;
  return { ...row, payload: { documentFields: { print: {
    ...print,
    title: "CHECKLIST DE ENTRADA HISTÓRICO",
    vehicle: { ...print.vehicle, fields: print.vehicle.fields.map(({ label, value }) => ({ label, value })) },
    inspection: { title: print.inspection.title, legend: "Legenda histórica", items: [
      { label: "Item da configuração antiga", value: "Resposta congelada" },
    ], observationsLabel: "Observação", observations: "Observação do dia" },
  } } } };
}

const h = React.createElement;
const act = (React as unknown as { act(callback: () => unknown): Promise<void> }).act;
const ready = adaptInspectionResponse({
  inspection: { id: "entrada", processId, inspectedAt: issuedAt, completedAt: issuedAt, signatureStatus: "ABSENT" },
  requiredSets: [], photos: [], complete: true, positions: [], stages: [],
});
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const settle = async () => { await act(async () => { await Promise.resolve(); }); };

test("T-12D-RECEPCAO abre a folha de entrada e reimprime somente após o 201 da versão escolhida", (t) => verifyEntryReprint(t, false));
test("T-12D-ENTRADA-ANTIGA reimprime o molde e o retrato anteriores à grade fixa", (t) => verifyEntryReprint(t, true));

async function verifyEntryReprint(t: TestContext, historical: boolean) {
  const selectedIssue = historical ? historicalExample() : example(1);
  assert.ok(ready);
  const consoleErrors: unknown[][] = [];
  t.mock.method(console, "error", (...details: unknown[]) => { consoleErrors.push(details); });
  const calls: { path: string; body: unknown }[] = [];
  let printCount = 0;
  let finishPrint: ((value: Response) => void) | undefined;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, requested?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "");
    if (path.endsWith("/documents")) return answer({ items: [selectedIssue, example(2)] });
    if (path.endsWith("/versions/1")) return answer({ data: selectedIssue });
    if (path.endsWith("/issue-and-print")) {
      calls.push({ path, body: JSON.parse(String(requested?.body)) });
      return new Promise<Response>((resolve) => { finishPrint = resolve; });
    }
    return answer({ data: null });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  const browser = window as unknown as { print: () => void };
  const oldPrint = browser.print;
  browser.print = () => {
    assert.notEqual(dom.doc.body.getAttribute("data-entry-print"), null);
    const outlets = elements(dom.doc.body, (el) => el.getAttribute("data-entry-print-outlet") !== null);
    assert.equal(outlets.length, 1);
    assert.match(text(outlets[0]), historical ? /Item da configuração antiga.*Resposta congelada/ : /Campo 61:/);
    assert.doesNotMatch(text(outlets[0]), /Dado v2/);
    printCount += 1;
  };
  t.after(() => { browser.print = oldPrint; });

  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(() => root.unmount()); dom.doc.body.removeChild(container); });
  const render = (grants: readonly string[]) => act(() => root.render(h(RecepcaoPanel, {
    processId, status: "RECEPTION", context: { tenantId, permissions: grants as never },
    reading: { state: "read", view: ready, message: null, refused: false, retry: () => undefined },
    canInspect: true, canTransition: false, onOpen: () => undefined,
  })));
  const button = (name: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === name)[0];
  const press = async (control: MiniDomElement | undefined) => {
    assert.ok(control, "ação de imprimir o termo de vistoria de entrada");
    await act(() => control.click());
    await settle();
  };
  await render(permissions.slice(0, 2));
  assert.equal(button("Termo de vistoria de entrada"), undefined);
  await render(permissions);
  await press(button("Termo de vistoria de entrada"));
  const select = elements(container, (el) => el.getAttribute("id") === "entry-inspection-version")[0];
  assert.ok(select);
  await act(() => (propsOf(select).onChange as (event: unknown) => void)({ currentTarget: { value: documentId + ":1" } }));
  await settle();
  assert.match(text(container), /Dado v1/);
  assert.doesNotMatch(text(container), /Dado v2/);
  if (historical) {
    assert.match(text(container), /CHECKLIST DE ENTRADA HISTÓRICO/);
    assert.match(text(container), /Legenda histórica/);
    assert.match(text(container), /Item da configuração antiga.*Resposta congelada/);
    assert.doesNotMatch(text(container), /Campo 61:/);
  } else {
    assert.match(text(container), /Campo 61:/);
  }

  const printAction = button("Imprimir");
  assert.ok(printAction?.parentNode, "a ação está no rodapé");
  const footer = elements(container, (el) => el.localName === "footer").find((el) => text(el).includes("Imprimir"));
  assert.equal(printAction.parentNode, footer);
  await press(printAction);
  assert.equal(printCount, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.path, /\/ENTRY_INSPECTION_TERM\/issue-and-print$/);
  assert.deepEqual(calls[0]!.body, { documentId, version: 1 });
  assert.ok(finishPrint);
  await act(() => finishPrint?.(answer({ data: { document: selectedIssue, print: { id: "registro" } } }, 201)));
  await settle();
  assert.equal(printCount, 1);

  const close = elements(container, (element) => element.localName === "button" && text(element).trim() === "Fechar")[0];
  await press(close);
  await press(button("Termo de vistoria de entrada"));
  await press(button("Imprimir"));
  await act(() => finishPrint?.(answer({ error: { reason: "inspection_not_completed" } }, 409)));
  await settle();
  assert.equal(printCount, 1, "um 409 não autoriza a impressão");
  assert.match(text(container), /Não foi possível confirmar o registro da impressão/);
  assert.deepEqual(consoleErrors, [], "a folha e os estados não geram avisos do React");
}
