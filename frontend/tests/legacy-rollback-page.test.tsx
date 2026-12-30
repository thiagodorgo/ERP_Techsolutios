import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

process.env.VITE_USE_MOCKS = "false";
const g = globalThis as any;
g.React = React;
g.window ??= {};
g.window.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
g.window.dispatchEvent ??= () => true;

const { readCurrentRollback } = await import("../src/modules/legacy-rollback/legacy-rollback.service");
const { canConfirmDestination, rollbackRefusal, runRollbackStep, rollbackSteps } = await import("../src/modules/legacy-rollback/rollback-actions");
const { RollbackDashboard } = await import("../src/modules/legacy-rollback/LegacyRollbackPage");
const { RollbackActionWindow } = await import("../src/modules/legacy-rollback/RollbackActionWindow");
const { ApiError } = await import("../src/services/api/client");

const dto = {
  batchId: "lote-1", rollbackId: "volta-1",
  state: { phase: "AFTER_OPEN", status: "REENTRY_PENDING", captured: 2, confirmed: 1 },
  events: [
    { kind: "REQUESTED", when: "2027-01-02T12:00:00.000Z", decision: null, factRef: null, destinationConfirmed: false },
    { kind: "GROUP_APPROVED", when: "2027-01-02T12:10:00.000Z", decision: null, factRef: null, destinationConfirmed: false },
    { kind: "REENTRY_PENDING", when: "2027-01-02T13:00:00.000Z", decision: "KEEP_ERP_CONFIRMED", factRef: "fato-1", destinationConfirmed: true },
    { kind: "REENTRY_PENDING", when: "2027-01-02T13:00:00.000Z", decision: "REENTER_OLD", factRef: "fato-2", destinationConfirmed: false },
  ],
  pending: null as { code: string; message: string } | null,
  actions: ["CONFIRM_DESTINATION"],
  operationsUnavailableForOperator: false,
};

async function withResponse<T>(status: number, body: unknown, run: (calls: { url: string; body: any }[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const calls: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}
const load = (value: unknown) => withResponse(200, { data: value }, () => readCurrentRollback("org", new AbortController().signal));
const input = { clientActionId: "pedido-1", note: " Motivo ", reference: "" };
async function page(over: Partial<typeof dto> = {}, stale = false, search = "") {
  const view = (await load({ ...dto, ...over }))!;
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={["/" + search]}><RollbackDashboard tenantId="org" view={view} stale={stale} onRetry={() => undefined} /></MemoryRouter>,
  );
}

test("T-25 · a tela mostra vazio, dados desatualizados, pendência e indisponibilidade", async () => {
  assert.equal(await load(null), null);
  const html = await page();
  assert.match(html, /Depois da abertura/);
  assert.match(html, /Destinos em conferência/);
  assert.equal(html.match(/class="[^"]*pat-kpi[ "]/g)?.length, 4);
  assert.match(await page({ pending: { code: "x", message: "Falta o carimbo do Financeiro." } }), /Falta o carimbo do Financeiro\./);
  assert.match(await page({ operationsUnavailableForOperator: true }), /ficam indisponíveis/);
  assert.notEqual(await page({}, true), html);
  assert.match(await page({}, false, "?aba=progress&situacao=pending"), /Nenhum registro neste filtro/);
  for (const technical of ["REENTRY", "tenant", "rollback_", "lote-1", "volta-1", "fato-"]) {
    assert.ok(!html.replace(/<[^>]+>/g, " ").includes(technical), technical);
  }
  await assert.rejects(load({ ...dto, events: [{ ...dto.events[3], factRef: null }] }));
  await assert.rejects(load({ ...dto, actions: undefined }));
});

test("T-28 · só aparecem os atos que o servidor liberou e a recusa vira texto claro", async () => {
  const labels = Object.values(rollbackSteps).map(({ label }) => label);
  const none = await page({ actions: [] });
  for (const label of labels) assert.ok(!none.includes(`>${label}<`), label);
  const freeze = await page({ actions: ["APPROVE_FINANCE", "FREEZE", "ATO_DESCONHECIDO"], state: { ...dto.state, status: "GROUP_APPROVED" } });
  assert.match(freeze, />Congelar o ERP</);
  assert.match(freeze, />Carimbar pelo Financeiro</);
  assert.ok(!freeze.includes("ATO_DESCONHECIDO"));
  assert.ok(!freeze.includes("Executar a volta"));

  const view = (await load(dto))!;
  assert.deepEqual(view.rows.map((row) => canConfirmDestination(view, row)), [false, false, false, true]);
  assert.ok(!view.rows.some((row) => canConfirmDestination({ ...view, actions: [] }, row)));
  const error = await withResponse(409, { error: { code: "CONFLICT", reason: "legacy_rollback_finance_pending", message: "x" } }, () =>
    runRollbackStep("org", view, "FREEZE", input).then(() => null, (cause) => cause));
  assert.ok(error instanceof ApiError);
  assert.match(rollbackRefusal(error), /Falta o carimbo do Financeiro/);
  assert.match(rollbackRefusal(new ApiError(403, "")), /perfil/);
  assert.match(rollbackRefusal(new ApiError(503, "", "legacy_rollback_unavailable")), /ainda não está disponível/);
  assert.match(rollbackRefusal(new TypeError("rede")), /não é registrado duas vezes/);
});

test("cada passo envia o pedido certo, com o lote, a volta e o destino corretos", async () => {
  const view = (await load(dto))!;
  const base = "/legacy-import/batches/lote-1/rollback";
  const common = { reasonNote: "Motivo", clientActionId: "pedido-1" };
  const send = (step: keyof typeof rollbackSteps, over: object = {}, from = view) => withResponse(200, { data: {} }, async (calls) => {
    await runRollbackStep("org", from, step, { ...input, ...over });
    assert.equal(calls.length, 1);
    return { path: calls[0]!.url.slice(calls[0]!.url.indexOf("/legacy-import")), body: calls[0]!.body };
  });
  const [kept, returning] = view.rows.filter((row) => row.factRef);
  const expected: Record<keyof typeof rollbackSteps, [path: string, body?: object]> = {
    REQUEST: ["requests", { expectedPhase: "AFTER_OPEN" }],
    APPROVE_PLATFORM: ["volta-1/approvals", { kind: "platform" }],
    APPROVE_GROUP: ["volta-1/approvals", { kind: "group" }],
    APPROVE_FINANCE: ["volta-1/approvals", { kind: "finance" }],
    EXECUTE_BEFORE_OPEN: ["volta-1/execute-before-open"],
    AUTHORIZE_REOPEN: ["volta-1/authorize-legacy-reopen"],
    CONFIRM_REOPEN: ["volta-1/confirm-legacy-reopen", { confirmationRef: "T-1" }],
    FINALIZE_BEFORE_OPEN: ["volta-1/finalize-before-open"],
    FREEZE: ["volta-1/freeze-after-open"],
    CAPTURE: ["volta-1/capture-after-open"],
    CONFIRM_DESTINATION: ["volta-1/events/fato-1/confirm-reentry", { destinationRef: "fato-1" }],
    FINALIZE_AFTER_OPEN: ["volta-1/finalize-after-open"],
  };
  for (const step of Object.keys(rollbackSteps) as (keyof typeof rollbackSteps)[]) {
    const [path, body] = expected[step];
    assert.deepEqual(await send(step, { reference: " T-1 ", row: kept }),
      { path: `${base}/${path}`, body: { ...common, reasonCode: rollbackSteps[step].reasonCode, ...body } }, step);
  }
  assert.equal((await send("CONFIRM_DESTINATION", { reference: "123", row: returning })).body.destinationRef, "123");
  await assert.rejects(send("FREEZE", {}, { ...view, rollbackId: null }), /ainda não foi solicitada/);
  await assert.rejects(send("CONFIRM_DESTINATION"), /Escolha o registro/);
});

test("T-27 · a janela em paisagem mantém cabeçalho, campos e rodapé à vista", async () => {
  const view = (await load(dto))!;
  const row = view.rows.find((item) => item.factRef === "fato-2")!;
  const html = renderToStaticMarkup(<RollbackActionWindow tenantId="org" view={view} step="CONFIRM_DESTINATION" row={row} onClose={() => undefined} onDone={() => undefined} />);
  for (const part of ["<header>", "<footer>", "aria-labelledby", "Fechar janela", "Número do registro no sistema antigo", "Motivo", "Cancelar"]) {
    assert.ok(html.includes(part), part);
  }
  assert.match(html, /type="submit"[^>]*disabled/);
  const kept = view.rows.find((item) => item.factRef === "fato-1")!;
  assert.ok(!renderToStaticMarkup(<RollbackActionWindow tenantId="org" view={view} step="CONFIRM_DESTINATION" row={kept} onClose={() => undefined} onDone={() => undefined} />)
    .includes("Número do registro"));
  const css = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replaceAll("\r", "");
  assert.match(css, /\.legacy-rollback__dialog \{\n {2}width: min\(800px, calc\(100vw - 32px\)\)/);
  assert.match(css, /\.legacy-rollback__form \{\n {2}display: grid;\n {2}grid-template-columns: repeat\(2,/);
});
