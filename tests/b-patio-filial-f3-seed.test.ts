import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("T-12-frota · o seed só cria pátio de demonstração com a filial MAIN", () => {
  const seed = readFileSync(new URL("../prisma/seed-fleet.ts", import.meta.url), "utf8");
  const creation = seed.match(/if \(!yard\) \{\r?\n([\s\S]*?)\r?\n    \}/)?.[1];

  assert.ok(creation, "o seed deve reutilizar o pátio existente");
  assert.match(creation, /^      if \(!branch\) throw new Error\(/m);
  assert.match(creation, /await tx\.yard\.create\(\{ data: \{ tenant_id: tenantId, branch_id: branch\.id,/);
});
