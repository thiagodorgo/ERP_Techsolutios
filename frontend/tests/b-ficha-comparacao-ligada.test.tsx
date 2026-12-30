import assert from "node:assert/strict";
import { File } from "node:buffer";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";

// B-LEG-M02-04c — a comparação saída × entrada LIGADA na Ficha real: abre a seção "Vistoria e fotos" e acha o quadro.
// Sem vistoria e sem a liberação pedir a saída, o quadro não existe.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-ficha";
const PROCESS_ID = "proc-ficha-1";

function detail(over: Record<string, unknown> = {}) {
  return {
    id: PROCESS_ID,
    vehiclePlate: "ABC1D23",
    vehicleChassis: "9BWZZZ377VT004251",
    vehicleRenavam: null,
    vehicleBrand: "Fiat",
    vehicleModel: "Strada",
    vehicleColor: "Branca",
    vehicleYear: 2022,
    vehicleTypeId: null,
    removalDocumentNumber: "RD-2026-0042",
    sealNumber: "LAC-0042",
    restrictionAlerts: [],
    vehicleUnidentified: false,
    unidentifiedReason: null,
    yardId: null,
    profileId: "prof-1",
    branchId: null,
    branchName: null,
    uopId: null,
    uopName: null,
    status: "ACTIVE_CUSTODY",
    statusLabel: "Custódia ativa",
    enteredAt: "2026-10-01T12:00:00.000Z",
    frozenAt: null,
    originAuthority: "Departamento de Trânsito",
    originAgentName: null,
    authorityCaseNumber: null,
    incidentReportNumber: null,
    legalBasis: null,
    serviceOrderId: null,
    custodySeqHead: 7,
    custodyHashHead: null,
    financialInstitutionId: null,
    financialInstitutionName: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
    legalRestrictions: [],
    operationalProfile: { removalKm: "18.400", removalPlatformType: "Plataforma leve", declaredVehicleValue: null, updatedAt: "2026-10-01T12:00:00.000Z" },
    ...over,
  };
}

const INSPECTION = {
  inspection: { id: "insp-1", processId: PROCESS_ID, inspectedAt: "2026-10-01T13:00:00.000Z", signatureStatus: "SIGNED" },
  photos: [],
  requiredSets: ["FRENTE", "TRASEIRA", "LATERAL_ESQUERDA", "LATERAL_DIREITA"],
  complete: false,
  stages: [],
  positions: [],
};

const TITLE = "Vistoria de saída comparada com a entrada";
const scenario = { runs: false, exitRequired: false, comparisonStatus: 200, comparable: false };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let trvStored = false;
function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`).pathname;
    const base = `/impound-processes/${PROCESS_ID}`;
    if (path === "/attachments") {
      const trv = { id: "trv-guardado", entityType: "custody_document", entityId: PROCESS_ID, documentType: "trv",
        status: "stored", fileName: "guia.pdf", contentType: "application/pdf", sizeBytes: 8, storageKey: "marcador-interno" };
      if (init?.method === "POST") {
        assert.ok(init.body instanceof FormData);
        assert.equal(init.body.get("entity_type"), "custody_document");
        assert.equal(init.body.get("entity_id"), PROCESS_ID);
        assert.equal(init.body.get("document_type"), "trv");
        const file = init.body.get("file");
        assert.ok(file instanceof File);
        assert.equal(file.name, "guia.pdf");
        assert.equal(file.type, "application/pdf");
        assert.equal(await file.text(), "%PDF-1.4");
        trvStored = true;
        return json(201, { data: trv });
      }
      return json(200, { items: trvStored ? [trv] : [] });
    }
    if (path === base) return json(200, { data: detail() });
    if (path === `${base}/events`) return json(200, { items: [] });
    if (path === `${base}/inspection`) return json(200, { data: INSPECTION });
    if (path === `${base}/release` && scenario.exitRequired) {
      return json(200, { data: { id: "rel-1", processId: PROCESS_ID, kind: "OWNER", status: "IN_PROGRESS" }, checks: [{ id: "chk-1", code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true, satisfied: false }] });
    }
    if (path === `${base}/checklist-runs`) {
      return json(200, { items: scenario.runs ? [{
        id: "run-e",
        templateId: "template-vistoria",
        role: "custody_entry",
        relatedEntityType: "impound_process",
        relatedEntityId: PROCESS_ID,
        status: "completed",
        startedAt: "2026-10-01T13:00:00.000Z",
        reopenedFromRunId: null,
        supersededByRunId: null,
        currentRunId: null,
      }] : [] });
    }
    if (path === `${base}/yard-checklist-comparison`) {
      if (scenario.comparisonStatus !== 200) return json(scenario.comparisonStatus, { error: { code: "X", message: "interno" } });
      return json(200, {
        data: {
          entryRunId: scenario.runs ? "run-e" : null, exitRunId: scenario.comparable ? "run-s" : null, entryStatus: scenario.runs ? "completed" : null, exitStatus: scenario.comparable ? "completed" : null,
          state: scenario.comparable ? "comparable" : scenario.runs ? "missing_exit" : "missing_entry",
          differences: scenario.comparable ? [{ componentKey: "porta", label: "Porta", entryValue: "Íntegra", exitValue: "Riscada" }] : [], acknowledgementStatus: "not_required", releaseId: null, recipientName: null, exitProofStatus: "missing_exit",
        },
      });
    }
    if (path.endsWith("/overview")) return json(200, { data: { runId: "run-e", photos: [] } });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

async function mount(permissions: string[] = PERMISSIONS) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }));
  installFetch();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
    );
  });
  await settle();
  if (await abrirTodas(container, act)) await settle();
  return { container, said: text(container), unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const PERMISSIONS = ["impound:read", "checklist_runs:read"];

test("a Ficha mostra a comparação quando há vistoria para comparar, ao lado da vistoria", async () => {
  Object.assign(scenario, { runs: true, exitRequired: false, comparisonStatus: 200 });
  const view = await mount();
  assert.match(view.said, /Vistoria de recepção/);
  assert.ok(view.said.includes(TITLE), view.said);
  assert.match(view.said, /A vistoria de saída ainda não foi feita/);
  await view.unmount();
});

test("sem vistoria e sem a saída exigir, o quadro não aparece; exigindo, aparece vazio", async () => {
  Object.assign(scenario, { runs: false, exitRequired: false, comparisonStatus: 200 });
  const quiet = await mount();
  assert.match(quiet.said, /Vistoria de recepção/);
  assert.ok(!quiet.said.includes(TITLE));
  await quiet.unmount();

  scenario.exitRequired = true;
  const asked = await mount();
  assert.ok(asked.said.includes(TITLE), asked.said);
  assert.match(asked.said, /Ainda sem vistoria de entrada ou de saída/);
  await asked.unmount();
});

test("falha e acesso negado aparecem como nos vizinhos; sem a permissão e sem exigência, nada é pedido", async () => {
  Object.assign(scenario, { runs: true, exitRequired: false, comparisonStatus: 500 });
  const failed = await mount();
  assert.match(failed.said, /Não foi possível carregar a comparação/);
  await failed.unmount();

  scenario.comparisonStatus = 403;
  const denied = await mount();
  assert.ok(denied.said.includes(TITLE));
  assert.match(denied.said, /Seu perfil não pode consultar as vistorias/);
  await denied.unmount();

  scenario.comparisonStatus = 200;
  const unallowed = await mount(["impound:read"]);
  assert.ok(!unallowed.said.includes(TITLE));
  await unallowed.unmount();
});

test("a comparação da vistoria fica fora das tabelas das seções da ficha", async () => {
  Object.assign(scenario, { runs: true, exitRequired: false, comparisonStatus: 200, comparable: true });
  const view = await mount();
  try {
    const containsComparison = (node: MiniDomNode) => elements(node, (el) =>
      (el.getAttribute("class") ?? "").split(" ").includes("comparacao-saida"),
    ).length > 0;

    assert.ok(containsComparison(view.container), "a ficha montou a comparação");
    assert.match(text(view.container), /Porta\s*Íntegra\s*Riscada/);
    assert.equal(elements(view.container, (el) => el.localName === "table" && containsComparison(el)).length, 0);
  } finally {
    await view.unmount();
  }
});

test("a ficha envia a guia de recolhimento e mostra o TRV guardado", async () => {
  scenario.comparable = false;
  trvStored = false;
  const view = await mount([...PERMISSIONS, "legacy_archive:read_people", "impound:create"]);
  try {
    const input = elements(view.container, (el) => el.getAttribute("aria-label") === "Arquivo da guia de recolhimento")[0];
    assert.ok(input, "entrada de arquivo da guia de recolhimento");
    assert.equal(propsOf(input).hidden, true, "a entrada nativa fica oculta");
    const chooser = elements(view.container, (el) => el.localName === "button" && text(el).includes("Escolher arquivo"))[0];
    assert.ok(chooser, "envio usa o botão da biblioteca");
    assert.equal(typeof propsOf(chooser).onClick, "function");
    const change = propsOf(input).onChange as (event: unknown) => void;
    const file = new File(["%PDF-1.4"], "guia.pdf", { type: "application/pdf" });
    await act(() => change({ currentTarget: { files: [file] } }));
    const submit = elements(view.container, (el) => el.localName === "button" && text(el).includes("Anexar guia"))[0];
    assert.ok(submit);
    await act(() => submit.click());
    await settle();
    assert.ok(trvStored);
    assert.match(text(view.container), /guia\.pdf/);
    assert.doesNotMatch(text(view.container), /marcador-interno/);
  } finally {
    await view.unmount();
  }
});

test("ver a guia não concede o gesto de anexar", async () => {
  trvStored = true;
  const view = await mount([...PERMISSIONS, "legacy_archive:read_people"]);
  try {
    assert.match(text(view.container), /guia\.pdf/);
    assert.doesNotMatch(text(view.container), /Anexar guia/);
  } finally {
    await view.unmount();
  }
});
