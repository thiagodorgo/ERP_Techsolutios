import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("[CA-11] docs/rbac declara criação de OS pelo operator", () => {
  const document = readFileSync("docs/rbac.md", "utf8");
  const section = document.split("## work_orders\n")[1]?.split("\n## ")[0];
  assert.ok(section, "seção work_orders ausente");
  assert.match(section, /`operator`[^\n]*`work_orders:read`[^\n]*`work_orders:create`[^\n]*`work_orders:update`/);
});
