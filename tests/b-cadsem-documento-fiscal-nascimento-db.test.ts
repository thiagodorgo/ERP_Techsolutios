import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { parseAmount, parseDirection, parseFirstDueDate, parseRequiredDescription } from "../src/modules/professional-statements/professional-statement.validators.js";

test("catálogo exige referências, valor e destinatário no documento fiscal", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para este teste");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRaw<Array<{ table_name: string; column_name: string; is_nullable: string }>>`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN ('fiscal_documents', 'professional_statement_entries')
    `;
    for (const name of ["classification_id", "tax_rule_id", "issuer_setting_id", "total_amount", "recipient_role", "recipient_snapshot", "actor_id", "client_action_id", "payload_digest"]) {
      assert.equal(rows.find((row) => row.table_name === "fiscal_documents" && row.column_name === name)?.is_nullable, "NO", name);
    }
    for (const name of ["direction", "due_date", "competencia", "amount", "currency"]) {
      assert.equal(rows.find((row) => row.table_name === "professional_statement_entries" && row.column_name === name)?.is_nullable, "NO", name);
    }
  } finally {
    await db.$disconnect();
  }
});

test("validadores do lançamento profissional exigem direção, descrição, data e valor", () => {
  assert.throws(() => parseDirection(undefined));
  assert.throws(() => parseRequiredDescription(undefined));
  assert.throws(() => parseFirstDueDate(undefined));
  assert.throws(() => parseAmount(undefined));
});
