import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaImpoundLedgerInputs } from "../src/modules/impound-payments/impound-payment-ledger-inputs.prisma.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { RlsPrismaPayoutLedgerReader } from "../src/modules/payouts/payout-ledger.prisma.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

// B-LEG-M03-05 — fatia 05b-1-R2 (emenda 05b-R2-2112): o POST real da cobrança on-line grava o RETRATO DO LIVRO
// (`impound_payment_ledgers` + partes + linha de `patio_charge_outbox`) no MESMO `tx` da intenção e da referência, SÓ com
// um meio. Com 2 ou 3 meios a recusa é a da main (422 channel_disabled, porta não chamada, nada gravado): a
// PERGUNTA-DONO-05b-1 segue aberta e nada aqui escolhe a cardinalidade. A MESMA cadeia do `createApp` (JSON, ator, portão de
// módulo, router de cobrança on-line, conferida contra `src/app.ts` no início) com JWT, módulo de pátio
// ligado e o serviço montado sobre o papel efêmero NOSUPERUSER NOBYPASSRLS; semeadura, gatilho de falha e contagens pela
// conexão privilegiada do teste.

const connectionString = process.env.DATABASE_URL;

const ROUTE_PERMISSIONS = ["impound_payments:read", "charging:online_payment", "screen:impound_online_payment"] as const;
const LEDGER_TABLES = [
  "impound_payment_intents",
  "impound_payment_refs",
  "impound_payment_ledgers",
  "impound_payment_ledger_parts",
  "patio_charge_outbox",
] as const;

if (!connectionString) {
  test("B-LEG-M03-05b livro na rota durável exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("B-LEG-M03-05b-1-R2 · livro na rota durável, um meio só (Postgres, papel sem bypass)", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    // Conexões para os 20 pedidos simultâneos do CA-04 esperarem pela trava do processo, e não pela fila de conexões.
    const role = await createEphemeralRole(admin, connectionString, url => createPrismaClient(url, { max: 24 }));
    const tenants: string[] = [];
    const tariffIds: string[] = [];
    const marca = randomUUID().slice(0, 8);
    const triggerFunction = `t8_falha_${marca}`;
    const triggerName = `t8_falha_${marca}`;
    let server: Server | undefined;
    try {
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      (globalThis as { prisma?: unknown }).prisma = role.client;

      const [{ createImpoundPaymentRouter }, { attachAuthenticatedActor }, { createModuleGate }, { default: express }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, { ROLE_PERMISSIONS }, paymentService, types] =
        await Promise.all([
          import("../src/modules/impound-payments/index.js"),
          import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
          import("../src/modules/navigation/module-gate.middleware.js"),
          import("express"),
          import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
          import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
          import("../src/modules/core-saas/repositories/index.js"),
          import("../src/modules/auth/index.js"),
          import("../src/modules/core-saas/permissions/catalog.js"),
          import("../src/modules/impound-payments/impound-payment.service.js"),
          import("../src/modules/impound-payments/impound-payment.types.js"),
        ]);

      const permissionRows = await admin.$queryRawUnsafe<Array<{ id: string; key: string }>>(
        "SELECT id, key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key",
        [...ROUTE_PERMISSIONS],
      );
      assert.deepEqual(permissionRows.map((row) => row.key), [...ROUTE_PERMISSIONS].sort(), "as 3 permissões da rota existem no banco");
      const grants = ROLE_PERMISSIONS as Record<string, readonly string[]>;

      // ------------------------------------------------------------------ tarifa pix fixa 100 e 0% (global, só deste teste)
      await admin.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment", environment: "sandbox" }, update: {} });
      // Sempre no passado (2001 a 2024): tarifa que ainda não começou é recusada pelo livro.
      const effectiveFrom = new Date(Date.UTC(2001, 0, 1) + Math.floor(Math.random() * 750_000_000) * 1000);
      const [tariffRow] = await admin.$queryRawUnsafe<Array<{ id: string; created_at: Date }>>(
        `INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
         VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', $1) RETURNING id, created_at`,
        effectiveFrom,
      );
      tariffIds.push(tariffRow!.id);
      const tariff = {
        id: tariffRow!.id,
        provider: "stripe" as const,
        currency: "BRL" as const,
        paymentMethod: "pix" as const,
        cardRegion: "not_applicable" as const,
        installmentCount: 0,
        fixedFeeCents: 100,
        percentageRateMicros: 0,
        calculationRule: "gross_up_minimum_net_v1" as const,
        effectiveFrom,
        createdBy: null,
        createdAt: tariffRow!.created_at,
      };

      // ------------------------------------------------------------------ semeadura (conexão privilegiada)
      const connections = new Map<string, string>();
      type Tenant = { id: string; ownerId: string; profileId: string; roles: Map<string, string> };
      const newTenant = async (label: string): Promise<Tenant> => {
        const tenant = await admin.tenant.create({ data: { name: `M0305b ${label} ${marca}`, slug: `m0305b-${label}-${marca}`, modules: ["patios"] } });
        tenants.push(tenant.id);
        connections.set(tenant.id, await seedPaymentProviderConnection(admin, tenant.id, "stripe"));
        const owner = await admin.user.create({ data: { tenant_id: tenant.id, name: `M0305b dono ${label}`, email: `m0305b-dono-${label}-${marca}@example.com` } });
        const [profile] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
          tenant.id,
          `Perfil ${label} ${marca}`,
        );
        return { id: tenant.id, ownerId: owner.id, profileId: profile!.id, roles: new Map() };
      };
      // O papel da própria organização, com as permissões da rota que o CATÁLOGO (`ROLE_PERMISSIONS`) dá a ele: o conjunto
      // de quem passa no RBAC é GERADO do catálogo, nunca escrito à mão (CA-05B-3).
      const roleOf = async (tenant: Tenant, key: string): Promise<string> => {
        const cached = tenant.roles.get(key);
        if (cached) return cached;
        const [row] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id",
          tenant.id,
          key,
          `Papel ${key}`,
        );
        for (const permission of permissionRows) {
          if ((grants[key] ?? []).includes(permission.key)) {
            await admin.$executeRawUnsafe("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)", row!.id, permission.id);
          }
        }
        tenant.roles.set(key, row!.id);
        return row!.id;
      };
      const newBranch = async (tenantId: string, code: string) =>
        (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id", tenantId, `Filial ${code}`, `${code}-${marca}`))[0]!.id;
      const newYard = async (tenantId: string, branchId: string, label: string) => {
        const account = await admin.financialAccount.create({ data: { tenant_id: tenantId, name: `Conta ${label} ${marca}` } });
        const [yard] = await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id)
          VALUES (${tenantId}::uuid, ${branchId}::uuid, ${`Pátio ${label} ${marca}`}, 'Rua Sintética, 1', ${account.id}::uuid)
          RETURNING id
        `;
        return yard!.id;
      };
      // Processo em liberação STANDARD com uma remoção de R$ 100,00: devido 10_000 centavos (CA-05B-1).
      const newProcess = async (tenant: Tenant, yardId: string | null) => {
        const [proc] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
          `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head, yard_id)
           VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now() - interval '3 days', now(), 0, NULL, $3::uuid) RETURNING id`,
          tenant.id,
          tenant.profileId,
          yardId,
        );
        await admin.$executeRawUnsafe("INSERT INTO impound_releases (tenant_id, process_id) VALUES ($1::uuid, $2::uuid)", tenant.id, proc!.id);
        await admin.$executeRawUnsafe(
          "INSERT INTO process_charges (tenant_id, process_id, kind, unit_amount, total_amount) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 100, 100)",
          tenant.id,
          proc!.id,
        );
        return proc!.id;
      };
      type Scope = { scope: "ORGANIZATION" } | { scope: "YARD"; yardId: string };
      const newActor = async (tenant: Tenant, label: string, roleKey: string, scope: Scope) => {
        const user = await admin.user.create({
          data: { tenant_id: tenant.id, name: `M0305b ${label}`, email: `m0305b-${label}-${randomUUID().slice(0, 8)}@example.com` },
        });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: await roleOf(tenant, roleKey) } });
        await admin.userAccessScope.create({
          data: {
            tenant_id: tenant.id,
            user_id: user.id,
            scope_type: scope.scope,
            yard_id: scope.scope === "YARD" ? scope.yardId : null,
            created_by: tenant.ownerId,
            updated_by: tenant.ownerId,
          },
        });
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: [roleKey] as never });
        return { userId: user.id, token };
      };

      const counts = async (tenantId: string) =>
        Object.fromEntries(
          await Promise.all(
            LEDGER_TABLES.map(async (table) => {
              const [row] = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
              return [table, row!.n] as const;
            }),
          ),
        );

      // ------------------------------------------------------------------ portas do serviço (canal aberto, conta da organização)
      const portCalls: Array<{ method: string; tenantId: string; yardId: string; processId: string; serviceDueCents: number }> = [];
      // Porta de entradas ABERTA e pronta para QUALQUER meio (CA-05B-6): devolve Y 8_000, R = devido − 8_000, margem "2.5" e a
      // tarifa pix fixa 100. O caminho feliz de reemissão usa o resolvedor Prisma com as vigências semeadas.
      let platformRecipientRef: string | undefined;
      // A taxa só entra na cobrança com a divisão pelo Stripe (D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE).
      let hasPlatformSplit = false;
      let useRuntimeInputs = false;
      let payout: { yardActive: boolean; rule: null; plan: ReturnType<typeof calculatePayoutPlan> } | undefined;
      const ledgerInputs = {
        async resolve(input: { tenantId: string; yardId: string; processId: string; serviceDueCents: number; method: string; at: Date }) {
          portCalls.push({ method: input.method, tenantId: input.tenantId, yardId: input.yardId, processId: input.processId, serviceDueCents: input.serviceDueCents });
          return {
            ok: true as const,
            payout,
            value: {
              yardId: input.yardId,
              serviceDueCents: input.serviceDueCents,
              platformMarginPercentage: "2.5",
              yardAmountCents: 8_000,
              managerAmountCents: input.serviceDueCents - 8_000,
              yardRecipientRef: "yard:server",
              managerRecipientRef: "manager:server",
              platformRecipientRef,
              hasPlatformSplit,
              tariff,
              chargeBusinessAt: input.at,
            },
          };
        },
      };
      const providerCalls: string[] = [];
      let providerConfirms = false;
      let connectionOwner: string | undefined;
      let checkoutCancelled = false;
      const scoped = await paymentService.buildPrismaImpoundPaymentService(role.client as never, {
        connections: {
          resolve: async (tenantId: string) => ({
            ok: true as const,
            account: { scope: "organization" as const, connectionId: connections.get(connectionOwner ?? tenantId)!, ownerTenantId: connectionOwner ?? tenantId },
            provider: "stripe",
            methods: types.PAYMENT_METHODS,
          }),
        } as never,
        gate: { isEnabled: async () => true },
        ledgerInputsInTransaction: tx => ({
          resolve: input => useRuntimeInputs ? createPrismaImpoundLedgerInputs(tx).resolve(input) : ledgerInputs.resolve(input),
        }),
        resolveCancellation: async () => ({
          getCharge: async id => {
            providerCalls.push("get:" + id);
            return { status: checkoutCancelled ? "cancelled" : "pending", paidCents: 0, raw: {} };
          },
          cancelCharge: async id => {
            providerCalls.push("cancel:" + id);
            checkoutCancelled = providerConfirms;
            return { chargeId: id, status: checkoutCancelled ? "cancelled" : "pending" };
          },
        }),
      });

      const coreService = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          admin,
          new repositories.TenantRepository(admin),
          new repositories.UserRepository(admin),
          new repositories.RoleRepository(admin),
          new repositories.UserRoleRepository(admin),
          new repositories.AuditLogRepository(admin),
        ),
      );
      // `src/app.ts` monta o router de cobrança on-line sem resolvedor injetado (guarda T-F01-COMPOSE): o teste reproduz a
      // MESMA cadeia — JSON, ator + portão de módulo em /api/v1, ator + router — trocando só o resolvedor pelo serviço sobre o
      // papel sem bypass. A rota de pagamento usa o parser estrito, assim como as outras rotas fora do POST de gestores.
      const appSource = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
      for (const line of [
        'const strictJson = express.json({ limit: "2mb" });',
        'return (isGroupManagerPost ? groupManagerJson : strictJson)(request, response, next);',
        'app.use("/api/v1", attachAuthenticatedActor(), createModuleGate(service));',
        'app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter());',
      ]) {
        assert.equal(appSource.split(line).length - 1, 1, `src/app.ts mudou a cadeia replicada: ${line}`);
      }
      const app = express();
      app.use(express.json({ limit: "2mb" }));
      app.use("/api/v1", attachAuthenticatedActor(), createModuleGate(coreService));
      app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter(async () => scoped));
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const post = async (token: string, processId: string, body: Record<string, unknown>, reissue = false) => {
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/online-payment${reissue ? "/reissue" : ""}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, text, body: JSON.parse(text) as { intent?: { id?: string }; error?: { reason?: string } } };
      };
      const PAYER = { payerName: "Maria da Silva", payerDocument: "529.982.247-25" };
      const PIX = { ...PAYER, methods: ["pix"] };

      const t1 = await newTenant("t1");
      const branchX = await newBranch(t1.id, "X");
      const yardA = await newYard(t1.id, branchX, "A");
      const yardB = await newYard(t1.id, branchX, "B");

      await t.test("T-M05-11-MARGEM-INTERNA POST recusa destino externo sem gravar intent, ref, livro, partes ou outbox", async () => {
        const processId = await newProcess(t1, yardA);
        const actor = await newActor(t1, "gestor-margem", "manager", { scope: "YARD", yardId: yardA });
        const before = await counts(t1.id);
        platformRecipientRef = "acct_external";
        hasPlatformSplit = true;
        try {
          const response = await post(actor.token, processId, PIX);
          assert.equal(response.status, 422, response.text);
          assert.equal(response.body.error?.reason, "platform_margin_external_destination");
          assert.deepEqual(await counts(t1.id), before);
        } finally {
          platformRecipientRef = undefined;
          hasPlatformSplit = false;
        }
      });

      // ------------------------------------------------------------------ CA-05B-1
      await t.test("T-SERP-06 POST real grava o livro com a tarifa por cima (10_000 + 100 = 10_100) e, sem divisão, não cobra a taxa", async () => {
        const processId = await newProcess(t1, yardA);
        const actor = await newActor(t1, "gestor-a", "manager", { scope: "YARD", yardId: yardA });
        portCalls.length = 0;
        const response = await post(actor.token, processId, PIX);
        assert.equal(response.status, 202, response.text);
        const intentId = response.body.intent?.id;
        assert.ok(intentId, "a resposta traz a intenção");
        assert.deepEqual(portCalls, [{ method: "pix", tenantId: t1.id, yardId: yardA, processId, serviceDueCents: 10_000 }], "a porta é chamada uma vez, com o devido e o pátio do servidor");

        const ledgers = await admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `SELECT yard_id, operation, status, provider, currency, service_due_cents, platform_margin_rate_micros::text AS margin_micros, platform_margin_cents,
                  provider_fee_cents, amount_cents, tariff_id, tariff_payment_method, created_by, external_reference
             FROM impound_payment_ledgers WHERE tenant_id = $1::uuid AND intent_id = $2::uuid`,
          t1.id,
          intentId,
        );
        assert.equal(ledgers.length, 1, "um retrato do livro para a intenção de um meio");
        const ledger = ledgers[0]!;
        assert.deepEqual(
          {
            yard_id: ledger.yard_id,
            operation: ledger.operation,
            status: ledger.status,
            provider: ledger.provider,
            currency: ledger.currency,
            service_due_cents: ledger.service_due_cents,
            margin_micros: ledger.margin_micros,
            platform_margin_cents: ledger.platform_margin_cents,
            provider_fee_cents: ledger.provider_fee_cents,
            amount_cents: ledger.amount_cents,
            tariff_id: ledger.tariff_id,
            tariff_payment_method: ledger.tariff_payment_method,
            created_by: ledger.created_by,
          },
          {
            yard_id: yardA,
            operation: "charge:pix",
            status: "PENDING",
            provider: "stripe",
            currency: "BRL",
            service_due_cents: 10_000,
            margin_micros: "0",
            platform_margin_cents: 0,
            provider_fee_cents: 100,
            amount_cents: 10_100,
            tariff_id: tariff.id,
            tariff_payment_method: "pix",
            created_by: actor.userId,
          },
        );
        const parts = await admin.$queryRawUnsafe<Array<{ kind: string; amount_cents: number; recipient_ref: string }>>(
          `SELECT p.kind, p.amount_cents, p.recipient_ref FROM impound_payment_ledger_parts p
             JOIN impound_payment_ledgers l ON l.tenant_id = p.tenant_id AND l.id = p.ledger_id
            WHERE l.tenant_id = $1::uuid AND l.intent_id = $2::uuid ORDER BY p.kind`,
          t1.id,
          intentId,
        );
        assert.deepEqual(parts, [
          { kind: "MANAGER", amount_cents: 2_000, recipient_ref: "manager:server" },
          { kind: "YARD", amount_cents: 8_000, recipient_ref: "yard:server" },
        ]);
        const outbox = await admin.$queryRawUnsafe<Array<{ kind: string; status: string; reference: string }>>(
          `SELECT o.kind, o.status, o.reference FROM patio_charge_outbox o
             JOIN impound_payment_ledgers l ON l.tenant_id = o.tenant_id AND l.id = o.ledger_id
            WHERE l.tenant_id = $1::uuid AND l.intent_id = $2::uuid`,
          t1.id,
          intentId,
        );
        assert.deepEqual(outbox, [{ kind: "patio_charge_create", status: "PENDING", reference: ledger.external_reference }], "uma linha de fila, ligada ao livro");
        const intents = await admin.$queryRawUnsafe<Array<{ amount: string; methods: string[] }>>(
          "SELECT amount::text AS amount, methods FROM impound_payment_intents WHERE tenant_id = $1::uuid AND id = $2::uuid",
          t1.id,
          intentId,
        );
        assert.deepEqual(intents, [{ amount: "100.00", methods: ["pix"] }], "a intenção guarda o devido e o meio, sem a tarifa");
      });

      // ------------------------------------------------------------------ CA-05B-6
      await t.test("T-SERP-06M POST real com 2 ou 3 meios: 422 channel_disabled, porta não chamada e nenhuma linha em 5 tabelas", async () => {
        const actor = await newActor(t1, "gestor-org", "manager", { scope: "ORGANIZATION" });
        const two = await newProcess(t1, yardA);
        const three = await newProcess(t1, yardB);
        portCalls.length = 0;
        const before = await counts(t1.id);
        const results = {
          doisMeios: await post(actor.token, two, { ...PAYER, methods: ["pix", "credit_card"] }),
          semMeios: await post(actor.token, three, PAYER),
        };
        assert.deepEqual(
          Object.fromEntries(Object.entries(results).map(([key, value]) => [key, `${value.status} ${value.body.error?.reason}`])),
          { doisMeios: "422 channel_disabled", semMeios: "422 channel_disabled" },
          JSON.stringify(results),
        );
        assert.equal(portCalls.length, 0, "a porta de entradas não é chamada com 2 ou 3 meios");
        assert.deepEqual(await counts(t1.id), before, "nenhuma linha nova nas 5 tabelas");
      });

      // ------------------------------------------------------------------ CA-05B-2
      await t.test("T-SERP-08 falha na 2ª parte do livro: 500 e nenhuma linha em 5 tabelas", async () => {
        const t8 = await newTenant("t8");
        const yard8 = await newYard(t8.id, await newBranch(t8.id, "T8"), "T8");
        const processId = await newProcess(t8, yard8);
        const actor = await newActor(t8, "gestor-t8", "manager", { scope: "YARD", yardId: yard8 });
        const zero = Object.fromEntries(LEDGER_TABLES.map((table) => [table, 0]));
        const before = await counts(t8.id);
        assert.deepEqual(before, zero);
        await admin.$executeRawUnsafe(
          `CREATE FUNCTION ${triggerFunction}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'T8-FALHA-INJETADA'; END $fn$`,
        );
        try {
          await admin.$executeRawUnsafe(
            `CREATE TRIGGER ${triggerName} BEFORE INSERT ON impound_payment_ledger_parts FOR EACH ROW
               WHEN (NEW.tenant_id = '${t8.id}'::uuid AND NEW.kind = 'MANAGER') EXECUTE FUNCTION ${triggerFunction}()`,
          );
          const failed = await post(actor.token, processId, PIX);
          assert.equal(failed.status, 500, failed.text);
          assert.doesNotMatch(failed.text, /T8-FALHA-INJETADA|impound_payment_ledger_parts/);
          assert.deepEqual(await counts(t8.id), before, "nenhuma linha nas 5 tabelas depois da falha");
        } finally {
          await admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON impound_payment_ledger_parts`);
          await admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${triggerFunction}()`);
        }
        // Controle positivo: o MESMO pedido, sem o gatilho, grava tudo (partes YARD e MANAGER; sem divisão não há parte da plataforma).
        const ok = await post(actor.token, processId, PIX);
        assert.equal(ok.status, 202, ok.text);
        assert.deepEqual(await counts(t8.id), {
          impound_payment_intents: 1,
          impound_payment_refs: 1,
          impound_payment_ledgers: 1,
          impound_payment_ledger_parts: 2,
          patio_charge_outbox: 1,
        });
      });

      await t.test("T-26-db / T-MARGEM-FONTE-db · POST sem margem recusa e zero aprovado permite registrar pátio inativo", async () => {
        const tenant = await newTenant("inactive-yard");
        const yardId = await newYard(tenant.id, await newBranch(tenant.id, "Inactive"), "Inactive");
        await admin.yard.update({ where: { id: yardId }, data: { active: false } });
        const processId = await newProcess(tenant, yardId);
        const actor = await newActor(tenant, "gestor-inativo", "manager", { scope: "ORGANIZATION" });
        const confirmation = {
          tenant_id: tenant.id, status: "ACTIVE", account_confirmed_at: effectiveFrom,
          created_by: tenant.ownerId, updated_by: tenant.ownerId, effective_from: effectiveFrom,
        };
        await admin.payoutRecipient.create({ data: {
          ...confirmation, kind: "ORGANIZATION", display_name: "Gestora", payment_account_ref: "manager:inactive",
        } });
        const partner = await admin.payoutRecipient.create({ data: {
          ...confirmation, kind: "YARD", yard_id: yardId, display_name: "Pátio", payment_account_ref: "yard:inactive",
        } });
        const rule = await admin.payoutRule.create({ data: {
          tenant_id: tenant.id, yard_id: yardId, scope: "YARD", recipient_id: partner.id,
          percentage: 80, status: "ACTIVE", version: 1, effective_from: effectiveFrom,
          reason: "Regra de teste", confirmed_by: tenant.ownerId, confirmed_at: effectiveFrom,
          created_by: tenant.ownerId, updated_by: tenant.ownerId,
        } });
        await admin.tenantPayoutSetting.create({ data: {
          tenant_id: tenant.id, invoice_tax_rate: 5, municipal_tax_rate: 2, valid_from: effectiveFrom,
        } });
        const where = { tenant_id: tenant.id, process_id: processId };
        const payoutCounts = () => Promise.all([
          admin.payoutCharge.count({ where }), admin.payoutAllocation.count({ where }), admin.payoutHold.count({ where }),
        ]);
        const issue = async () => {
          useRuntimeInputs = true;
          try {
            return await post(actor.token, processId, PIX);
          } finally {
            useRuntimeInputs = false;
          }
        };
        const missingMargin = await issue();
        assert.equal(missingMargin.status, 422, missingMargin.text);
        assert.equal(missingMargin.body.error?.reason, "platform_margin_not_configured");
        assert.deepEqual(await counts(tenant.id), Object.fromEntries(LEDGER_TABLES.map(table => [table, 0])));
        assert.deepEqual(await payoutCounts(), [0, 0, 0]);
        await admin.platformPayoutShareRate.create({ data: {
          tenant_id: tenant.id, status: "ACTIVE", version: 1, rate_percent: 0,
          effective_from: effectiveFrom, contract_approved_at: effectiveFrom, contract_approved_by: tenant.ownerId,
          created_by: tenant.ownerId, updated_by: tenant.ownerId, reason: "Margem zero aprovada no teste",
        } });
        const trigger = `t26_inactive_outbox_${marca}`;
        await admin.$executeRawUnsafe(
          `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $fn$
           BEGIN
             IF EXISTS (
               SELECT 1 FROM impound_payment_ledgers l
               JOIN payout_charges p ON p.tenant_id = l.tenant_id AND p.intent_id = l.intent_id
               JOIN payout_holds h ON h.tenant_id = p.tenant_id AND h.charge_id = p.id
               WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.ledger_id
                 AND NOT p.yard_active AND h.reason = 'YARD_INACTIVE'
             ) THEN
               RAISE EXCEPTION 'T-26-INACTIVE-OUTBOX-FALHA-INJETADA';
             END IF;
             RETURN NEW;
           END $fn$`,
        );
        try {
          await admin.$executeRawUnsafe(
            `CREATE TRIGGER ${trigger} BEFORE INSERT ON patio_charge_outbox FOR EACH ROW
               WHEN (NEW.tenant_id = '${tenant.id}'::uuid) EXECUTE FUNCTION ${trigger}()`,
          );
          const failed = await issue();
          assert.equal(failed.status, 500, failed.text);
          assert.deepEqual(failed.body, {
            error: { code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." },
          });
          assert.deepEqual(await counts(tenant.id), Object.fromEntries(LEDGER_TABLES.map(table => [table, 0])));
          assert.deepEqual(await payoutCounts(), [0, 0, 0]);
        } finally {
          await admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON patio_charge_outbox`);
          await admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${trigger}()`);
        }
        const success = await issue();
        assert.equal(success.status, 202, success.text);
        assert.ok(success.body.intent?.id);
        const [charge, allocations, holds] = await Promise.all([
          admin.payoutCharge.findFirstOrThrow({ where }),
          admin.payoutAllocation.findMany({ where }),
          admin.payoutHold.findMany({ where }),
        ]);
        assert.deepEqual([charge.intent_id, charge.yard_active, charge.rule_id], [success.body.intent.id, false, rule.id]);
        assert.deepEqual(allocations.map(part => [part.kind, part.amount.toFixed(2)]), [["RESIDUAL", "7.00"]]);
        assert.deepEqual(holds.map(hold => [hold.due_recipient_id, hold.reason, hold.amount.toFixed(2)]), [
          [partner.id, "YARD_INACTIVE", "93.00"],
        ]);
        assert.deepEqual(await payoutCounts(), [1, 1, 1]);
        assert.deepEqual(await counts(tenant.id), {
          impound_payment_intents: 1, impound_payment_refs: 1, impound_payment_ledgers: 1,
          impound_payment_ledger_parts: 2, patio_charge_outbox: 1,
        });
      });

      // ------------------------------------------------------------------ B-LEG-M05-11 F3
      await t.test("T-F3-OUTBOX-LAST / T-02B-ROLL falha na fila desfaz ambos os livros com 500 sanitizado", async (subtest) => {
        subtest.after(() => { payout = undefined; });
        const tenant = await newTenant("outbox-last");
        const yardId = await newYard(tenant.id, await newBranch(tenant.id, "Outbox"), "Outbox");
        const processId = await newProcess(tenant, yardId);
        const actor = await newActor(tenant, "gestor-outbox", "manager", { scope: "YARD", yardId });
        const before = await counts(tenant.id);
        assert.deepEqual(before, Object.fromEntries(LEDGER_TABLES.map((table) => [table, 0])));

        await admin.tenantPayoutSetting.create({ data: {
          tenant_id: tenant.id, invoice_tax_rate: 20, municipal_tax_rate: 0, valid_from: effectiveFrom,
        } });
        const organization = await admin.payoutRecipient.create({ data: {
          tenant_id: tenant.id, kind: "ORGANIZATION", display_name: "Gestora", status: "ACTIVE",
          payment_account_ref: "manager:server", account_confirmed_at: effectiveFrom,
          created_by: tenant.ownerId, updated_by: tenant.ownerId, effective_from: effectiveFrom,
        } });
        const platform = await admin.payoutRecipient.create({ data: {
          tenant_id: tenant.id, kind: "PLATFORM", display_name: "Plataforma", status: "ACTIVE",
          created_by: tenant.ownerId, updated_by: tenant.ownerId, effective_from: effectiveFrom,
        } });
        await admin.platformPayoutShareRate.create({ data: {
          tenant_id: tenant.id, status: "ACTIVE", version: 1, rate_percent: "2.5",
          effective_from: effectiveFrom, contract_approved_at: effectiveFrom, contract_approved_by: tenant.ownerId,
          created_by: tenant.ownerId, updated_by: tenant.ownerId, reason: "Margem do teste",
        } });
        payout = { yardActive: true, rule: null, plan: calculatePayoutPlan({
          serviceDueCents: 10_000n, gatewayFeeCents: 0n, invoiceRate: "20", municipalRate: "0",
          platformMarginRate: "2.5", yardActive: true, profileShares: [], rule: null,
        }) };

        const outboxTrigger = `t_f3_outbox_last_${marca}`;
        // A falha só dispara se os dois livros já estiverem na transação do INSERT da fila.
        await admin.$executeRawUnsafe(
          `CREATE FUNCTION ${outboxTrigger}() RETURNS trigger LANGUAGE plpgsql AS $fn$
           BEGIN
             IF (SELECT count(*) FROM impound_payment_ledger_parts
                 WHERE tenant_id = NEW.tenant_id AND ledger_id = NEW.ledger_id) = 2
             AND EXISTS (
               SELECT 1 FROM impound_payment_ledgers l
               JOIN payout_charges p ON p.tenant_id = l.tenant_id AND p.intent_id = l.intent_id
               WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.ledger_id
             ) THEN
               RAISE EXCEPTION 'T-F3-OUTBOX-LAST-FALHA-INJETADA';
             END IF;
             RETURN NEW;
           END $fn$`,
        );
        try {
          await admin.$executeRawUnsafe(
            `CREATE TRIGGER ${outboxTrigger} BEFORE INSERT ON patio_charge_outbox FOR EACH ROW
               WHEN (NEW.tenant_id = '${tenant.id}'::uuid) EXECUTE FUNCTION ${outboxTrigger}()`,
          );
          const failed = await post(actor.token, processId, PIX);
          assert.equal(failed.status, 500, failed.text);
          assert.deepEqual(failed.body, {
            error: { code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." },
          });
          assert.deepEqual(await counts(tenant.id), before, "nenhuma linha nas 5 tabelas após a falha da fila");
          const where = { tenant_id: tenant.id, process_id: processId };
          assert.deepEqual(await Promise.all([
            admin.payoutCharge.count({ where }), admin.payoutAllocation.count({ where }), admin.payoutHold.count({ where }),
          ]), [0, 0, 0]);
        } finally {
          await admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${outboxTrigger} ON patio_charge_outbox`);
          await admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${outboxTrigger}()`);
        }

        const ok = await post(actor.token, processId, PIX);
        assert.equal(ok.status, 202, ok.text);
        const intentId = ok.body.intent?.id;
        assert.ok(intentId);
        const where = { tenant_id: tenant.id, process_id: processId, intent_id: intentId };
        const [charge, parts, holds] = await Promise.all([
          admin.payoutCharge.findFirstOrThrow({ where }),
          admin.payoutAllocation.findMany({ where, orderBy: { kind: "asc" } }),
          admin.payoutHold.findMany({ where }),
        ]);
        assert.equal(charge.gross_amount.toFixed(2), "102.50");
        assert.deepEqual(parts.map(({ kind, recipient_id, amount, payment_account_ref }) =>
          [kind, recipient_id, amount.toFixed(2), payment_account_ref]), [
          ["PLATFORM_MARGIN", platform.id, "2.50", null],
          ["RESIDUAL", organization.id, "20.00", "manager:server"],
        ]);
        assert.deepEqual(holds.map(({ reason, amount }) => [reason, amount.toFixed(2)]), [["NO_RULE", "80.00"]]);
        assert.deepEqual(await counts(tenant.id), {
          impound_payment_intents: 1,
          impound_payment_refs: 1,
          impound_payment_ledgers: 1,
          impound_payment_ledger_parts: 2,
          patio_charge_outbox: 1,
        });

        await subtest.test("T-REISSUE-DB · saldo antes do provedor, cancelamento retomável e uma única reserva viva", async () => {
          const originalPayout = payout!;
          const checkoutId = "cs_" + randomUUID();
          await admin.impoundPaymentIntent.update({ where: { id: intentId }, data: { external_charge_id: checkoutId } });
          await admin.impoundPaymentRef.update({ where: { intent_id: intentId }, data: { external_charge_id: checkoutId } });
          // Exercita SENT no fluxo feliz. A reserva ainda não tem crédito, recibo ou repasse.
          await admin.$transaction(async tx => {
            await tx.payoutCharge.updateMany({ where, data: { status: "SENT" } });
            await tx.payoutAllocation.updateMany({ where, data: { status: "SENT" } });
          });
          const snapshot = async () => {
            const scope = { tenant_id: tenant.id, process_id: processId };
            return Promise.all([
              counts(tenant.id),
              admin.impoundPaymentIntent.findMany({ where: scope, orderBy: { id: "asc" } }),
              admin.impoundPaymentRef.findMany({ where: { tenant_id: tenant.id }, orderBy: { intent_id: "asc" } }),
              admin.payoutCharge.findMany({ where: scope, orderBy: { id: "asc" } }),
              admin.payoutAllocation.findMany({ where: scope, orderBy: { id: "asc" } }),
              admin.payoutHold.findMany({ where: scope, orderBy: { id: "asc" } }),
            ]);
          };
          const original = await snapshot();
          const body = { ...PIX, intentId, clientActionId: "reissue-atomic" };
          const reissue = () => post(actor.token, processId, body, true);

          // Mesmos valores nos dois livros. Só o predicado DIFERIDO de beneficiário é violado.
          payout = { ...originalPayout, plan: { ...originalPayout.plan,
            holds: originalPayout.plan.holds.map(hold => ({ ...hold, dueRecipientId: organization.id })),
          } };
          const unbalanced = await reissue();
          assert.equal(unbalanced.status, 500, unbalanced.text);
          assert.deepEqual(providerCalls, []);
          assert.deepEqual(await snapshot(), original);

          payout = originalPayout;
          const unconfirmed = await reissue();
          assert.equal(unconfirmed.status, 409, unconfirmed.text);
          assert.equal(unconfirmed.body.error?.reason, "cancellation_unconfirmed");
          assert.deepEqual(providerCalls, ["get:" + checkoutId, "cancel:" + checkoutId]);
          const [waitingCounts, waitingIntents, ...waitingBooks] = await snapshot();
          const [originalCounts, originalIntents, ...originalBooks] = original;
          assert.deepEqual(waitingBooks, originalBooks);
          assert.deepEqual(waitingCounts, originalCounts);
          const [originalIntent] = originalIntents;
          const [waitingIntent] = waitingIntents;
          assert.ok(originalIntent && waitingIntent);
          assert.ok(waitingIntent.updated_at >= originalIntent.updated_at);
          assert.deepEqual(waitingIntents, [{
            ...originalIntent, status: "cancel_requested", cancel_reason: "cancel",
            updated_by: actor.userId, updated_at: waitingIntent.updated_at,
          }]);

          providerConfirms = true;
          useRuntimeInputs = true;
          const reissued = await reissue().finally(() => { useRuntimeInputs = false; });
          assert.equal(reissued.status, 202, reissued.text);
          const newId = reissued.body.intent?.id;
          assert.ok(newId && newId !== intentId);
          assert.equal((await reissue()).body.intent?.id, newId);
          assert.deepEqual(providerCalls, [
            "get:" + checkoutId, "cancel:" + checkoutId,
            "get:" + checkoutId, "cancel:" + checkoutId, "get:" + checkoutId,
          ]);

          const oldCharge = await admin.payoutCharge.findFirstOrThrow({ where });
          assert.equal(oldCharge.status, "CANCELLED");
          assert.equal(oldCharge.cancelled_by, actor.userId);
          assert.ok(oldCharge.cancelled_at);
          assert.equal(oldCharge.cancel_reason, "reissue");
          assert.equal(oldCharge.gross_amount.toFixed(2), "102.50");
          assert.deepEqual((await admin.payoutAllocation.findMany({ where })).map(row => row.status), ["CANCELLED", "CANCELLED"]);
          assert.deepEqual((await admin.payoutHold.findMany({ where })).map(row => [row.status, row.amount.toFixed(2)]), [["CANCELLED", "80.00"]]);
          const live = { tenant_id: tenant.id, process_id: processId, status: "pending" };
          assert.deepEqual(await admin.impoundPaymentIntent.findMany({ where: live, select: { id: true } }), [{ id: newId }]);
          assert.deepEqual(await admin.payoutCharge.findMany({
            where: { tenant_id: tenant.id, process_id: processId, status: "CALCULATED" },
            select: { intent_id: true },
          }), [{ intent_id: newId }]);
          assert.equal(await admin.patioChargeOutbox.count({
            where: { tenant_id: tenant.id, ledger: { intent_id: newId }, kind: "patio_charge_create", status: "PENDING" },
          }), 1);
        });

        await subtest.test("T-15 · dois POSTs concorrentes deixam uma intenção, um plano e uma fila", async () => {
          const concurrentProcessId = await newProcess(tenant, yardId);
          const scope = { tenant_id: tenant.id, process_id: concurrentProcessId };
          const responses = await Promise.all([
            post(actor.token, concurrentProcessId, { ...PIX, clientActionId: "concurrent-first" }),
            post(actor.token, concurrentProcessId, { ...PIX, clientActionId: "concurrent-second" }),
          ]);
          assert.deepEqual(responses.map(({ status }) => status).sort(), [202, 409]);
          const success = responses.find(({ status }) => status === 202);
          const createdId = success?.body.intent?.id;
          assert.ok(createdId);
          assert.equal(responses.find(({ status }) => status === 409)?.body.error?.reason, "payment_already_pending");
          assert.deepEqual(await admin.impoundPaymentIntent.findMany({ where: scope, select: { id: true } }), [{ id: createdId }]);
          assert.deepEqual(await admin.payoutCharge.findMany({ where: scope, select: { intent_id: true } }), [{ intent_id: createdId }]);
          assert.equal(await admin.impoundPaymentRef.count({ where: { tenant_id: tenant.id, intent_id: createdId } }), 1);
          assert.equal(await admin.impoundPaymentLedger.count({ where: { tenant_id: tenant.id, intent_id: createdId } }), 1);
          assert.equal(await admin.payoutAllocation.count({ where: { ...scope, intent_id: createdId } }), 2);
          assert.equal(await admin.payoutHold.count({ where: { ...scope, intent_id: createdId } }), 1);
          assert.equal(await admin.patioChargeOutbox.count({
            where: { tenant_id: tenant.id, ledger: { intent_id: createdId }, kind: "patio_charge_create" },
          }), 1);
        });

        await subtest.test("T-02B-GATE · pátio de maquininha continua com cobrança online pela plataforma", async () => {
          await admin.yardPayoutProfile.create({ data: {
            tenant_id: tenant.id, yard_id: yardId, receipt_mode: "CARD_MACHINE_MANUAL", status: "ACTIVE",
            version: 1, created_by: tenant.ownerId, updated_by: tenant.ownerId,
          } });
          const manualYardProcess = await newProcess(tenant, yardId);
          useRuntimeInputs = true;
          const response = await post(actor.token, manualYardProcess, PIX).finally(() => { useRuntimeInputs = false; });
          assert.equal(response.status, 202, response.text);
          const createdId = response.body.intent?.id;
          assert.ok(createdId);
          const online = await admin.impoundPaymentIntent.findUniqueOrThrow({ where: { id: createdId } });
          assert.equal(online.provider, "stripe");
          assert.equal(online.payment_connection_id, connections.get(tenant.id));
          assert.equal(online.payment_group_connection_id, null);
          const book = await admin.payoutCharge.findFirstOrThrow({
            where: { tenant_id: tenant.id, process_id: manualYardProcess, intent_id: createdId },
          });
          assert.equal(book.yard_id, yardId);
          assert.equal(book.gross_amount.toFixed(2), "102.50");
          assert.equal(await admin.patioChargeOutbox.count({
            where: { tenant_id: tenant.id, ledger: { intent_id: createdId }, kind: "patio_charge_create" },
          }), 1);
        });

        await subtest.test("T-REPASSE-MARGEM-SEM-DIVISAO-db: relatorio le total e margem do livro da cobranca", async () => {
          const reportProcessId = await newProcess(tenant, yardId);
          const result = await post(actor.token, reportProcessId, PIX);
          assert.equal(result.status, 202, result.text);
          const reportIntentId = result.body.intent?.id;
          assert.ok(reportIntentId);
          const scope = { tenant_id: tenant.id, intent_id: reportIntentId };
          const reserved = await admin.payoutCharge.findFirstOrThrow({ where: scope });
          const ledger = await admin.impoundPaymentLedger.findFirstOrThrow({ where: scope });
          assert.deepEqual([reserved.gross_amount.toFixed(2), reserved.platform_margin_amount.toFixed(2)], ["102.50", "2.50"]);
          assert.deepEqual([ledger.amount_cents, ledger.platform_margin_cents, ledger.provider_fee_cents], [10100, 0, 100]);

          const settledAt = new Date();
          await admin.impoundPaymentIntent.update({ where: { id: reportIntentId }, data: {
            status: "settled", paid_amount: "100.00", applied_amount: "100.00", settled_at: settledAt,
          } });
          const reader = new RlsPrismaPayoutLedgerReader(role.client);
          const reach = { tenantId: tenant.id, yardIds: [yardId] };
          const detail = await reader.find(reach, reserved.id);
          assert.deepEqual(detail && [
            detail.paidAmount, detail.calculation.gross, detail.calculation.platformMargin,
            detail.calculation.gatewayFee, detail.calculation.organizationNet, detail.parts.map(part => part.amount),
          ], ["100.00", "101.00", "0.00", "1.00", "0.00", ["80.00"]]);
          const listing = await reader.list(reach, { page: 1, pageSize: 10, view: "month_fees" }, settledAt);
          assert.deepEqual(listing.rows.map(row => [row.paidAmount, row.platformMargin, row.gatewayFee]), [
            ["100.00", "0.00", "1.00"],
          ]);
          const summary = await reader.summary(reach, settledAt);
          assert.deepEqual(summary.monthFees, { amount: "1.00", count: 1 });
          assert.deepEqual(summary.months.map(month => [month.gross, month.platformMargin, month.charges, month.retained]), [
            ["101.00", "0.00", "21.00", "80.00"],
          ]);
          assert.deepEqual(await admin.payoutCharge.findFirstOrThrow({ where: scope }), reserved);
        });

        await subtest.test("T-REISSUE-PAID-DB · recibo confirmado impede a baixa de uma reserva", async () => {
          const paidProcessId = await newProcess(tenant, yardId);
          const created = await post(actor.token, paidProcessId, PIX);
          assert.equal(created.status, 202, created.text);
          const paidId = created.body.intent?.id;
          assert.ok(paidId);
          const checkoutId = "cs_" + randomUUID();
          await admin.impoundPaymentIntent.update({ where: { id: paidId }, data: { external_charge_id: checkoutId } });
          await admin.impoundPaymentRef.update({ where: { intent_id: paidId }, data: { external_charge_id: checkoutId } });
          // Um recibo confirmado pode existir antes de sua aplicação à intenção.
          await admin.$executeRaw`
            INSERT INTO impound_payment_receipts (
              tenant_id, intent_id, provider, external_charge_id, provider_payment_intent_id,
              gross_cents, service_cents, provider_paid_at, held_service_cents, held_reason
            ) VALUES (
              ${tenant.id}::uuid, ${paidId}::uuid, 'stripe', ${checkoutId}, ${"pi_" + randomUUID()},
              10350, 10000, now(), 10000, 'settlement_blocked'
            )
          `;
          const original = await counts(tenant.id);
          const callsBefore = [...providerCalls];
          const result = await post(actor.token, paidProcessId, { ...PIX, intentId: paidId, clientActionId: "reissue-paid" }, true);
          assert.equal(result.status, 500, result.text);
          assert.deepEqual(providerCalls, callsBefore);
          assert.deepEqual(await counts(tenant.id), original);
          assert.equal((await admin.impoundPaymentIntent.findUniqueOrThrow({ where: { id: paidId } })).status, "pending");
          assert.equal((await admin.payoutCharge.findFirstOrThrow({
            where: { tenant_id: tenant.id, intent_id: paidId },
          })).status, "CALCULATED");
        });
      });

      // ------------------------------------------------------------------ CA-05B-3
      await t.test("T-SERP-09A POST real: 403 gerado do ROLE_PERMISSIONS, release_operator passa, authority_manager não", async () => {
        assert.equal(
          (grants.legacy_unit_authority_manager ?? []).includes("charging:online_payment"),
          false,
          "a autoridade não gera cobrança on-line (legacy-access.catalog.ts)",
        );
        const t9 = await newTenant("t9");
        const absent = randomUUID();
        const observed: Record<string, number> = {};
        const expected: Record<string, number> = {};
        for (const key of Object.keys(grants).sort()) {
          const actor = await newActor(t9, `papel-${key}`, key, { scope: "ORGANIZATION" });
          const response = await post(actor.token, absent, PIX);
          observed[key] = response.status;
          // Status fora de {403, 404} leva o corpo ao diagnóstico (em máquina carregada, o RBAC persistente pode
          // responder 500 AUTHORIZATION_CONTEXT_ERROR por tempo de transação: fail-closed, mas o teste nomeia).
          if (response.status !== 403 && response.status !== 404) t.diagnostic(`T-SERP-09A ${key}: ${response.status} ${response.text}`);
          const passes = (grants[key] ?? []).includes("charging:online_payment") && (grants[key] ?? []).includes("screen:impound_online_payment");
          // Quem passa no RBAC chega ao serviço e recebe o 404 do processo inexistente; quem não passa, 403.
          expected[key] = passes ? 404 : 403;
        }
        t.diagnostic(`T-SERP-09A observado: ${JSON.stringify(observed)}`);
        assert.deepEqual(observed, expected);
        assert.ok(Object.values(observed).includes(404) && Object.values(observed).includes(403), "o conjunto gerado tem quem passa e quem não passa");
        assert.notEqual(observed.legacy_release_operator, 403, "legacy_release_operator passa do RBAC");
        assert.equal(observed.legacy_unit_authority_manager, 403);
        assert.equal(observed.field_technician, 403);
        assert.deepEqual(await counts(t9.id), Object.fromEntries(LEDGER_TABLES.map((table) => [table, 0])));
      });

      // ------------------------------------------------------------------ CA-05B-4
      await t.test("T-SERP-09B POST real: pátio B da mesma filial 404 sem linha; controle B cria 202", async () => {
        const pB = await newProcess(t1, yardB);
        const yardOnlyA = await newActor(t1, "so-patio-a", "manager", { scope: "YARD", yardId: yardA });
        const yardOnlyB = await newActor(t1, "so-patio-b", "manager", { scope: "YARD", yardId: yardB });
        const tC = await newTenant("tc");
        const pC = await newProcess(tC, await newYard(tC.id, await newBranch(tC.id, "C"), "C"));
        portCalls.length = 0;
        const before = { t1: await counts(t1.id), tC: await counts(tC.id) };
        const denied = {
          patioB: await post(yardOnlyA.token, pB, PIX),
          outraOrganizacao: await post(yardOnlyA.token, pC, PIX),
        };
        assert.deepEqual(
          Object.fromEntries(Object.entries(denied).map(([key, value]) => [key, `${value.status} ${value.body.error?.reason}`])),
          { patioB: "404 process_not_found", outraOrganizacao: "404 process_not_found" },
        );
        assert.equal(denied.patioB.text, denied.outraOrganizacao.text, "404 byte a byte igual");
        assert.equal(portCalls.length, 0, "fora do recorte, a porta não é chamada");
        assert.deepEqual({ t1: await counts(t1.id), tC: await counts(tC.id) }, before, "nenhuma linha nova");
        const control = await post(yardOnlyB.token, pB, PIX);
        assert.equal(control.status, 202, control.text);
        const after = await counts(t1.id);
        assert.equal(after.impound_payment_ledgers, before.t1.impound_payment_ledgers + 1, "o controle grava o livro");
      });

      // ------------------------------------------------------------------ B-GRV-PAGAMENTOS-PLATAFORMA (CA-02, 03, 04, 08 e 10)
      await t.test("CA-03 · falha depois de cada uma das 5 escritas desfaz tudo, com as 6 contagens iguais às de antes", async () => {
        const tenant = await newTenant("ca03");
        const yardId = await newYard(tenant.id, await newBranch(tenant.id, "CA03"), "CA03");
        const processId = await newProcess(tenant, yardId);
        const actor = await newActor(tenant, "gestor-ca03", "manager", { scope: "YARD", yardId });
        const six = async () => ({
          ...await counts(tenant.id),
          payout_charges: await admin.payoutCharge.count({ where: { tenant_id: tenant.id } }),
        });
        const before = await six();
        assert.deepEqual(Object.values(before), [0, 0, 0, 0, 0, 0]);
        const fault = `ca03_falha_${marca}`;
        await admin.$executeRawUnsafe(
          `CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'CA03-FALHA-INJETADA'; END $fn$`,
        );
        try {
          for (const table of LEDGER_TABLES) {
            await admin.$executeRawUnsafe(
              `CREATE TRIGGER ${fault} AFTER INSERT ON ${table} FOR EACH ROW
                 WHEN (NEW.tenant_id = '${tenant.id}'::uuid) EXECUTE FUNCTION ${fault}()`,
            );
            try {
              const failed = await post(actor.token, processId, PIX);
              assert.equal(failed.status, 500, `${table}: ${failed.text}`);
              assert.doesNotMatch(failed.text, /CA03-FALHA-INJETADA|impound_payment|patio_charge/);
              assert.deepEqual(await six(), before, `nada sobra depois da falha em ${table}`);
            } finally {
              await admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fault} ON ${table}`);
            }
          }
        } finally {
          await admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fault}()`);
        }
        const ok = await post(actor.token, processId, PIX);
        assert.equal(ok.status, 202, ok.text);
        assert.deepEqual(await six(), {
          impound_payment_intents: 1, impound_payment_refs: 1, impound_payment_ledgers: 1,
          impound_payment_ledger_parts: 2, patio_charge_outbox: 1, payout_charges: 0,
        });
      });

      await t.test("CA-04 · 20 pedidos iguais ao mesmo tempo geram uma cobrança; a mesma chave com outro pedido responde 409 sem escrita", async () => {
        const tenant = await newTenant("ca04");
        const yardId = await newYard(tenant.id, await newBranch(tenant.id, "CA04"), "CA04");
        const processId = await newProcess(tenant, yardId);
        const actor = await newActor(tenant, "gestor-ca04", "manager", { scope: "YARD", yardId });
        const context = { tenantId: tenant.id, userId: actor.userId, roles: ["manager"], permissions: [] } as never;
        const request = { ...PIX, clientActionId: "mesmo-pedido" };
        const created = await Promise.all(Array.from({ length: 20 }, () => scoped.create(context, processId, request)));
        assert.equal(new Set(created.map(({ id }) => id)).size, 1, "os 20 devolvem a mesma cobrança");
        const one = {
          impound_payment_intents: 1, impound_payment_refs: 1, impound_payment_ledgers: 1,
          impound_payment_ledger_parts: 2, patio_charge_outbox: 1,
        };
        assert.deepEqual(await counts(tenant.id), one);

        const divergent = await post(actor.token, processId, { ...request, payerName: "Outra Pessoa" });
        assert.equal(divergent.status, 409, divergent.text);
        assert.equal(divergent.body.error?.reason, "client_action_id_payload_mismatch");
        assert.deepEqual(await counts(tenant.id), one);

        // Cobrança anterior ao resumo não prova que o pedido é o mesmo.
        await admin.$executeRawUnsafe("UPDATE impound_payment_intents SET request_digest = NULL WHERE tenant_id = $1::uuid", tenant.id);
        const old = await post(actor.token, processId, request);
        assert.equal(old.status, 409, old.text);
        assert.equal(old.body.error?.reason, "client_action_id_payload_mismatch");
        assert.deepEqual(await counts(tenant.id), one);
      });

      await t.test("CA-02 · o pátio do livro é o do processo, nunca o do ator; processo sem pátio responde 422 sem escrita", async () => {
        const tenant = await newTenant("ca02");
        const branchId = await newBranch(tenant.id, "CA02");
        const first = await newYard(tenant.id, branchId, "CA02-1");
        const second = await newYard(tenant.id, branchId, "CA02-2");
        const actor = await newActor(tenant, "gestor-ca02", "manager", { scope: "YARD", yardId: first });
        await admin.userAccessScope.create({ data: {
          tenant_id: tenant.id, user_id: actor.userId, scope_type: "YARD", yard_id: second,
          created_by: tenant.ownerId, updated_by: tenant.ownerId,
        } });
        const organization = await newActor(tenant, "gestor-ca02-org", "manager", { scope: "ORGANIZATION" });

        const noYard = await newProcess(tenant, null);
        const before = await counts(tenant.id);
        portCalls.length = 0;
        const refused = await post(organization.token, noYard, PIX);
        assert.equal(refused.status, 422, refused.text);
        assert.equal(refused.body.error?.reason, "process_yard_missing");
        assert.equal(portCalls.length, 0);
        assert.deepEqual(await counts(tenant.id), before);

        const created = await post(actor.token, await newProcess(tenant, second), PIX);
        assert.equal(created.status, 202, created.text);
        const ledger = await admin.impoundPaymentLedger.findFirstOrThrow({ where: { tenant_id: tenant.id, intent_id: created.body.intent!.id! } });
        assert.equal(ledger.yard_id, second);
      });

      await t.test("CA-10 · conta de outra organização responde 422, sem escrita", async () => {
        const other = await newTenant("ca10-outra");
        const processId = await newProcess(t1, yardA);
        const actor = await newActor(t1, "gestor-ca10", "manager", { scope: "YARD", yardId: yardA });
        const before = await counts(t1.id);
        connectionOwner = other.id;
        try {
          const refused = await post(actor.token, processId, PIX);
          assert.equal(refused.status, 422, refused.text);
          assert.equal(refused.body.error?.reason, "payment_connection_not_owned");
        } finally {
          connectionOwner = undefined;
        }
        assert.deepEqual(await counts(t1.id), before);
        const control = await post(actor.token, processId, PIX);
        assert.equal(control.status, 202, control.text);
      });

      await t.test("CA-08 · papel sem bypass não lê nem escreve intenção, livro, partes ou fila de outra organização; o corpo não escolhe valor, conta nem recebedor", async () => {
        const { withTenantRls } = await import("../src/database/rls.js");
        const victim = await newTenant("ca08-dona");
        const victimYard = await newYard(victim.id, await newBranch(victim.id, "CA08"), "CA08");
        const victimProcess = await newProcess(victim, victimYard);
        const owner = await newActor(victim, "gestor-ca08", "manager", { scope: "YARD", yardId: victimYard });
        const created = await post(owner.token, victimProcess, PIX);
        assert.equal(created.status, 202, created.text);
        const intruder = await newTenant("ca08-outra");
        // `impound_payment_refs` é o índice global do aviso do provedor, sem recorte por organização.
        const tables = LEDGER_TABLES.filter(table => table !== "impound_payment_refs");
        const before = await counts(victim.id);

        for (const table of tables) {
          const visible = (tenantId: string) => withTenantRls(role.client, tenantId, async tx => {
            const [row] = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, victim.id);
            return row!.n;
          });
          assert.ok(await visible(victim.id) > 0, `${table}: a dona lê`);
          assert.equal(await visible(intruder.id), 0, `${table}: a outra organização não lê`);
          const [unbound] = await role.client.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, victim.id);
          assert.equal(unbound!.n, 0, `${table}: sem organização não lê`);
          for (const write of [
            `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1::uuid`,
            `DELETE FROM ${table} WHERE tenant_id = $1::uuid`,
          ]) {
            assert.equal(await withTenantRls(role.client, intruder.id, tx => tx.$executeRawUnsafe(write, victim.id)), 0, `${table}: ${write.slice(0, 6)}`);
          }
          await assert.rejects(
            withTenantRls(role.client, intruder.id, tx => tx.$executeRawUnsafe(`INSERT INTO ${table} (tenant_id) VALUES ($1::uuid)`, victim.id)),
            /row-level security/i,
            `${table}: inserir em nome da dona`,
          );
        }

        const freshProcess = await newProcess(victim, victimYard);
        for (const extra of [
          { recipientRef: "acct_estrangeira" }, { amountCents: 1 }, { accountId: randomUUID() }, { tenantId: intruder.id }, { yardId: randomUUID() },
        ]) {
          const refused = await post(owner.token, freshProcess, { ...PIX, ...extra });
          assert.equal(refused.status, 400, refused.text);
          assert.equal(refused.body.error?.reason, "unknown_field");
        }
        assert.deepEqual(await counts(victim.id), before);
        assert.deepEqual(await counts(intruder.id), Object.fromEntries(LEDGER_TABLES.map(table => [table, 0])));
      });
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      await admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON impound_payment_ledger_parts`);
      await admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${triggerFunction}()`);
      const tables = await admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'",
      );
      for (const tenantId of tenants) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const { table_name } of tables) {
            if (table_name === "roles") continue;
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        });
      }
      for (const tariffId of tariffIds) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM billing_provider_tariffs WHERE id = $1::uuid", tariffId);
        });
      }
      delete (globalThis as { prisma?: unknown }).prisma;
      await role.drop();
      await admin.$disconnect();
    }
  });
}
