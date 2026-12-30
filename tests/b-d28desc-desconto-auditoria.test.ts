// P-DESCONTO-AUDITORIA-SEM-VALOR (Q12 M04-03) — a auditoria da baixa com abatimento carrega VALOR e
// MOTIVO, e nunca dado pessoal. Teste curto do builder puro (sem banco).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { buildTitleSettlementAudit } from "../src/modules/financial-entries/index.js";

test("T01 — baixa COM abatimento audita valor e motivo, sem dado pessoal", () => {
  const audit = buildTitleSettlementAudit(
    { id: randomUUID(), direction: "out", paymentMethod: "pix" } as never,
    12.34,
    "desconto por atraso",
  ) as unknown as { action: string; resourceId: string; metadata: Record<string, unknown> };

  assert.equal(audit.action, "financial_entry.title_settled");
  assert.equal(audit.metadata.direction, "out");
  assert.equal(audit.metadata.payment_method, "pix");
  assert.equal(audit.metadata.abatement_amount, 12.34);
  assert.equal(audit.metadata.abatement_reason, "desconto por atraso");
  // Sem dado pessoal: nada de tenant, ator, e-mail ou identificador de usuário no metadado.
  assert.equal("tenant_id" in audit.metadata, false);
  assert.equal("actor_id" in audit.metadata, false);
  assert.equal("actorId" in audit.metadata, false);
  assert.equal("actor_email" in audit.metadata, false);
});

test("T02 — baixa SEM abatimento não muda a forma do metadado antigo", () => {
  const audit = buildTitleSettlementAudit(
    { id: randomUUID(), direction: "in", paymentMethod: "cash" } as never,
    0,
    undefined,
  ) as unknown as { metadata: Record<string, unknown> };

  assert.deepEqual(audit.metadata, { direction: "in", payment_method: "cash" });
  assert.equal("abatement_amount" in audit.metadata, false);
  assert.equal("abatement_reason" in audit.metadata, false);
});