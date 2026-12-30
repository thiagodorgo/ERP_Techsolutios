// B-LEG-M03-04b — T-10b: a porta HTTP lê o snapshot no PostgreSQL sob RLS,
// exige os dois poderes de leitura e não revela atos de outra organização.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import express from "express";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { abrirCaixa, limparMontagem } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("leitura do recibo sob PostgreSQL exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar a suíte -db.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T-10b: a leitura é do tenant e exige impound:read + tela; cross-tenant é 404 indistinguível", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seeded = await seedCustody(h);
      const accountId = await seedAccount(h, seeded.tenantId);
      await h.charge.createManual(seeded.actor, seeded.processId, {
        kind: "ADDITIONAL",
        quantity: "1",
        unit_amount: "150.00",
      });
      const settlement = await h.charge.settle(seeded.actor, seeded.processId, {
        account_id: accountId,
        payment_method: "cash",
        amount: "150.00",
        client_action_id: randomUUID(),
        note: "Recebido no balcão",
      });
      assert.equal(settlement.kind, "settlement");
      await h.charge.createManual(seeded.actor, seeded.processId, {
        kind: "ADDITIONAL",
        quantity: "1",
        unit_amount: "40.00",
      });

      await withChargeRouter(h.charge, async (baseUrl) => {
        const path = `/api/v1/impound-processes/${seeded.processId}/settlement-receipt/${settlement.receipt.settlementId}`;

        const withoutImpoundRead = await request(baseUrl, path, headers(seeded, "screen:financial_receipt_detail"));
        assert.equal(withoutImpoundRead.status, 403);
        assert.equal(withoutImpoundRead.body.error?.reason, "permission_required");

        const withoutReceiptScreen = await request(baseUrl, path, headers(seeded, "impound:read"));
        assert.equal(withoutReceiptScreen.status, 403);
        assert.equal(withoutReceiptScreen.body.error?.reason, "permission_required");

        const crossTenant = await request(
          baseUrl,
          path,
          {
            "x-tenant-id": randomUUID(),
            "x-user-id": randomUUID(),
            "x-role": "manager",
          },
        );
        assert.equal(crossTenant.status, 404);
        assert.equal(crossTenant.body.error?.reason, "settlement_not_found");

        const ok = await request(baseUrl, path, headers(seeded));
        assert.equal(ok.status, 200);
        const receipt = ok.body.data as Record<string, unknown>;
        assert.equal(receipt.id, settlement.receipt.settlementId);
        assert.equal(receipt.processId, seeded.processId);
        assert.equal(receipt.originalAmount, "150.00");
        assert.equal(receipt.paidAmount, "150.00");
        assert.equal(receipt.settledTotal, "150.00");
        assert.equal((receipt.lines as unknown[]).length, 1, "reimpressão não incorpora o reajuste posterior");
        const serialized = JSON.stringify(ok.body);
        assert.equal(serialized.includes(seeded.tenantId), false, "resposta não expõe tenant_id");
        assert.equal(serialized.includes(seeded.userId), false, "resposta não expõe ator");
      });
    } finally {
      await teardown(h);
    }
  });
}

if (connectionString) {
  test("T-N9-db: o desconto excedente é recusado e o recibo exporta somente o devido", async () => {
    const h = await bootstrap(connectionString);
    try {
      const seeded = await seedCustody(h);
      const { tenantId, actor, processId } = seeded;
      const accountId = await seedAccount(h, tenantId);
      const entered = await h.charge.submitManual(actor, processId, {
        kind: "ADDITIONAL", description: "Serviço", unit_amount: "20.00",
      }, false);
      await h.charge.submitManual(actor, processId, {
        kind: "ADDITIONAL", description: "Outro serviço", unit_amount: "100.00",
      }, false);
      const before = await h.charge.list(actor, processId);
      await assert.rejects(h.charge.submitManual(actor, processId, {
        kind: "ADJUSTMENT", adjustment_of_charge_id: entered.charge.id,
        unit_amount: "30.01", total_amount: "-30.01",
      }, false), { statusCode: 422, reason: "charge_discount_exceeds_net", message: /R\$ 20,00/ });
      assert.deepEqual(await h.charge.list(actor, processId), before);
      assert.equal((await h.charge.getSettlementPreview(actor, processId)).amount, "120.00");
      const payment = {
        account_id: accountId, payment_method: "pix", amount: "120.00", client_action_id: randomUUID(),
      };
      const settlement = await h.charge.settle(actor, processId, payment);
      assert.equal(settlement.kind, "settlement");
      const { receipt } = settlement;
      const reprinted = await h.charge.getSettlementReceipt(actor, processId, receipt.settlementId);
      assert.deepEqual(reprinted, JSON.parse(JSON.stringify(receipt)));
      const replay = await h.charge.settle(actor, processId, payment);
      assert.deepEqual(replay, { kind: "settlement", replayed: true, receipt: reprinted });
      assert.deepEqual(reprinted.lines.map(({ description, amount }) => [description, amount]), [
        ["Serviço", "20.00"],
        ["Outro serviço", "100.00"],
      ]);

      await withChargeRouter(h.charge, async (baseUrl) => {
        const path = `/api/v1/impound-processes/${processId}/settlement-receipt/${receipt.settlementId}`;
        const response = await request(baseUrl, path, headers(seeded));
        assert.equal(response.status, 200);
        const dto = response.body.data as { paidAmount: string; lines: { amount: string }[] };
        assert.equal(dto.paidAmount, "120.00");
        assert.deepEqual(dto.lines.map((line) => line.amount), ["20.00", "100.00"]);
      });

      const [{ PrismaBillingSource }, { deriveBusinessDate }] = await Promise.all([
        import("../src/modules/reports/billing/billing.repository.js"),
        import("../src/config/business-time.js"),
      ]);
      const day = deriveBusinessDate(new Date(receipt.paidAt));
      const exported = await new PrismaBillingSource(h.client).list(tenantId, {
        organizationWide: true, yardIds: new Set(), branchIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
      }, { view: "vehicles", orderBy: "payment", from: day, to: day });
      const credit = exported.find((row) => row.description === "Ajuste a favor do cliente");
      assert.equal(credit, undefined);
      assert.equal(exported.reduce((sum, row) => sum + Number(row.amount.replace(".", "")), 0), 12000);
      const { buildBillingReport, exportBillingCsv } = await import("../src/modules/reports/billing/billing.report.js");
      const csv = exportBillingCsv(buildBillingReport(exported, undefined, { groupBy: "vehicle" }));
      assert.doesNotMatch(csv, /Ajuste a favor do cliente/);
    } finally {
      await teardown(h);
    }
  });
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Seed = {
  tenantId: string;
  processId: string;
  userId: string;
  actor: ChargeActorContext;
};

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { withTenantRls }, chargeModule] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/modules/charging/charge.service.js"),
  ]);
  const client = createPrismaClient(connection);
  return {
    client,
    withTenantRls,
    charge: await chargeModule.createDefaultChargeService(),
    tenantIds: [] as string[],
  };
}

if (connectionString) {
  test("T-RECIBO-IDENTIDADE-db: falta de proprietário não grava baixa nem recibo", async () => {
    const h = await bootstrap(connectionString);
    try {
      const { tenantId, processId, actor } = await seedCustody(h);
      await h.withTenantRls(h.client, tenantId, (tx) => tx.impoundProcess.updateMany({
        where: { tenant_id: tenantId, id: processId },
        data: { owner_name: null, driver_name: "Pessoa condutora" },
      }));
      const accountId = await seedAccount(h, tenantId);
      await h.charge.submitManual(actor, processId, {
        kind: "ADDITIONAL", description: "Serviço", unit_amount: "25.00",
      }, false);
      const payment = {
        account_id: accountId, payment_method: "pix", amount: "25.00", client_action_id: randomUUID(),
      };
      await assert.rejects(h.charge.settle(actor, processId, payment), {
        statusCode: 409, reason: "receipt_identity_incomplete",
      });
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        const scope = { tenant_id: tenantId };
        assert.equal(await tx.financialTitle.count({ where: scope }), 0);
        assert.equal(await tx.financialEntry.count({ where: scope }), 0);
        assert.equal(await tx.impoundManualSettlement.count({ where: scope }), 0);
        assert.equal(await tx.processCharge.count({ where: { ...scope, process_id: processId, settled_at: { not: null } } }), 0);
        await tx.impoundProcess.updateMany({
          where: { ...scope, id: processId }, data: { owner_name: "Pessoa proprietária" },
        });
      });

      const paid = await h.charge.settle(actor, processId, payment);
      assert.equal(paid.kind, "settlement");
      assert.equal(paid.receipt.version, 2);
      assert.equal(paid.receipt.ownerName, "Pessoa proprietária");
      assert.equal(paid.receipt.payer.name, "Pessoa proprietária");
    } finally {
      await teardown(h);
    }
  });
}

async function seedCustody(h: Harness): Promise<Seed> {
  const mark = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const tenant = await h.client.tenant.create({
    data: { name: `Recibo ${mark}`, slug: `recibo-${mark}` },
  });
  h.tenantIds.push(tenant.id);
  const seeded = await h.withTenantRls(h.client, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS')
      RETURNING id`;
    assert.ok(profile);
    // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio do processo; o processo nasce
    // num pátio, e `seedAccount` cadastra nele a conta do teste.
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, 'Filial', 'F1') RETURNING id`;
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${branch!.id}::uuid, 'Pátio', 'Rua 1') RETURNING id`;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
         status, entered_at, frozen_at, custody_seq_head, custody_hash_head, owner_name, vehicle_plate, vehicle_model, vehicle_color)
      VALUES
        (${tenant.id}::uuid, ${profile.id}::uuid, ${yard!.id}::uuid, 'Autoridade', true, 'Aguardando vistoria',
         'ACTIVE_CUSTODY', ${new Date(Date.now() - 3_600_000)}, NULL, 1, ${"a".repeat(64)}, 'Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata')
      RETURNING id`;
    assert.ok(process);
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenant.id}::uuid, 'Operador de teste', ${`fixture-${mark}@example.invalid`}, 'active')
      RETURNING id`;
    assert.ok(user);
    await tx.$queryRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)`;
    return { processId: process.id, userId: user.id };
  });
  return {
    tenantId: tenant.id,
    processId: seeded.processId,
    userId: seeded.userId,
    actor: {
      tenantId: tenant.id,
      userId: seeded.userId,
      roles: ["manager"],
      permissions: ["charging:create", "charging:settle", "impound:read", "screen:financial_receipt_detail"],
    },
  };
}

async function seedAccount(h: Harness, tenantId: string): Promise<string> {
  const account = await h.withTenantRls(h.client, tenantId, (tx) =>
    tx.financialAccount.create({
      data: {
        tenant_id: tenantId,
        name: `Caixa ${randomUUID().slice(0, 8)}`,
        kind: "cash",
        currency: "BRL",
        opening_balance: 0,
        status: "active",
        is_active: true,
      },
    }),
  );
  // B-GRV-PATIO-INTEGRACOES (fixture): a conta do teste é a conta cadastrada do pátio da organização.
  await h.client.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account.id, tenantId);
  await abrirCaixa(h.client, tenantId, account.id); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
  return account.id;
}

function headers(seed: Seed, permissions?: string): Record<string, string> {
  return {
    "x-tenant-id": seed.tenantId,
    "x-user-id": seed.userId,
    "x-role": "manager",
    ...(permissions ? { "x-permissions": permissions } : {}),
  };
}

async function request(baseUrl: string, path: string, requestHeaders: Record<string, string>) {
  const response = await fetch(`${baseUrl}${path}`, { headers: requestHeaders });
  return {
    status: response.status,
    body: (await response.json()) as {
      data?: unknown;
      error?: { reason?: string };
    },
  };
}

async function withChargeRouter(
  charge: Harness["charge"],
  callback: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const { createChargeRouter } = await import("../src/modules/charging/charge.routes.js");
  const app = express();
  app.use("/api/v1", createChargeRouter(async () => charge));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function teardown(h: Harness): Promise<void> {
  try {
    for (const tenantId of h.tenantIds) {
      await h.client.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM impound_manual_settlement_lines WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_manual_settlements WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_entries WHERE tenant_id = $1::uuid", tenantId);
        await limparMontagem(tx, tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_titles WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM financial_accounts WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM process_charges WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM custody_events WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = $1::uuid", tenantId);
        // B-GRV-PATIO-INTEGRACOES (fixture): o pátio e a filial que a semente agora cria.
        await tx.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId);
      });
      await h.client.tenant.deleteMany({ where: { id: tenantId } });
    }
  } finally {
    await h.client.$disconnect();
  }
}
