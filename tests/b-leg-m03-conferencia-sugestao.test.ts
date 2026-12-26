import assert from "node:assert/strict";
import test from "node:test";
import { suggestConference } from "../src/modules/release/legacy-billed-period-evidence.js";

const clean = { signals: [], frozenUnpaid: false, openCharge: false, items: [] } as const;
test("sugestao: nada recebido so sem sinal nenhum", () => {
  assert.equal(suggestConference(null, true), "person");
  assert.equal(suggestConference(clean, false), "person");
  assert.equal(suggestConference(clean, true), "nothing_received");
  for (const signal of ["paid_date", "title_settled", "gateway_paid", "invoice"] as const) {
    assert.equal(suggestConference({ ...clean, signals: [signal] }, true), "person", signal);
  }
  assert.equal(suggestConference({ ...clean, frozenUnpaid: true }, true), "person");
  assert.equal(suggestConference({ ...clean, openCharge: true }, true), "person");
});

test("registro: aceita hash de evidencia opcional e rejeita formato invalido", async () => {
  const { parseLegacyCheckBody } = await import("../src/modules/release/legacy-billed-period-check.validators.js");
  const body = { status: "confirmed", nothing_billed: true, expected_check_id: null, other_charges: { answer: "none" } };
  assert.equal(parseLegacyCheckBody({ ...body, evidence_hash: "a".repeat(64) }).evidenceHash, "a".repeat(64));
  assert.throws(() => parseLegacyCheckBody({ ...body, evidence_hash: "bad" }));
});

test("revisao sem resumo informa sugestao manual", async () => {
  const { toLegacyCheckReviewDto } = await import("../src/modules/release/legacy-billed-period-check.dto.js");
  const dto = toLegacyCheckReviewDto({ status: "pending", block: null, history: [], legacy: { paidOn: null }, lines: [], context: undefined }, null, null, false, new Date("2026-06-20T12:00:00Z"));
  assert.equal(dto.evidence, null);
  assert.equal(dto.suggestion, "person");
});

test("projecao de evidencia conserva itens e rejeita item incompleto", async () => {
  const { projectReviewEvidence } = await import("../src/modules/release/legacy-billed-period-evidence.js");
  const item = { kind: null, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" };
  const evidence = { signals: [], frozenUnpaid: false, openCharge: false, items: [item] };
  const result = projectReviewEvidence("a".repeat(64), evidence);
  assert.deepEqual(result?.items, [{ ...item, kindReason: "source_unspecified" }]);
  assert.equal(projectReviewEvidence("a".repeat(64), { ...evidence, items: [{ ...item, amount: undefined }] }), null);
});

test("sugestao: item sem tipo comprovado exige decisao manual", () => {
  const incomplete = { ...clean, items: [{ kind: null, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" }] };
  assert.equal(suggestConference(incomplete, true), "person");
});

test("revisao: evidencia financeira somente com chave e organizacao inteira", async () => {
  const { randomUUID } = await import("node:crypto");
  const { LegacyBilledPeriodCheckService } = await import("../src/modules/release/legacy-billed-period-check.service.js");
  const tenantId = randomUUID(), userId = randomUUID(), processId = randomUUID(), yardId = randomUUID();
  const evidence = { hash: "a".repeat(64), signals: ["paid_date"], frozenUnpaid: false, openCharge: false, items: [] };
  for (const [organizationWide, financial, allowed] of [[false, false, false], [false, true, false], [true, false, false], [true, true, true]] as const) {
    const service = new LegacyBilledPeriodCheckService({
      repository: { review: async () => ({ status: "pending", block: null, history: [], legacy: { paidOn: null }, lines: [], context: undefined, evidence }) } as never,
      getProcess: async () => undefined,
      accessScopes: { listByUserForTenant: async () => [organizationWide ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: yardId }] },
      accrueProcess: async () => ({ examined: false, accrued: 0, errors: 0 }),
      resolveTariff: async () => undefined,
    });
    const actor = { tenantId, userId, roles: ["manager"], permissions: financial ? ["legacy_archive:read_financial"] : [] };
    const review = await service.review(actor, processId, undefined);
    assert.deepEqual(review.evidence, allowed ? evidence : null, `organizacao=${organizationWide}, financeiro=${financial}`);
    if (!allowed) assert.equal(review.suggestion, "person");
  }
});
