import assert from "node:assert/strict";
import test from "node:test";

import { selectLegacyImportYardTables } from "../src/modules/legacy-import/legacy-import-yard-selection.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const direct = Object.freeze({ us_id: 1, us_patio: "007" });
const sector = Object.freeze({ us_id: 2, us_setor: "020" });
const chosen = Object.freeze({ us_id: 3, us_setor: 0 });
const undecided = Object.freeze({ us_id: "004", us_patio: "00" });
const outside = Object.freeze({ us_id: 5, us_patio: 9 });
const conflicting = Object.freeze({ us_id: 6, us_patio: 7, us_setor: 21 });
const invalidChoice = Object.freeze({ us_id: 7, us_setor: 0 });
const vehicle = Object.freeze({ ve_id: 12, ve_patio: 7 });

const tables = [
  { name: "usuarios", rows: [direct, sector, chosen, undecided, outside, conflicting, invalidChoice] },
  { name: "veiculos", rows: [vehicle, { ve_id: 13, ve_patio: 8 }] },
];

const userYardScope = {
  mappedYardLegacyIds: [7, 8, 9],
  yardLegacyIdsBySector: new Map([
    ["20", [7, 8, 8, 99]],
    ["21", [9]],
  ]),
  chosenYardLegacyIdsByUser: new Map([
    ["3", [8, 8]],
    ["7", [7, 99]],
  ]),
};

function select(targetYardLegacyId: number) {
  return selectLegacyImportYardTables({ targetYardLegacyId, tables, userYardScope });
}

test("T-18: preserva pátio direto, a tabela de veículos e o contrato anterior sem evidência adicional", () => {
  assert.deepEqual(selectLegacyImportYardTables({ targetYardLegacyId: 7, tables }), [
    { name: "usuarios", rows: [direct, conflicting] },
    { name: "veiculos", rows: [vehicle] },
  ]);
  const [users, vehicles] = select(7);
  assert.ok(users.rows.includes(direct));
  assert.deepEqual(users.userYardScope?.selected.get("1")?.yardLegacyIds, ["7"]);
  assert.deepEqual(vehicles, { name: "veiculos", rows: [vehicle] });
});

test("T-18: setor usa apenas o conjunto comprovado de pátios mapeados da organização", () => {
  for (const yard of [7, 8]) {
    const [users] = select(yard);
    assert.ok(users.rows.includes(sector));
    assert.deepEqual(users.userYardScope?.selected.get("2")?.yardLegacyIds, ["7", "8"]);
  }
  assert.ok(!select(9)[0].rows.includes(sector));
  assert.deepEqual(select(99)[0].rows, []);
});

test("T-18: zero depende de escolha explícita e respeita somente os pátios escolhidos", () => {
  assert.ok(!select(7)[0].rows.includes(chosen));
  const [users] = select(8);
  assert.ok(users.rows.includes(chosen));
  assert.deepEqual(users.userYardScope?.selected.get("3")?.yardLegacyIds, ["8"]);
  assert.ok(!select(9)[0].rows.includes(chosen));
});

test("T-18: mantém escolha ausente ou inválida e conflito em scope_pending; usuário de outro alvo fica fora", () => {
  const [users] = select(7);
  assert.deepEqual(users.rows, [direct, sector]);
  const pending = users.userYardScope?.pending;
  assert.deepEqual(pending && [...pending.keys()], ["4", "6", "7"]);
  const scope = pending?.get("4");
  assert.ok(scope);
  assert.strictEqual(scope.row, undecided);
  assert.equal(scope.status, "scope_pending");
  assert.equal(scope.operationalScopeResolved, false);

  const row: LegacyUserRow = {
    ...Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])),
    ...scope.row,
    us_nome: "Pessoa Sintética",
    us_email: "usuario@example.invalid",
    us_nivel: "PERFIL-A",
    us_status: "S",
  } as LegacyUserRow;
  const decision = reconcileLegacyUser(row, {
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    businessTimeZone: "America/Sao_Paulo",
    organizationMapping: { version: "v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, syntheticLegacyProfileMap([
      { legacyProfileKey: "PERFIL-A", categories: "CONS" },
    ])),
    operationalScopeResolved: scope.operationalScopeResolved,
  });
  assert.equal(decision.status, "scope_pending");
  assert.equal(decision.reason, "operational_scope_unresolved");
});

test("T-18: recortes repetidos mantêm a mesma origem da pendência e não a incluem nas linhas do pátio", () => {
  const [first] = select(7);
  const [repeated] = select(7);
  const [other] = select(8);
  assert.deepEqual(repeated, first);
  assert.ok(first.userYardScope?.pending.has("4"));
  assert.deepEqual(other.userYardScope?.pending, first.userYardScope?.pending);
  assert.ok(!first.rows.includes(undecided));
  assert.ok(!other.rows.includes(undecided));

  assert.throws(() => selectLegacyImportYardTables({
    targetYardLegacyId: 7,
    tables: [{ name: "usuarios", rows: [undecided, { ...undecided, us_id: 4 }] }],
    userYardScope,
  }), /legacy_import_yard_key_ambiguous:usuarios/);
});

test("T-18 F10D-01: conflito com pátio direto fora do mapa espera somente nos recortes comprovados pelo setor", () => {
  const row = { us_id: "005", us_patio: 9, us_setor: 20 };
  const input = {
    tables: [{ name: "usuarios", rows: [row] }],
    userYardScope: {
      ...userYardScope,
      mappedYardLegacyIds: [7, 8, 10],
      chosenYardLegacyIdsByUser: new Map([["5", [7]]]),
    },
  };
  for (const targetYardLegacyId of [7, 8, 10]) {
    const [users] = selectLegacyImportYardTables({ ...input, targetYardLegacyId });
    assert.deepEqual(users.rows, []);
    assert.equal(users.userYardScope?.selected.has("5"), false);
    if (targetYardLegacyId === 10) {
      assert.equal(users.userYardScope?.pending.has("5"), false);
      assert.deepEqual(users.userYardScope?.otherYard.get("5")?.yardLegacyIds, ["7", "8"]);
    } else {
      assert.deepEqual(users.userYardScope?.pending.get("5"), {
        row,
        status: "scope_pending",
        operationalScopeResolved: false,
        reason: "direct_yard_outside_mapping_conflicts_with_sector",
      }, `recorte ${targetYardLegacyId}`);
    }
  }
});

test("T-18 F10D-01: cada usuário gerado tem uma classificação em cada recorte mapeado", () => {
  const rows = [];
  for (const us_patio of [undefined, 0, 7, 8, 9, "inválido"]) {
    for (const us_setor of [undefined, 0, 20, 21, 22, "inválido"]) {
      for (const choice of [undefined, [7, 8], [99]]) {
        rows.push({ us_id: rows.length + 1, us_patio, us_setor, choice });
      }
    }
  }
  const evidence = {
    mappedYardLegacyIds: [7, 8, 10],
    yardLegacyIdsBySector: new Map([["20", [7, 8, 8, 99]], ["21", [8]], ["22", [99]]]),
    chosenYardLegacyIdsByUser: new Map(rows.flatMap(({ us_id, choice }) =>
      choice === undefined ? [] : [[String(us_id), choice] as const],
    )),
  };
  for (const targetYardLegacyId of evidence.mappedYardLegacyIds) {
    const [users] = selectLegacyImportYardTables({
      targetYardLegacyId,
      tables: [{ name: "usuarios", rows }],
      userYardScope: evidence,
    });
    const scope = users.userYardScope;
    assert.ok(scope);
    assert.deepEqual(users.rows.map((row) => String(row.us_id)), [...scope.selected.keys()]);
    for (const row of rows) {
      const key = String(row.us_id);
      const selected = scope.selected.get(key);
      const pending = scope.pending.get(key);
      const other = scope.otherYard?.get(key);
      assert.equal([selected, pending, other].filter(Boolean).length, 1,
        `usuário ${key}, direto ${row.us_patio}, setor ${row.us_setor}, recorte ${targetYardLegacyId}`);
      if (selected) assert.ok(selected.yardLegacyIds.includes(String(targetYardLegacyId)));
      if (pending) assert.strictEqual(pending.row, row);
      if (other) {
        assert.ok(other.yardLegacyIds.length > 0);
        assert.ok(!other.yardLegacyIds.includes(String(targetYardLegacyId)));
        assert.ok(other.yardLegacyIds.every((yard) =>
          evidence.mappedYardLegacyIds.some((mapped) => String(mapped) === yard) || yard === String(row.us_patio),
        ));
      }
    }
  }
});
