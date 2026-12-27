import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";

test("M-54 alvo preserva os dois motivos e ignora replay", async () => {
  let record: { id: string; state: string; reason: string } | null = null;
  const tx = {
    $executeRaw: async () => 1,
    legacyImportBatch: { findFirst: async () => ({ id: "batch", tenant_id: "tenant", operator_id: "user" }) },
    legacyImportIssue: {
      findFirst: async () => record,
      create: async ({ data }: { data: { reason: string } }) => { record = { id: "issue", state: "open", reason: data.reason }; },
      updateMany: async ({ data }: { data: { reason: string } }) => { record = { id: "issue", state: "open", reason: data.reason }; return { count: 1 }; },
    },
  };
  const client = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx) };
  const actor = { tenantId: "tenant", userId: "user", email: "synthetic@example.invalid", roles: [], authType: "jwt" };
  const accessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const target = await createPrismaM08PeopleTarget(client as never, { actor: actor as never, importBatchId: "batch", accessScopeReader: accessScopeReader as never });
  const issue = { sourceTable: "veiculos", sourceKeyRef: "synthetic", issueCode: "DOCUMENTO_INVALIDO", severity: "blocking", reason: "documento_invalido (ve_prop_cpfcnpj)" } as const;
  await target.runTable("veiculos", {}, async (writer) => {
    await writer.hold(issue);
    await writer.hold({ ...issue, reason: "documento_invalido (ve_condutor_cpf)" });
    await writer.hold(issue);
  });
  assert.equal((record as { reason: string } | null)?.reason, "documento_invalido (ve_prop_cpfcnpj);documento_invalido (ve_condutor_cpf)");
});
