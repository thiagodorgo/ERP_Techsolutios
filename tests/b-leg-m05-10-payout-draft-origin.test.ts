import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma, type PrismaClient } from "@prisma/client";

import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { auditReason, originInput, originTaxReader, sourceSystem } from "./helpers/m05-payout-draft-origin-fixture.js";

type MapWrite = Prisma.LegacyRecordMapUpsertArgs["create"];
type RuleWrite = Prisma.PayoutRuleUncheckedCreateInput;

test("CA-Y5-ER5 gravador M05 vincula os rascunhos importados pela origem exata após chegada invertida e replay", async () => {
  const tenant = randomUUID();
  const actor = randomUUID();
  const branch = randomUUID();
  const firstBatch = randomUUID();
  const secondBatch = randomUUID();
  const yards = new Map(["42", "007", "13"].map((sourceKey) => [
    sourceKey, { id: randomUUID(), profile: randomUUID(), recipient: randomUUID() },
  ]));
  const maps = new Map<string, MapWrite>();
  const rules: Array<RuleWrite & { id: string }> = [];
  const histories = new Map<string, { id: string; source_system: string; integrity_sha256?: string | null; branch_id: string }>();
  const links = new Map<string, Prisma.HistoricalLinkUncheckedCreateInput>();
  const checkpoints = new Map<string, Prisma.InputJsonValue>();

  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ branch_id: branch }],
    legacyImportBatch: {
      findFirst: async ({ where }: { where: { tenant_id: string; id: string } }) => {
        assert.equal(where.tenant_id, tenant);
        return { id: where.id, checkpoint: checkpoints.get(where.id) };
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: { checkpoint: Prisma.InputJsonValue } }) => {
        checkpoints.set(where.id, data.checkpoint);
        return { count: 1 };
      },
    },
    legacyRecordMap: {
      findFirst: async ({ where }: { where: { tenant_id: string; source_system: string; source_table: string; source_key: string } }) => {
        assert.deepEqual([where.tenant_id, where.source_system, where.source_table], [tenant, sourceSystem, "patios"]);
        const yard = yards.get(where.source_key);
        return yard ? { id: yard.id, target_id: yard.id } : null;
      },
      findMany: async ({ where }: { where: { source_key: string } }) => {
        const yard = yards.get(where.source_key);
        return yard ? [{ target_id: yard.id }] : [];
      },
      upsert: async ({ where, create }: Prisma.LegacyRecordMapUpsertArgs) => {
        const key = where.tenant_id_source_system_source_table_source_key_target_model_target_id!;
        assert.deepEqual(key, {
          tenant_id: create.tenant_id, source_system: create.source_system, source_table: create.source_table,
          source_key: create.source_key, target_model: create.target_model, target_id: create.target_id,
        });
        const identity = JSON.stringify(key);
        if (!maps.has(identity)) maps.set(identity, create);
        return maps.get(identity);
      },
    },
    yard: { findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id, branch_id: branch }) },
    yardPayoutProfile: {
      findFirst: async ({ where }: { where: { yard_id: string } }) => {
        const yard = [...yards.values()].find(({ id }) => id === where.yard_id)!;
        return {
          id: yard.profile, tenant_id: tenant, yard_id: yard.id, status: "ACTIVE", version: 1,
          receipt_mode: "PLATFORM_ACCOUNT",
          shares: [{ recipient_id: yard.recipient, percentage: new Prisma.Decimal("100"), entry_seq: 1n }],
        };
      },
    },
    historicalRecord: {
      upsert: async ({ create }: Prisma.HistoricalRecordUpsertArgs) => {
        if (!histories.has(create.source_key)) {
          histories.set(create.source_key, {
            id: randomUUID(), source_system: create.source_system,
            integrity_sha256: create.integrity_sha256, branch_id: branch,
          });
        }
        return histories.get(create.source_key);
      },
    },
    historicalLink: {
      findMany: async ({ where }: { where: { historical_record_id: string } }) => {
        const link = links.get(where.historical_record_id);
        return link ? [link] : [];
      },
      upsert: async ({ create }: { create: Prisma.HistoricalLinkUncheckedCreateInput }) => {
        links.set(create.historical_record_id, create);
        return create;
      },
    },
    payoutRule: {
      findFirst: async ({ where }: { where: { tenant_id: string; yard_id: string; profile_id: string; status: { in: string[] } } }) =>
        rules.find((rule) => rule.tenant_id === where.tenant_id && rule.yard_id === where.yard_id
          && rule.profile_id === where.profile_id && where.status.in.includes(rule.status ?? "")),
      create: async ({ data }: { data: RuleWrite }) => {
        const rule = { ...data, id: randomUUID() };
        rules.push(rule);
        return rule;
      },
    },
  };
  const client = { $transaction: (work: (transaction: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  let now = new Date("2026-12-27T10:00:00Z");
  const clock = () => now;
  const writer = new PrismaLegacyImportRepository(client, clock, originTaxReader(actor, [...yards.values()].map(({ id }) => id)));
  const manualYard = yards.get("13")!;
  const manual = await new PrismaPayoutRepository(tx as unknown as Prisma.TransactionClient).createDraftRuleFromProfile({
    tenantId: tenant, yardId: manualYard.id, scope: "YARD", profileId: manualYard.profile,
    actorId: actor, reason: auditReason, occurredAt: now,
  });
  const first = originInput(actor, branch, firstBatch, "42");
  const second = originInput(actor, branch, secondBatch, "007", "13");
  await writer.projectM05Archive(tenant, first);
  now = new Date("2026-12-28T10:00:00Z");
  await writer.projectM05Archive(tenant, second);
  await writer.projectM05Archive(tenant, first);
  await writer.projectM05Archive(tenant, second);

  assert.deepEqual(rules.map(({ yard_id, status, reason }) => [yard_id, status, reason]), [
    [manualYard.id, "DRAFT", auditReason],
    [yards.get("42")!.id, "DRAFT", auditReason],
    [yards.get("007")!.id, "DRAFT", auditReason],
  ]);
  const origins = [...maps.values()].filter(({ target_model }) => target_model === "PayoutRule");
  assert.deepEqual(origins.map((map) => [
    map.tenant_id, map.source_system, map.source_table, map.source_key, map.source_key_normalized,
    map.target_id, map.relation_type, map.import_batch_id, map.created_by,
  ]), [
    [tenant, sourceSystem, "patios", "42", "42", rules[1]!.id, "1:1", firstBatch, actor],
    [tenant, sourceSystem, "patios", "007", "7", rules[2]!.id, "1:1", secondBatch, actor],
  ], "cada rascunho importado deve apontar para sua origem exata");
  assert.ok(!origins.some(({ target_id }) => target_id === manual.id));
  assert.ok(histories.has("13"), "a linha manualmente atendida permanece no acervo legado");
});
