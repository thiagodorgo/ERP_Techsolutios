import assert from "node:assert/strict";
import test from "node:test";
import {
  projectMonthlyAuthorityCustody,
  type MonthlyAuthorityCustody,
} from "../src/modules/reports/monthly-authority.repository.js";
import {
  monthlyAuthorityWindow,
  parseMonthlyAuthorityFilters,
} from "../src/modules/reports/monthly-authority.validators.js";
import { resolveMonthlyCustody } from "../src/modules/reports/monthly-authority.custody.js";

const filters = parseMonthlyAuthorityFilters({ month: "2026-11" });
const window = monthlyAuthorityWindow(filters, "America/Sao_Paulo");
const enteredAt = new Date("2026-11-03T12:00:00Z");
const scope = { allowedYardIds: ["yard-a"] };

test("T-MO-05: competência começa e termina à meia-noite civil, inclusive com horário de verão histórico", () => {
  assert.equal(window.from.toISOString(), "2026-11-01T03:00:00.000Z");
  assert.equal(window.toExclusive.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(monthlyAuthorityWindow({ month: "2018-12" }, "America/Sao_Paulo").from.toISOString(),
    "2018-12-01T02:00:00.000Z");
  assert.throws(() => parseMonthlyAuthorityFilters({ month: "2026-13" }));
  assert.throws(() => parseMonthlyAuthorityFilters({ month: "2026-11", tenantId: "another" }));
  assert.throws(() => parseMonthlyAuthorityFilters({ month: "2026-11", transferredFromPreviousAgreement: "0" }));
});

function custody(
  processId: string,
  transferredFromPreviousAgreement: boolean | null,
  exitAt?: Date,
): MonthlyAuthorityCustody {
  return {
    processId,
    transferredFromPreviousAgreement,
    position: resolveMonthlyCustody({
      enteredAt, yardId: "yard-a", events: [], transfers: [],
      exits: exitAt ? [{ kind: "OTHER_DESTINATION", at: exitAt }] : [],
    }, window, scope),
  };
}

test("T-MO-06: mesmas três fichas nos totais, filtros booleanos exatos e paginação estável", () => {
  const cut = window.toExclusive;
  const custodies = [
    custody("c", null, cut),
    custody("b", false, new Date(cut.getTime() - 1)),
    custody("a", true),
  ];
  const all = projectMonthlyAuthorityCustody(custodies, filters, { limit: 1, offset: 1 });
  assert.deepEqual(all.rows.map(({ processId }) => processId), ["b"]);
  assert.equal(all.total, 3);
  assert.deepEqual(all.totals, { recolhidos: 3, liberados: 1, emPatio: 2 });
  assert.equal(all.custodies.find(({ processId }) => processId === "c")?.position.exit, null);
  const yes = projectMonthlyAuthorityCustody(custodies, { ...filters, transferredFromPreviousAgreement: true });
  const no = projectMonthlyAuthorityCustody(custodies, { ...filters, transferredFromPreviousAgreement: false });
  assert.deepEqual(yes.rows.map(({ processId }) => processId), ["a"]);
  assert.deepEqual(yes.totals, { recolhidos: 1, liberados: 0, emPatio: 1 });
  assert.deepEqual(no.rows.map(({ processId }) => processId), ["b"]);
  assert.deepEqual(no.totals, { recolhidos: 1, liberados: 1, emPatio: 0 });
  const exits = projectMonthlyAuthorityCustody(custodies, { ...filters, dateMode: "exit" });
  assert.deepEqual(exits.rows.map(({ processId }) => processId), ["b"]);
  assert.deepEqual(exits.totals, all.totals);
});

test("T-MO-09: contexto do portal sem unidade retorna vazio sem abrir leitura de custódia", async () => {
  const { PrismaMonthlyAuthorityRepository } = await import("../src/modules/reports/monthly-authority.repository.js");
  const repository = new PrismaMonthlyAuthorityRepository({} as ConstructorParameters<typeof PrismaMonthlyAuthorityRepository>[0]);
  const result = await repository.readPortal("00000000-0000-4000-8000-000000000001", {
    credentialId: "credential", ip: "ip-hash", credKey: "credential-hash", unitIds: [],
  }, filters);
  assert.deepEqual(result, {
    custodies: [], history: [], rows: [], total: 0, totals: { recolhidos: 0, liberados: 0, emPatio: 0 },
  });
});

test("T-MO-04: a mesma reabertura altera o estoque e retira a saída da lista no corte seguinte", () => {
  const releasedAt = new Date("2026-11-10T12:00:00Z");
  const reopenedAt = new Date("2026-11-11T12:00:00Z");
  const facts = {
    enteredAt, yardId: "yard-a", exits: [], transfers: [],
    events: [
      { type: "RELEASE", seq: 2, at: releasedAt },
      { type: "STATUS_CHANGE", seq: 3, at: reopenedAt,
        from: "RELEASED", to: "ACTIVE_CUSTODY", reason: "settlement_reversal" },
    ],
  } as const;
  const project = (toExclusive: Date) => projectMonthlyAuthorityCustody([{
    processId: "process", transferredFromPreviousAgreement: null,
    position: resolveMonthlyCustody(facts, { from: window.from, toExclusive }, scope),
  }], { ...filters, dateMode: "exit" });

  const prior = project(reopenedAt);
  assert.deepEqual(prior.totals, { recolhidos: 1, liberados: 1, emPatio: 0 });
  assert.equal(prior.rows[0]?.position.exit?.at, releasedAt);
  const reopened = project(window.toExclusive);
  assert.deepEqual(reopened.totals, { recolhidos: 1, liberados: 0, emPatio: 1 });
  assert.equal(reopened.custodies[0]?.position.exit, null);
  assert.deepEqual(reopened.rows, []);
});
