import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M02-15 15c-b (T-15cb-U3) — no dossiê real, a execução que guarda vistoria do sistema antigo não oferece reabertura;
// a comum continua oferecendo. O `fetch` é o único dublê.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
// Os painéis que este teste não alimenta recebem 404; o ruído deles não é o que se mede.
console.error = () => undefined;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { isReopenableRun } = await import("../src/modules/patios/processes/components/ChecklistRunsPanel");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PERMISSIONS = ["impound:read", "checklist_runs:read", "checklist_runs:reopen", "legacy_archive:read", "legacy_archive:read_yard"];
const PROCESS = { id: "proc-1", vehiclePlate: "TST0A00", vehicleBrand: "MARCA", vehicleModel: "MODELO", yardId: "yard-1", profileId: "p-1", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z", custodySeqHead: 1 };
const run = (id: string, templateName: string, startedAt: string) => ({ id, templateId: "t-1", templateName, templateVersion: 1, role: null, status: "completed", relatedEntityType: null, relatedEntityId: null, startedAt, completedAt: startedAt, reopenedFromRunId: null, supersededByRunId: null, currentRunId: null });
const OLD = run("run-old", "Vistoria antiga", "2022-03-10T12:00:00.000Z");
const COMMON = run("run-new", "Checklist de remoção", "2026-12-10T12:00:00.000Z");

let runs = [OLD];
let legacyRunIds: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://localhost").pathname.replace(/^.*\/api\/v1/, "");
  if (path === "/impound-processes/proc-1") return json(200, { data: PROCESS });
  if (path === "/impound-processes/proc-1/checklist-runs") return json(200, { data: { items: runs } });
  if (path === "/legacy-archive/processes/proc-1/inspections") return json(200, { data: { inspections: legacyRunIds.map((id) => ({ id: `insp-${id}`, run_id: id, items: [] })) } });
  return json(404, { error: { message: "x" } });
}) as typeof fetch;

async function mount() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...PERMISSIONS] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-teste", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions: PERMISSIONS, enabledModules: ["patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(VehicleDossieModal, { processId: "proc-1", onClose: () => undefined })))))));
  await settle();
  const all = () => dom.doc.body as unknown as MiniDomNode;
  const buttons = (pattern: RegExp) => elements(all(), (el) => el.localName === "button" && pattern.test(text(el).trim()));
  const press = async (el: MiniDomElement | undefined) => {
    assert.ok(el, "elemento ausente");
    await act(async () => void (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
    await settle();
  };
  await press(buttons(/^Vistorias e correções/)[0]);
  return {
    all,
    buttons,
    press,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("só vistoria do sistema antigo: nenhum gesto de reabrir", async () => {
  runs = [OLD];
  legacyRunIds = ["run-old"];
  const view = await mount();
  assert.match(text(view.all()), /Vistoria antiga/);
  assert.equal(view.buttons(/Reabrir para correção/).length, 0);
  await view.unmount();
});

test("com uma comum, o gesto continua e a janela só oferece a comum", async () => {
  runs = [COMMON, OLD];
  legacyRunIds = ["run-old"];
  const view = await mount();
  const header = view.buttons(/Reabrir para correção/);
  assert.equal(header.length, 1);
  await view.press(header[0]);
  const dialog = elements(view.all(), (el) => el.getAttribute("role") === "dialog" && /Reabrir checklist para correção/.test(text(el))).at(-1)!;
  assert.match(text(dialog), /Checklist de remoção/);
  assert.doesNotMatch(text(dialog), /Vistoria antiga/);
  await view.unmount();
});

test("a regra: histórica não reabre, comum reabre", () => {
  assert.equal(isReopenableRun(OLD as never, new Set(["run-old"])), false);
  assert.equal(isReopenableRun(COMMON as never, new Set(["run-old"])), true);
});
