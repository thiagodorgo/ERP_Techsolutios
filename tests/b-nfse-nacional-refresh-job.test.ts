// B-NFSE-NACIONAL (F5 · plano §4.4 item 2, CA-05) — ciclo do executor injetável de `fiscal.nfse-refresh`.
// Vermelho-controle: `src/modules/fiscal/national-nfse-refresh.job.ts` NÃO existe na base 7398738f3.
// T-NAC-REFRESH-OFF: canal desligado ⇒ nenhum enumerador, serviço fiscal ou fila é chamado.
// T-NAC-REFRESH-TICK: portas em memória ⇒ limite do ciclo, parada quando a fila esvazia ("idle"),
// organizações enumeradas e um reenfileiramento no `finally` mesmo com falha (por organização e do
// enumerador). O lease é do serviço: o ciclo só chama `refreshNextDue` por organização.
// Mutação M-NAC-REFRESH-OFF: retirar o retorno antecipado do canal desligado mata T-NAC-REFRESH-OFF.

import assert from "node:assert/strict";
import test from "node:test";

import {
  NATIONAL_NFSE_REFRESH_CYCLE_LIMIT,
  NATIONAL_NFSE_REFRESH_INTERVAL_MS,
  NATIONAL_NFSE_REFRESH_JOB_NAME,
  createNationalNfseRefreshJobHandler,
  runNationalNfseRefreshCycle,
  type NationalNfseRefreshCycleSummary,
  type NationalNfseRefreshPorts,
} from "../src/modules/fiscal/national-nfse-refresh.job.js";
import type { FiscalStatusJobResult } from "../src/modules/fiscal/fiscal-status.jobs.js";

/** Fila scriptada por organização: cada chamada consome um resultado; sem script restante, "idle" (fila vazia). */
function scriptedRefresh(
  scripts: Record<string, FiscalStatusJobResult[]>,
  calls: Record<string, number>,
): (tenantId: string) => Promise<FiscalStatusJobResult> {
  return async (tenantId) => {
    calls[tenantId] = (calls[tenantId] ?? 0) + 1;
    const queue = scripts[tenantId];
    return queue && queue.length > 0 ? queue.shift()! : { outcome: "idle" };
  };
}

test("T-NAC-REFRESH-OFF [CA-05] canal desligado encerra antes de enumerar organizações, consultar ou enfileirar", async () => {
  const calls: string[] = [];
  const ports: NationalNfseRefreshPorts = {
    channelEnabled: () => { calls.push("gate"); return false; },
    listActiveOrganizations: async () => { calls.push("enum"); return ["org-a"]; },
    refreshNextDue: async (tenantId) => { calls.push(`refresh:${tenantId}`); return { outcome: "idle" }; },
    scheduleNextCycle: async () => { calls.push("schedule"); },
  };
  const summary = await runNationalNfseRefreshCycle(ports);
  assert.deepEqual(calls, ["gate"], "com canal desligado só a política de habilitação é consultada");
  assert.deepEqual(summary, {
    enabled: false,
    organizations: 0,
    refreshed: 0,
    closed: 0,
    failedOrganizations: 0,
    budgetExhausted: false,
    scheduled: false,
  });
});

test("T-NAC-REFRESH-TICK [CA-05] ciclo enumera organizações e para por limite ou fila vazia, programando o próximo ciclo", async () => {
  const calls: Record<string, number> = {};
  const scheduled: number[] = [];
  const ports: NationalNfseRefreshPorts = {
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a", "org-b", "org-c"],
    refreshNextDue: scriptedRefresh({
      "org-a": [
        { documentId: "a1", outcome: "refreshed" },
        { documentId: "a2", outcome: "refreshed" },
        { documentId: "a3", outcome: "refreshed" },
      ],
      "org-b": [], // fila vazia desde o início
      "org-c": Array.from({ length: 10 }, (_, i) => ({ documentId: `c${i}`, outcome: "refreshed" as const })),
    }, calls),
    scheduleNextCycle: async ({ delayMs }) => { scheduled.push(delayMs); },
  };
  const summary = await runNationalNfseRefreshCycle(ports, { cycleLimit: 5 });
  assert.equal(summary.enabled, true);
  assert.equal(summary.organizations, 3, "as 3 organizações ativas foram enumeradas");
  assert.equal(summary.refreshed, 5, "o limite do ciclo corta o lote");
  assert.equal(summary.budgetExhausted, true);
  assert.equal(summary.scheduled, true);
  assert.deepEqual(scheduled, [NATIONAL_NFSE_REFRESH_INTERVAL_MS], "molde de comissões: 1 reenfileiramento com o intervalo do ciclo");
  // Parada quando esvazia: org-a consumiu 3 notas + 1 "idle"; org-b parou no 1º "idle"; org-c recebeu só o
  // resto do limite (2 chamadas, sem chegar ao "idle" — o ciclo atingiu o lote limitado).
  assert.deepEqual(calls, { "org-a": 4, "org-b": 1, "org-c": 2 });
});

test("T-NAC-REFRESH-TICK [CA-05] limite padrão do ciclo é NATIONAL_NFSE_REFRESH_CYCLE_LIMIT mesmo com fila nunca vazia", async () => {
  let refreshes = 0;
  let scheduled = 0;
  const ports: NationalNfseRefreshPorts = {
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a"],
    refreshNextDue: async () => { refreshes += 1; return { documentId: `d${refreshes}`, outcome: "refreshed" }; },
    scheduleNextCycle: () => { scheduled += 1; },
  };
  const summary = await runNationalNfseRefreshCycle(ports);
  assert.equal(refreshes, NATIONAL_NFSE_REFRESH_CYCLE_LIMIT);
  assert.equal(summary.refreshed, NATIONAL_NFSE_REFRESH_CYCLE_LIMIT);
  assert.equal(summary.budgetExhausted, true);
  assert.equal(scheduled, 1);
});

test("T-NAC-REFRESH-TICK [CA-05] falha em uma organização não derruba o ciclo e o próximo ciclo é reenfileirado", async () => {
  const calls: Record<string, number> = {};
  let scheduled = 0;
  const ports: NationalNfseRefreshPorts = {
    channelEnabled: () => true,
    listActiveOrganizations: async () => ["org-a", "org-b"],
    refreshNextDue: async (tenantId) => {
      calls[tenantId] = (calls[tenantId] ?? 0) + 1;
      if (tenantId === "org-a") throw new Error("refresh_boom");
      return calls[tenantId] === 1 ? { documentId: "b1", outcome: "refreshed" } : { outcome: "idle" };
    },
    scheduleNextCycle: () => { scheduled += 1; },
  };
  const summary = await runNationalNfseRefreshCycle(ports);
  assert.equal(summary.failedOrganizations, 1, "a organização que falhou é contabilizada, o ciclo segue");
  assert.equal(summary.refreshed, 1, "org-b foi processada depois da falha de org-a");
  assert.equal(summary.scheduled, true);
  assert.equal(scheduled, 1, "reenfileiramento mesmo com falha");
  assert.deepEqual(calls, { "org-a": 1, "org-b": 2 });
});

test("T-NAC-REFRESH-TICK [CA-05] falha no enumerador ainda reenfileira o próximo ciclo no finally", async () => {
  let scheduled = 0;
  const ports: NationalNfseRefreshPorts = {
    channelEnabled: () => true,
    listActiveOrganizations: async () => { throw new Error("enum_boom"); },
    refreshNextDue: async () => ({ outcome: "idle" }),
    scheduleNextCycle: () => { scheduled += 1; },
  };
  await assert.rejects(() => runNationalNfseRefreshCycle(ports), /enum_boom/);
  assert.equal(scheduled, 1, "o finally programa o próximo ciclo mesmo com o ciclo quebrado");
});

test("T-NAC-05 · fechar canal durante consulta impede outro lease e o próximo tick", async () => {
  let available = true;
  const queried: string[] = [];
  const scheduled: number[] = [];
  const summary = await runNationalNfseRefreshCycle({
    channelEnabled: () => available,
    listActiveOrganizations: async () => ["org-a", "org-b"],
    refreshNextDue: async (tenantId) => {
      queried.push(tenantId);
      if (!available) return { outcome: "idle" };
      available = false;
      return { documentId: "national-test", outcome: "refreshed" };
    },
    scheduleNextCycle: ({ delayMs }) => { scheduled.push(delayMs); },
  });

  assert.equal(summary.refreshed, 1);
  assert.deepEqual({ queried, scheduled, scheduledSummary: summary.scheduled }, {
    queried: ["org-a"], scheduled: [], scheduledSummary: false,
  });
});

test("T-NAC-REFRESH-TICK [CA-05] handler injetável executa um ciclo por chamada e devolve o resumo", async () => {
  assert.equal(NATIONAL_NFSE_REFRESH_JOB_NAME, "fiscal.nfse-refresh");
  const handler = createNationalNfseRefreshJobHandler({
    channelEnabled: () => false,
    listActiveOrganizations: async () => ["org-a"],
    refreshNextDue: async () => ({ outcome: "idle" }),
    scheduleNextCycle: () => { throw new Error("não deve enfileirar com canal desligado"); },
  });
  const summary: NationalNfseRefreshCycleSummary = await handler();
  assert.equal(summary.enabled, false);
  assert.equal(summary.scheduled, false);
});
