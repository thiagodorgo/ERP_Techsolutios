import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import type { PayoutActor } from "../src/modules/payouts/payout.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  captureSettled,
  expectAllFulfilled,
  waitForOwnAdvisoryWaiters,
} from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(
    ({ prisma }) => prisma as PrismaClient,
  ));
}

if (!connectionString) {
  test("B-LEG-M05-01/F1: integração exige DATABASE_URL", {
    skip: "Roda no job backend-postgres.",
  });
} else {
  test("B-LEG-M05-01/F1: regras persistidas sob papel NOSUPERUSER NOBYPASSRLS", async (t) => {
    const admin = await getPrisma();
    const fixture = await seedFixture(admin);
    const applicationName = `leg_m05_01_${randomUUID().replaceAll("-", "")}`;
    const role = await createEphemeralRole(admin, connectionString, (url) => {
      const namedUrl = new URL(url);
      namedUrl.searchParams.set("application_name", applicationName);
      return createPrismaClient(namedUrl.toString());
    });

    try {
      await t.test(
        "T-02 versiona com motivo e rollback após ARCHIVE mantém o banco integral",
        async () => {
          const actor = fixture.actorA;
          const baseService = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
          );
          const recipient = await createConfirmedRecipient(
            baseService,
            actor,
            fixture.yardA,
          );
          const firstDraft = await baseService.createDraftRule(actor, {
            yardId: fixture.yardA,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "10.25",
            reason: "configuração inicial",
          });
          const firstActive = await baseService.activateDraftRule(
            actor,
            firstDraft.id,
            { reason: "ativação inicial" },
          );
          const firstActiveBeforeSwap =
            await admin.payoutRule.findUniqueOrThrow({
              where: { id: firstActive.id },
            });
          const replacement = await baseService.createDraftRule(actor, {
            yardId: fixture.yardA,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "12.5",
            reason: "nova proposta",
          });
          const before = await snapshotRules(
            admin,
            fixture.tenantA,
            fixture.yardA,
          );
          const failingService = new PayoutService(
            new RlsPrismaPayoutRepository(role.client, {
              afterArchive() {
                throw new Error("sentinela_depois_do_archive");
              },
            }),
          );

          await assert.rejects(
            failingService.activateDraftRule(actor, replacement.id, {
              reason: "troca com sentinela",
            }),
            /sentinela_depois_do_archive/,
          );
          assert.deepEqual(
            await snapshotRules(admin, fixture.tenantA, fixture.yardA),
            before,
          );

          const activated = await baseService.activateDraftRule(
            actor,
            replacement.id,
            { reason: "troca confirmada" },
          );
          const archived = await admin.payoutRule.findUniqueOrThrow({
            where: { id: firstActive.id },
          });
          assert.equal(archived.status, "ARCHIVED");
          assert.deepEqual(
            immutableRuleContent(archived),
            immutableRuleContent(firstActiveBeforeSwap),
          );
          assert.equal(activated.version, 2);
          assert.equal(activated.supersedesRuleId, firstActive.id);
          assert.equal(activated.reason, "troca confirmada");
        },
      );

      await t.test(
        "T-04 barreira de duas ativações serializa e preserva uma ACTIVE com versões sequenciais",
        async () => {
          const actor = fixture.actorA;
          const normalService = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
          );
          const recipient = await createConfirmedRecipient(
            normalService,
            actor,
            fixture.yardConcurrency,
          );
          const initialDraft = await normalService.createDraftRule(actor, {
            yardId: fixture.yardConcurrency,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "1",
            reason: "base concorrente",
          });
          await normalService.activateDraftRule(actor, initialDraft.id, {
            reason: "base ativa",
          });
          const draftA = await normalService.createDraftRule(actor, {
            yardId: fixture.yardConcurrency,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "2",
            reason: "concorrente A",
          });
          const draftB = await normalService.createDraftRule(actor, {
            yardId: fixture.yardConcurrency,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "3",
            reason: "concorrente B",
          });

          let releaseFirst!: () => void;
          let reportFirstLock!: () => void;
          const firstLock = new Promise<void>(
            (resolve) => (reportFirstLock = resolve),
          );
          const release = new Promise<void>(
            (resolve) => (releaseFirst = resolve),
          );
          let lockEntrants = 0;
          const blockedService = new PayoutService(
            new RlsPrismaPayoutRepository(role.client, {
              async afterActivationScopeLock() {
                lockEntrants += 1;
                if (lockEntrants === 1) {
                  reportFirstLock();
                  await release;
                }
              },
            }),
          );
          const first = captureSettled(
            blockedService.activateDraftRule(actor, draftA.id, {
              reason: "troca A",
            }),
          );
          await firstLock;
          const second = captureSettled(
            blockedService.activateDraftRule(actor, draftB.id, {
              reason: "troca B",
            }),
          );
          const lockKey = [
            "payout-rule",
            fixture.tenantA,
            fixture.yardConcurrency,
            "YARD",
            "",
            "",
          ].join(":");
          await waitForOwnAdvisoryWaiters(admin, {
            applicationName,
            lockKey,
            minWaiters: 1,
            label: "segunda ativação espera a primeira troca",
          });
          releaseFirst();
          const outcomes = await Promise.all([first, second]);
          expectAllFulfilled(outcomes, "as duas trocas serializadas");

          const rows = await snapshotRules(
            admin,
            fixture.tenantA,
            fixture.yardConcurrency,
          );
          assert.equal(rows.filter((row) => row.status === "ACTIVE").length, 1);
          assert.deepEqual(
            rows
              .filter((row) => row.version > 0)
              .map((row) => row.version)
              .sort((a, b) => a - b),
            [1, 2, 3],
          );
          assert.equal(lockEntrants, 2);

          const indexRows = await admin.$queryRaw<Array<{ indexdef: string }>>`
          SELECT pg_get_indexdef(indexrelid) AS indexdef
          FROM pg_index
          WHERE indexrelid = 'payout_rules_active_yard_key'::regclass
        `;
          assert.equal(
            normalizeDefinition(indexRows[0]?.indexdef),
            normalizeDefinition(
              "CREATE UNIQUE INDEX payout_rules_active_yard_key ON public.payout_rules USING btree (tenant_id, yard_id) WHERE ((status = 'ACTIVE'::text) AND (scope = 'YARD'::text))",
            ),
          );
        },
      );

      await t.test(
        "T-05 FK composta barra recebedor de outro pátio e RLS barra outra organização",
        async () => {
          const service = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
          );
          const recipientOtherYard = await service.createRecipient(
            fixture.actorA,
            {
              yardId: fixture.yardOther,
              displayName: "Recebedor do outro pátio",
            },
          );
          await assert.rejects(
            insertDraftDirect(role.client, fixture.tenantA, {
              yardId: fixture.yardIntegrity,
              recipientId: recipientOtherYard.id,
              actorId: fixture.actorA.userId,
            }),
            (error: unknown) => postgresCode(error) === "23503",
          );

          const tenantBService = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
          );
          const recipientB = await tenantBService.createRecipient(
            fixture.actorB,
            {
              yardId: fixture.yardB,
              displayName: "Recebedor B",
            },
          );
          await assert.rejects(
            insertDraftDirect(role.client, fixture.tenantA, {
              yardId: fixture.yardIntegrity,
              recipientId: recipientB.id,
              actorId: fixture.actorA.userId,
            }),
            (error: unknown) =>
              ["23503", "42501"].includes(postgresCode(error) ?? ""),
          );

          const constraints = await admin.$queryRaw<
            Array<{ conname: string; definition: string }>
          >`
          SELECT conname, pg_get_constraintdef(oid, true) AS definition
          FROM pg_constraint
          WHERE conname = 'payout_rules_tenant_yard_recipient_fkey'
        `;
          assert.deepEqual(
            constraints.map((row) => row.conname),
            ["payout_rules_tenant_yard_recipient_fkey"],
          );
          assert.equal(
            normalizeDefinition(constraints[0]?.definition),
            normalizeDefinition(
              "FOREIGN KEY (tenant_id, yard_id, recipient_id) REFERENCES payout_recipients(tenant_id, yard_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
            ),
          );
        },
      );

      await t.test(
        "T-06 PENDING sem conta persiste e somente conta confirmada permite ACTIVE",
        async () => {
          const service = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
          );
          const pending = await service.createRecipient(fixture.actorA, {
            yardId: fixture.yardEligibility,
            displayName: "Recebedor pendente",
          });
          assert.equal(pending.status, "PENDING_ACCOUNT");
          assert.equal(pending.paymentAccountRef, undefined);
          await assert.rejects(
            service.confirmRecipientAccount(fixture.actorA, pending.id),
            (error: unknown) => hasReason(error, "payment_account_required"),
          );
          await assert.rejects(
            activateRecipientDirect(
              role.client,
              fixture.tenantA,
              pending.id,
              fixture.actorA.userId,
            ),
            (error: unknown) => postgresCode(error) === "23514",
          );

          const draft = await service.createDraftRule(fixture.actorA, {
            yardId: fixture.yardEligibility,
            scope: "YARD",
            recipientId: pending.id,
            percentage: "7.125",
            reason: "aguarda conta",
          });
          await assert.rejects(
            insertActiveDirect(role.client, fixture, draft.id, pending.id),
            (error: unknown) => postgresCode(error) === "23514",
          );
          await service.confirmRecipientAccount(
            fixture.actorA,
            pending.id,
            "acct://synthetic/confirmed",
          );
          const active = await service.activateDraftRule(
            fixture.actorA,
            draft.id,
            { reason: "conta confirmada" },
          );
          assert.equal(active.status, "ACTIVE");
          assert.equal(active.percentage, "7.125000");

          const checks = await admin.$queryRaw<
            Array<{ conname: string; definition: string }>
          >`
          SELECT conname, pg_get_constraintdef(oid, true) AS definition
          FROM pg_constraint
          WHERE conname = 'payout_recipients_active_account_check'
        `;
          assert.deepEqual(
            checks.map((row) => row.conname),
            ["payout_recipients_active_account_check"],
          );
          assert.equal(
            normalizeDefinition(checks[0]?.definition),
            normalizeDefinition(
              "CHECK (status <> 'ACTIVE'::text OR payment_account_ref IS NOT NULL AND account_confirmed_at IS NOT NULL)",
            ),
          );
          const triggerRows = await admin.$queryRaw<
            Array<{ definition: string }>
          >`
          SELECT pg_get_triggerdef(oid, true) AS definition
          FROM pg_trigger
          WHERE tgname = 'payout_rules_eligible_recipient_trigger' AND NOT tgisinternal
        `;
          assert.equal(
            normalizeDefinition(triggerRows[0]?.definition),
            normalizeDefinition(
              "CREATE TRIGGER payout_rules_eligible_recipient_trigger BEFORE INSERT OR UPDATE OF status, recipient_id ON payout_rules FOR EACH ROW EXECUTE FUNCTION payout_rules_guard_eligible_recipient()",
            ),
          );
        },
      );
    } finally {
      await role.drop();
    }
  });
}

async function seedFixture(db: PrismaClient) {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const yardA = randomUUID();
  const yardConcurrency = randomUUID();
  const yardIntegrity = randomUUID();
  const yardEligibility = randomUUID();
  const yardOther = randomUUID();
  const yardB = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await db.$executeRawUnsafe(
    "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
    tenantA,
    "Organização sintética A",
    `m05-a-${suffix}`,
    tenantB,
    "Organização sintética B",
    `m05-b-${suffix}`,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4),($5::uuid,$6::uuid,$7,$8)",
    userA,
    tenantA,
    "Usuário sintético A",
    `m05-a-${suffix}@example.test`,
    userB,
    tenantB,
    "Usuário sintético B",
    `m05-b-${suffix}@example.test`,
  );
  await db.$executeRawUnsafe(
    `INSERT INTO yards (id,tenant_id,name,address) VALUES
      ($1::uuid,$2::uuid,'Pátio A','Endereço A'),
      ($3::uuid,$2::uuid,'Pátio concorrência','Endereço C'),
      ($4::uuid,$2::uuid,'Pátio integridade','Endereço I'),
      ($5::uuid,$2::uuid,'Pátio aptidão','Endereço E'),
      ($6::uuid,$2::uuid,'Pátio outro','Endereço O'),
      ($7::uuid,$8::uuid,'Pátio B','Endereço B')`,
    yardA,
    tenantA,
    yardConcurrency,
    yardIntegrity,
    yardEligibility,
    yardOther,
    yardB,
    tenantB,
  );
  return {
    tenantA,
    tenantB,
    yardA,
    yardConcurrency,
    yardIntegrity,
    yardEligibility,
    yardOther,
    yardB,
    actorA: { tenantId: tenantA, userId: userA } satisfies PayoutActor,
    actorB: { tenantId: tenantB, userId: userB } satisfies PayoutActor,
  };
}

async function createConfirmedRecipient(
  service: PayoutService,
  actor: PayoutActor,
  yardId: string,
) {
  const recipient = await service.createRecipient(actor, {
    yardId,
    displayName: `Recebedor ${yardId.slice(0, 8)}`,
  });
  return service.confirmRecipientAccount(
    actor,
    recipient.id,
    `acct://synthetic/${yardId}`,
  );
}

async function snapshotRules(
  db: PrismaClient,
  tenantId: string,
  yardId: string,
) {
  const rows = await db.payoutRule.findMany({
    where: { tenant_id: tenantId, yard_id: yardId },
    orderBy: { created_at: "asc" },
  });
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    version: row.version,
    percentage: row.percentage.toFixed(6),
    reason: row.reason,
    supersedes: row.supersedes_rule_id,
    effectiveFrom: row.effective_from?.toISOString() ?? null,
    effectiveTo: row.effective_to?.toISOString() ?? null,
    updatedBy: row.updated_by,
  }));
}

function immutableRuleContent(row: Prisma.PayoutRuleGetPayload<object>) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    scope: row.scope,
    yardPriceSheetId: row.yard_price_sheet_id,
    priceSheetItemId: row.price_sheet_item_id,
    recipientId: row.recipient_id,
    percentage: row.percentage.toFixed(6),
    version: row.version,
    supersedesRuleId: row.supersedes_rule_id,
    reason: row.reason,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    effectiveFrom: row.effective_from?.toISOString() ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

async function insertDraftDirect(
  client: PrismaClient,
  tenantId: string,
  input: { yardId: string; recipientId: string; actorId: string },
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return tx.$executeRaw`
      INSERT INTO payout_rules
        (tenant_id, yard_id, scope, recipient_id, percentage, status, version, reason, created_by, updated_by)
      VALUES
        (${tenantId}::uuid, ${input.yardId}::uuid, 'YARD', ${input.recipientId}::uuid, 1, 'DRAFT', 0, 'prova FK', ${input.actorId}::uuid, ${input.actorId}::uuid)
    `;
  });
}

async function activateRecipientDirect(
  client: PrismaClient,
  tenantId: string,
  recipientId: string,
  actorId: string,
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return tx.$executeRaw`
      UPDATE payout_recipients SET status = 'ACTIVE', updated_by = ${actorId}::uuid WHERE id = ${recipientId}::uuid
    `;
  });
}

async function insertActiveDirect(
  client: PrismaClient,
  fixture: Awaited<ReturnType<typeof seedFixture>>,
  supersedesId: string,
  recipientId: string,
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, fixture.tenantA);
    return tx.$executeRaw`
      INSERT INTO payout_rules
        (tenant_id, yard_id, scope, recipient_id, percentage, status, version, supersedes_rule_id,
         reason, confirmed_by, confirmed_at, effective_from, created_by, updated_by)
      VALUES
        (${fixture.tenantA}::uuid, ${fixture.yardEligibility}::uuid, 'YARD', ${recipientId}::uuid, 7.125,
         'ACTIVE', 1, ${supersedesId}::uuid, 'ativação direta inválida', ${fixture.actorA.userId}::uuid,
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ${fixture.actorA.userId}::uuid, ${fixture.actorA.userId}::uuid)
    `;
  });
}

function normalizeDefinition(value: string | undefined): string {
  return (value ?? "").replaceAll('"', "").replace(/\s+/g, " ").trim();
}

function postgresCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct =
    "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const metaCode =
    "meta" in error && typeof (error as { meta?: unknown }).meta === "object"
      ? String(
          (
            error as {
              meta?: {
                driverAdapterError?: { cause?: { originalCode?: unknown } };
              };
            }
          ).meta?.driverAdapterError?.cause?.originalCode ?? "",
        )
      : "";
  return metaCode || direct || undefined;
}

function hasReason(error: unknown, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    (error as { reason?: unknown }).reason === reason
  );
}
