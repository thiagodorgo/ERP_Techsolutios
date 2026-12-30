import assert from "node:assert/strict";
import test, { after } from "node:test";

import { abrirTodas } from "./helpers/abrir-todas";
import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, installMiniDom, type MiniDomNode, propsOf, text } from "./helpers/mini-dom";

// B-LEG-M10-04c — a saída vista pelo dossiê real, com a rede como único dublê.
// T04C-09 (dinheiro): abrir o dossiê com cobrança, comparação e documentos de saída só LÊ; nenhuma escrita sai.
// T04C-10 (payload): campos proibidos nas respostas não chegam ao DOM nem aos adaptadores da saída.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
Object.assign(URL, { createObjectURL: () => "blob:saida", revokeObjectURL: () => undefined });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { adaptYardExitComparison } = await import("../src/modules/patios/processes/yard-exit-comparison");
const { adaptChecklistRunsResponse, adaptYardChecklistComparison } = await import("../src/modules/patios/processes/processes.adapter");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { adaptPrintList } = await import("../src/modules/patios/processes/exit-documents.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PROCESS_ID = "proc-saida-1";
const BASE = `/impound-processes/${PROCESS_ID}`;
// Permissões cheias de propósito: mesmo quem PODE lançar cobrança não escreve nada ao abrir a saída.
const PERMISSIONS = [
  "impound:read", "checklist_runs:read", "release:process", "charging:read", "charging:create", "charging:settle",
  "screen:impound_charges",
];
const FORBIDDEN = {
  tenant_id: "VAZOU-organizacao",
  tenantId: "VAZOU-organizacao-2",
  token: "VAZOU-credencial",
  path: "VAZOU-caminho",
  bucket: "VAZOU-bucket",
  storage_key: "VAZOU-chave",
  storageKey: "VAZOU-chave-2",
  base64: "VAZOU-binario",
  file_url: "VAZOU-endereco",
};
const poisoned = <T extends object>(value: T) => ({ ...value, ...FORBIDDEN });

const exitRun = poisoned({
  id: "run-saida", templateId: "modelo-1", relatedEntityType: "impound_process", relatedEntityId: PROCESS_ID, role: "custody_exit",
  status: "pending_acknowledgement", startedAt: "2026-12-20T12:00:00.000Z", reopenedFromRunId: null, supersededByRunId: null, currentRunId: null,
});
const comparison = poisoned({
  state: "comparable", entryRunId: "run-entrada", exitRunId: "run-saida", entryStatus: "completed", exitStatus: "pending_acknowledgement",
  acknowledgementStatus: "pending", releaseId: "lib-1", recipientName: "Pessoa de Exemplo", recipientPartyId: "parte-1", recipientVersion: 1,
  exitProofStatus: "acknowledgement_pending",
  differences: [poisoned({ componentKey: "pneus", label: "Pneus em ordem", entryValue: "S", exitValue: "A" })],
});
const statement = poisoned({
  processId: PROCESS_ID, currency: "BRL", total: "100.00", paidTotal: "0.00", balance: "100.00", subtotals: [],
  lines: [poisoned({ id: "linha-1", kind: "DAILY", quantity: "1.00", unitAmount: "100.00", totalAmount: "100.00", description: "Diária de exemplo" })],
});
const prints = {
  data: [poisoned({ id: "imp-1", documentType: "TRANSPORT_AUTHORIZATION", documentTypeLabel: "Autorização de Transporte", withPersonalData: false, printedBy: "Operação", printedAt: "2026-12-20T13:00:00.000Z" })],
  meta: { nextBefore: null },
};
const detail = poisoned({
  id: PROCESS_ID, vehiclePlate: "ABC1D23", vehicleUnidentified: false, status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa",
  profileId: "perfil-1", enteredAt: "2026-12-01T12:00:00.000Z", originAuthority: "Departamento de Trânsito", custodySeqHead: 1,
  restrictionAlerts: [], legalRestrictions: [], createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z",
});

const calls: Array<{ method: string; path: string }> = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  calls.push({ method: (init?.method ?? "GET").toUpperCase(), path });
  const menu = fixtureMenuResponse(input, init?.method);
  if (menu) return menu;
  if (path === BASE) return json(200, { data: detail });
  if (path === `${BASE}/checklist-runs`) return json(200, { items: [exitRun] });
  if (path === `${BASE}/yard-checklist-comparison`) return json(200, { data: comparison });
  if (path === `${BASE}/charges/statement`) return json(200, { data: statement });
  if (path === `${BASE}/exit-documents/prints`) return json(200, prints);
  if (path.endsWith("/overview")) return json(200, { data: poisoned({ runId: "run-saida", photos: [] }) });
  if (path === `${BASE}/events` || path === `${BASE}/custody-history` || path === `${BASE}/received-documents` || path === `${BASE}/charge-comments` || path === `${BASE}/notifications`) return json(200, { items: [] });
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

/** Texto e atributos de tudo o que foi montado: é o que uma pessoa (ou o inspetor do navegador) consegue ler. */
const everything = (root: MiniDomNode) =>
  [text(root), ...elements(root, () => true).flatMap((el) => [el.getAttribute("title"), el.getAttribute("href"), el.getAttribute("src"), el.getAttribute("aria-label"), el.getAttribute("value")])].join("\n");

async function mountDossier() {
  calls.length = 0;
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: mockSession.tenant!.id, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: PERMISSIONS, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const h = React.createElement;
  await act(async () => root.render(
    h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] },
      h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
        h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
  ));
  await settle();
  if (await abrirTodas(container, act)) await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

test("T04C-09/10 o dossiê mostra saída e cobrança só com leitura e sem campo proibido na tela", async () => {
  const view = await mountDossier();
  try {
    const open = elements(view.container, (el) => el.localName === "button" && text(el).includes("Abrir documentos"))[0];
    assert.ok(open, "o dossiê oferece os documentos de saída");
    await act(async () => void (propsOf(open).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
    await settle();
    const paths = calls.map(({ path }) => path);
    for (const expected of [`${BASE}/charges/statement`, `${BASE}/yard-checklist-comparison`, `${BASE}/exit-documents/prints`]) {
      assert.ok(paths.includes(expected), `a tela precisa ter lido ${expected}`);
    }
    assert.deepEqual(calls.filter(({ method }) => method !== "GET"), [], "abrir a saída não grava nada, nem cobrança");

    const seen = everything(view.container);
    assert.match(seen, /Pneus em ordem/, "a comparação está na tela");
    assert.match(seen, /Diária de exemplo|100,00/, "a cobrança está na tela");
    assert.match(seen, /Autorização de transporte/i, "o documento de saída está na tela");
    assert.match(seen, /Outro usuário/, "a impressão registrada está na lista");
    assert.doesNotMatch(seen, /VAZOU-/);
  } finally {
    await view.unmount();
  }
});

test("T04C-10 os adaptadores da saída devolvem só os campos previstos", () => {
  const adapted: Record<string, unknown> = {
    comparacao: adaptYardExitComparison({ data: comparison }),
    comparacaoDaVistoria: adaptYardChecklistComparison({ data: comparison }),
    vistorias: adaptChecklistRunsResponse({ items: [exitRun] }),
    cobranca: adaptStatement({ data: statement }),
    impressoes: adaptPrintList(prints),
  };
  // Nada foi descartado por engano: a verificação abaixo não passa por lista vazia.
  assert.equal(adaptPrintList(prints)?.items.length, 1);
  assert.equal(adaptStatement({ data: statement })?.lines.length, 1);
  assert.equal(adaptChecklistRunsResponse({ items: [exitRun] }).length, 1);
  for (const [name, value] of Object.entries(adapted)) {
    assert.ok(value, `${name} precisa adaptar`);
    assert.doesNotMatch(JSON.stringify(value), /VAZOU-/, name);
  }
});
