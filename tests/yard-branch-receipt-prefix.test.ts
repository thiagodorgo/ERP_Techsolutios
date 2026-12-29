import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

test("F3: o prefixo histórico do recibo inclui a migração de autoria pública", () => {
  const migrations = readdirSync("prisma/migrations", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const closing = migrations.filter((name) => /^\d{14}_yard_branch_required$/.test(name));
  assert.equal(closing.length, 1, "deve existir uma única migração de fechamento de filial");

  const prefix = migrations.slice(0, migrations.indexOf(closing[0]));
  assert.ok(
    prefix.includes("20270110140900_m03_07_owner_payment_principal"),
    `o prefixo anterior a ${closing[0]} precisa conter o DDL de autoria usado pela quitação`,
  );
});
