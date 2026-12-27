import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { CloudCostAllocationService } from "../src/modules/cloud-cost-allocation/index.js";
import { PrismaCloudCostAllocationRepository } from "../src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.js";

const connectionString = process.env.DATABASE_URL;
const periodStart = new Date("2036-06-01T00:00:00.000Z");
const periodEnd = new Date("2036-06-30T23:59:59.999Z");
const withinPeriod = new Date("2036-06-15T00:00:00.000Z");
const afterPeriod = new Date(periodEnd.getTime() + 1);

type FileRow = {
  tenant_id: string;
  size_bytes: number;
  created_at: Date;
  deleted_at: Date | null;
};

function genericFile(tenantId: string, bytes: number) {
  return {
    tenant_id: tenantId,
    size_bytes: bytes,
    created_at: periodStart,
    uploaded_at: periodStart,
    entity_type: "work_order",
    entity_id: randomUUID(),
    file_url: "memory://rateiofim/attachment",
    metadata: {},
  };
}

const storageModels = {
  attachment: async (client: PrismaClient, tenantId: string) => ({
    create: (row: FileRow) => client.attachment.create({
      data: { ...genericFile(tenantId, row.size_bytes), ...row },
    }),
    markDeleted: (id: string) => client.attachment.update({
      where: { tenant_id_id: { tenant_id: tenantId, id } },
      data: { deleted_at: afterPeriod },
    }),
  }),
  workOrderAttachment: async (client: PrismaClient, tenantId: string) => {
    const workOrder = await client.workOrder.create({
      data: { tenant_id: tenantId, code: `N9-${randomUUID()}`, title: "Rateio histórico" },
    });
    return {
      create: (row: FileRow) => client.workOrderAttachment.create({
        data: { ...row, work_order_id: workOrder.id, file_url: "memory://rateiofim/work-order", metadata: {} },
      }),
      markDeleted: (id: string) => client.workOrderAttachment.update({
        where: { tenant_id_id: { tenant_id: tenantId, id } },
        data: { deleted_at: afterPeriod },
      }),
    };
  },
  mobileEvidence: async (client: PrismaClient, tenantId: string) => {
    const actor = await client.user.create({
      data: { tenant_id: tenantId, name: "Operador de teste", email: `${randomUUID()}@example.test` },
    });
    return {
      create: (row: FileRow) => client.mobileEvidence.create({
        data: {
          ...row,
          actor_user_id: actor.id,
          client_evidence_id: randomUUID(),
          action_type: "evidence.field_photo",
          scope: "field",
          kind: "photo",
          metadata: {},
          fingerprint_sha256: "a".repeat(64),
          local_created_at: periodStart,
          file_status: "stored",
          file_id: randomUUID(),
          storage_provider: "local",
          storage_key: `local/${tenantId}/${randomUUID()}`,
          mime_type: "image/jpeg",
          checksum_sha256: "a".repeat(64),
          stored_at: periodStart,
        },
      }),
      markDeleted: (id: string) => client.mobileEvidence.update({
        where: { tenant_id_id: { tenant_id: tenantId, id } },
        data: { deleted_at: afterPeriod },
      }),
    };
  },
};

for (const [model, prepareFiles] of Object.entries(storageModels)) {
  test(`T-N9-DB · ${model}: recomposição preserva centavos e exclui o limite`, {
    skip: !connectionString && "PostgreSQL descartável obrigatório.",
  }, async () => {
    assert.ok(connectionString);
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    const importId = randomUUID();
    const tenantIds = [randomUUID(), randomUUID()];
    const [tenantA, tenantB] = tenantIds as [string, string];
    const tenants = tenantIds.map((id) => ({ id, name: "Rateio histórico", slug: `n9-${id}` }));

    // Cada caso usa somente suas organizações, mesmo se o CI compartilhar o banco.
    const repository = new class extends PrismaCloudCostAllocationRepository {
      override async listTenants() { return tenants; }
    }(client);
    const service = new CloudCostAllocationService(repository);

    try {
      await client.tenant.createMany({ data: tenants });
      await client.cloudCostImport.create({
        data: {
          id: importId, provider: "aws", source_type: "manual_csv", status: "completed",
          period_start: periodStart, period_end: periodEnd, imported_at: periodEnd,
          row_count: 1, total_unblended_cost: "10.04", currency: "USD", metadata: {},
        },
      });
      await client.cloudCostLineItem.create({
        data: {
          import_id: importId, provider: "aws",
          billing_period_start: periodStart, billing_period_end: periodEnd,
          service_code: "AmazonS3", usage_type: "TimedStorage-ByteHrs",
          unblended_cost: "10.04", currency: "USD", raw_line_hash: importId, metadata: {},
        },
      });
      await client.attachment.createMany({ data: [genericFile(tenantA, 1_000), genericFile(tenantB, 2_000)] });

      const files = await prepareFiles(client, tenantA);
      const file = { tenant_id: tenantA, created_at: periodStart };
      const active = await files.create({ ...file, size_bytes: 3_000, deleted_at: null });
      await files.create({ ...file, size_bytes: 700, deleted_at: withinPeriod });
      await files.create({ ...file, size_bytes: 1_100, deleted_at: periodEnd });

      const run = await service.createAllocationRun({ periodStart, periodEnd, importId });

      async function recompute() {
        const completed = await service.executeAllocationRun(run.id);
        assert.equal(completed.status, "completed", completed.errorMessage);
        const allocations = await service.listTenantAllocations(run.id);
        return Object.fromEntries(allocations.map((row) => [
          row.tenantId,
          { bytes: row.allocationBasisQuantity, cents: Math.round(row.allocatedCost * 100) },
        ]));
      }

      const before = await recompute();
      assert.deepEqual(before, {
        [tenantA]: { bytes: 4_000, cents: 669 },
        [tenantB]: { bytes: 2_000, cents: 335 },
      });

      await files.markDeleted(active.id);
      assert.deepEqual(await recompute(), before);
    } finally {
      try {
        const tenantScope = { tenant_id: { in: tenantIds } };
        await client.$transaction([
          client.cloudCostAllocationRun.deleteMany({ where: { import_id: importId } }),
          client.cloudCostLineItem.deleteMany({ where: { import_id: importId } }),
          client.cloudCostImport.deleteMany({ where: { id: importId } }),
          client.mobileEvidence.deleteMany({ where: tenantScope }),
          client.workOrderAttachment.deleteMany({ where: tenantScope }),
          client.attachment.deleteMany({ where: tenantScope }),
          client.workOrder.deleteMany({ where: tenantScope }),
          client.user.deleteMany({ where: tenantScope }),
          client.tenant.deleteMany({ where: { id: { in: tenantIds } } }),
        ]);
      } finally {
        await client.$disconnect();
      }
    }
  });
}
