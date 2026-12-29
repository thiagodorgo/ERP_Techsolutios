import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildMeteringTables,
  buildTechnicalTables,
  meteringTarget,
  renderMeteringModule,
} from "../scripts/build-metering-census.mjs";

test("medição: artefato offline é determinístico e corresponde ao contrato", () => {
  const first = renderMeteringModule();
  const second = renderMeteringModule();
  assert.equal(first, second);
  assert.equal(readFileSync(meteringTarget, "utf8").replace(/\r\n/g, "\n"), first);
  const tables = buildMeteringTables();
  assert.ok(tables.length > 0);
  assert.ok(buildTechnicalTables().includes("legacy_cutover_admissions"));
  assert.equal(tables.includes("legacy_cutover_admissions"), false);
  assert.equal(new Set(tables).size, tables.length);
  assert.deepEqual(tables, [...tables].sort());
});

test("medição: preparação alcança generate/check/test/build e Docker empacota fontes", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const hook of ["predb:generate", "precheck", "pretest", "prebuild"]) {
    assert.equal(pkg.scripts[hook], "node scripts/build-metering-census.mjs", `${hook} precisa gerar o artefato`);
  }
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /COPY scripts\/build-metering-census\.mjs/);
  assert.match(dockerfile, /COPY config\/census\/metering/);
});
