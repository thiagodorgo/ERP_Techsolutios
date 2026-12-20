import assert from "node:assert/strict";
import test from "node:test";

import type { FiscalTaxRule } from "../src/modules/fiscal/fiscal.types.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  archiveLegacyM05,
  m05FiscalProfileAllowsDraft,
  selectM05EffectiveTaxRule,
  type M05ArchiveTarget,
  type M05FiscalProfile,
} from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import type { YardPayoutProfile } from "../src/modules/payouts/payout.types.js";

// B-LEG-M05-05 F2b — T-07 (memória): o M05 escolhe a regra fiscal efetiva com o MESMO predicado do resolvedor fiscal
// (ACTIVE, aprovada, vigente no dia de negócio, pátio antes de grupo, zero ou múltiplas falham), ISS = MUNICIPAL e
// ICMS = STATE, e compara o valor legado em decimal exato. Sem rede: o alvo é um dublê do contrato real do importador.

const TENANT_A = "00000000-0000-4000-8000-00000000000a";
const TENANT_B = "00000000-0000-4000-8000-00000000000b";
const GROUP = "00000000-0000-4000-8000-0000000000a0";
const YARD_A = "00000000-0000-4000-8000-0000000000a1";
const YARD_B = "00000000-0000-4000-8000-0000000000b1";
const DAY = "2026-12-18";

let seq = 0;
function rule(overrides: Partial<FiscalTaxRule>): FiscalTaxRule {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    tenantId: TENANT_A,
    scopeType: "YARD",
    yardId: YARD_A,
    taxLevel: "MUNICIPAL",
    taxCode: "ISS",
    ratePercent: "5",
    regime: "1",
    status: "ACTIVE",
    effectiveFrom: "2026-01-01",
    approvedBy: "00000000-0000-4000-8000-0000000000f1",
    approvedAt: new Date("2026-01-01T00:00:00Z"),
    createdBy: "00000000-0000-4000-8000-0000000000f1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}
const groupRule = (overrides: Partial<FiscalTaxRule> = {}) =>
  rule({ scopeType: "GROUP", yardId: undefined, economicGroupId: GROUP, tenantId: TENANT_B, ...overrides });
const icmsGroup = (ratePercent = "12") => groupRule({ taxLevel: "STATE", taxCode: "ICMS", ratePercent });
const profile = (...taxRules: FiscalTaxRule[]): M05FiscalProfile => ({ businessDate: DAY, taxRules });

test("T-07 memória: pátio antes de grupo; sem regra do pátio, herda a do grupo", () => {
  const yardIss = rule({ ratePercent: "3" });
  const groupIss = groupRule({ ratePercent: "5" });
  assert.equal(selectM05EffectiveTaxRule([groupIss, yardIss], YARD_A, "MUNICIPAL", DAY)?.id, yardIss.id);
  assert.equal(selectM05EffectiveTaxRule([groupIss], YARD_A, "MUNICIPAL", DAY)?.id, groupIss.id);
  // ISS do pátio + ICMS do grupo: cada nível é escolhido no seu próprio conjunto.
  const icms = icmsGroup("12");
  assert.equal(selectM05EffectiveTaxRule([yardIss, icms], YARD_A, "STATE", DAY)?.id, icms.id);
  assert.equal(m05FiscalProfileAllowsDraft(profile(groupIss, yardIss, icms), YARD_A, "3", "12"), true);
  assert.equal(m05FiscalProfileAllowsDraft(profile(groupIss, yardIss, icms), YARD_A, "5", "12"), false,
    "o valor do grupo não vale quando o pátio tem regra própria");
});

test("T-07 memória: vazio herda o perfil efetivo; preenchido igual em decimal exato passa", () => {
  const rules = profile(rule({ ratePercent: "2.015" }), icmsGroup("17.5"));
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "", null), true);
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, undefined, "  "), true);
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "2,015", "17,5"), true);
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "2,015000", "17,50"), true);
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, 2.015, "17.5"), true);
});

test("T-07 memória: incompatível e precisão — sem arredondamento", () => {
  const rules = profile(rule({ ratePercent: "5" }), icmsGroup("12"));
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "5,001", "12"), false, "5,001 ≠ 5 (arredondar a 2 casas igualaria)");
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "5,000001", "12"), false, "um milionésimo de diferença");
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "5", "12,01"), false);
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "abc", "12"), false, "valor legado ilegível não cria DRAFT");
  assert.equal(m05FiscalProfileAllowsDraft(rules, YARD_A, "5,0000001", "12"), false, "mais de seis casas é ilegível");
});

test("T-07 memória: perfil ausente, inativo, sem aprovação, fora da vigência ou ambíguo não cria DRAFT", () => {
  const icms = icmsGroup("12");
  const cases: Array<[string, FiscalTaxRule[]]> = [
    ["ausente", [icms]],
    ["inativo (DRAFT)", [rule({ status: "DRAFT" }), icms]],
    ["aposentado", [rule({ status: "RETIRED" }), icms]],
    ["sem aprovação", [rule({ approvedBy: undefined, approvedAt: undefined }), icms]],
    ["começa amanhã", [rule({ effectiveFrom: "2026-12-19" }), icms]],
    ["terminou hoje (fim exclusivo)", [rule({ effectiveTo: DAY }), icms]],
    ["nível errado (ISS gravado como STATE)", [rule({ taxLevel: "STATE" })]],
    ["duas do pátio", [rule({}), rule({ ratePercent: "5" }), icms]],
    ["dois grupos", [groupRule(), groupRule(), icms]],
  ];
  for (const [label, taxRules] of cases) {
    assert.equal(m05FiscalProfileAllowsDraft(profile(...taxRules), YARD_A, "", ""), false, label);
  }
  // Controle: a mesma regra válida passa, com vigência que termina amanhã (fim exclusivo).
  assert.equal(m05FiscalProfileAllowsDraft(profile(rule({ effectiveTo: "2026-12-19" }), icms), YARD_A, "", ""), true);
});

test("T-07 memória: regra do pátio de B não decide o pátio de A", () => {
  const ofB = rule({ tenantId: TENANT_B, yardId: YARD_B, ratePercent: "9" });
  assert.equal(selectM05EffectiveTaxRule([ofB], YARD_A, "MUNICIPAL", DAY), null);
  const groupIss = groupRule({ ratePercent: "5" });
  assert.equal(selectM05EffectiveTaxRule([ofB, groupIss], YARD_A, "MUNICIPAL", DAY)?.id, groupIss.id);
  assert.equal(m05FiscalProfileAllowsDraft(profile(ofB, groupIss, icmsGroup()), YARD_A, "9", ""), false);
});

// ——— Integração com o importador (dublê do alvo; a decisão real é a do archiveLegacyM05) ———

function platformProfile(yardId: string): YardPayoutProfile {
  return {
    id: "00000000-0000-4000-8000-0000000000c1",
    tenantId: TENANT_A,
    yardId,
    receiptMode: "PLATFORM_ACCOUNT",
    version: 1,
    status: "ACTIVE",
    shares: [{
      recipientId: "00000000-0000-4000-8000-0000000000d1",
      percentage: "100.000000",
      enteredProfileAt: new Date("2026-01-01T00:00:00Z"),
      entrySeq: 1n,
    }],
  };
}

function m05Row(key: string, overrides: Record<string, unknown>): Record<string, unknown> {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  return {
    ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])),
    pa_id: key,
    ...overrides,
  };
}

function inventory() {
  return LEGACY_M05_TABLES.flatMap((source) => {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({
      itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "",
    }));
  });
}

async function runImport(options: {
  readonly profile: YardPayoutProfile | null;
  readonly fiscal: () => Promise<M05FiscalProfile>;
  readonly iss: unknown;
  readonly icms: unknown;
}) {
  const issues: LegacyImportIssueDraft[] = [];
  let fiscalLoads = 0;
  const target: M05ArchiveTarget = {
    archive: async () => {},
    hold: async (issue) => { issues.push(issue); },
    hasMap: async () => true,
    resolveYardId: async () => YARD_A,
    findActiveYardPayoutProfile: async () => options.profile,
    loadFiscalProfile: async () => { fiscalLoads += 1; return options.fiscal(); },
  };
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: "00000000-0000-4000-8000-000000000071",
    inventory: inventory(), rows: { patios: [m05Row("1", { pa_perc: "75,25", pa_iss: options.iss, pa_icms: options.icms })] },
  }, target);
  return { result, issues, fiscalLoads };
}

test("T-07 memória: importador cria a decisão DRAFT só com perfil fiscal compatível", async () => {
  const fiscal = async () => profile(rule({ ratePercent: "5" }), icmsGroup("12"));
  const ok = await runImport({ profile: platformProfile(YARD_A), fiscal, iss: "5", icms: "" });
  assert.deepEqual(ok.result.payoutDecisions.map((decision) => decision.kind), ["draft"]);
  assert.deepEqual(ok.issues.map((issue) => issue.issueCode), []);
  assert.equal(ok.fiscalLoads, 1);

  const wrong = await runImport({ profile: platformProfile(YARD_A), fiscal, iss: "5,01", icms: "" });
  assert.deepEqual(wrong.result.payoutDecisions, []);
  assert.deepEqual(wrong.issues.map((issue) => [issue.issueCode, issue.severity]), [["M05_E06", "blocking"]]);

  const missing = await runImport({ profile: platformProfile(YARD_A), fiscal: async () => profile(icmsGroup("12")), iss: "", icms: "" });
  assert.deepEqual(missing.result.payoutDecisions, []);
  assert.deepEqual(missing.issues.map((issue) => issue.issueCode), ["M05_E06"]);
});

test("T-07 memória: erro da porta fiscal aborta a importação, sem decisão gravável", async () => {
  await assert.rejects(
    runImport({
      profile: platformProfile(YARD_A),
      fiscal: async () => { throw new Error("FISCAL_GROUP_SOURCE_INVALID"); },
      iss: "", icms: "",
    }),
    /FISCAL_GROUP_SOURCE_INVALID/,
  );
});

test("T-19/T-22 memória: maquininha e pátio sem perfil não consultam o perfil fiscal", async () => {
  const fiscal = async (): Promise<M05FiscalProfile> => { throw new Error("não deveria ler o fiscal"); };
  const card = await runImport({
    profile: { ...platformProfile(YARD_A), receiptMode: "CARD_MACHINE_MANUAL", shares: [] }, fiscal, iss: "", icms: "",
  });
  assert.deepEqual(card.result.payoutDecisions.map((decision) => decision.kind), ["card_machine"]);
  assert.deepEqual(card.issues, []);
  assert.equal(card.fiscalLoads, 0);
  const none = await runImport({ profile: null, fiscal, iss: "", icms: "" });
  assert.deepEqual(none.result.payoutDecisions, []);
  assert.deepEqual(none.issues.map((issue) => [issue.issueCode, issue.severity]), [["M05_E07", "blocking"]]);
  assert.equal(none.fiscalLoads, 0);
});
