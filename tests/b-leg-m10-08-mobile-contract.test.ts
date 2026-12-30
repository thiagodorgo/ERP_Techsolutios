import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import type { FieldDispatchService } from "../src/modules/field-dispatch/field-dispatch.service.js";
import {
  MOBILE_DISPATCH_SYNC_CONTRACT,
  syncMobileDispatchActions,
} from "../src/modules/mobile/mobile-dispatch-sync.js";
import { syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";
import { syncMobileEvidenceActions } from "../src/modules/mobile/mobile-evidence-sync.js";
import { syncMobileWorkOrderActions } from "../src/modules/mobile/mobile-work-order-sync.js";

// B-LEG-M10-08 08c · T-C04 — contrato das rotas de sync móvel.
//
// As quatro rotas de sync (work-order, checklist, dispatch, evidence) mantêm o mesmo contrato de
// sincronização offline: a organização e o usuário vêm SEMPRE da sessão (`request.tenantContext`), nunca do
// corpo; cada item do lote recebe um desfecho próprio (recibo por item) e o payload de entrada é uma allowlist
// fechada — qualquer chave estranha (em especial `tenant_id`) é recusada antes de qualquer escrita no serviço.
//
// Estes testes são de contrato e rodam em memória, sem banco: não criam OS, despacho, checklist nem evidência.

const actor = (
  tenantId: string,
  role: AuthenticatedActor["roles"][number],
  permissions: AuthenticatedActor["permissions"],
  userId = randomUUID(),
): AuthenticatedActor => ({ tenantId, userId, roles: [role], permissions, explicitPermissions: true });

// Serviço de despacho que NUNCA deve ser tocado nos casos abaixo (itens rejeitados antes da escrita).
function untouchedDispatchService(): FieldDispatchService {
  return {
    decideAsTechnician: async () => {
      throw new Error("decideAsTechnician não deve ser chamado para itens rejeitados na allowlist");
    },
    findTechnicianDecisionReceipt: async () => {
      throw new Error("findTechnicianDecisionReceipt não deve ser chamado para itens rejeitados na allowlist");
    },
  } as unknown as FieldDispatchService;
}

async function expectTenantRequired(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: { reason?: string }) => error?.reason === "tenant_required");
}

const TENANT = "00000000-0000-4000-8000-000000000001";

test("T-C04: organização e usuário vêm da sessão — work-order/checklist/dispatch/evidence sem ator respondem 403", async () => {
  await expectTenantRequired(syncMobileWorkOrderActions(undefined, { actions: [] }));
  await expectTenantRequired(syncMobileChecklistActions(undefined, { actions: [] }));
  await expectTenantRequired(syncMobileDispatchActions(undefined, { actions: [] }, untouchedDispatchService()));
  await expectTenantRequired(syncMobileEvidenceActions(undefined, { actions: [] }));
});

test("T-C04: o contrato de despacho é versionado e imutável", () => {
  assert.deepEqual(MOBILE_DISPATCH_SYNC_CONTRACT, {
    name: "mobile_dispatch_actions_sync",
    version: "2026-12-18.b-app-aceite-despacho",
  });
});

test("T-C04: lote sem ações ou acima do limite recusa antes de qualquer escrita", async () => {
  const a = actor(TENANT, "technician", ["field_dispatch:update"]);
  await assert.rejects(
    syncMobileDispatchActions(a, { actions: [] }, untouchedDispatchService()),
    (error: { code?: string; reason?: string }) => error?.code === "BAD_REQUEST" && error?.reason === "actions_required",
  );

  const tooMany = Array.from({ length: 51 }, () => ({
    client_action_id: randomUUID(),
    type: "field_dispatch_decision",
    payload: { dispatch_id: randomUUID(), decision: "accept", expected_status: "assigned" },
  }));
  await assert.rejects(
    syncMobileDispatchActions(a, { actions: tooMany }, untouchedDispatchService()),
    (error: { code?: string; reason?: string }) => error?.code === "BAD_REQUEST" && error?.reason === "batch_too_large",
  );
});

test("T-C04: recibo por item e payload allowlisted — tenant_id no payload é recusado sem gravar", async () => {
  const a = actor(TENANT, "technician", ["field_dispatch:update"]);
  const service = untouchedDispatchService();

  const actions = [
    // 1. Sem client_action_id: recusa e ecoa id vazio — o recibo pertence ao item.
    { type: "field_dispatch_decision", payload: { dispatch_id: randomUUID(), decision: "accept", expected_status: "assigned" } },
    // 2. Tipo fora do contrato.
    { client_action_id: randomUUID(), type: "outra_acao", payload: {} },
    // 3. Payload com `tenant_id` (nunca aceito do corpo) — allowlist recusa.
    {
      client_action_id: randomUUID(),
      type: "field_dispatch_decision",
      payload: { dispatch_id: randomUUID(), decision: "accept", expected_status: "assigned", tenant_id: TENANT },
    },
  ];

  const response = await syncMobileDispatchActions(a, { actions }, service);

  assert.deepEqual(response.summary, {
    received: 3,
    applied: 0,
    already_applied: 0,
    conflicts: 0,
    rejected: 3,
    retryable: 0,
  });
  assert.equal(response.results.length, 3);
  assert.ok(response.results.every((result) => result.status === "rejected"));

  const [, , withTenant] = response.results;
  assert.equal(withTenant.error?.reason, "invalid_payload");
  // O payload com chave estranha não vazou para o erro: só o código allowlisted é devolvido.
  assert.doesNotMatch(JSON.stringify(response), /tenant_id/);
});