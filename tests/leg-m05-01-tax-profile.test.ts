import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import type { FiscalActor, FiscalTaxRule } from "../src/modules/fiscal/fiscal.types.js";
import { parseTaxRule } from "../src/modules/fiscal/fiscal.validators.js";

const actor = { tenantId: "tenant-1", userId: "user-1" };
const createdAt = new Date("2026-12-27T12:00:00.000Z");
const yardId = "9cf6f345-25ec-4bfb-8ff8-dc64fc0e87bc";
const economicGroupId = "df246fc4-c185-4a9c-877b-ea38b07a3f17";
const service = new PayoutService(new InMemoryPayoutRepository(), () => createdAt);
const municipalRule = {
  taxLevel: "MUNICIPAL",
  taxCode: "ISS",
  ratePercent: "0.100001",
  regime: "NORMAL",
  source: "Cadastro manual",
} as const;

test("T-14: prepara ISS no pátio com alíquota decimal exata e autoria do ator", () => {
  const draft = service.prepareTaxProfileDraft(actor, { ...municipalRule, scopeType: "YARD", yardId });

  assert.equal(draft.scopeType, "YARD");
  assert.equal(draft.yardId, yardId);
  assert.equal(draft.economicGroupId, undefined);
  assert.equal(draft.taxLevel, "MUNICIPAL");
  assert.equal(draft.ratePercent, "0.100001");
  assert.equal(draft.tenantId, actor.tenantId);
  assert.equal(draft.createdBy, actor.userId);
  assert.deepEqual(draft.createdAt, createdAt);
});

test("T-14: prepara imposto municipal, estadual e federal no grupo", () => {
  for (const [taxLevel, taxCode] of [["MUNICIPAL", "ISS"], ["STATE", "ICMS"], ["FEDERAL", "PIS"]] as const) {
    const draft = service.prepareTaxProfileDraft(actor, {
      ...municipalRule, taxLevel, taxCode, scopeType: "GROUP", economicGroupId,
    });

    assert.equal(draft.scopeType, "GROUP");
    assert.equal(draft.economicGroupId, economicGroupId);
    assert.equal(draft.yardId, undefined);
    assert.equal(draft.taxLevel, taxLevel);
    assert.equal(draft.taxCode, taxCode);
    assert.equal(draft.status, "DRAFT");
    assert.equal(draft.effectiveFrom, undefined);
  }
});

test("T-14: recusa imposto estadual no pátio", () => {
  assert.throws(() => service.prepareTaxProfileDraft(actor, {
    ...municipalRule, taxLevel: "STATE", taxCode: "ICMS", scopeType: "YARD", yardId,
  }), { statusCode: 422, reason: "state_and_federal_are_group_only" });
});

test("T-14: recusa imposto federal no pátio", () => {
  assert.throws(() => service.prepareTaxProfileDraft(actor, {
    ...municipalRule, taxLevel: "FEDERAL", taxCode: "PIS", scopeType: "YARD", yardId,
  }), { statusCode: 422, reason: "state_and_federal_are_group_only" });
});

test("T-14: exige o identificador do escopo e recusa pátio em regra de grupo", () => {
  assert.throws(() => service.prepareTaxProfileDraft(actor, { ...municipalRule, scopeType: "YARD", economicGroupId }), {
    statusCode: 422, reason: "invalid_yardId",
  });
  assert.throws(() => service.prepareTaxProfileDraft(actor, { ...municipalRule, scopeType: "GROUP" }), {
    statusCode: 422, reason: "invalid_economicGroupId",
  });
  assert.throws(() => service.prepareTaxProfileDraft(actor, { ...municipalRule, scopeType: "GROUP", economicGroupId, yardId }), {
    statusCode: 422, reason: "group_scope_requires_only_group",
  });
});

test("T-14: recusa alíquota que exigiria arredondar", () => {
  assert.throws(() => service.prepareTaxProfileDraft(actor, {
    ...municipalRule, scopeType: "YARD", yardId, ratePercent: "0.1000019",
  }), { statusCode: 422, reason: "invalid_percentage" });
});

test("T-14: descarta ativação, vigência e autoria vindas da entrada", () => {
  const input = {
    ...municipalRule,
    scopeType: "YARD",
    yardId,
    status: "ACTIVE",
    effectiveFrom: "2026-12-27",
    effectiveTo: "2027-01-01",
    approvedBy: "user-2",
    approvedAt: createdAt,
    createdBy: "user-2",
    createdAt: new Date("2026-12-26T12:00:00.000Z"),
    tenantId: "tenant-2",
  } as const;

  const draft = service.prepareTaxProfileDraft(actor, input);

  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.effectiveFrom, undefined);
  assert.equal(draft.effectiveTo, undefined);
  assert.equal(draft.approvedBy, undefined);
  assert.equal(draft.approvedAt, undefined);
  assert.equal(draft.tenantId, actor.tenantId);
  assert.equal(draft.createdBy, actor.userId);
  assert.deepEqual(draft.createdAt, createdAt);
});

test("T-14: o cadastro entrega ao repositório o rascunho preparado e respeita o alcance do ator", async () => {
  const writer = {
    ...actor, roles: ["finance"], permissions: ["payouts:manage_rules"],
  };
  const writes: Omit<FiscalTaxRule, "id">[] = [];
  const repository = Object.assign(new InMemoryPayoutRepository(), {
    async createTaxProfileDraft(_actor: FiscalActor, draft: Omit<FiscalTaxRule, "id">) {
      writes.push(draft);
      return { ...draft, id: "regra-1" };
    },
  });
  const scoped = new PayoutService(repository, () => createdAt, {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; },
  });
  const input = {
    ...municipalRule, scopeType: "YARD", yardId, ratePercent: "5.1",
    effectiveFrom: "2026-01-01", status: "ACTIVE", createdBy: "outro", tenantId: "outro",
  } as const;
  const saved = await scoped.createTaxProfileDraft(writer, input);
  assert.equal(saved.id, "regra-1");
  assert.deepEqual(writes, [scoped.prepareTaxProfileDraft(writer, input)]);
  assert.equal(writes[0].ratePercent, "5.100000");
  assert.equal(writes[0].effectiveFrom, undefined);
  assert.equal(writes[0].createdBy, actor.userId);
  assert.equal(writes[0].status, "DRAFT");

  await assert.rejects(scoped.createTaxProfileDraft(writer, { ...input, yardId: economicGroupId }), { statusCode: 404 });
  await assert.rejects(scoped.createTaxProfileDraft({ ...writer, permissions: ["payouts:read"] }, input), { statusCode: 403 });
  await assert.rejects(scoped.createTaxProfileDraft({ ...writer, roles: ["platform_admin"] }, input), { statusCode: 403 });
  await assert.rejects(scoped.createTaxProfileDraft(writer, { ...input, ratePercent: "5.1234567" }), { reason: "invalid_percentage" });
  assert.equal(writes.length, 1);
});

test("T-14: a porta fiscal geral continua exigindo início de vigência", () => {
  assert.throws(() => parseTaxRule({ ...municipalRule, scopeType: "YARD", yardId }), {
    statusCode: 422, reason: "fiscal_vigency_required",
  });
});

test("T-14: a leitura de perfil entrega as regras exatas do pátio autorizado", async () => {
  const reader = { ...actor, roles: ["finance"], permissions: ["payouts:read"] };
  const rule: FiscalTaxRule = {
    ...municipalRule, id: "regra-1", scopeType: "YARD", yardId,
    tenantId: actor.tenantId, createdAt, status: "DRAFT",
  };
  const reads: [string, string, Date][] = [];
  const repository = Object.assign(new InMemoryPayoutRepository(), {
    async listYardTaxProfile(tenantId: string, requestedYardId: string, now: Date) {
      reads.push([tenantId, requestedYardId, now]);
      return [rule];
    },
  });
  const scopes = {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; },
  };
  const scoped = new PayoutService(repository, () => createdAt, scopes);

  assert.deepEqual(await scoped.listYardTaxProfile(reader, yardId), [rule]);
  await assert.rejects(scoped.listYardTaxProfile(reader, economicGroupId), { statusCode: 404 });
  await assert.rejects(scoped.listYardTaxProfile({ ...reader, permissions: [] }, yardId), { statusCode: 403 });
  await assert.rejects(scoped.listYardTaxProfile({ ...reader, roles: ["platform_admin"] }, yardId), { statusCode: 403 });
  await assert.rejects(
    new PayoutService(new InMemoryPayoutRepository(), () => createdAt, scopes).listYardTaxProfile(reader, yardId),
    { statusCode: 503, reason: "tax_profile_unavailable" },
  );
  assert.deepEqual(reads, [[actor.tenantId, yardId, createdAt]]);
});
