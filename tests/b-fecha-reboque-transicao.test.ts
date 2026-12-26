import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyCarrierTransition,
  evaluateCarrierLock,
  evaluateLockState,
  type CarrierTransitionRow,
  type CarrierDecision,
  type LockState,
} from "../src/modules/legacy-import/carrier-authorization-transition.js";
import type { LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";

const now = new Date("2026-12-26T18:00:00Z");
const row = (id: string, plate: string, extra: Partial<CarrierTransitionRow> = {}): CarrierTransitionRow => ({
  id, tenantId: "org-a", plate, isActive: true, authorizedUntil: null, fromLegacy: true, activeWithSamePlate: 1, ...extra,
});
const legacy = (id: string, plate: string, day: string | null, extra: LegacyM09Row = {}): LegacyM09Row => ({
  va_id: id, va_placa_reboque: plate, va_liberado_ate: day, va_apagado: "N", va_empresa: "8", ...extra,
});

test("T-01 cada reboque sem data cai em um grupo só", () => {
  const vehicles = [
    row("1", "AAA1001"), row("2", "AAA1002"), row("3", "AAA1003"), row("4", "AAA1004"),
    row("5", "AAA1005"), row("6", "AAA1006"), row("7", "AAA1007"),
    row("8", "AAA1008", { activeWithSamePlate: 2 }), row("9", "AAA1009", { fromLegacy: false }),
    row("10", "AAA1010"), row("11", "AAA1011"), row("12", "AAA1012"),
    row("13", "AAA1013", { isActive: false }),
    row("14", "AAA1014", { authorizedUntil: new Date("2027-01-01T00:00:00Z") }),
  ];
  const authorizations = [
    legacy("1", "AAA1001", "2027-01-02"), legacy("2", "AAA1002", "2026-12-26"),
    legacy("3", "AAA1003", "2026-12-25"), legacy("4", "AAA1004", "2027-01-02", { va_apagado: "S" }),
    legacy("6", "AAA1006", "2026-02-31"), legacy("7", "AAA1007", null),
    legacy("8", "AAA1008", "2027-01-02"), legacy("10", "AAA1010", "2027-01-02", { va_empresa: "99" }),
    legacy("11a", "AAA1011", "2027-01-02"), legacy("11b", "AAA1011", "2027-01-03", { va_empresa: "9" }),
    legacy("12", "AAA1012", "2027-01-02", { va_empresa: null }),
    legacy("15", "AAA1015", "2027-01-02"), legacy("16", "AAA1016", "2026-12-25"),
  ];
  const branchBySourceKey = new Map(authorizations.filter((entry) => entry.va_empresa === "8" || entry.va_empresa === "9")
    .map((entry) => [String(entry.va_id), entry.va_empresa === "8" ? "branch-a" : "branch-b"]));
  const result = classifyCarrierTransition(vehicles, { authorizations, branchBySourceKey }, now);
  assert.deepEqual(result.rows.map((item) => [item.id, item.group]), [
    ["1", "RECUPERAR"], ["2", "RECUPERAR"], ["3", "NEGADO_NO_VELHO"], ["4", "NEGADO_NO_VELHO"],
    ["5", "NEGADO_NO_VELHO"], ["6", "DECISAO"], ["7", "DECISAO"], ["8", "DECISAO"],
    ["9", "DECISAO"], ["10", "DECISAO"], ["11", "DECISAO"], ["12", "DECISAO"],
  ]);
  assert.equal(result.rows[1]!.recoverUntil?.toISOString().slice(0, 10), "2026-12-26");
  assert.deepEqual(result.goodWithoutVehicle.map((item) => item.plate), ["AAA1015"]);
});

test("T-01 divergências não são ocultadas por outra autorização válida", () => {
  const cases: readonly LegacyM09Row[][] = [
    [legacy("1", "AAA1001", "2027-01-01"), legacy("2", "AAA1001", null)],
    [legacy("1", "AAA1001", "2027-01-01"), legacy("2", "AAA1001", "não-data")],
    [legacy("1", "AAA1001", "2027-01-01"), legacy("2", "AAA1001", "2027-01-01", { va_empresa: "99" })],
  ];
  for (const authorizations of cases) {
    const result = classifyCarrierTransition([row("1", "AAA1001")], {
      authorizations, branchBySourceKey: new Map<string, string>(([["1", "branch-a"], ["2", "branch-a"]] as const).filter(([key]) => !(key === "2" && authorizations[1]!.va_empresa === "99"))),
    }, now);
    assert.equal(result.rows[0]!.group, "DECISAO");
  }
});

test("T-04 trava só abre com todos decididos", () => {
  const legacyRows = [legacy("a", "AAA1001", "2027-01-01")];
  const classified = classifyCarrierTransition([
    row("a", "AAA1001"), row("b", "AAA1002", { fromLegacy: false }), row("c", "AAA1003"),
  ], { authorizations: legacyRows, branchBySourceKey: new Map([["a", "branch-a"]]) }, now).rows;
  const denied: CarrierDecision = { tenantId: "org-a", vehicleId: "b", plate: "AAA1002", decision: "NEGAR", reason: "motivo", decidedBy: "operador" };
  assert.deepEqual(evaluateCarrierLock(classified, [denied]).pending.map((item) => item.id), ["a"]);
  assert.deepEqual(evaluateCarrierLock(classified, []).pending.map((item) => item.id), ["a", "b"]);
  assert.equal(evaluateCarrierLock(classified.slice(1), [denied]).status, "PASSA");
  for (const decision of [
    { ...denied, decision: "AUTORIZAR" as const }, { ...denied, reason: "  " }, { ...denied, decidedBy: "" },
    { ...denied, tenantId: "org-b" }, { ...denied, plate: "AAA9999" },
  ]) assert.equal(evaluateCarrierLock(classified.slice(1), [decision]).status, "PENDENTE");
  assert.equal(evaluateCarrierLock(classified.slice(1), [denied, denied]).status, "PENDENTE");
});

test("T-13 trava segue a tabela de estados nos três momentos", () => {
  const base: LockState = { bancoConfirmado: true, visaoTotal: true, temTabela: true, temMigracao: true, reboques: 1, semData: 0 };
  const matrix: readonly [Partial<LockState>, readonly string[]][] = [
    [{ bancoConfirmado: false }, ["NAO_MEDIU", "NAO_MEDIU", "NAO_MEDIU"]],
    [{ visaoTotal: false }, ["NAO_MEDIU", "NAO_MEDIU", "NAO_MEDIU"]],
    [{ temTabela: true, temMigracao: false }, ["NAO_MEDIU", "NAO_MEDIU", "NAO_MEDIU"]],
    [{ temTabela: false, temMigracao: true }, ["NAO_MEDIU", "NAO_MEDIU", "NAO_MEDIU"]],
    [{ temTabela: false, temMigracao: false, reboques: 0 }, ["PASSA", "NAO_MEDIU", "NAO_MEDIU"]],
    [{ reboques: 0 }, ["PASSA", "PASSA", "NAO_MEDIU"]],
    [{}, ["PASSA", "PASSA", "PASSA"]],
    [{ semData: 1 }, ["AVALIAR_LISTA", "AVALIAR_LISTA", "AVALIAR_LISTA"]],
  ];
  for (const [changes, expected] of matrix) {
    assert.deepEqual((["antes", "migrado", "depois"] as const).map((moment) => evaluateLockState(moment, { ...base, ...changes })), expected);
  }
  assert.equal(evaluateLockState("antes", { ...base, semData: 2 }), "NAO_MEDIU");
  assert.equal(evaluateLockState("antes", { ...base, reboques: -1 }), "NAO_MEDIU");
});

test("R1 operação exige --gravar e respeita visibilidade e alcance de pátio", async () => {
  const { shouldApply, assertOperatorMayRecover } = await import("../scripts/reboques-sem-autorizacao.js");
  assert.equal(shouldApply(true, false), false);
  assert.equal(shouldApply(true, true), true);
  assert.equal(shouldApply(false, true), false);
  await assert.rejects(() => assertOperatorMayRecover(async () => undefined, async () => true), /reboque_fora_do_alcance/);
  await assert.rejects(() => assertOperatorMayRecover(async () => ({ yardId: "p2" }), async () => false), /reboque_fora_do_alcance/);
  await assert.doesNotReject(() => assertOperatorMayRecover(async () => ({ yardId: "p1" }), async (yard) => yard === "p1"));
  await assert.doesNotReject(() => assertOperatorMayRecover(async () => ({ yardId: null }), async () => false));
});

test("R1 usa a mesma guarda de permissão do PATCH inclusive tela legada", async () => {
  const { assertPatchPermission } = await import("../scripts/reboques-sem-autorizacao.js");
  const legacy = { tenantId: "org", userId: "user", roles: ["legacy_yard_supervisor"] as const, permissions: ["provider_vehicles:update"] as const };
  await assert.rejects(() => assertPatchPermission(legacy), /operador_sem_permissao/);
  await assert.doesNotReject(() => assertPatchPermission({ ...legacy, permissions: [...legacy.permissions, "screen:registry.providerVehicles"] }));
  await assert.doesNotReject(() => assertPatchPermission({ ...legacy, roles: ["tenant_admin"] }));
});
