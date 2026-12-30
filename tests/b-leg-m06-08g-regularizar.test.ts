// B-LEG-M06-08 08g (conserto d16leofix) — testes SEM banco das recusas de APROVAÇÃO e da validação estrita do
// corpo. A decisão é PURO (`legacy-sale-regularization.decision.ts`): a identidade de quem pediu vive no evento da
// custódia gravado pelo servidor — a mutação que retira a comparação de pessoas deixa T-08G-S4 VERMELHO.
import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { LegacySaleRegularizationService } from "../src/modules/impound/legacy-sale-regularization.service.js";
import { decideApprove, type RegularizationApprovalEvent, type RegularizationRequestEvent } from "../src/modules/impound/legacy-sale-regularization.decision.js";
import {
  parseApproveLegacySaleRequestBody,
  parseRegularizeLegacySaleRequestBody,
} from "../src/modules/impound/legacy-sale-regularization.validators.js";

const T = "00000000-0000-4000-8000-000000000001";
const P = "00000000-0000-4000-8000-000000000002";
const REQUESTER = "00000000-0000-4000-8000-0000000000a1";
const APPROVER = "00000000-0000-4000-8000-0000000000a2";

function req(over: Partial<RegularizationRequestEvent> = {}): RegularizationRequestEvent {
  return {
    tenantId: T,
    processId: P,
    seq: 1,
    action: "undo",
    requesterId: REQUESTER,
    reason: "Motivo",
    documentReference: null,
    ...over,
  };
}

function fetchError(reason: string, statusCode: number): (error: unknown) => boolean {
  return (error: unknown) => {
    const e = error as { reason?: string; statusCode?: number };
    return e.reason === reason && e.statusCode === statusCode;
  };
}

test("T-08G-S1: corpo do pedido recusa requested_by_user_id (400 unknown_field)", () => {
  assert.throws(
    () => parseRegularizeLegacySaleRequestBody({ action: "undo", requested_by_user_id: APPROVER, reason: "x" }),
    fetchError("unknown_field", 400),
  );
  assert.throws(
    () => parseRegularizeLegacySaleRequestBody({ action: "undo", reason: "x", extra: 1 }),
    fetchError("unknown_field", 400),
  );
});

test("T-08G-S2: corpo da aprovação recusa requested_by_user_id e outros campos (400 unknown_field)", () => {
  assert.throws(() => parseApproveLegacySaleRequestBody({ action: "undo", requested_by_user_id: APPROVER }), fetchError("unknown_field", 400));
  assert.throws(() => parseApproveLegacySaleRequestBody({ action: "undo", reason: "x" }), fetchError("unknown_field", 400));
  assert.deepEqual(parseApproveLegacySaleRequestBody({ action: "close" }), { action: "close" });
});

test("T-08G-S3: corpo válido do pedido fecha a allowlist (sem requested_by_user_id)", () => {
  assert.deepEqual(parseRegularizeLegacySaleRequestBody({ action: "undo", reason: "Motivo" }), {
    action: "undo",
    reason: "Motivo",
    documentReference: null,
  });
});

test("T-08G-S4: auto-aprovação é recusada com 409 self_approval_forbidden (comparação de pessoas)", () => {
  const decision = decideApprove({
    actorTenantId: T,
    actorUserId: REQUESTER,
    processId: P,
    action: "undo",
    requests: [req()],
    approvals: [],
  });
  assert.equal(decision.outcome, "refused");
  if (decision.outcome === "refused") {
    assert.equal(decision.error.statusCode, 409);
    assert.equal(decision.error.reason, "self_approval_forbidden");
  }
});

test("T-08G-S5: aprovar sem pedido aberto é 404 no_open_request", () => {
  const decision = decideApprove({ actorTenantId: T, actorUserId: APPROVER, processId: P, action: "undo", requests: [], approvals: [] });
  assert.equal(decision.outcome, "refused");
  if (decision.outcome === "refused") {
    assert.equal(decision.error.statusCode, 404);
    assert.equal(decision.error.reason, "no_open_request");
  }
});

test("T-08G-S6: aprovar pedido de outra organização é 404 other_organization", () => {
  const foreign = req({ tenantId: "00000000-0000-4000-8000-0000000000ff" });
  const decision = decideApprove({ actorTenantId: T, actorUserId: APPROVER, processId: P, action: "undo", requests: [foreign], approvals: [] });
  assert.equal(decision.outcome, "refused");
  if (decision.outcome === "refused") {
    assert.equal(decision.error.statusCode, 404);
    assert.equal(decision.error.reason, "other_organization");
  }
});

test("T-08G-S7: aprovar pedido já usado é 404 request_already_used", () => {
  const approvals: RegularizationApprovalEvent[] = [{ tenantId: T, processId: P, requestSeq: 1 }];
  const decision = decideApprove({ actorTenantId: T, actorUserId: APPROVER, processId: P, action: "undo", requests: [req()], approvals });
  assert.equal(decision.outcome, "refused");
  if (decision.outcome === "refused") {
    assert.equal(decision.error.statusCode, 404);
    assert.equal(decision.error.reason, "request_already_used");
  }
});

test("T-08G-S8: aprovar pedido de outra ação é 404 request_action_mismatch", () => {
  const decision = decideApprove({ actorTenantId: T, actorUserId: APPROVER, processId: P, action: "close", requests: [req({ action: "undo" })], approvals: [] });
  assert.equal(decision.outcome, "refused");
  if (decision.outcome === "refused") {
    assert.equal(decision.error.statusCode, 404);
    assert.equal(decision.error.reason, "request_action_mismatch");
  }
});

test("T-08G-S9: pedido e aprovação por pessoas distintas é aprovado e devolve o pedido aberto", () => {
  const decision = decideApprove({
    actorTenantId: T,
    actorUserId: APPROVER,
    processId: P,
    action: "undo",
    requests: [req()],
    approvals: [],
  });
  assert.equal(decision.outcome, "approved");
  if (decision.outcome === "approved") {
    assert.equal(decision.request.requesterId, REQUESTER);
    assert.equal(decision.request.seq, 1);
  }
});
test("08g: administrador restrito a um pátio não pede nem aprova regularização", async () => {
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    userAccessScope: {
      findMany: async () => [{
        id: REQUESTER, tenant_id: T, user_id: REQUESTER, scope_type: "YARD", yard_id: P,
      }],
    },
  } as unknown as Prisma.TransactionClient;
  const db = { $transaction: (run: (client: Prisma.TransactionClient) => unknown) => run(tx) } as unknown as PrismaClient;
  const service = new LegacySaleRegularizationService();
  const actor = { tenantId: T, userId: REQUESTER, roles: ["tenant_admin"] };
  const denied = fetchError("area_needs_whole_company", 403);
  await assert.rejects(service.request(db, actor, P, { action: "undo", reason: "Motivo" }), denied);
  await assert.rejects(service.approve(db, actor, P, { action: "undo" }), denied);
});