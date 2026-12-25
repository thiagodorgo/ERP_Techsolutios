import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("T-11 · CA-11 · o model Yard exige branch_id e branch", () => {
  const model = schema.match(/^model Yard \{\r?\n([\s\S]*?)^\}/m)?.[1];
  assert.ok(model, "model Yard deve existir");
  assert.match(model, /^\s*branch_id\s+String\s+@db\.Uuid\s*$/m);
  assert.match(model, /^\s*branch\s+Branch\s+@relation\(fields: \[tenant_id, branch_id\], references: \[tenant_id, id\], onDelete: Restrict\)\s*$/m);
});
