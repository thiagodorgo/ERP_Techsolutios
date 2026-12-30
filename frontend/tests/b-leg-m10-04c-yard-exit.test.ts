import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "https://api.example.invalid/api/v1";

const service = await import("../src/modules/patios/processes/processes.service");
const context = { token: "synthetic-token" };
const processId = "process-1";
const run = {
  id: "exit-1",
  templateId: "template-1",
  relatedEntityType: "impound_process",
  relatedEntityId: processId,
  role: "custody_exit",
  status: "in_progress",
  startedAt: "2026-12-29T12:00:00.000Z",
  reopenedFromRunId: null,
  supersededByRunId: null,
  currentRunId: null,
};
const list = (items: readonly unknown[]) => () => Response.json({ items });
const created = () => Response.json({ data: { ...run, phase: "exit" } }, { status: 201 });
const conflict = (reason: string) => () => Response.json({ error: { reason } }, { status: 409 });

function requests(t: TestContext, replies: Array<() => Response>) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetch = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const reply = replies.shift();
    assert.ok(reply, "chamada HTTP inesperada");
    return reply();
  });
  t.after(() => fetch.mock.restore());
  return calls;
}

test("T04C-01 inicia a saída somente após listar, pela rota exclusiva de saída", async (t) => {
  const calls = requests(t, [list([]), created]);
  assert.deepEqual(await service.createYardExitChecklistRun(context, processId), {
    kind: "created", runId: "exit-1", status: "in_progress",
  });
  const path = "/api/v1/impound-processes/process-1/checklist-runs";
  assert.deepEqual(calls, [{ method: "GET", path, body: undefined }, { method: "POST", path: "/api/v1/impound-processes/process-1/yard-exit-checklist", body: undefined }]);
});

test("T04C-01 reaproveita a versão vigente ativa, concluída ou com divergência sem reabrir", async (t) => {
  for (const status of ["in_progress", "completed", "completed_with_divergence", "pending_acknowledgement"] as const) {
    await t.test(status, async (sub) => {
      const calls = requests(sub, [list([
        { ...run, id: "exit-old", supersededByRunId: run.id, currentRunId: run.id },
        { ...run, status },
      ])]);
      assert.deepEqual(await service.createYardExitChecklistRun(context, processId), {
        kind: "existing", runId: "exit-1", status,
      });
      assert.deepEqual(calls.map(({ method }) => method), ["GET"]);
    });
  }
});

test("T04C-01 no conflito de saída ativa relê uma vez e nunca repete o POST", async (t) => {
  const calls = requests(t, [list([]), conflict("yard_checklist_already_active"), list([run])]);
  assert.deepEqual(await service.createYardExitChecklistRun(context, processId), {
    kind: "existing", runId: "exit-1", status: "in_progress",
  });
  assert.deepEqual(calls.map(({ method }) => method), ["GET", "POST", "GET"]);
});

test("T04C-01 recusa leitura ambígua ou inválida antes da escrita e propaga 409 diferente", async (t) => {
  for (const [name, replies, methods] of [
    ["duas vigentes", [list([run, { ...run, id: "exit-2" }])], ["GET"]],
    ["sem envelope", [() => Response.json({})], ["GET"]],
    ["estado inválido", [list([{ ...run, status: "unexpected" }])], ["GET"]],
    ["conflito sem vigente", [list([]), conflict("yard_checklist_already_active"), list([])], ["GET", "POST", "GET"]],
    ["outro 409", [list([]), conflict("different_conflict")], ["GET", "POST"]],
  ] as const) {
    await t.test(name, async (sub) => {
      const calls = requests(sub, [...replies]);
      await assert.rejects(service.createYardExitChecklistRun(context, processId));
      assert.deepEqual(calls.map(({ method }) => method), methods);
    });
  }
});

test("T04C-02 quem inicia a saída lê a comparação existente e só recebe diferenças quando comparável", async (t) => {
  const states = ["missing_entry", "missing_exit", "incompatible_models", "comparable"];
  const difference = { componentKey: "porta", label: "Porta", entryValue: "íntegra", exitValue: "riscada" };
  const calls = requests(t, states.map((state) => () => Response.json({ data: {
    state, entryRunId: "entry-1", exitRunId: "exit-1",
    entryStatus: "completed", exitStatus: "pending_acknowledgement",
    acknowledgementStatus: "pending", exitProofStatus: "acknowledgement_pending",
    releaseId: "release-1", recipientName: "Pessoa sintética", recipientPartyId: "party-1",
    recipientVersion: 2, differences: [difference],
  } })));
  for (const state of states) {
    const comparison = await service.getYardChecklistComparison(context, processId);
    assert.equal(comparison.state, state);
    assert.equal(comparison.acknowledgementStatus, "pending");
    assert.equal(comparison.recipientVersion, 2);
    assert.deepEqual(comparison.differences, state === "comparable" ? [difference] : []);
  }
  assert.deepEqual(calls, states.map(() => ({
    method: "GET", path: "/api/v1/impound-processes/process-1/yard-checklist-comparison", body: undefined,
  })));
});
