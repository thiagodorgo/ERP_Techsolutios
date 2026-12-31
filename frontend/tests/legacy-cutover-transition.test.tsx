import assert from "node:assert/strict";
import test from "node:test";

import { applyLegacyCutoverRefresh } from "../src/modules/platform/legacy-cutover/useLegacyCutover";
import type { LegacyCutoverData } from "../src/modules/platform/legacy-cutover/legacy-cutover.types";

// B-LEG-M14-11 (A-15) — a transição de dados desatualizados é exercitada pela regra real
// do hook (`useLegacyCutover` delega a `applyLegacyCutoverRefresh`), e não injetando `stale`
// dentro do componente de tela. Só o modo de atualização em background (botão "Atualizar")
// produz `stale`; o primeiro carregamento e o "Tentar de novo" substituem o estado.

const confirmed: LegacyCutoverData = {
  source: "api",
  current: {
    state: { phase: "AFTER_OPEN", status: "WRITES_FROZEN", captured: 2, confirmed: 0 },
    events: [],
    pending: null,
    operationsUnavailableForOperator: false,
  },
  forbidden: false,
  stale: false,
  failure: null,
};

const unavailable: LegacyCutoverData = {
  source: "fallback", current: null, forbidden: false, stale: false, failure: "unavailable",
};

test("T5: atualização em primeiro plano substitui o estado, mesmo depois de um erro", () => {
  assert.deepEqual(applyLegacyCutoverRefresh(confirmed, unavailable, false), unavailable);
});

test("T5: atualização em background que falha marca desatualizado e preserva o último estado", () => {
  const next = applyLegacyCutoverRefresh(confirmed, unavailable, true);
  assert.equal(next.stale, true);
  assert.deepEqual(next.current, confirmed.current, "o último estado confirmado permanece");
});

test("T5: atualização em background com acesso negado também preserva e marca desatualizado", () => {
  const denied: LegacyCutoverData = { ...unavailable, forbidden: true, failure: null };
  const next = applyLegacyCutoverRefresh(confirmed, denied, true);
  assert.equal(next.stale, true);
  assert.equal(next.forbidden, false, "o dado anterior continua o da confirmação anterior");
  assert.deepEqual(next.current, confirmed.current);
});

test("T5: atualização em background que responde bem substitui e limpa a marca de desatualizado", () => {
  const updated: LegacyCutoverData = {
    ...confirmed,
    current: { ...confirmed.current!, state: { ...confirmed.current!.state, confirmed: 2 } },
  };
  const next = applyLegacyCutoverRefresh({ ...confirmed, stale: true }, updated, true);
  assert.equal(next.stale, false);
  assert.equal(next.current?.state.confirmed, 2);
});