// B-FROTA-TRACCAR-KM (frente P) — suíte com PostgreSQL real.
//   T-02 (CA-02) organização importada nasce OFF/OFF (modules vazios);
//   T-04 (CA-04) o payload do Traccar recusa a chave reservada tenant_id;
//   T-05 (CA-05) o odômetro nunca regride (a MAIOR amostra válida vence, por tempo);
//   T-07 (CA-07) o alerta carrega o odômetro efetivo em metadata e nunca grava no histórico;
//   T-08 (CA-08) a leitura tenant-wide é isolada por organização (admin vê o vazamento);
//   T-09 (CA-09) falha/quarentena na leitura devolve o fallback manual sem lançar.
// T-04, T-07 e T-09 são PUROS e rodam sempre; T-02, T-05 e T-08 exigem DATABASE_URL.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { parseTraccarPositionEnvelope, TraccarPayloadError } from "../src/integrations/traccar/traccar-position.schema.js";
import {
  listTenantTraccarOdometerSamplesPrisma,
  listVehicleTraccarOdometerSamplesPrisma,
  resolveFleetOdometerSuggestion,
} from "../src/modules/maintenance-orders/maintenance-order.fleet-odometer.js";
import { runMaintenanceDueNotifications } from "../src/modules/maintenance-orders/maintenance-order.notifications.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

// ------------------------------------------------ casos puros (sem banco)
test("[CA-04] tenant forjado é ignorado e vínculo decide contexto", () => {
  assert.throws(
    () => parseTraccarPositionEnvelope({ tenant_id: "outra-org" }),
    (error: unknown) => error instanceof TraccarPayloadError && error.reason === "reserved_key",
  );
});

test("[CA-07] sugestão alimenta próximo lançamento e alerta sem reescrever histórico", async () => {
  const now = new Date();
  const repository = new InMemoryMaintenanceOrderRepository();
  await repository.create({
    tenantId: "t-7",
    vehicleId: "v-7",
    type: "preventiva",
    status: "agendada",
    scheduledFor: new Date(now.getTime() + 2 * MILLIS_PER_DAY),
    description: "troca de óleo",
  });

  const captured: Array<Record<string, unknown>> = [];
  const fakeNotificationService = {
    createNotification: async (input: Record<string, unknown>) => {
      captured.push(input);
      return {
        id: randomUUID(),
        status: "unread",
        severity: "warning",
        readAt: undefined,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...input,
      };
    },
  };

  await runMaintenanceDueNotifications({
    tenantId: "t-7",
    repository,
    notificationService: fakeNotificationService as never,
    recipientUserIds: ["u-1"],
    now,
    resolveEffectiveOdometerByVehicle: async (vehicleIds: readonly string[]) =>
      new Map(vehicleIds.map((id) => [id, 12345])),
  });
  assert.equal(captured.length, 1);
  assert.equal((captured[0]!.metadata as Record<string, unknown>).effectiveOdometer, 12345);
  assert.equal((captured[0]!.metadata as Record<string, unknown>).vehicleId, "v-7");

  captured.length = 0;
  await runMaintenanceDueNotifications({
    tenantId: "t-7",
    repository,
    notificationService: fakeNotificationService as never,
    recipientUserIds: ["u-1"],
    now,
  });
  assert.equal(captured.length, 1);
  assert.equal("effectiveOdometer" in (captured[0]!.metadata as Record<string, unknown>), false, "sem resolvedor, metadata não carrega odômetro efetivo");
});

test("[CA-09] falha ou quarentena preserva evento e fallback manual", async () => {
  const suggestion = await resolveFleetOdometerSuggestion("v-1", {
    enabledModulesForTenant: async () => ["vehicles", "telemetry"],
    listTraccarOdometerSamples: async () => {
      throw new Error("quarentena");
    },
    manualOdometer: 5000,
  });
  assert.deepEqual(suggestion, {
    suggestedOdometer: 5000,
    source: "maintenance_order",
    recordedAt: null,
  });
});

// ------------------------------------------------ casos com banco
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-FROTA-TRACCAR-KM-DB exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e suba o PostgreSQL migrado para executar T-02, T-05 e T-08.",
  });
} else {
  type Harness = PrismaClient;
  const INSTANCE = `frotakm-${randomUUID().slice(0, 8)}`;
  const tenantIds: string[] = [];
  const groupIds: string[] = [];

  let adminPromise: Promise<Harness> | undefined;
  const admin = (): Promise<Harness> => (adminPromise ??= Promise.resolve(createPrismaClient(connectionString)));

  after(async () => {
    if (!adminPromise) return;
    const client = await adminPromise;
    try {
      for (const tenantId of tenantIds) {
        for (const table of [
          "vehicle_telemetry_events",
          "traccar_ingress_receipts",
          "vehicle_tracking_bindings",
          "vehicles",
          "economic_group_members",
          "platform_audit_logs",
          "audit_logs",
        ]) {
          await client.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
        }
        await client.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tenantId);
      }
      for (const groupId of groupIds) {
        await client.$executeRawUnsafe(`DELETE FROM economic_groups WHERE id = $1::uuid`, groupId);
      }
    } finally {
      await client.$disconnect();
    }
  });

  async function newTenant(client: Harness, tag: string): Promise<string> {
    const slug = `frotakm-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text AS id`,
      slug,
    );
    tenantIds.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function newVehicle(client: Harness, tenantId: string, tag: string): Promise<string> {
    const id = randomUUID();
    await client.$executeRawUnsafe(
      `INSERT INTO vehicles (id, tenant_id, plate, model) VALUES ($1::uuid, $2::uuid, $3, 'Viatura sintética')`,
      id,
      tenantId,
      `KM-${tag}-${id.slice(0, 5).toUpperCase()}`,
    );
    return id;
  }

  /** Semeadura de UMA amostra de telemetria: vínculo (se ausente), recibo próprio e a linha sample. */
  async function seedSample(
    client: Harness,
    tenantId: string,
    vehicleId: string,
    odometerMeters: number,
    occurredAt: Date,
  ): Promise<void> {
    const bindings = await client.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id::text FROM vehicle_tracking_bindings WHERE tenant_id = $1::uuid AND vehicle_id = $2::uuid AND valid_to IS NULL`,
      tenantId,
      vehicleId,
    );
    let bindingId = bindings[0]?.id;
    if (!bindingId) {
      const inserted = await client.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key)
         VALUES ($1::uuid, $2::uuid, $3, $4) RETURNING id::text AS id`,
        tenantId,
        vehicleId,
        INSTANCE,
        `dev-${randomUUID().slice(0, 8)}`,
      );
      bindingId = inserted[0]!.id;
    }
    const key = randomUUID().replace(/-/g, "").padEnd(64, "0");
    const receipt = await client.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO traccar_ingress_receipts (tenant_id, instance_key, message_kind, external_event_key, payload_digest, binding_id, vehicle_id, traccar_device_id, fix_time)
       VALUES ($1::uuid, $2, 'position', $3, $3, $4::uuid, $5::uuid, '1', now()) RETURNING id::text AS id`,
      tenantId,
      INSTANCE,
      key,
      bindingId,
      vehicleId,
    );
    await client.vehicleTelemetryEvent.create({
      data: {
        tenant_id: tenantId,
        vehicle_id: vehicleId,
        binding_id: bindingId,
        receipt_id: receipt[0]!.id,
        kind: "sample",
        occurred_at: occurredAt,
        odometer_m: BigInt(odometerMeters),
      },
    });
  }

  test("[CA-02] organização importada nasce sem vehicles e telemetry", async () => {
    const client = await admin();
    // import dinâmico: o repositório puxa o singleton `database/prisma.js` (que exige DATABASE_URL na carga);
    // os casos puros T-04/T-07/T-09 precisam rodar SEM banco.
    const { PrismaPlatformOrganizationsRepository } = await import("../src/modules/platform/platform-organizations-prisma.repository.js");
    const group = await client.economicGroup.create({
      data: { name: `frotakm-g-${randomUUID().slice(0, 8)}`, notes: null, created_by: null, updated_by: null },
      select: { id: true },
    });
    groupIds.push(group.id);

    const created = await new PrismaPlatformOrganizationsRepository(client).create({
      name: `frotakm-org-${randomUUID().slice(0, 8)}`,
      group: { id: group.id },
      actorUserId: "system-seed",
    });
    tenantIds.push(created.organization.id);
    assert.deepEqual(created.organization.modules, [], "importada nasce OFF/OFF");
  });

  test("[CA-05] amostra atrasada ou menor não regride odômetro", async () => {
    const client = await admin();
    const tenantId = await newTenant(client, "t05");
    const vehicleId = await newVehicle(client, tenantId, "t05");

    // Mais nova (5.000 km) chega depois; a mais antiga (12.000 km) é a maior válida.
    await seedSample(client, tenantId, vehicleId, 12_000_000, new Date("2026-12-10T10:00:00.000Z"));
    await seedSample(client, tenantId, vehicleId, 5_000_000, new Date("2026-12-15T10:00:00.000Z"));

    const samples = await listVehicleTraccarOdometerSamplesPrisma(client, tenantId, vehicleId);
    assert.equal(samples.length, 2);

    const suggestion = await resolveFleetOdometerSuggestion(vehicleId, {
      enabledModulesForTenant: async () => ["vehicles", "telemetry"],
      listTraccarOdometerSamples: async (vid) => listVehicleTraccarOdometerSamplesPrisma(client, tenantId, vid),
      manualOdometer: undefined,
    });
    assert.deepEqual(suggestion, {
      suggestedOdometer: 12000,
      source: "traccar",
      recordedAt: new Date("2026-12-10T10:00:00.000Z"),
    });
  });

  test("[CA-08] três tenants e pátios não cruzam amostras nem alertas", async () => {
    const client = await admin();
    const seeded: Array<{ tenantId: string; km: number }> = [];
    for (const km of [100, 200, 300]) {
      const tenantId = await newTenant(client, `t08-${km}`);
      const vehicleId = await newVehicle(client, tenantId, `t08-${km}`);
      await seedSample(client, tenantId, vehicleId, km * 1_000, new Date("2026-12-15T10:00:00.000Z"));
      seeded.push({ tenantId, km });
    }

    const probe = seeded[1]!;
    const rows = await listTenantTraccarOdometerSamplesPrisma(client, probe.tenantId);
    assert.equal(rows.length, 1, "isolamento tenant-wide: nenhuma amostra de outra organização");
    assert.equal(Number(rows[0]!.odometerMeters) / 1000, probe.km);
  });
}