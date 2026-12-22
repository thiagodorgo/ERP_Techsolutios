// Trem 2212c — o #1101 (conta dividida) e o #1105 (placa já aberta) acrescentaram, cada um, um campo ao ApiError, na mesma
// posição do construtor. Na junção são dois campos: aqui se prova, pelo cliente de verdade, que cada recusa preenche só o seu.
import assert from "node:assert/strict";
import test, { after } from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { ApiError, apiRequest } = await import("../src/services/api/client");

const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });

const PROCESS = { id: "77777777-7777-4777-8777-777777777777", status: "ACTIVE_CUSTODY", openedAt: "2026-12-22T12:00:00.000Z" };
// Os dois detalhes vêm juntos de propósito: quem decide o que ler é o código da recusa, e não o que o corpo traz.
const details = { yardNames: ["Pátio Um"], hasYardsOutOfReach: true, processes: [PROCESS] };

async function refusalOf(error: Record<string, unknown>) {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "x", ...error, details } }), {
    status: 409, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  const caught = await apiRequest("/qualquer", { token: "t" }).then(() => undefined, (reason: unknown) => reason);
  assert.ok(caught instanceof ApiError, String(caught));
  return { sharedAccount: caught.sharedAccount, processes: caught.processes };
}

test("recusa estruturada: conta dividida e placa já aberta leem cada uma o seu campo", async () => {
  assert.deepEqual(await refusalOf({ code: "YARD_ACCOUNT_SHARED", reason: "shared_account_confirmation_required" }), {
    sharedAccount: { yardNames: ["Pátio Um"], outOfReach: true }, processes: undefined,
  });
  assert.deepEqual(await refusalOf({ code: "IMPOUND_CONFLICT", reason: "open_process_same_plate" }), {
    sharedAccount: undefined, processes: [PROCESS],
  });
});
