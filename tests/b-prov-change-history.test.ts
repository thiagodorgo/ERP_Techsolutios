import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { changeRequestTransaction } from "../src/modules/provider-connections/provider-change-requests-prisma.repository.js";
import { providerChangeRequestView } from "../src/modules/provider-connections/provider-connections.dto.js";

test("T-D01-04 leitura conserva a via designada de confirmação histórica", async () => {
  const persisted: Record<string, unknown> = {
    id: "request", operation: "set_default", connection_id: "connection", yard_ids: [], credential_kind: null,
    pending_ciphertext: null, pending_iv: null, pending_auth_tag: null, pending_key_version: null,
    value_mac: null, value_mac_key_version: null, state_hash: "state", request_digest: "digest",
    reason: "Mudança histórica", proposed_by: "proposer", proposed_at: new Date("2026-12-12T12:00:00Z"),
    expires_at: new Date("2026-12-13T12:00:00Z"), status: "applied", approval_basis: "second_user",
    decided_by: "confirmer", decided_at: new Date("2026-12-12T13:00:00Z"), decision_reason: "Conferência histórica",
    confirmer_designation_id: "historical-designation",
  };
  // O dublê projeta as colunas realmente selecionadas pelo repositório, como o banco.
  // Retornar a linha inteira esconderia uma coluna ausente no SELECT.
  const tx = {
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const query = Prisma.sql(parts, ...values);
      assert.deepEqual(query.values, ["organization", "applied", "applied"]);
      const selected = /SELECT\s+([\s\S]+?)\s+FROM\s+provider_change_requests/.exec(query.sql);
      assert.ok(selected);
      const columns = selected[1].split(",").map(column => column.trim());
      for (const column of columns) assert.ok(column in persisted, `Coluna não modelada: ${column}`);
      return [Object.fromEntries(columns.map(column => [column, persisted[column]]))];
    },
  } as unknown as Prisma.TransactionClient;
  const repository = changeRequestTransaction(tx, { tenantId: "organization", userId: "reader", roles: ["auditor"] }, {
    current: () => null, previous: () => null,
  });
  const [request] = await repository.listRequests("applied");
  assert.equal(request.confirmerDesignationId, "historical-designation");
  const view = providerChangeRequestView(request, null, false);
  assert.equal(view.confirmedVia, "designated");
  assert.equal(view.decidedBy, "confirmer");
  assert.equal(view.canConfirm, false);
});
