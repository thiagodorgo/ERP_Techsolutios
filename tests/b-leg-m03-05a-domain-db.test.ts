import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import type { IntentWriteScope } from "../src/modules/impound-payments/impound-payment.repository.js";
import type { ImpoundPaymentPorts } from "../src/modules/impound-payments/impound-payment.service.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M03-05a F4 — o BANCO da fatia 05a: a coluna de idempotência `client_action_id` em `impound_payment_intents` e as
// três tabelas de conexão (payment_connections, payment_connection_parties, payment_service_prices). Ambiente [DB]:
// Postgres descartável migrado. Semeadura e limpeza pela conexão administrativa (superusuário, como no CI), escopadas
// pelas organizações desta rodada; as leituras de RLS sob o papel efêmero do arnês (sem superusuário, sem bypass).
// Sem DATABASE_URL a suíte se declara pulada (no job `backend-postgres` isso derruba o job).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

function errorFacts(error: unknown): { sqlState?: string; constraint?: string } {
  const states: string[] = [];
  let constraint: string | undefined;
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    for (const key of ["originalCode", "code"]) {
      const code = record[key];
      if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && !code.startsWith("P")) states.push(code);
    }
    if (typeof record.constraint === "string") constraint ??= record.constraint;
    for (const key of ["cause", "meta", "driverAdapterError"]) walk(record[key], depth + 1);
  };
  walk(error, 0);
  const text = error instanceof Error ? error.message : String(error);
  constraint ??= /constraint "([^"]+)"/.exec(text)?.[1] ?? /constraint: Some\("?([a-z_]+)"?\)/.exec(text)?.[1];
  const fields = (error as { meta?: { target?: unknown; constraint?: unknown } })?.meta;
  if (!constraint && typeof fields?.constraint === "string") constraint = fields.constraint;
  return { sqlState: states[0] ?? /\b(2[0-9A-Z]{4})\b/.exec(text)?.[1], constraint };
}

async function expectViolation(promise: Promise<unknown>, sqlState: string, constraint: string, label: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const facts = errorFacts(error);
    assert.equal(facts.sqlState, sqlState, `${label}: SQLSTATE (${error instanceof Error ? error.message.slice(0, 300) : String(error)})`);
    assert.equal(facts.constraint, constraint, `${label}: restrição`);
    return;
  }
  assert.fail(`${label}: expected ${sqlState} ${constraint}, got insert ok`);
}

const METHODS = `ARRAY['pix','credit_card','debit_card']::text[]`;

if (!connectionString) {
  test("B-LEG-M03-05a b-leg-m03-05a-domain-db exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const [{ PrismaPg }, { PrismaClient }, rls] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@prisma/client"),
      import("../src/database/rls.js"),
    ]);
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    return { admin, role, rls, tenants: [] as string[], tariffIds: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      const ids = [...h.tenants];
      if (ids.length > 0) {
        // As partes do livro e a tarifa são imutáveis fora da limpeza do banco descartável.
        await h.admin.$transaction(async tx => {
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await tx.patioChargeOutbox.deleteMany({ where: { tenant_id: { in: ids } } });
          await tx.impoundPaymentLedgerPart.deleteMany({ where: { tenant_id: { in: ids } } });
          await tx.impoundPaymentLedger.deleteMany({ where: { tenant_id: { in: ids } } });
          await tx.billingProviderTariff.deleteMany({ where: { id: { in: h.tariffIds } } });
          const where = { tenant_id: { in: ids } };
          await tx.auditLog.deleteMany({ where });
          await tx.payoutAllocation.deleteMany({ where });
          await tx.payoutHold.deleteMany({ where });
          await tx.payoutCharge.deleteMany({ where });
          await tx.payoutRecipient.deleteMany({ where });
          await tx.platformPayoutShareRate.deleteMany({ where });
          await tx.tenantPayoutSetting.deleteMany({ where });
        });
        for (const table of [
          "payment_service_prices",
          "payment_connection_parties",
          "payment_connections",
          "impound_payment_refs",
          "impound_payment_intents",
          "provider_connections",
          "impound_processes",
          "yards",
          "branches",
          "financial_accounts",
          "jurisdiction_profiles",
          "user_access_scopes",
          "users",
        ]) {
          await h.admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, ids);
        }
        await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, ids);
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  // ---------------------------------------------------------------- semeadura (conexão administrativa)
  async function newTenant(h: Harness, tag: string): Promise<string> {
    const slug = `l0305a-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    h.tenants.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function newProcess(h: Harness, tenantId: string, yardId?: string): Promise<string> {
    return h.rls.withTenantRls(h.admin, tenantId, async (tx) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, ${`Perfil ${randomUUID().slice(0, 8)}`}, 'PUBLIC_AGREEMENT') RETURNING id
      `;
      const [proc] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head, yard_id)
        VALUES (${tenantId}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now() - interval '3 days', now(), 0, NULL, ${yardId ?? null}::uuid)
        RETURNING id
      `;
      return proc!.id;
    });
  }

  // Intenção carregando `created_by` e `client_action_id` (a cobertura nova da fatia 05a, M-06).
  async function insertIntentWithKey(
    client: PrismaClient | Prisma.TransactionClient,
    tenantId: string,
    processId: string,
    row: { createdBy?: string | null; clientActionId?: string | null; provider?: "stripe" | "asaas" } = {},
  ): Promise<Array<{ id: string }>> {
    const provider = row.provider ?? "asaas";
    const connectionId = await seedPaymentProviderConnection(client, tenantId, provider);
    return client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_payment_intents
         (tenant_id, process_id, status, amount, methods, payer_name, payer_document, provider, payment_connection_id, expires_at, settled_charge_ids, created_by, client_action_id)
       VALUES ($1::uuid, $2::uuid, 'pending', '350.00', ${METHODS}, 'Maria', '52998224725', $6, $3::uuid, now() + interval '1 day', '{}'::uuid[], $4::uuid, $5)
       RETURNING id`,
      tenantId,
      processId,
      connectionId,
      row.createdBy ?? null,
      row.clientActionId ?? null,
      provider,
    );
  }

  async function insertConnection(client: PrismaClient | Prisma.TransactionClient, tenantId: string, overrides: { provider?: string; scope?: string; methods?: string } = {}): Promise<Array<{ id: string }>> {
    return client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO payment_connections (tenant_id, provider, scope, active, methods) VALUES ($1::uuid, $2, $3, true, $4::text[]) RETURNING id`,
      tenantId,
      overrides.provider ?? "asaas",
      overrides.scope ?? "organization",
      overrides.methods ?? `{pix,credit_card,debit_card}`,
    );
  }

  async function insertParty(client: PrismaClient | Prisma.TransactionClient, tenantId: string, connectionId: string, memberTenantId: string): Promise<Array<{ id: string }>> {
    return client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO payment_connection_parties (tenant_id, connection_id, member_tenant_id) VALUES ($1::uuid, $2::uuid, $3::uuid) RETURNING id`,
      tenantId,
      connectionId,
      memberTenantId,
    );
  }

  async function insertPrice(client: PrismaClient | Prisma.TransactionClient, tenantId: string, connectionId: string | null): Promise<Array<{ id: string }>> {
    return client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO payment_service_prices (tenant_id, connection_id, service_code, currency, unit_amount, effective_from)
       VALUES ($1::uuid, $2::uuid, 'installment', 'BRL', 0.50, now() - interval '1 hour') RETURNING id`,
      tenantId,
      connectionId,
    );
  }

  test("T-02-db · idempotência: a UNIQUE parcial (tenant, created_by, client_action_id) amarra só ator E chave presentes; ator diferente não conflita", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "t02");
    const p1 = await newProcess(h, tenantId);
    const p2 = await newProcess(h, tenantId);
    const actorX = randomUUID();
    const [first] = await insertIntentWithKey(h.admin, tenantId, p1, { createdBy: actorX, clientActionId: "k1" });
    assert.ok(first?.id, "a primeira intenção com chave nasce");

    // A MESMA chave composta (tenant, ator, chave) reemitida em OUTRO processo → 23505 na UNIQUE parcial
    // `impound_payment_intents_actor_action_client_key` (a idempotência é GLOBAL, não por processo; no mesmo
    // processo a irmã live esbarraria antes no link aberto, que é cobertura da REC-01 e não desta fatia).
    await expectViolation(
      insertIntentWithKey(h.admin, tenantId, p2, { createdBy: actorX, clientActionId: "k1" }),
      "23505",
      "impound_payment_intents_actor_action_client_key",
      "mesma chave do ator reemitida em outro processo",
    );

    // Outro ator + mesma chave (em outro processo, sem irmã live) → chave composta distinta → nasce.
    const [second] = await insertIntentWithKey(h.admin, tenantId, p2, { createdBy: randomUUID(), clientActionId: "k1" });
    assert.ok(second?.id, "outro ator não pode esbarrar na chave do primeiro");

    // ator nulo (ou chave nula) NÃO é chave (índice parcial): duas linhas com chave igual e ator nulo convivem.
    const p3 = await newProcess(h, tenantId);
    const p4 = await newProcess(h, tenantId);
    await insertIntentWithKey(h.admin, tenantId, p3, { createdBy: null, clientActionId: "shared" });
    await insertIntentWithKey(h.admin, tenantId, p4, { createdBy: null, clientActionId: "shared" });
  });

  test("T-04-db / M-09 · reemissão HTTP recusa sem livro e retoma após rollback da fila", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "t04");
    const yardId = await h.rls.withTenantRls(h.admin, tenantId, async tx => {
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial T-04", code: "t04" } });
      const account = await tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Conta T-04" } });
      const yard = await tx.yard.create({
        data: {
          tenant_id: tenantId, branch_id: branch.id, name: "Pátio T-04", address: "Rua Sintética, 1",
          financial_account_id: account.id,
        },
      });
      return yard.id;
    });
    const processId = await newProcess(h, tenantId, yardId);
    const [first] = await insertIntentWithKey(h.admin, tenantId, processId, { provider: "stripe" });
    assert.ok(first);
    const external = "cs_" + randomUUID();
    const connectionId = await h.rls.withTenantRls(h.admin, tenantId, async tx => {
      const row = await tx.impoundPaymentIntent.update({
        where: { id: first.id }, data: { provider: "stripe", external_charge_id: external, methods: ["pix"] },
      });
      await tx.impoundPaymentRef.create({ data: {
        intent_id: row.id, tenant_id: tenantId, provider: "stripe", payment_connection_id: row.payment_connection_id,
        external_charge_id: external, watch: "open", next_check_at: new Date(),
      } });
      return row.payment_connection_id!;
    });
    const { RlsPrismaImpoundPaymentRepository } = await import("../src/modules/impound-payments/impound-payment-prisma.repository.js");
    const { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } = await import("../src/modules/impound-payments/impound-payment.service.js");
    class ReleaseFixture extends RlsPrismaImpoundPaymentRepository {
      override withProcessLock<T>(tenant: string, process: string, work: (scope: IntentWriteScope) => Promise<T>) {
        return super.withProcessLock(tenant, process, scope => work({
          ...scope,
          loadReleaseState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
          settleableDue: async () => ({ dueCents: 35000, currency: "BRL", overAccruedUnreconciled: false }),
          findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
        }));
      }
    }
    const repo = new ReleaseFixture(h.admin);
    const now = new Date();
    let providerStatus: "pending" | "cancelled" = "pending";
    let providerReads = 0;
    let cancellations = 0;
    const provider = {
      async getCharge(chargeId: string) {
        providerReads++;
        assert.equal(chargeId, external);
        return { status: providerStatus, paidCents: 0, raw: {} };
      },
      async cancelCharge(chargeId: string) {
        cancellations++;
        assert.equal(chargeId, external);
        assert.equal(providerStatus, "pending");
        providerStatus = "cancelled";
        return { chargeId, status: "cancelled" as const };
      },
    };
    const makeService = (ledgerInputs?: ImpoundPaymentPorts["ledgerInputs"]) => new ImpoundPaymentService(repo, {
      resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix", "credit_card"],
        account: { scope: "organization", ownerTenantId: tenantId, connectionId } }),
    }, { isEnabled: async () => true }, () => now, ORGANIZATION_SCOPE_READER, { get: async () => ({}) },
    ledgerInputs, undefined, undefined, async () => provider);
    let service = makeService();
    const snapshots = () => h.rls.withTenantRls(h.admin, tenantId, async tx => ({
      intents: await tx.impoundPaymentIntent.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      refs: await tx.impoundPaymentRef.findMany({ where: { tenant_id: tenantId }, orderBy: { intent_id: "asc" } }),
      ledgers: await tx.impoundPaymentLedger.findMany({ where: { tenant_id: tenantId },
        orderBy: { id: "asc" }, select: { id: true, intent_id: true, external_reference: true } }),
      parts: await tx.impoundPaymentLedgerPart.count({ where: { tenant_id: tenantId } }),
      outbox: await tx.patioChargeOutbox.findMany({ where: { tenant_id: tenantId },
        orderBy: { id: "asc" }, select: { ledger_id: true, reference: true, status: true } }),
      payouts: await tx.payoutCharge.findMany({ where: { tenant_id: tenantId }, select: { intent_id: true } }),
    }));
    const before = await snapshots();
    assert.equal(before.intents.length, 1);
    assert.equal(before.refs[0]?.watch, "open");
    assert.deepEqual({ ledgers: before.ledgers, parts: before.parts, outbox: before.outbox, payouts: before.payouts },
      { ledgers: [], parts: 0, outbox: [], payouts: [] });

    const [{ default: express }, { createImpoundPaymentRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/impound-payments/impound-payment.routes.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createImpoundPaymentRouter(async () => service));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      // A fila Prisma exige livro. A recusa deve anteceder qualquer efeito no Checkout.
      const { id: userId } = await h.admin.user.create({ data: {
        tenant_id: tenantId, name: "Operador sintético", email: `${tenantId}@example.invalid`, status: "active",
      } });
      const issue = () => fetch(
        `http://127.0.0.1:${port}/api/v1/impound-processes/${processId}/online-payment/reissue`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" },
          body: JSON.stringify({
            intentId: first.id,
            clientActionId: "t04",
            payerName: "Maria",
            payerDocument: "52998224725",
            methods: ["pix"],
          }),
        },
      );
      assert.equal(providerStatus, "pending");
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await issue();
        assert.equal(response.status, 422);
        const body = await response.json() as { error: { reason: string } };
        assert.equal(body.error.reason, "ledger_inputs_unset");
        assert.equal(providerStatus, "pending");
        assert.equal(providerReads, 0);
        assert.equal(cancellations, 0);
        assert.deepEqual(await snapshots(), before);
      }

      await h.admin.billingProviderConfig.upsert({
        where: { provider: "stripe" },
        create: { provider: "stripe", kind: "payment", environment: "sandbox" },
        update: {},
      });
      const effectiveFrom = new Date(Date.UTC(2001, 0, 1) + Math.floor(Math.random() * 750_000_000) * 1000);
      const tariff = await h.admin.billingProviderTariff.create({
        data: {
          provider: "stripe", currency: "BRL", payment_method: "pix", card_region: "not_applicable",
          installment_count: 0, fixed_fee_cents: 100, percentage_rate_micros: 0,
          calculation_rule: "gross_up_minimum_net_v1", effective_from: effectiveFrom,
        },
      });
      h.tariffIds.push(tariff.id);
      const managerAccountRef = "manager:t04";
      await h.rls.withTenantRls(h.admin, tenantId, async tx => {
        await tx.tenantPayoutSetting.create({ data: {
          tenant_id: tenantId, invoice_tax_rate: 20, municipal_tax_rate: 0, valid_from: effectiveFrom,
        } });
        const common = { tenant_id: tenantId, status: "ACTIVE", created_by: userId,
          updated_by: userId, effective_from: effectiveFrom };
        await tx.payoutRecipient.create({ data: {
          ...common, kind: "ORGANIZATION", display_name: "Gestora sintética",
          payment_account_ref: managerAccountRef, account_confirmed_at: effectiveFrom,
        } });
        await tx.payoutRecipient.create({ data: {
          ...common, kind: "PLATFORM", display_name: "Plataforma sintética",
        } });
        // A margem vem da taxa por empresa (platform_payout_share_rates), a mesma que o gatilho do repasse confere.
        await tx.platformPayoutShareRate.create({ data: {
          ...common, version: 1, rate_percent: "2.5", contract_approved_at: effectiveFrom,
          contract_approved_by: userId, reason: "Margem sintética T-04",
        } });
      });
      const plan = calculatePayoutPlan({
        serviceDueCents: 35_000n, gatewayFeeCents: 0n, invoiceRate: "20", municipalRate: "0",
        platformMarginRate: "2.5", yardActive: true, profileShares: [], rule: null,
      });
      const managerAmountCents = Number(plan.invoiceTaxCents);
      service = makeService({
        resolve: async ({ serviceDueCents, at }) => ({
          ok: true,
          payout: { yardActive: true, rule: null, plan },
          value: {
            yardId, serviceDueCents, platformMarginPercentage: "2.5",
            yardAmountCents: serviceDueCents - managerAmountCents, managerAmountCents,
            yardRecipientRef: "yard:t04", managerRecipientRef: managerAccountRef, platformRecipientRef: "PLATFORM_MARGIN",
            tariff: {
              id: tariff.id, provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable",
              installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
              calculationRule: "gross_up_minimum_net_v1", effectiveFrom, createdBy: null, createdAt: tariff.created_at,
            },
            chargeBusinessAt: at,
          },
        }),
      });

      // A primeira passagem valida sob savepoint. A segunda é o INSERT real após confirmar o cancelamento.
      const fault = `t04_outbox_${randomUUID().replace(/-/g, "")}`;
      const attempts = `${fault}_attempts`;
      // A sequência mantém a observação mesmo com o rollback da transação da rota.
      try {
        await h.admin.$executeRawUnsafe(`CREATE SEQUENCE ${attempts}`);
        await h.admin.$executeRawUnsafe(
          `CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $fn$
           BEGIN
             IF (SELECT count(*) FROM impound_payment_ledger_parts
                 WHERE tenant_id = NEW.tenant_id AND ledger_id = NEW.ledger_id) = 2 THEN
               IF nextval('${attempts}'::regclass) = 2 THEN
                 RAISE EXCEPTION 'T-04-OUTBOX-FAILURE';
               END IF;
             END IF;
             RETURN NEW;
           END $fn$`,
        );
        await h.admin.$executeRawUnsafe(
          `CREATE TRIGGER ${fault} BEFORE INSERT ON patio_charge_outbox FOR EACH ROW
           WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION ${fault}()`,
        );
        const failed = await issue();
        assert.equal(failed.status, 500);
        assert.deepEqual(await failed.json(), {
          error: { code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." },
        });
        const failureAttempts = await h.admin.$queryRawUnsafe<Array<{ last_value: bigint; is_called: boolean }>>(
          `SELECT last_value, is_called FROM ${attempts}`,
        );
        assert.deepEqual(failureAttempts, [{ last_value: 2n, is_called: true }],
          "a validação passa e o 500 acontece no segundo INSERT da fila após a gravação do livro completo");
      } finally {
        await h.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fault} ON patio_charge_outbox`);
        await h.admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fault}()`);
        await h.admin.$executeRawUnsafe(`DROP SEQUENCE IF EXISTS ${attempts}`);
      }
      assert.equal(providerStatus, "cancelled");
      assert.equal(cancellations, 1);
      assert.deepEqual(await snapshots(), {
        ...before,
        intents: [{ ...before.intents[0], status: "cancel_requested", cancel_reason: "cancel", updated_at: now, updated_by: userId }],
      });
      const { runImpoundPaymentExpiry } = await import("../src/modules/impound-payments/impound-payment.expiry.js");
      const recoveredAt = new Date(+now + 5 * 60_000);
      const recover = () => runImpoundPaymentExpiry({ repo, resolvePort: async () => provider }, tenantId, recoveredAt);
      await recover();
      await recover();
      assert.equal(cancellations, 1);
      const recovered = await snapshots();
      assert.ok(recovered.refs[0]!.updated_at >= before.refs[0]!.updated_at);
      assert.deepEqual(recovered, {
        ...before,
        intents: [{ ...before.intents[0], status: "cancelled", cancel_reason: "cancel", updated_at: recoveredAt, updated_by: userId }],
        refs: [{ ...before.refs[0], watch: "none", next_check_at: null, watch_until: null,
          updated_at: recovered.refs[0]!.updated_at }],
      });

      const retry = await issue();
      assert.equal(retry.status, 202);
      const replacement = await retry.json() as { intent: { id: string } };
      assert.notEqual(replacement.intent.id, first.id);
      const replay = await issue();
      assert.equal(replay.status, 202);
      assert.deepEqual(await replay.json(), replacement);
      const afterReplay = await snapshots();
      assert.equal(afterReplay.intents.length, 2);
      assert.ok(afterReplay.intents.some(row => row.id === replacement.intent.id &&
        row.status === "pending" && row.client_action_id === "t04"));
      assert.deepEqual(afterReplay.intents.find(row => row.id === first.id), recovered.intents[0]);
      assert.equal(afterReplay.refs.length, 2);
      assert.deepEqual(afterReplay.refs.find(ref => ref.intent_id === first.id), recovered.refs[0]);
      assert.ok(afterReplay.refs.some(ref => ref.intent_id === replacement.intent.id && ref.watch === "open"));
      assert.equal(afterReplay.ledgers.length, 1);
      const [ledger] = afterReplay.ledgers;
      assert.equal(ledger!.intent_id, replacement.intent.id);
      // Sem divisão pelo Stripe a taxa não é cobrada: o livro tem só as partes do pátio e da gestora.
      assert.equal(afterReplay.parts, 2);
      assert.deepEqual(afterReplay.payouts, [{ intent_id: replacement.intent.id }]);
      assert.deepEqual(afterReplay.outbox, [{
        ledger_id: ledger!.id, reference: ledger!.external_reference, status: "PENDING",
      }]);
      assert.equal(cancellations, 1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
  });

  test("T-03-db · concorrência de emissão: duas linhas com a mesma chave em corrida → uma vence; o índice traz o predicado parcial integral", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "t03");
    const actorX = randomUUID();

    const [defrow] = await h.admin.$queryRawUnsafe<Array<{ indexdef: string }>>(
      `SELECT pg_get_indexdef(i.indexrelid) AS indexdef
         FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
        WHERE c.relname = 'impound_payment_intents_actor_action_client_key'`,
    );
    const def = defrow!.indexdef;
    assert.match(def, /UNIQUE/, "o índice de idempotência é UNIQUE");
    assert.match(def, /tenant_id, created_by, client_action_id/, "a chave composta carrega organização, ator e chave do cliente");
    assert.match(def, /client_action_id IS NOT NULL/, "predicado parcial: chave presente");
    assert.match(def, /created_by IS NOT NULL/, "predicado parcial: ator presente");

    // A corrida EXIGE duas linhas crescentes da MESMA chave em processos DIFERENTES (mesmo processo esbarraria antes no link aberto).
    const p1 = await newProcess(h, tenantId);
    const p2 = await newProcess(h, tenantId);
    const results = await Promise.allSettled([
      insertIntentWithKey(h.admin, tenantId, p1, { createdBy: actorX, clientActionId: "k-race" }),
      insertIntentWithKey(h.admin, tenantId, p2, { createdBy: actorX, clientActionId: "k-race" }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1, "exatamente uma emissão concorrente vence");
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.deepEqual(errorFacts(rejected.reason), { sqlState: "23505", constraint: "impound_payment_intents_actor_action_client_key" });
  });

  test("T-05-db · isolamento multi-tenant por RLS nas três tabelas novas; acesso direto cruzado nega a escrita com 42501", async () => {
    const h = await harness();
    const tenantA = await newTenant(h, "t05a");
    const tenantB = await newTenant(h, "t05b");
    const roleClient = h.role.client as PrismaClient;

    const [connA] = await insertConnection(h.admin, tenantA);
    await insertParty(h.admin, tenantA, connA!.id, tenantA);
    await insertPrice(h.admin, tenantA, connA!.id);

    const counts = async (table: string, tenant: string, ids: string[]) =>
      h.rls.withTenantRls(roleClient, tenant, (tx) =>
        tx.$queryRawUnsafe<Array<{ n: number }>>(
          `SELECT count(*)::int AS n FROM ${table} WHERE id = ANY($1::uuid[])`, ids,
        ),
      );

    const connIds = [connA!.id];
    assert.equal((await counts("payment_connections", tenantA, connIds))[0]!.n, 1, "A vê a própria conexão sob o papel sem bypass");
    assert.equal((await counts("payment_connections", tenantB, connIds))[0]!.n, 0, "a política deixou B ver a conexão de A");

    const [partyId] = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM payment_connection_parties WHERE tenant_id = $1::uuid`, tenantA,
    );
    assert.equal((await counts("payment_connection_parties", tenantB, [partyId!.id]))[0]!.n, 0, "B viu a parte de A");
    assert.equal((await counts("payment_connection_parties", tenantA, [partyId!.id]))[0]!.n, 1, "A vê a própria parte");

    const [priceId] = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM payment_service_prices WHERE tenant_id = $1::uuid`, tenantA,
    );
    assert.equal((await counts("payment_service_prices", tenantB, [priceId!.id]))[0]!.n, 0, "B viu o preço de A");
    assert.equal((await counts("payment_service_prices", tenantA, [priceId!.id]))[0]!.n, 1, "A vê o próprio preço");

    // Escrita cruzada: sob o contexto de B, uma conexão com o tenant_id de A → 42501 (viola WITH CHECK da política).
    let writeOutcome = "insert ok";
    try {
      await h.rls.withTenantRls(roleClient, tenantB, (tx) => insertConnection(tx, tenantA));
    } catch (error) {
      writeOutcome = errorFacts(error).sqlState ?? "erro sem SQLSTATE";
    }
    assert.equal(writeOutcome, "42501", "B gravou conexão com o tenant_id de A");
  });

  test("T-06-db · catálogo e RLS: ENABLE + FORCE e a política de isolamento íntegra nas três tabelas novas", async () => {
    const h = await harness();
    const catalog = await h.admin.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = c.relname || '_tenant_isolation') AS policies
         FROM pg_class c
        WHERE c.oid IN ('public.payment_connections'::regclass, 'public.payment_connection_parties'::regclass, 'public.payment_service_prices'::regclass)
        ORDER BY c.relname`,
    );
    assert.deepEqual(
      catalog.map((row) => [row.relname, row.relrowsecurity, row.relforcerowsecurity, row.policies]),
      [
        ["payment_connection_parties", true, true, 1],
        ["payment_connections", true, true, 1],
        ["payment_service_prices", true, true, 1],
      ],
      "cada tabela nova tem RLS ativo e forçado com exatamente a política de isolamento",
    );

    const quals = await h.admin.$queryRawUnsafe<Array<{ relname: string; qual: string; withcheck: string }>>(
      `SELECT c.relname,
              pg_get_expr(p.polqual, p.polrelid) AS qual,
              pg_get_expr(p.polwithcheck, p.polrelid) AS withcheck
         FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE c.oid IN ('public.payment_connections'::regclass, 'public.payment_connection_parties'::regclass, 'public.payment_service_prices'::regclass)
        ORDER BY c.relname`,
    );
    assert.equal(quals.length, 3, "as três políticas existem");
    for (const row of quals) {
      for (const expr of [row.qual, row.withcheck]) {
        assert.match(expr, /tenant_id\s*=\s*\(?\s*NULLIF/, `${row.relname}: predicado de isolamento faltando`);
        assert.match(expr, /app\.current_tenant_id/, `${row.relname}: o contexto do tenant não é o GUC canonical`);
      }
    }
  });
}