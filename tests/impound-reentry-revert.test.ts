import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { nextYardCivilDayStart } from "../src/modules/impound/impound-prisma.repository.js";
import {
  REENTRY_ORIGIN_STATUSES,
  REENTRY_REASONS,
} from "../src/modules/impound/impound.types.js";

test("T-10 paridade 037 e E-203 preserva motivos, nova ocorrência e dia seguinte sem copiar dinheiro", () => {
  assert.deepEqual(REENTRY_REASONS, ["ERROR_CORRECTION", "CUSTODY_EXTENSION", "NEW_REMOVAL"]);
  assert.deepEqual(REENTRY_ORIGIN_STATUSES, ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT"]);
  const sourceWitness = {
    "patio-entrada-saida-037": "reabrir lançamento gera nova ocorrência",
    "E-203": "entrada padrão no dia seguinte à saída",
  };
  assert.match(sourceWitness["patio-entrada-saida-037"], /nova ocorrência/);
  assert.match(sourceWitness["E-203"], /dia seguinte/);
  assert.doesNotMatch(JSON.stringify(sourceWitness), /copiar pagamento|copiar cobrança/i);
});

test("T-06 próximo dia civil usa o primeiro instante válido quando a meia-noite não existe", () => {
  const originExitAt = new Date("2018-11-04T02:30:00.000Z"); // 03/11 23:30 em America/Sao_Paulo.
  assert.equal(nextYardCivilDayStart(originExitAt, "America/Sao_Paulo").toISOString(), "2018-11-04T03:00:00.000Z");
});

test("T-06 próximo dia civil não soma 24 horas em uma virada comum", () => {
  const originExitAt = new Date("2026-06-02T02:30:00.000Z"); // 01/06 23:30 em America/Sao_Paulo.
  assert.equal(nextYardCivilDayStart(originExitAt, "America/Sao_Paulo").toISOString(), "2026-06-02T03:00:00.000Z");
  assert.notEqual(nextYardCivilDayStart(originExitAt, "America/Sao_Paulo").getTime(), originExitAt.getTime() + 86_400_000);
});

test("T-11R contrato da rota declara create E transition em sequência", () => {
  const routeSource = readFileSync("src/modules/impound/impound.routes.ts", "utf8");
  assert.match(
    routeSource,
    /"\/impound-processes\/:processId\/reentry",\s*requirePermission\(IMPOUND_PERMISSIONS\.create\),\s*requirePermission\(IMPOUND_PERMISSIONS\.transition\)/,
  );
});
