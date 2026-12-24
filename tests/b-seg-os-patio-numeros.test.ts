import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// B-SEG-OS-PATIO (F2) — sem banco: quando o alcance falta ou falha, o número responde 503 antes de ler. Um número menor, ou
// o da empresa inteira, passaria por verdade.

const { env } = await import("../src/config/env.js");
const { DashboardService } = await import("../src/modules/dashboard/dashboard.service.js");
const { WorkOrderTimeseriesService } = await import("../src/modules/work-order-timeseries/work-order-timeseries.service.js");
const { TechnicianPerformanceService } = await import("../src/modules/technician-performance/technician-performance.service.js");
const { ApprovalService, createWorkOrderReadScope } = await import("../src/modules/work-orders/approval.service.js");
const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");

const ator = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["work_orders:read"] } as unknown as WorkOrderActorContext;

async function comBanco(corpo: () => Promise<void>): Promise<void> {
  const alvo = env as { CORE_SAAS_PERSISTENCE: string };
  const antes = alvo.CORE_SAAS_PERSISTENCE;
  alvo.CORE_SAAS_PERSISTENCE = "prisma";
  try {
    await corpo();
  } finally {
    alvo.CORE_SAAS_PERSISTENCE = antes;
  }
}
const recusa = (reason: string) => (error: unknown) => {
  const e = error as { statusCode?: number; reason?: string };
  assert.deepEqual({ statusCode: e.statusCode, reason: e.reason }, { statusCode: 503, reason });
  return true;
};

test("N-05 sem o alcance ou com falha, painel, série, desempenho e aprovações respondem 503 sem ler nada", async () => {
  await comBanco(async () => {
    let leituras = 0;
    const conta = async () => {
      leituras += 1;
      return { items: [] };
    };
    const repositorio = { getSummary: conta, getTimeseries: conta, getPerformance: conta, listPending: conta, findById: conta } as never;
    for (const [references, reason] of [
      [{}, "scope_resolver_unavailable"],
      [{ resolveActorReach: async () => { throw new Error("banco fora"); } }, "scope_resolution_failed"],
    ] as const) {
      const os = new WorkOrderService({} as never, references as never);
      const recorte = (quem: unknown) => os.listReadScopeFor(quem as WorkOrderActorContext);
      const aprovacoes = new ApprovalService(repositorio, undefined, createWorkOrderReadScope(os));
      await assert.rejects(new DashboardService(repositorio, recorte).getSummary(ator), recusa(reason));
      await assert.rejects(new WorkOrderTimeseriesService(repositorio, recorte).getTimeseries(ator), recusa(reason));
      await assert.rejects(new TechnicianPerformanceService(repositorio, recorte).getPerformance(ator), recusa(reason));
      await assert.rejects(aprovacoes.listPending(ator), recusa(reason));
      await assert.rejects(aprovacoes.get(ator, randomUUID()), recusa(reason));
      await assert.rejects(aprovacoes.approve(ator, randomUUID(), {}), recusa(reason));
    }
    // Composição incompleta: sem a porta da OS, com banco, também é 503.
    await assert.rejects(new DashboardService(repositorio).getSummary(ator), recusa("scope_resolver_unavailable"));
    await assert.rejects(new ApprovalService(repositorio).listPending(ator), recusa("scope_resolver_unavailable"));
    await assert.rejects(new ApprovalService(repositorio).get(ator, randomUUID()), recusa("scope_resolver_unavailable"));
    assert.equal(leituras, 0);
  });
});
