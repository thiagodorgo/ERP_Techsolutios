import assert from "node:assert/strict";
import test from "node:test";

import { IMPOUND_STATUSES } from "../src/modules/impound/impound.types.js";
import { IMPOUND_TRANSITIONS } from "../src/modules/impound/impound.transitions.js";
import { PHASE_BUCKET_BY_STATUS } from "../src/modules/patios-dashboard/patios-dashboard.types.js";

// B-LEG-M01-01a (T-17) - TRANSFERRED_OUT e um sink imutavel da FSM e pertence ao bucket CLOSED do dashboard.
test("T-17: TRANSFERRED_OUT esta na FSM, sem transicao de saida, e mapeia para CLOSED no dashboard", () => {
  assert.equal(IMPOUND_STATUSES.includes("TRANSFERRED_OUT"), true, "IMPOUND_STATUSES deve incluir TRANSFERRED_OUT");
  assert.deepEqual(IMPOUND_TRANSITIONS.TRANSFERRED_OUT, [], "TRANSFERRED_OUT e um sink (nenhuma transicao de saida)");
  assert.equal(PHASE_BUCKET_BY_STATUS.TRANSFERRED_OUT, "CLOSED", "TRANSFERRED_OUT pertence ao bucket CLOSED do dashboard");
});

// B-LEG-M01-01b (T-18) - RELEASED_BY_COURT e sink imutavel da FSM, alcancavel a partir de ACTIVE_CUSTODY, e
// pertence ao bucket CLOSED do dashboard. M-16 (apagar de IMPOUND_STATUSES) e M-17 (apagar do bucket) matam este.
test("T-18: RELEASED_BY_COURT esta na FSM como sink, tem aresta de ACTIVE_CUSTODY e mapeia para CLOSED", () => {
  assert.equal(IMPOUND_STATUSES.includes("RELEASED_BY_COURT"), true, "IMPOUND_STATUSES deve incluir RELEASED_BY_COURT");
  assert.deepEqual(IMPOUND_TRANSITIONS.RELEASED_BY_COURT, [], "RELEASED_BY_COURT e um sink (nenhuma transicao de saida)");
  assert.equal(IMPOUND_TRANSITIONS.ACTIVE_CUSTODY.includes("RELEASED_BY_COURT"), true, "ACTIVE_CUSTODY -> RELEASED_BY_COURT deve existir");
  assert.equal(PHASE_BUCKET_BY_STATUS.RELEASED_BY_COURT, "CLOSED", "RELEASED_BY_COURT pertence ao bucket CLOSED do dashboard");
});
