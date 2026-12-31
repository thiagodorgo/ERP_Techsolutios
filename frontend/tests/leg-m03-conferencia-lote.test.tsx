import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const { ConferenciaPeriodoAba } = await import("../src/modules/patios/legacy-billing/ConferenciaPeriodoAba");
const h = React.createElement;
const act = (React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> }).act;
const task = () => new Promise<void>((resolve) => setImmediate(resolve));

test("T-32: pessoa confere a seleção antes de gravar e vê a recusa por veículo", async () => {
  const permissions = ["impound:read", "charging:settle", "release:process", "legacy_archive:read_financial"];
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active",
    branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const processId = "00000000-0000-4000-8000-000000001001";
  const excludedId = "00000000-0000-4000-8000-000000001002";
  const evidenceHash = "a".repeat(64);
  const row = {
    processId, plate: "TST1A11", vehicle: "Veículo de teste", yardName: "Pátio Norte",
    enteredAt: "2026-06-10T17:30:00.000Z", status: "pending",
  };
  const requests: unknown[] = [];
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST" && String(url).endsWith("/batch")) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ data: {
        results: [{ processId, accepted: false, reason: "legacy_billed_period_evidence_changed", message: "A conferência deste veículo mudou." }],
        acknowledgedCount: 1, acceptedCount: 0, refusedCount: 1,
      } });
    }
    return Response.json({
      data: [
        row,
        { ...row, processId: excludedId, plate: "TST2A22" },
        { ...row, processId: "00000000-0000-4000-8000-000000001003", plate: "TST3A33", status: "confirmed", needsEvidenceReview: true },
      ],
      meta: {
        total: 3, offset: 0, counts: { pending: 2, divergent: 0, confirmed: 1, promoted: 0 }, pendingByYard: [],
        canReviewBatch: true,
        ...(String(url).includes("batch_candidates=1") ? { batchCandidates: [
          { processId, evidenceHash, verdict: "nothing_billed", paidThrough: null, settledAmount: "0.00" },
          { processId: excludedId, evidenceHash, verdict: "billed_and_received", paidThrough: "2026-06-14", settledAmount: "61.75" },
        ] } : {}),
      },
    });
  };
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el).includes(label))[0];
  try {
    await act(async () => {
      root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null,
        h(PermissionProvider, null, h(ConferenciaPeriodoAba))))) as never);
    });
    await act(task);
    assert.match(text(container), /TST1A11/, "a fila real carregou antes de procurar a ação");
    const reviewRow = elements(container, (el) => el.localName === "tr" && text(el).includes("TST3A33"))[0]!;
    assert.match(text(reviewRow), /Revisar/);
    assert.equal(elements(container, (el) => el.localName === "input" && propsOf(el).placeholder === "Placa ou modelo…").length,
      0, "a busca fica só na barra lateral");
    const open = button("Conferir em lote · 2");
    assert.ok(open, "a conferência oferece os candidatos do servidor");
    await act(async () => { (propsOf(open).onClick as () => void)(); });
    await act(task);
    const send = button("Confirmar 2 veículos");
    assert.ok(send);
    const dialog = elements(container, (el) => el.getAttribute("role") === "dialog")[0]!;
    assert.ok(dialog);
    const table = elements(dialog, (el) => el.localName === "table")[0]!;
    assert.ok(table);
    const paidRow = elements(table, (el) => el.localName === "tr" && text(el).includes("TST2A22"))[0]!;
    assert.match(text(paidRow), /14\/06\/2026/);
    assert.match(text(paidRow), /R\$\s61,75/);
    const all = elements(table, (el) => el.localName === "input" && propsOf(el).name === "batch_all")[0]!;
    assert.ok(all, "a tabela oferece marcar todos");
    await act(async () => { (propsOf(all).onChange as (event: unknown) => void)({ target: { checked: false } }); });
    assert.equal(propsOf(button("Confirmar 0 veículos")!).disabled, true);
    await act(async () => { (propsOf(all).onChange as (event: unknown) => void)({ target: { checked: true } }); });
    assert.equal(propsOf(send).disabled, true);
    assert.deepEqual(requests, []);
    const exclusions = elements(container, (el) => el.localName === "input" && propsOf(el).name === "batch_vehicle");
    assert.equal(exclusions.length, 2);
    await act(async () => {
      (propsOf(exclusions[1]!).onChange as (event: unknown) => void)({ target: { checked: false } });
    });
    const acknowledged = elements(container, (el) => el.localName === "input" && propsOf(el).name === "batch_acknowledged")[0];
    assert.ok(acknowledged);
    await act(async () => { (propsOf(acknowledged).onChange as (event: unknown) => void)({ target: { checked: true } }); });
    assert.equal(Boolean(propsOf(button("Confirmar 1 veículo")!).disabled), false);
    await act(async () => { (propsOf(button("Confirmar 1 veículo")!).onClick as () => void)(); });
    await act(task);
    assert.deepEqual(requests, [{ items: [{ process_id: processId, evidence_hash: evidenceHash }], acknowledged_count: 1 }]);
    assert.match(text(container), /TST1A11/);
    assert.match(text(container), /A conferência deste veículo mudou/);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = fetchBefore;
  }
});
