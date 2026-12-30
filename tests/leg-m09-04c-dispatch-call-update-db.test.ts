import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { markDispatchedByWorkOrder } from "../src/modules/authority/authority-removal-queue.repository.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("04c ASSIGN: marca o chamado pela OS dentro da transação do chamador", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL de banco descartável migrado é obrigatório");
  const prisma = createPrismaClient(url);
  t.after(() => prisma.$disconnect());
  const suffix = randomUUID();
  const tenant = await prisma.tenant.create({
    data: { name: "Organização de despacho", slug: `m09-04c-${suffix}` },
  });
  const tenantId = tenant.id;
  const inTenant = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => withTenantRls(prisma, tenantId, work);

  try {
    const branchId = await insertFilialSql(prisma, tenantId);
    const calls = await inTenant(async (tx) => {
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio sintético", address: "Rua Sintética" },
      });
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const unit = await tx.authorityUnit.create({
        data: { tenant_id: tenantId, kind: "ORGAO", name: "Unidade sintética" },
      });
      const credential = await tx.authorityCredential.create({
        data: {
          tenant_id: tenantId, authority_name: "Órgão sintético",
          username: `despacho-${suffix}`, password_hash: "sintetico",
          authority_unit_id: unit.id,
        },
      });
      const receiver = await tx.user.create({
        data: { tenant_id: tenantId, name: "Recebedor sintético", email: `recebedor-${suffix}@example.test` },
      });
      const seed = async (code: string, status: string, plate: string) => {
        const order = await tx.workOrder.create({
          data: { tenant_id: tenantId, code, title: "OS sintética", yard_id: yard.id },
        });
        const call = await tx.authorityRemovalRequest.create({
          data: {
            tenant_id: tenantId, credential_id: credential.id, work_order_id: order.id,
            yard_id: yard.id, plate, status,
            ...(status === "RECEIVED" ? { received_at: new Date(), received_by: receiver.id } : {}),
          },
        });
        return { callId: call.id, workOrderId: order.id };
      };
      return {
        open: await seed("ASSIGN-OPEN", "OPEN", "TST1A11"),
        received: await seed("ASSIGN-RECEIVED", "RECEIVED", "TST2A22"),
        closed: await seed("ASSIGN-CLOSED", "DISPATCHED", "TST3A33"),
        cancelled: await seed("ASSIGN-CANCELLED", "CANCELLED", "TST4A44"),
        rollback: await seed("ASSIGN-ROLLBACK", "OPEN", "TST5A55"),
        unrelated: await tx.workOrder.create({
          data: { tenant_id: tenantId, code: "ASSIGN-NO-CALL", title: "OS sem chamado", yard_id: yard.id },
        }),
      };
    });

    const readCall = (id: string) => inTenant((tx) => tx.authorityRemovalRequest.findUniqueOrThrow({ where: { id } }));
    const dispatch = (workOrderId: string) => inTenant((tx) => markDispatchedByWorkOrder(tx, tenantId, workOrderId));

    await t.test("despacha OPEN e RECEIVED e preserva o vínculo e o recebimento", async () => {
      for (const { callId, workOrderId } of [calls.open, calls.received]) {
        const before = await readCall(callId);
        assert.equal(await dispatch(workOrderId), 1);
        const after = await readCall(callId);
        assert.equal(after.status, "DISPATCHED");
        assert.equal(after.work_order_id, workOrderId);
        assert.deepEqual(after.received_at, before.received_at);
        assert.equal(after.received_by, before.received_by);
      }
    });

    await t.test("preserva integralmente chamado já despachado ou cancelado", async () => {
      for (const { callId, workOrderId } of [calls.closed, calls.cancelled]) {
        const before = await readCall(callId);
        assert.equal(await dispatch(workOrderId), 0);
        assert.deepEqual(await readCall(callId), before);
      }
    });

    await t.test("OS sem chamado retorna zero e preserva o chamado aberto de outra OS", async () => {
      const before = await readCall(calls.rollback.callId);
      assert.equal(await dispatch(calls.unrelated.id), 0);
      assert.deepEqual(await readCall(calls.rollback.callId), before);
    });

    await t.test("rollback do chamador desfaz a transição e mantém o chamado aberto", async () => {
      const { callId, workOrderId } = calls.rollback;
      const before = await readCall(callId);
      assert.equal(before.status, "OPEN");
      const rollback = new Error("reverter despacho");
      await assert.rejects(inTenant(async (tx) => {
        assert.equal(await markDispatchedByWorkOrder(tx, tenantId, workOrderId), 1);
        const inside = await tx.authorityRemovalRequest.findUniqueOrThrow({ where: { id: callId } });
        assert.equal(inside.status, "DISPATCHED");
        throw rollback;
      }), (error) => error === rollback);
      assert.deepEqual(await readCall(callId), before);
    });
  } finally {
    await inTenant(async (tx) => {
      await tx.authorityRemovalRequest.deleteMany({ where: { tenant_id: tenantId } });
      await tx.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await tx.user.deleteMany({ where: { tenant_id: tenantId } });
      await tx.authorityCredential.deleteMany({ where: { tenant_id: tenantId } });
      await tx.authorityUnit.deleteMany({ where: { tenant_id: tenantId } });
      await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
      await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    });
    await prisma.tenant.delete({ where: { id: tenantId } });
  }
});
