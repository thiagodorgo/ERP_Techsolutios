import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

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
const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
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
            () => new Date(),
            organizationScope,
          );
          const recipient = await createConfirmedRecipient(
            baseService,
            actor,
            fixture.yardA,
          );
          const firstDraft = await baseService.createDraftRule(actor, {
            effectiveFrom: "2026-01-01T00:00:00.000Z",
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
            effectiveFrom: "2026-01-01T00:00:00.000Z",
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
            () => new Date(),
            organizationScope,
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
            () => new Date(),
            organizationScope,
          );
          const recipient = await createConfirmedRecipient(
            normalService,
            actor,
            fixture.yardConcurrency,
          );
          const initialDraft = await normalService.createDraftRule(actor, {
            effectiveFrom: "2026-01-01T00:00:00.000Z",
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
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            yardId: fixture.yardConcurrency,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "2",
            reason: "concorrente A",
          });
          const draftB = await normalService.createDraftRule(actor, {
            effectiveFrom: "2026-01-01T00:00:00.000Z",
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
            () => new Date(),
            organizationScope,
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
            () => new Date(),
            organizationScope,
          );
          const recipientOtherYard = await service.createRecipient(
            fixture.actorA,
            { effectiveFrom: "2026-01-01T00:00:00Z",
              yardId: fixture.yardOther,
              displayName: "Recebedor do outro pátio",
              paymentAccountRef: "conta-sintetica",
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
            () => new Date(),
            organizationScope,
          );
          const recipientB = await tenantBService.createRecipient(
            fixture.actorB,
            { effectiveFrom: "2026-01-01T00:00:00Z",
              yardId: fixture.yardB,
              displayName: "Recebedor B",
              paymentAccountRef: "conta-sintetica",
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
        "T-06 recebedor histórico sem conta continua pendente e só ativa após confirmação",
        async () => {
          const service = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
            () => new Date(),
            organizationScope,
          );
          const pending = await new RlsPrismaPayoutRepository(role.client).createRecipient({
            tenantId: fixture.tenantA,
            actorId: fixture.actorA.userId,
            occurredAt: new Date(),
            effectiveFrom: new Date("2026-01-01T00:00:00Z"),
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
            effectiveFrom: "2026-01-01T00:00:00.000Z",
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
              "CHECK (kind = 'PLATFORM'::text AND payment_account_ref IS NULL AND account_confirmed_at IS NULL " +
              "OR kind <> 'PLATFORM'::text AND (status <> 'ACTIVE'::text OR payment_account_ref IS NOT NULL AND account_confirmed_at IS NOT NULL))",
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
      await t.test(
        "T-04 A-01/A-04 duas primeiras ativações concorrentes sem ACTIVE prévia: uma versão vigente em qualquer instante",
        async () => {
          await runActivationRace(admin, role, fixture, fixture.yardRaceFirst, {
            withPriorActive: false,
            clockStart: Date.parse("2026-12-11T15:00:00.000Z"),
          });
        },
      );

      await t.test(
        "T-04 A-01 troca concorrente com ACTIVE prévia: instante lido dentro da trava, sem vigência invertida nem sobreposta",
        async () => {
          await runActivationRace(admin, role, fixture, fixture.yardRaceSwap, {
            withPriorActive: true,
            clockStart: Date.parse("2026-12-11T16:00:00.000Z"),
          });
        },
      );

      await t.test(
        "T-02 A-01 banco recusa effective_to anterior a effective_from (CHECK de ordem da vigência)",
        async () => {
          const service = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
            () => new Date(),
            organizationScope,
          );
          const recipient = await service.createRecipient(fixture.actorA, { effectiveFrom: "2026-01-01T00:00:00Z",
            yardId: fixture.yardOrder,
            displayName: "Recebedor da ordem de vigência",
            paymentAccountRef: "conta-sintetica",
          });
          const from = new Date("2026-12-11T15:00:05.000Z");
          await assert.rejects(
            insertArchivedWindowDirect(role.client, fixture, {
              recipientId: recipient.id,
              effectiveFrom: from,
              effectiveTo: new Date("2026-12-11T15:00:00.000Z"),
            }),
            (error: unknown) =>
              postgresCode(error) === "23514" &&
              String((error as { message?: unknown })?.message ?? error).includes(
                "payout_rules_effective_order_check",
              ),
          );
          await assert.rejects(
            insertArchivedWindowDirect(role.client, fixture, {
              recipientId: recipient.id,
              effectiveFrom: null,
              effectiveTo: from,
            }),
            (error: unknown) => postgresCode(error) === "23514",
          );
          assert.equal(
            await countRules(admin, fixture.tenantA, fixture.yardOrder),
            0,
            "nenhuma linha invertida persistiu",
          );
          // controle positivo: a mesma escrita com a ordem certa (inclusive janela de duração zero) passa
          await insertArchivedWindowDirect(role.client, fixture, {
            recipientId: recipient.id,
            effectiveFrom: from,
            effectiveTo: from,
          });
          assert.equal(
            await countRules(admin, fixture.tenantA, fixture.yardOrder),
            1,
          );
          const checks = await admin.$queryRaw<
            Array<{ conname: string; definition: string }>
          >`
          SELECT conname, pg_get_constraintdef(oid, true) AS definition
          FROM pg_constraint
          WHERE conname = 'payout_rules_effective_order_check'
        `;
          assert.deepEqual(
            checks.map((row) => row.conname),
            ["payout_rules_effective_order_check"],
          );
          assert.equal(
            normalizeDefinition(checks[0]?.definition),
            normalizeDefinition(
              "CHECK (effective_to IS NULL OR effective_from IS NOT NULL AND effective_to >= effective_from)",
            ),
          );
        },
      );

      await t.test(
        "T-02 A-02 papel de runtime não apaga regra nem recebedor (sem DELETE físico)",
        async () => {
          const service = new PayoutService(
            new RlsPrismaPayoutRepository(role.client),
            () => new Date(),
            organizationScope,
          );
          const recipient = await createConfirmedRecipient(
            service,
            fixture.actorA,
            fixture.yardDelete,
          );
          const firstDraft = await service.createDraftRule(fixture.actorA, {
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            yardId: fixture.yardDelete,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "4",
            reason: "regra que não pode sumir",
          });
          const active = await service.activateDraftRule(
            fixture.actorA,
            firstDraft.id,
            { reason: "vigente" },
          );
          const pendingDraft = await service.createDraftRule(fixture.actorA, {
            effectiveFrom: "2026-01-01T00:00:00.000Z",
            yardId: fixture.yardDelete,
            scope: "YARD",
            recipientId: recipient.id,
            percentage: "5",
            reason: "rascunho que não pode sumir",
          });
          const loneRecipient = await service.createRecipient(fixture.actorA, { effectiveFrom: "2026-01-01T00:00:00Z",
            yardId: fixture.yardDelete,
            displayName: "Recebedor sem regra",
            paymentAccountRef: "conta-sintetica",
          });
          const rulesBefore = await snapshotRules(
            admin,
            fixture.tenantA,
            fixture.yardDelete,
          );
          const recipientsBefore = await countRecipients(
            admin,
            fixture.tenantA,
            fixture.yardDelete,
          );
          assert.equal(rulesBefore.length, 3);
          assert.equal(recipientsBefore, 2);

          for (const id of [active.id, firstDraft.id, pendingDraft.id]) {
            await assert.rejects(
              deleteDirect(role.client, fixture.tenantA, "payout_rules", id),
              (error: unknown) => isPhysicalDeleteRefusal(error),
              `DELETE da regra ${id} tinha de ser recusado`,
            );
          }
          await assert.rejects(
            deleteAllDirect(role.client, fixture.tenantA, "payout_rules"),
            (error: unknown) => isPhysicalDeleteRefusal(error),
          );
          for (const id of [loneRecipient.id, recipient.id]) {
            await assert.rejects(
              deleteDirect(role.client, fixture.tenantA, "payout_recipients", id),
              (error: unknown) => isPhysicalDeleteRefusal(error),
              `DELETE do recebedor ${id} tinha de ser recusado`,
            );
          }

          assert.deepEqual(
            await snapshotRules(admin, fixture.tenantA, fixture.yardDelete),
            rulesBefore,
          );
          assert.equal(
            await countRecipients(admin, fixture.tenantA, fixture.yardDelete),
            recipientsBefore,
          );

          const triggers = await admin.$queryRaw<
            Array<{ tgname: string; definition: string }>
          >`
          SELECT tgname, pg_get_triggerdef(oid, true) AS definition
          FROM pg_trigger
          WHERE tgname IN ('payout_rules_no_delete_trigger', 'payout_recipients_no_delete_trigger')
            AND NOT tgisinternal
          ORDER BY tgname
        `;
          assert.deepEqual(
            triggers.map((row) => ({
              tgname: row.tgname,
              definition: normalizeDefinition(row.definition),
            })),
            [
              {
                tgname: "payout_recipients_no_delete_trigger",
                definition: normalizeDefinition(
                  "CREATE TRIGGER payout_recipients_no_delete_trigger BEFORE DELETE ON payout_recipients FOR EACH ROW EXECUTE FUNCTION payout_guard_no_physical_delete()",
                ),
              },
              {
                tgname: "payout_rules_no_delete_trigger",
                definition: normalizeDefinition(
                  "CREATE TRIGGER payout_rules_no_delete_trigger BEFORE DELETE ON payout_rules FOR EACH ROW EXECUTE FUNCTION payout_guard_no_physical_delete()",
                ),
              },
            ],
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
  const yardRaceFirst = randomUUID();
  const yardRaceSwap = randomUUID();
  const yardOrder = randomUUID();
  const yardDelete = randomUUID();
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
  await db.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now()),($3::uuid,$4::uuid,'ORGANIZATION',$4::uuid,$4::uuid,now())", tenantA, userA, tenantB, userB);
  for (const [tenantId, userId] of [[tenantA, userA], [tenantB, userB]]) {
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  }
  const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantA);
  const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantB);
  await db.$executeRawUnsafe(
    `INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES
      ($1::uuid,$2::uuid,$13::uuid,'Pátio A','Endereço A'),
      ($3::uuid,$2::uuid,$13::uuid,'Pátio concorrência','Endereço C'),
      ($4::uuid,$2::uuid,$13::uuid,'Pátio integridade','Endereço I'),
      ($5::uuid,$2::uuid,$13::uuid,'Pátio aptidão','Endereço E'),
      ($6::uuid,$2::uuid,$13::uuid,'Pátio outro','Endereço O'),
      ($7::uuid,$8::uuid,$14::uuid,'Pátio B','Endereço B'),
      ($9::uuid,$2::uuid,$13::uuid,'Pátio corrida inicial','Endereço R1'),
      ($10::uuid,$2::uuid,$13::uuid,'Pátio corrida troca','Endereço R2'),
      ($11::uuid,$2::uuid,$13::uuid,'Pátio ordem de vigência','Endereço V'),
      ($12::uuid,$2::uuid,$13::uuid,'Pátio sem DELETE','Endereço D')`,
    yardA,
    tenantA,
    yardConcurrency,
    yardIntegrity,
    yardEligibility,
    yardOther,
    yardB,
    tenantB,
    yardRaceFirst,
    yardRaceSwap,
    yardOrder,
    yardDelete,
    branchA,
    branchB,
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
    yardRaceFirst,
    yardRaceSwap,
    yardOrder,
    yardDelete,
    actorA: { tenantId: tenantA, userId: userA } satisfies PayoutActor,
    actorB: { tenantId: tenantB, userId: userB } satisfies PayoutActor,
  };
}

async function createConfirmedRecipient(
  service: PayoutService,
  actor: PayoutActor,
  yardId: string,
) {
  const recipient = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z",
    yardId,
    displayName: `Recebedor ${yardId.slice(0, 8)}`,
    paymentAccountRef: "conta-sintetica",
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

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type EphemeralRole = Awaited<ReturnType<typeof createEphemeralRole>>;

/** Relógio que só anda para a frente (1 s por leitura), compartilhado pelos dois ativadores. */
function steppingClock(startMs: number): () => Date {
  let tick = 0;
  return () => new Date(startMs + ++tick * 1000);
}

/**
 * A-01/A-04: o ativador "atrasado" entra na transação, trava o próprio rascunho e PARA antes da trava de escopo
 * (barreira determinística por promessa). Enquanto ele espera, o outro ativador conclui a troca inteira. Solto,
 * o atrasado pega a trava e troca a versão que o outro acabou de criar. Se o instante da troca foi lido ANTES da
 * trava, ele é anterior ao `effective_from` da versão que arquiva: a vigência inverte (e, com ACTIVE prévia,
 * duas versões ficam vigentes no mesmo instante). Lido DENTRO da trava, as vigências ficam contíguas.
 */
async function runActivationRace(
  admin: PrismaClient,
  role: EphemeralRole,
  fixture: Fixture,
  yardId: string,
  options: { readonly withPriorActive: boolean; readonly clockStart: number },
) {
  const actor = fixture.actorA;
  const clock = steppingClock(options.clockStart);
  const service = new PayoutService(
    new RlsPrismaPayoutRepository(role.client),
    clock,
    organizationScope,
  );
  const recipient = await createConfirmedRecipient(service, actor, yardId);
  if (options.withPriorActive) {
    const prior = await service.createDraftRule(actor, {
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      yardId,
      scope: "YARD",
      recipientId: recipient.id,
      percentage: "1",
      reason: "vigente antes da corrida",
    });
    await service.activateDraftRule(actor, prior.id, { reason: "base" });
  }
  const draftLate = await service.createDraftRule(actor, {
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "3",
    reason: "ativador atrasado",
  });
  const draftEarly = await service.createDraftRule(actor, {
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "2",
    reason: "ativador que passa na frente",
  });

  let reportPaused!: () => void;
  let releasePaused!: () => void;
  const paused = new Promise<void>((resolve) => (reportPaused = resolve));
  const release = new Promise<void>((resolve) => (releasePaused = resolve));
  const lateService = new PayoutService(
    new RlsPrismaPayoutRepository(role.client, {
      async beforeActivationScopeLock() {
        reportPaused();
        await release;
      },
    }),
    clock,
    organizationScope,
  );
  const late = captureSettled(
    lateService.activateDraftRule(actor, draftLate.id, { reason: "troca atrasada" }),
  );
  let early: Awaited<ReturnType<typeof captureSettled<unknown>>>;
  try {
    await paused;
    early = await captureSettled(
      service.activateDraftRule(actor, draftEarly.id, { reason: "troca da frente" }),
    );
  } finally {
    releasePaused();
  }
  const outcomes = [early, await late];
  expectAllFulfilled(outcomes, "as duas ativações concorrentes");

  const rows = await snapshotRules(admin, fixture.tenantA, yardId);
  const versions = rows
    .filter((row) => row.version > 0)
    .sort((a, b) => a.version - b.version);
  const expectedVersions = options.withPriorActive ? [1, 2, 3] : [1, 2];
  assert.deepEqual(
    versions.map((row) => row.version),
    expectedVersions,
  );
  assert.equal(rows.filter((row) => row.status === "ACTIVE").length, 1);
  assert.equal(versions.at(-1)?.status, "ACTIVE");
  assert.equal(versions.at(-1)?.percentage, "3.000000", "a troca atrasada é a vigente no fim");
  assertSingleVigencyAtEveryInstant(versions);
}

function assertSingleVigencyAtEveryInstant(
  versions: ReadonlyArray<{
    version: number;
    effectiveFrom: string | null;
    effectiveTo: string | null;
  }>,
) {
  const windows = versions.map((row) => {
    assert.ok(row.effectiveFrom, `v${row.version} sem effective_from`);
    const from = Date.parse(row.effectiveFrom);
    const to = row.effectiveTo === null ? Number.POSITIVE_INFINITY : Date.parse(row.effectiveTo);
    assert.ok(
      to >= from,
      `v${row.version} com vigência invertida: ${row.effectiveFrom} → ${row.effectiveTo}`,
    );
    return { version: row.version, from, to };
  });
  const instants = new Set<number>();
  for (const window of windows) {
    for (const edge of [window.from, window.to]) {
      if (Number.isFinite(edge)) {
        instants.add(edge - 1);
        instants.add(edge);
        instants.add(edge + 1);
      }
    }
  }
  const start = Math.min(...windows.map((window) => window.from));
  for (const instant of [...instants].filter((value) => value >= start).sort((a, b) => a - b)) {
    const vigentes = windows
      .filter((window) => window.from <= instant && instant < window.to)
      .map((window) => `v${window.version}`);
    assert.equal(
      vigentes.length,
      1,
      `em ${new Date(instant).toISOString()} vigentes = [${vigentes.join(", ")}]`,
    );
  }
}

async function insertArchivedWindowDirect(
  client: PrismaClient,
  fixture: Fixture,
  input: { recipientId: string; effectiveFrom: Date | null; effectiveTo: Date | null },
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, fixture.tenantA);
    return tx.$executeRaw`
      INSERT INTO payout_rules
        (tenant_id, yard_id, scope, recipient_id, percentage, status, version, reason,
         effective_from, effective_to, created_by, updated_by)
      VALUES
        (${fixture.tenantA}::uuid, ${fixture.yardOrder}::uuid, 'YARD', ${input.recipientId}::uuid, 1,
         'ARCHIVED', 0, 'prova da ordem de vigência', ${input.effectiveFrom}::timestamptz,
         ${input.effectiveTo}::timestamptz, ${fixture.actorA.userId}::uuid, ${fixture.actorA.userId}::uuid)
    `;
  });
}

async function deleteDirect(
  client: PrismaClient,
  tenantId: string,
  table: "payout_rules" | "payout_recipients",
  id: string,
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE id = $1::uuid`, id);
  });
}

async function deleteAllDirect(
  client: PrismaClient,
  tenantId: string,
  table: "payout_rules" | "payout_recipients",
) {
  return client.$transaction(async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return tx.$executeRawUnsafe(`DELETE FROM "${table}"`);
  });
}

function isPhysicalDeleteRefusal(error: unknown): boolean {
  return String((error as { message?: unknown })?.message ?? error).includes(
    "payout_physical_delete_forbidden",
  );
}

async function countRules(db: PrismaClient, tenantId: string, yardId: string) {
  return db.payoutRule.count({ where: { tenant_id: tenantId, yard_id: yardId } });
}

async function countRecipients(db: PrismaClient, tenantId: string, yardId: string) {
  return db.payoutRecipient.count({ where: { tenant_id: tenantId, yard_id: yardId } });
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
