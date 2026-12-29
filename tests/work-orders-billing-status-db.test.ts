import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";

// -------------------------------------------------------------------------------------------------
// B-LEG-M04-07 07e — billing_status=not_invoiced sob PostgreSQL REAL (o caminho Prisma; o modo memória
// está em tests/work-orders-billing-status.test.ts).
//
// O que se prova:
//   D1 · o FILTRO roda no banco (buildWhere: status='completed' E `financial_titles: none` receivable
//        vivo com status ≠ 'cancelled'): faturada fica fora, título cancelado VOLTA, em andamento fica
//        fora, e a OS de outra organização não aparece (RLS/tenant no where);
//   D2 · `billingTotals` agrega no servidor com o MESMO where: contagem do conjunto inteiro (não da
//        página) e Σ dos itens FATURÁVEIS (deleted_at NULL E invoiced_at NULL — a regra do faturamento,
//        work-order-financial.repository.ts:14), por moeda; item carimbado e item deletado ficam fora;
//   D3 · o recorte por PÁTIO do usuário (yardRead) é herdado pelo filtro E pelo total (nunca vaza OS —
//        nem dinheiro — de pátio alheio);
//   D4 · o predicado do CAMPO (listInvoicedWorkOrderIds, ramo Prisma): só título vivo não-cancelado
//        marca "invoiced"; id de outra organização não marca;
//   D5 · sem o filtro, `billingTotals` não vem (a chave é do corte) e a lista segue como antes.
//
// Arnês: admin semeia e limpa; a leitura roda pelo papel efêmero NOSUPERUSER/NOBYPASSRLS (RLS de verdade,
// molde bsan316/b-o6r-09). Sem DATABASE_URL a suíte declara o pulo e o guarda de zero pulos do job
// backend-postgres a pune.
// -------------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M04-07 07e -db exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const [pgConnection, workOrderRepository, billing, pg] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/modules/work-orders/work-order-prisma.repository.js"),
      import("../src/modules/work-orders/work-order-billing.js"),
      import("../src/database/prisma.js"),
    ]);

    const admin = pgConnection.createPrismaClient(withApplicationName(connectionString!, buildApplicationName("billing07e-admin")));
    const role: EphemeralRole = await createEphemeralRole(admin, withApplicationName(connectionString!, buildApplicationName("billing07e-a")));

    // ── Semente (admin; a leitura depois é só pelo papel efêmero) ────────────────────────────────
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const managerA = randomUUID();
    const yard1 = randomUUID();
    const yard2 = randomUUID();
    const w1 = randomUUID(); // concluída, pátio 1, SEM título → not_invoiced (itens 150.50+49.50; carimbado 999 e deletado 888 fora da Σ)
    const w2 = randomUUID(); // concluída, pátio 2, título OPEN → invoiced
    const w3 = randomUUID(); // EM ANDAMENTO, pátio 1, sem título → fora do corte (não é concluída)
    const w4 = randomUUID(); // concluída, pátio 1, título CANCELLED → not_invoiced (mandato: cancelado não conta)
    const w5 = randomUUID(); // concluída, pátio 2, sem título → not_invoiced (prova o recorte de pátio no total)
    const wB = randomUUID(); // concluída da organização B, título OPEN → nunca aparece para A
    const titleW2 = randomUUID();
    const titleW4 = randomUUID();

    for (const [tenantId, slug] of [[tenantA, "billing07e-a"], [tenantB, "billing07e-b"]] as const) {
      await admin.$executeRawUnsafe(
        `INSERT INTO tenants (id, name, slug, modules) VALUES ($1::uuid, $2, $2, ARRAY['work_orders']::text[])`,
        tenantId,
        slug,
      );
    }
    await admin.$executeRawUnsafe(
      `INSERT INTO users (id, tenant_id, name, email) VALUES ($1::uuid, $2::uuid, 'Gestor 07e', $3)`,
      managerA,
      tenantA,
      `billing07e-${managerA.slice(0, 8)}@example.test`,
    );
    for (const [yardId, tenantId, nome] of [[yard1, tenantA, "Pátio Um"], [yard2, tenantA, "Pátio Dois"]] as const) {
      const fixtureBranchId = await insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe(`INSERT INTO yards (id, tenant_id, name, address, branch_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua do Teste', $4::uuid)`, yardId, tenantId, nome, fixtureBranchId);
    }
    const seedWo = async (id: string, tenantId: string, status: string, yardId: string | null) => {
      await admin.$executeRawUnsafe(
        `INSERT INTO work_orders (id, tenant_id, code, title, status, yard_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::uuid, $7::uuid)`,
        id,
        tenantId,
        `07E-${id.slice(0, 8)}`,
        `OS 07e ${id.slice(0, 8)}`,
        status,
        yardId,
        tenantId === tenantA ? managerA : null,
      );
    };
    await seedWo(w1, tenantA, "completed", yard1);
    await seedWo(w2, tenantA, "completed", yard2);
    await seedWo(w3, tenantA, "in_progress", yard1);
    await seedWo(w4, tenantA, "completed", yard1);
    await seedWo(w5, tenantA, "completed", yard2);
    await seedWo(wB, tenantB, "completed", null);

    const seedTitle = async (id: string, tenantId: string, workOrderId: string, status: string) => {
      await admin.$executeRawUnsafe(
        `INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, amount, currency, due_date, status, competencia, work_order_id)
         VALUES ($1::uuid, $2::uuid, 'receivable', 'customer', 'Cliente 07e', 100, 'BRL', now(), $3, '2026-12', $4::uuid)`,
        id,
        tenantId,
        status,
        workOrderId,
      );
    };
    await seedTitle(titleW2, tenantA, w2, "open");
    await seedTitle(titleW4, tenantA, w4, "cancelled");
    await seedTitle(randomUUID(), tenantB, wB, "open");

    const seedItem = async (workOrderId: string, total: number, extra: "" | "stamped" | "deleted") => {
      await admin.$executeRawUnsafe(
        `INSERT INTO work_order_financial_items
           (tenant_id, work_order_id, description, quantity, unit_amount, total_amount, currency, source, invoiced_at, deleted_at)
         VALUES ($1::uuid, $2::uuid, $3, 1, $4, $4, 'BRL', 'manual',
                 CASE WHEN $5::boolean THEN CURRENT_TIMESTAMP END,
                 CASE WHEN $6::boolean THEN CURRENT_TIMESTAMP END)`,
        tenantA,
        workOrderId,
        `Item ${total} ${extra}`,
        total,
        extra === "stamped",
        extra === "deleted",
      );
    };
    await seedItem(w1, 150.5, "");
    await seedItem(w1, 49.5, "");
    await seedItem(w1, 999, "stamped"); // carimbado (invoiced_at) → FORA da Σ faturável
    await seedItem(w1, 888, "deleted"); // deletado → FORA da Σ
    await seedItem(w4, 30, "");
    await seedItem(w5, 70, "");
    await seedItem(w2, 5000, ""); // faturada: nem entra no corte

    const repository = new workOrderRepository.RlsPrismaWorkOrderRepository(role.client);
    return { admin, role, repository, billing, prisma: pg.prisma, tenantA, tenantB, managerA, yard1, yard2, w1, w2, w3, w4, w5, wB };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await h.admin.$executeRawUnsafe(`DELETE FROM work_order_financial_items WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM financial_titles WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM work_orders WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, h.tenantA);
      await h.admin.$executeRawUnsafe(`DELETE FROM financial_titles WHERE tenant_id = $1::uuid`, h.tenantB);
      await h.admin.$executeRawUnsafe(`DELETE FROM work_orders WHERE tenant_id = $1::uuid`, h.tenantB);
      await h.admin.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, h.tenantB);
      await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, h.tenantB);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  test("D1 · filtro not_invoiced no banco: só concluídas sem título válido", async () => {
    const h = await harness();
    const result = await h.repository.list({ tenantId: h.tenantA, limit: 50, offset: 0, billingNotInvoicedOnly: true });
    const ids = result.items.map((item) => item.id).sort();
    assert.deepEqual(ids, [h.w1, h.w4, h.w5].sort(), "faturada (título open), em andamento e a OS da organização B ficam fora");
  });

  test("D2 · limit 1 devolve uma OS e os totais do recorte inteiro", async () => {
    const h = await harness();
    const result = await h.repository.list({ tenantId: h.tenantA, limit: 1, offset: 0, billingNotInvoicedOnly: true });
    assert.equal(result.items.length, 1);
    assert.equal(result.total, 3);
    // Itens faturáveis: 200 (w1) + 30 (w4) + 70 (w5).
    assert.deepEqual(result.billingTotals, { count: 3, byCurrency: [{ currency: "BRL", amount: 300 }] });
  });

  test("D3 · o recorte por pátio do usuário é herdado pelo filtro E pelo total (nunca vaza pátio alheio)", async () => {
    const h = await harness();
    const result = await h.repository.list({
      tenantId: h.tenantA,
      limit: 50,
      offset: 0,
      billingNotInvoicedOnly: true,
      yardRead: { yardIds: [h.yard1], assignedToActor: { userId: randomUUID() } },
    });
    assert.deepEqual(result.items.map((item) => item.id).sort(), [h.w1, h.w4].sort(), "a OS do pátio 2 (w5) fica fora");
    assert.deepEqual(result.billingTotals, { count: 2, byCurrency: [{ currency: "BRL", amount: 230 }] }, "o dinheiro do pátio 2 não entra na soma");
  });

  test("D4 · predicado do campo no banco: título vivo não-cancelado marca invoiced; cancelado e outra organização não", async () => {
    const h = await harness();
    const invoiced = await h.billing.listInvoicedWorkOrderIds(h.tenantA, [h.w1, h.w2, h.w4, h.wB]);
    assert.deepEqual([...invoiced].sort(), [h.w2]);
  });

  test("D5 · sem o filtro não vem billingTotals e a lista segue o where de antes", async () => {
    const h = await harness();
    const result = await h.repository.list({ tenantId: h.tenantA, limit: 50, offset: 0 });
    assert.equal(result.billingTotals, undefined);
    assert.equal(result.total, 5, "as 5 OS da organização A, sem o corte de faturamento");
  });
}
