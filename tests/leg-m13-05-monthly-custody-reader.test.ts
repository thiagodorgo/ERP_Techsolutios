import assert from "node:assert/strict";
import test from "node:test";
import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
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


test("T-MO-16: reciclagem antiga após transferência sinaliza cobertura no pátio de destino", async (t) => {
  const { PrismaMonthlyAuthorityRepository } = await import("../src/modules/reports/monthly-authority.repository.js");
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const context = { credentialId: "credential", ip: "ip-hash", credKey: "credential-hash", unitIds: ["unit"] };
  const historyBindings: unknown[][] = [];
  const tx = {
    $executeRaw: async () => 1,
    yard: { findMany: async () => [{ id: "yard-a", name: "Origem" }, { id: "yard-b", name: "Destino" }] },
    impoundManualSettlement: { findMany: async () => [] },
    impoundPaymentReceipt: { findMany: async () => [] },
    impoundProcess: { findMany: async () => [{
      id: "process",
      entered_at: enteredAt,
      yard_id: "yard-b",
      voided_at: null,
      void_actions: [],
      yard_transfers: [{
        id: "transfer", from_yard_id: "yard-a", to_yard_id: "yard-b",
        closed_at: new Date("2026-11-10T12:00:00Z"),
      }],
      events: [{
        seq: 2, type: "STATUS_CHANGE", actor_id: null,
        occurred_at: new Date("2026-11-12T12:00:00Z"), payload: { from: "AUCTION_ELIGIBLE", to: "DIRECT_RECYCLING" },
      }],
      process_exits: [],
    }] },
    $queryRaw: async (_sql: TemplateStringsArray, ...bindings: unknown[]) => {
      if (!_sql.join("").includes("WITH promotion_evidence")) return [];
      historyBindings.push(bindings);
      if (!bindings.some((binding) => Array.isArray(binding) && binding.includes("process"))) return [];
      return [{
        record_id: "history", source_system: "synthetic", source_key: "1", yard_id: "yard-b",
        yard_name: "Destino", unit_id: "unit", unit_name: "Unidade", vehicle_type_id: null,
        vehicle_type_name: null, promoted_process_id: "process", explicit_marker: true,
        entry_date: "2026-11-03", entry_time: null, exit_date: null, exit_time: null,
        open_custody: true, source_fields: {},
      }];
    },
  };
  const repository = new PrismaMonthlyAuthorityRepository(
    {} as ConstructorParameters<typeof PrismaMonthlyAuthorityRepository>[0],
    async () => "America/Sao_Paulo",
  );
  async function read(yardId: string) {
    const request = await repository.prepareRead({ kind: "portal", tenantId, context }, { ...filters, yardId });
    return repository.readInSnapshot(tx as unknown as Parameters<typeof repository.readInSnapshot>[0], request);
  }

  const destination = await read("yard-b");
  assert.deepEqual(destination.rows, []);
  assert.equal(destination.total, 0);
  assert.deepEqual(destination.totals, { recolhidos: 0, liberados: 0, emPatio: 0 });
  assert.equal(destination.custodyCoveragePartial, true,
    "o aviso de reciclagem deve sobreviver sem criar movimento no pátio de destino");
  assert.deepEqual(destination.custodies, []);

  assert.equal(historyBindings.length, 1);
  assert.ok(historyBindings[0]?.every((binding) => !Array.isArray(binding) || !binding.includes("process")),
    "uma posição só de cobertura não amplia a seleção de fichas do acervo");

  const origin = await read("yard-a");
  assert.deepEqual(origin.totals, { recolhidos: 1, liberados: 0, emPatio: 0 });
  assert.equal(origin.custodyCoveragePartial, undefined);
  assert.ok(origin.custodies.every(({ position }) => !position.coverage.includes("legacy_recycling_exit_unverified")));

  await t.test("J1-01: filtro de convênio preserva o aviso na lista e no XLSX", async () => {
    const client = { $transaction: async (run: (transaction: typeof tx) => unknown) => run(tx) };
    const service = new MonthlyAuthorityService(
      new PrismaMonthlyAuthoritySource(client as unknown as ConstructorParameters<typeof PrismaMonthlyAuthoritySource>[0]),
      async () => null,
    );
    const access = { kind: "portal", tenantId, context } as const;
    for (const [marker, expected] of [[undefined, true], [true, true], [false, false]] as const) {
      const query = { ...filters, yardId: "yard-b", transferredFromPreviousAgreement: marker };
      const list = await service.list(access, query, { limit: 1, offset: 0 });
      assert.equal(list.coverage.custodyPartial, expected, `lista, convênio ${marker}`);
      assert.deepEqual(list.items, []);
      assert.equal(list.total, 0);
      assert.deepEqual(list.totals, { collected: 0, released: 0, inYard: 0, receivedAmount: "0,00" });

      const result = await service.requestExport(access, query, async () => access);
      assert.equal(result.status, 200);
      assert.ok(result.file);
      assert.equal(result.file.rowCount, 0);
      const rows = readXlsx(result.file.body).rows;
      assert.equal(rows.some(({ cells }) =>
        cells.some(({ text }) => text.includes("Cobertura parcial de custódia por pátio."))), expected);
    }
  });
});
