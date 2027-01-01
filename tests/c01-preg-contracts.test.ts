import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

for (const file of ["CLAUDE.md", "AGENTS.md"]) {
  const contract = readFileSync(file, "utf8");
  test(`${file}: adendo Docker respeita a decisão posterior de 30/12`, () => {
    const paragraph = contract.split(/\r?\n/).find((line) => line.includes("(PP-CONTRATO-DOCKER-4)"));
    assert.ok(paragraph);
    assert.match(paragraph, /D-DONO-3012-DOCKER-TESTE-LOCAL/);
    assert.match(paragraph, /\*\*2 trabalhos Docker simultâneos\*\*/);
    assert.doesNotMatch(paragraph, /o teto é de \*\*4 trabalhos/);
  });
  test(`${file}: registro de modelos antigos não sobrepõe decisões posteriores`, () => {
    const paragraph = contract.split(/\r?\n/).find((line) => line.startsWith("20. **POLÍTICA DE MODELOS DO DONO"));
    assert.ok(paragraph);
    assert.match(paragraph, /Registro histórico/);
    assert.match(paragraph, /D-DONO-2512-ORDEM-DAS-CASAS/);
    assert.match(paragraph, /decisões posteriores e o mandato vigente prevalecem/);
  });
}
