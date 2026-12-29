import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./auth-identity-fixture.js";

// Mundo de banco dos chamados do órgão (B-LEG-M10-02a): duas organizações, unidades em árvore, credenciais e pedidos. A
// semente entra pelo administrador; o que está sob teste usa o papel efêmero sem BYPASSRLS. Nada de `src/` entra por import
// estático: a suíte ajusta o ambiente antes.

export type CallSeed = {
  readonly unitId: string | null;
  readonly credentialId: string;
  readonly status?: "OPEN" | "RECEIVED" | "DISPATCHED" | "CANCELLED";
  readonly mergedIntoId?: string;
  readonly requestedAt?: Date;
  readonly dispatch?: { readonly status: string; readonly acceptedAt?: Date; readonly arrivedAt?: Date; readonly completedAt?: Date; readonly metadata?: Prisma.InputJsonObject };
};

export type SeededCall = { readonly id: string; readonly callRef: string; readonly workOrderId: string | null; readonly dispatchId: string | null };

export async function openCallsWorld(connectionString: string) {
  const { createPrismaClient } = await import("../../src/database/pg-connection.js");
  const { PrismaAuthorityRemovalCallsRepository } = await import("../../src/modules/authority/authority-removal-calls.repository.js");
  const { PrismaAuthorityUnitRepository } = await import("../../src/modules/authority/authority-unit.repository.js");
  const admin = createPrismaClient(connectionString, { max: 6 });
  const tenantIds: string[] = [];
  let role: EphemeralRole | undefined;

  const seedOrganization = async () => {
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: `Chamados ${suffix}`, slug: `chamados-${suffix}` } });
    tenantIds.push(tenant.id);
    const tenantId = tenant.id;
    const operator = await admin.user.create({ data: { tenant_id: tenantId, name: "Motorista sintético", email: `m-${suffix}@example.test` } });
    const branch = await admin.branch.create({
      data: { tenant_id: tenantId, name: "Filial sintética", code: `CH-${suffix.slice(0, 12)}`, kind: "FILIAL", status: "active" },
    });
    const yard = await admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio sintético", address: "Rua Sintética" },
    });
    return {
      tenantId,
      operatorId: operator.id,
      async unit(parentUnitId: string | null = null): Promise<string> {
        const unit = await admin.authorityUnit.create({
          data: { tenant_id: tenantId, kind: "ORGAO", name: `Órgão ${randomUUID()}`, parent_unit_id: parentUnitId },
        });
        return unit.id;
      },
      async credential(unitId: string | null): Promise<string> {
        const credential = await admin.authorityCredential.create({
          data: { tenant_id: tenantId, authority_name: "Órgão sintético", username: `u-${randomUUID()}`, password_hash: "sintetico", authority_unit_id: unitId },
        });
        return credential.id;
      },
      async call(seed: CallSeed): Promise<SeededCall> {
        const status = seed.mergedIntoId ? "CANCELLED" : seed.status ?? (seed.dispatch ? "DISPATCHED" : "OPEN");
        const workOrder = seed.dispatch || status === "RECEIVED"
          ? await admin.workOrder.create({ data: { tenant_id: tenantId, code: `CH-${randomUUID()}`, title: "Remoção sintética", yard_id: yard.id } })
          : null;
        const request = await admin.authorityRemovalRequest.create({
          data: {
            tenant_id: tenantId, credential_id: seed.credentialId, authority_unit_id: seed.unitId, status,
            plate: randomUUID().replaceAll("-", "").slice(0, 7).toUpperCase(), requested_at: seed.requestedAt,
            merged_into_id: seed.mergedIntoId, work_order_id: workOrder?.id, yard_id: yard.id,
            address: "Rua Reservada, 10", latitude: -23.5, longitude: -46.6,
            ...(status === "RECEIVED" ? { received_at: new Date(), received_by: operator.id } : {}),
          },
        });
        const dispatch = seed.dispatch && workOrder
          ? await admin.fieldDispatch.create({
              data: {
                tenant_id: tenantId, work_order_id: workOrder.id, operator_user_id: operator.id, status: seed.dispatch.status,
                accepted_at: seed.dispatch.acceptedAt, arrived_at: seed.dispatch.arrivedAt, completed_at: seed.dispatch.completedAt,
                metadata: seed.dispatch.metadata ?? {},
              },
            })
          : null;
        return { id: request.id, callRef: request.photo_target_ref, workOrderId: workOrder?.id ?? null, dispatchId: dispatch?.id ?? null };
      },
      async event(call: SeededCall, from: string | null, to: string, at: Date): Promise<void> {
        await admin.fieldDispatchEvent.create({
          data: {
            tenant_id: tenantId, dispatch_id: call.dispatchId!, work_order_id: call.workOrderId!, event_type: "field_dispatch_status_changed",
            from_status: from, to_status: to, message: "mensagem interna", metadata: {}, created_at: at,
          },
        });
      },
      stored: (id: string) =>
        admin.authorityRemovalRequest.findFirstOrThrow({
          where: { tenant_id: tenantId, id },
          select: { status: true, authority_arrival_confirmed_at: true, authority_arrival_confirmed_by: true },
        }),
      audits: (id: string) =>
        admin.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: id, action: "authority_removal.arrival_confirmed" } }),
    };
  };

  const close = async () => {
    try {
      await role?.drop();
    } finally {
      try {
        for (const tenantId of tenantIds) {
          await admin.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
            for (const table of [
              "field_dispatch_events", "field_dispatches", "field_operator_locations", "authority_removal_requests", "audit_logs",
              "portal_access_logs", "work_orders", "authority_credentials", "authority_units", "yards", "branches", "users",
            ]) await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          });
          await admin.tenant.delete({ where: { id: tenantId } });
        }
      } finally {
        await admin.$disconnect();
      }
    }
  };

  try {
    const [a, b] = [await seedOrganization(), await seedOrganization()];
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 6 }));
    return {
      admin, a, b, close,
      roleName: role.roleName,
      client: role.client,
      calls: new PrismaAuthorityRemovalCallsRepository(role.client),
      units: new PrismaAuthorityUnitRepository(role.client),
      /** Espera, sem relógio fixo, que `count` conexões do papel sob teste parem numa trava. */
      async waitBlocked(count: number): Promise<void> {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          const [row] = await admin.$queryRaw<Array<{ waiting: number }>>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE usename = ${role!.roleName} AND wait_event_type = 'Lock'`;
          if (row!.waiting >= count) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error(`Esperava ${count} conexões paradas na trava.`);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
