import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-13b — Ficha de Avaliação no dossiê: 6 campos, oculta sem a permissão, valor antigo preservado.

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
const sheet = await import("../src/modules/patios/processes/components/EvaluationSheet");
const { adaptInspectionResponse, adaptInspectionVersionsResponse } = await import("../src/modules/patios/processes/processes.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

let calls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
let version = 3;
const inspectionBody = (extra: Record<string, unknown>) => ({
  data: {
    inspection: { id: "insp-1", inspectedAt: "2026-12-01T12:00:00.000Z", signatureStatus: "PENDING", ...extra },
    photos: [], positions: [], requiredSets: [], complete: false, draftRevision: "rev-1",
  },
});
const ANTIGO = { doorCount: 4, manufactureYear: 2015, plateCondition: "Amassada", fuelType: "Flex", fuelQuantity: "12.5", hasKey: false };
let served: Record<string, unknown> = ANTIGO;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push({ method, url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (url.includes("/inspection/versions")) {
    if (method === "GET") return json({ data: { currentVersion: version, items: [{
      id: `v-${version}`, version, state: "CORRECTION", createdAt: "2026-12-03T12:00:00.000Z",
      inspection: inspectionBody(served).data.inspection,
    }] } });
    const body = calls.at(-1)?.body;
    return body?.expected_version === version ? json({ data: {} }, 201) : json({ error: { reason: "inspection_version_stale", message: "interno" } }, 409);
  }
  return json(inspectionBody(served));
}) as typeof fetch;

const VIEW = "screen:patios:processo:ficha-avaliacao";
const viewOf = (extra: Record<string, unknown>) => adaptInspectionResponse(inspectionBody(extra))!;

async function mount(permissions: string[], extra: Record<string, unknown> = ANTIGO) {
  calls = [];
  served = extra;
  version = 3;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () =>
    root.render(React.createElement(sheet.EvaluationSheet, { processId: "proc-1", view: viewOf(extra), context: { permissions, tenantId: "org-1" }, onChanged: () => undefined })),
  );
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const all = (root: MiniDomElement, tag: string) => elements(root, (el) => el.localName === tag);
const click = async (node: MiniDomElement) => {
  await act(async () => (propsOf(node).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: node, currentTarget: node }));
  await settle();
};
const button = (root: MiniDomElement, name: RegExp) => all(root, "button").find((el) => name.test(text(el)))!;
const change = async (node: MiniDomElement, value: string) => {
  await act(async () => (propsOf(node).onChange as (event: unknown) => void)({ target: { value } }));
};
const submit = async (root: MiniDomElement) => {
  await act(async () => (propsOf(all(root, "form")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const field = (root: MiniDomElement, label: string) => {
  const wrapper = all(root, "label").find((el) => text(el).startsWith(label))!;
  return [...all(wrapper, "input"), ...all(wrapper, "select")][0]!;
};

test("sem a permissão da ficha a seção não existe", async () => {
  const view = await mount(["impound:read", "impound:inspect"]);
  assert.equal(text(view.container), "");
  await view.unmount();
});

test("mostra os seis campos, com o valor antigo dito como anterior", async () => {
  const view = await mount(["impound:read", VIEW]);
  const shown = text(view.container);
  for (const part of ["Ficha de Avaliação", "Quantidade de portas", "2015", "Placa", "Valor anterior: Amassada", "Valor anterior: Flex", "12,5 litros", "Tem chave"]) {
    assert.ok(shown.includes(part), part);
  }
  assert.equal(all(view.container, "button").length, 0, "sem impound:inspect não há como preencher");
  await view.unmount();
});

test("placa usa os códigos S/N/A e o combustível segue a lista decidida, nesta ordem", () => {
  assert.deepEqual(sheet.PLATE_OPTIONS.map((o) => [o.value, o.label]), [["S", "Sim"], ["N", "Não"], ["A", "Avariado"]]);
  assert.deepEqual([...sheet.FUEL_OPTIONS], ["Gasolina", "Álcool (etanol)", "Diesel", "GNV", "Outro"]);
  assert.equal(sheet.evaluationRows(viewOf({ plateCondition: "A" }).inspection)[2]![1], "Avariado");
  assert.equal(sheet.evaluationRows(viewOf({}).inspection)[3]![1], "Não informado");
});

test("rascunho exibe os seis dados no dossiê sem abrir um segundo editor", async () => {
  const view = await mount(["impound:read", "impound:inspect", VIEW]);
  try {
    assert.match(text(view.container), /Ficha de Avaliação.*Quantidade de portas/);
    assert.equal(all(view.container, "button").length, 0);
    assert.equal(calls.length, 0);
  } finally {
    await view.unmount();
  }
});

test("T-FICHA-04 vistoria concluída pede motivo e corrige por versão nova, com a versão vigente", async () => {
  const view = await mount(["impound:read", "impound:inspect", VIEW], { ...ANTIGO, hasKey: true, completedAt: "2026-12-02T12:00:00.000Z" });
  await click(button(view.container, /Corrigir ficha/));
  await change(field(dom.doc.body, "Ano de fabricação"), "");
  await change(field(dom.doc.body, "Quantidade de portas"), "0");
  await change(field(dom.doc.body, "Tem chave"), "false");
  await change(field(dom.doc.body, "Quantidade de combustível"), "7,5");
  await submit(dom.doc.body);
  assert.equal(calls.filter((call) => call.method !== "GET").length, 0, "sem motivo nada é enviado");
  assert.match(text(dom.doc.body), /motivo da correção/i);
  await change(all(dom.doc.body, "textarea")[0]!, "ano conferido no documento");
  await submit(dom.doc.body);
  const post = calls.find((call) => call.method === "POST")!;
  assert.match(post.url, /\/inspection\/versions$/);
  assert.deepEqual(post.body, {
    manufacture_year: null, door_count: 0, has_key: false, fuel_quantity: "7,5",
    reason: "ano conferido no documento", expected_version: 3,
  });
  await view.unmount();
});

test("a correção versionada mantém o limite de portas e preserva o valor no conflito", async () => {
  const view = await mount(["impound:read", "impound:inspect", VIEW], { ...ANTIGO, completedAt: "2026-12-02T12:00:00.000Z" });
  try {
    await click(button(view.container, /Corrigir ficha/));
    await change(all(dom.doc.body, "textarea")[0]!, "Conferido na ficha do veículo");
    await change(field(dom.doc.body, "Quantidade de portas"), "100");
    await submit(dom.doc.body);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
    assert.match(text(dom.doc.body), /Portas: informe um número inteiro de 0 a 99/);
    await change(field(dom.doc.body, "Quantidade de portas"), "2");
    version += 1;
    await submit(dom.doc.body);
    assert.match(text(dom.doc.body), /A vistoria mudou/);
    assert.equal(propsOf(field(dom.doc.body, "Quantidade de portas")).value, "2");
    assert.equal(all(dom.doc.body, "form").length, 1);
  } finally {
    await view.unmount();
  }
});

test("T-FICHA-03 — versões preservam os seis campos do laudo, inclusive ausência", () => {
  const version = (version: number, fields: Record<string, unknown>) => ({
    id: `version-${version}`,
    version,
    state: version === 1 ? "ORIGINAL" : "CORRECTION",
    createdAt: "2026-12-01T12:00:00.000Z",
    inspection: { inspectedAt: "2026-12-01T12:00:00.000Z", ...fields },
  });
  const stored = { ...ANTIGO, fuelType: "  Etanol+GNV improvisado  " };
  const { items } = adaptInspectionVersionsResponse({
    data: { currentVersion: 2, items: [version(1, stored), version(2, {})] },
  });
  const assessment = ({ doorCount, manufactureYear, plateCondition, fuelType, fuelQuantity, hasKey }: typeof items[number]["laudo"]) =>
    ({ doorCount, manufactureYear, plateCondition, fuelType, fuelQuantity, hasKey });
  assert.deepEqual(assessment(items[0].laudo), stored);
  assert.deepEqual(assessment(items[1].laudo), {
    doorCount: null, manufactureYear: null, plateCondition: null, fuelType: null, fuelQuantity: null, hasKey: null,
  });
});

test("T-FICHA-06 — compara combustível entre versões e oculta os seis campos sem permissão", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { VistoriasCorrecoesPanel } = await import("../src/modules/patios/processes/components/ChecklistRunsPanel");
  const rows = [1, 2].map((version) => ({
    id: `version-${version}`,
    version,
    state: version === 1 ? "ORIGINAL" : "CORRECTION",
    createdAt: `2026-12-0${version}T12:00:00.000Z`,
    inspection: {
      inspectedAt: "2026-12-01T12:00:00.000Z",
      completedAt: "2026-12-01T13:00:00.000Z",
      ...ANTIGO,
      fuelQuantity: version === 1 ? "12.5" : "19.5",
    },
  }));
  const { items } = adaptInspectionVersionsResponse({ data: { currentVersion: 2, items: rows } });
  const panel = (showAssessment: boolean) => renderToStaticMarkup(React.createElement(VistoriasCorrecoesPanel, {
    chain: items,
    runs: [],
    loading: false,
    error: null,
    denied: false,
    loadedAt: null,
    canReopen: false,
    canCorrect: false,
    locked: false,
    ...{ showAssessment },
    focusKey: "recepcao-2",
    onRetry: () => undefined,
    onReopen: () => undefined,
    onCorrect: () => undefined,
  }));

  const visible = panel(true);
  assert.match(visible, /Quantidade de combustível/);
  assert.match(visible, /12,5 litros/);
  assert.match(visible, /19,5 litros/);
  const hidden = panel(false);
  assert.doesNotMatch(hidden, /Quantidade de combustível|12,5 litros|19,5 litros/);
});

test("T-FICHA-08 — a correção usa a versão aberta e exige recarga explícita após conflito", async () => {
  const view = await mount(["impound:read", "impound:inspect", VIEW], { ...ANTIGO, completedAt: "2026-12-02T12:00:00.000Z" });
  try {
    await click(button(view.container, /Corrigir ficha/));
    await change(field(dom.doc.body, "Quantidade de portas"), "2");
    await change(all(dom.doc.body, "textarea")[0]!, "portas conferidas");
    version = 4;
    served = { ...served, manufactureYear: 2018 };
    await submit(dom.doc.body);
    const posts = () => calls.filter(({ method }) => method === "POST").map(({ body }) => body);
    assert.deepEqual(posts(), [{ door_count: 2, reason: "portas conferidas", expected_version: 3 }]);
    assert.equal(propsOf(field(dom.doc.body, "Quantidade de portas")).value, "2");
    await submit(dom.doc.body);
    assert.equal(posts().length, 1);
    await click(button(dom.doc.body, /Recarregar a vistoria/));
    assert.equal(propsOf(field(dom.doc.body, "Ano de fabricação")).value, "2018");
    assert.equal(propsOf(field(dom.doc.body, "Quantidade de portas")).value, "2");
    await submit(dom.doc.body);
    assert.deepEqual(posts()[1], { door_count: 2, reason: "portas conferidas", expected_version: 4 });
  } finally {
    await view.unmount();
  }
});
