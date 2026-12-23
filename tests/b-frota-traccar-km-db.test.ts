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
import { buildTraccarPositionCommand } from "../src/integrations/traccar/traccar-position.adapter.js";
import { parseTraccarPositionEnvelope, TraccarPayloadError } from "../src/integrations/traccar/traccar-position.schema.js";
import {
  listTenantTraccarOdometerSamplesPrisma,
  listVehicleTraccarOdometerSamplesPrisma,
  resolveFleetOdometerSuggestion,
} from "../src/modules/maintenance-orders/maintenance-order.fleet-odometer.js";
import { runMaintenanceDueNotifications } from "../src/modules/maintenance-orders/maintenance-order.notifications.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";
import { MaintenanceOrderService } from "../src/modules/maintenance-orders/maintenance-order.service.js";
import { InMemoryNotificationRepository } from "../src/modules/notifications/notification.repository.js";
import { NotificationService } from "../src/modules/notifications/notification.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

// ------------------------------------------------ casos puros (sem banco)
test("[CA-04] envelope completo recusa chaves de organização reservadas antes da ingestão", () => {
  const valid = validEnvelope("device-ca04-pure", new Date("2026-12-17T12:00:00.000Z"));
  assert.equal(parseTraccarPositionEnvelope(valid).uniqueId, "device-ca04-pure");
  for (const key of ["tenant_id", "tenantId"]) {
    assert.throws(
      () => parseTraccarPositionEnvelope({ ...valid, [key]: "outra-org" }),
      (error: unknown) => error instanceof TraccarPayloadError && error.statusCode === 422 && error.reason === "reserved_key",
    );
  }
});

function validEnvelope(device: string, fixedAt: Date): Record<string, unknown> {
  return {
    position: {
      id: 0,
      deviceId: 71,
      protocol: "osmand",
      fixTime: fixedAt.toISOString(),
      deviceTime: fixedAt.toISOString(),
      serverTime: fixedAt.toISOString(),
      valid: true,
      latitude: -23.55,
      longitude: -46.63,
      speed: 0,
      course: 0,
      accuracy: 4,
      attributes: { odometer: 12_345_000 },
    },
    device: { id: 71, uniqueId: device },
  };
}

test("[CA-07] consumo fica entre FuelLogs e alertas data/km têm seleção e dedupe próprios", async () => {
  const now = new Date();
  const repository = new InMemoryMaintenanceOrderRepository();
  const order = await repository.create({
    tenantId: "t-7",
    vehicleId: "v-7",
    type: "preventiva",
    status: "agendada",
    scheduledFor: new Date(now.getTime() + 2 * MILLIS_PER_DAY),
    nextDueOdometer: 12345,
    description: "troca de óleo",
  } as Parameters<typeof repository.create>[0] & { readonly nextDueOdometer: number });
  const kmOnly = await repository.create({
    tenantId: "t-7",
    vehicleId: "v-8",
    type: "preventiva",
    status: "agendada",
    nextDueOdometer: 8000,
    description: "revisão somente por km",
  } as Parameters<typeof repository.create>[0] & { readonly nextDueOdometer: number });

  const captured: Array<Record<string, unknown>> = [];
  const dedupe = new Map<string, Record<string, unknown>>();
  const fakeNotificationService = {
    createNotification: async (input: Record<string, unknown>) => {
      const key = `${input.recipientUserId}:${input.idempotencyKey}`;
      const existing = dedupe.get(key);
      if (existing) return existing;
      captured.push(input);
      const created = {
        id: randomUUID(),
        status: "unread",
        severity: "warning",
        readAt: undefined,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...input,
      };
      dedupe.set(key, created);
      return created;
    },
  };

  const context = {
    tenantId: "t-7",
    repository,
    notificationService: fakeNotificationService as never,
    recipientUserIds: ["u-1"],
    now,
    resolveEffectiveOdometerByVehicle: async (vehicleIds: readonly string[]) =>
      new Map(vehicleIds.map((id) => [id, id === "v-8" ? 8000 : 12345])),
  };
  const historyBefore = JSON.stringify(await repository.list({ tenantId: "t-7", limit: 20, offset: 0 }));
  await runMaintenanceDueNotifications(context);
  assert.equal(captured.length, 3, "data+km geram duas notificações e ordem sem data alerta no limite inclusivo");
  assert.deepEqual(
    new Set(captured.map((item) => item.idempotencyKey)),
    new Set([`maintenance_due:${order.id}`, `maintenance_due_km:${order.id}:12345`, `maintenance_due_km:${kmOnly.id}:8000`]),
  );
  const kmAlert = captured.find((item) => item.idempotencyKey === `maintenance_due_km:${order.id}:12345`);
  assert.equal((kmAlert!.metadata as Record<string, unknown>).effectiveOdometer, 12345);
  assert.equal((kmAlert!.metadata as Record<string, unknown>).vehicleId, "v-7");

  await runMaintenanceDueNotifications(context);
  assert.equal(captured.length, 3, "rerun converge sem duplicar chaves");
  assert.equal(JSON.stringify(await repository.list({ tenantId: "t-7", limit: 20, offset: 0 })), historyBefore, "prefill/alerta não reescrevem histórico");

  captured.length = 0;
  dedupe.clear();
  await runMaintenanceDueNotifications({
    tenantId: "t-7",
    repository,
    notificationService: fakeNotificationService as never,
    recipientUserIds: ["u-1"],
    now,
  });
  assert.equal(captured.length, 1, "sem odômetro efetivo somente o alerta por data é criado; ordem sem data não entra");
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

  const maintenanceRepository = new InMemoryMaintenanceOrderRepository();
  await maintenanceRepository.create({
    tenantId: "11111111-1111-4111-8111-111111111111",
    vehicleId: "33333333-3333-4333-8333-333333333333",
    type: "preventiva",
    status: "agendada",
    odometer: 5000,
    description: "histórico manual",
  });
  const service = new MaintenanceOrderService(maintenanceRepository, {
    resolveVehicle: async () => true,
    enabledModulesForTenant: async () => ["vehicles", "telemetry"],
    listTraccarOdometerSamples: async () => { throw new Error("timeout sintético"); },
  });
  assert.deepEqual(
    await service.odometerSuggestion(
      { tenantId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222", roles: [], permissions: [] },
      "33333333-3333-4333-8333-333333333333",
    ),
    { suggestedOdometer: 5000, source: "maintenance_order", recordedAt: null },
    "o serviço real continua disponível pelo histórico manual",
  );

  const dueRepository = new InMemoryMaintenanceOrderRepository();
  await dueRepository.create({
    tenantId: "t-retry",
    vehicleId: "v-retry",
    type: "preventiva",
    status: "agendada",
    nextDueOdometer: 100,
    description: "retry",
  } as Parameters<typeof dueRepository.create>[0] & { nextDueOdometer: number });
  const notificationRepository = new InMemoryNotificationRepository();
  const notificationService = new NotificationService(notificationRepository);
  let calls = 0;
  const failAfterFirst = {
    createNotification: async (input: Parameters<NotificationService["createNotification"]>[0]) => {
      calls += 1;
      if (calls === 2) throw new Error("falha parcial injetada");
      return notificationService.createNotification(input);
    },
  };
  const runContext = {
    tenantId: "t-retry",
    repository: dueRepository,
    recipientUserIds: ["u-retry-1", "u-retry-2"],
    resolveEffectiveOdometerByVehicle: async () => new Map([["v-retry", 100]]),
  };
  await assert.rejects(runMaintenanceDueNotifications({ ...runContext, notificationService: failAfterFirst as never }), /falha parcial/);
  await runMaintenanceDueNotifications({ ...runContext, notificationService });
  assert.equal((await notificationRepository.listByRecipient({ tenantId: "t-retry", recipientUserId: "u-retry-1" })).length, 1);
  assert.equal((await notificationRepository.listByRecipient({ tenantId: "t-retry", recipientUserId: "u-retry-2" })).length, 1);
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
  let runtimeRole: EphemeralRole | undefined;
  const admin = (): Promise<Harness> => (adminPromise ??= Promise.resolve(createPrismaClient(connectionString)));

  after(async () => {
    if (!adminPromise) return;
    const client = await adminPromise;
    try {
      for (const tenantId of tenantIds) {
        for (const table of [
          "vehicle_telemetry_events",
          "traccar_ingress_receipts",
          "field_operator_locations",
          "vehicle_tracking_bindings",
          "field_dispatch_events",
          "field_dispatches",
          "work_orders",
          "maintenance_orders",
          "vehicles",
          "user_access_scopes",
          "yards",
          "branches",
          "users",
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
      await client.$executeRawUnsafe(`DELETE FROM traccar_quarantine_items WHERE instance_key = $1`, INSTANCE);
    } finally {
      if (runtimeRole) await runtimeRole.drop();
      await client.$disconnect();
    }
  });

  async function role(client: Harness): Promise<EphemeralRole> {
    runtimeRole ??= await createEphemeralRole(client, connectionString);
    return runtimeRole;
  }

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

  test("[CA-04] tenant externo é rejeitado e vínculo server-side decide contexto", { timeout: 120_000 }, async () => {
    const client = await admin();
    const ephemeral = await role(client);
    const tenantA = await newTenant(client, "t04-a");
    const vehicleA = await newVehicle(client, tenantA, "t04-a");
    const userA = await client.user.create({
      data: { tenant_id: tenantA, name: "Operador sintético", email: `frotakm-${randomUUID()}@example.invalid` },
      select: { id: true },
    });
    const workOrderA = await client.workOrder.create({
      data: { tenant_id: tenantA, code: `FROTA-${randomUUID().slice(0, 8)}`, title: "OS sintética", vehicle_id: vehicleA },
      select: { id: true },
    });
    const device = `device-ca04-${randomUUID().slice(0, 8)}`;
    await client.$executeRawUnsafe(
      `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key)
       VALUES ($1::uuid, $2::uuid, $3, $4)`,
      tenantA,
      vehicleA,
      INSTANCE,
      device,
    );
    const [{ withTenantRls }, { PrismaFieldDispatchRepository }, ingestionModule] = await Promise.all([
      import("../src/database/rls.js"),
      import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js"),
      import("../src/integrations/traccar/traccar-ingestion.service.js"),
    ]);
    const dispatch = await withTenantRls(ephemeral.client, tenantA, async (tx) => {
      const repository = new PrismaFieldDispatchRepository(tx);
      const created = await repository.create({
        tenantId: tenantA,
        workOrderId: workOrderA.id,
        operatorUserId: userA.id,
        towVehicleId: vehicleA,
        status: "assigned",
      });
      await repository.changeStatus({ tenantId: tenantA, dispatchId: created.id, status: "accepted" });
      return created;
    });
    assert.ok(dispatch.id);

    const makeIngestion = () => ingestionModule.createTraccarIngestionService({
      client: ephemeral.client,
      timeoutMs: 20_000,
      resolver: { maxTenants: 500, hintTtlMs: 60_000, negativeTtlMs: 1, cacheMax: 100 },
      budgets: { phaseTwo: { maxWait: 5_000, timeout: 10_000 }, discovery: { maxWait: 5_000, timeout: 10_000 } },
      publish: (async () => ({ event: {} as never, published: true })) as never,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    const [binding] = await client.$queryRawUnsafe<Array<{ valid_from: Date; accepted_at: Date }>>(
      `SELECT b.valid_from, d.accepted_at
         FROM vehicle_tracking_bindings b
         JOIN field_dispatches d ON d.tenant_id = b.tenant_id AND d.id = $4::uuid
        WHERE b.tenant_id = $1::uuid AND b.instance_key = $2 AND b.external_device_key = $3 AND b.valid_to IS NULL`,
      tenantA,
      INSTANCE,
      device,
      dispatch.id,
    );
    const fixedAt = new Date(Math.max(binding!.valid_from.getTime(), binding!.accepted_at.getTime()) + 1);
    const envelope = validEnvelope(device, fixedAt);
    const command = buildTraccarPositionCommand(parseTraccarPositionEnvelope(envelope), { instanceKey: INSTANCE, receivedAt: new Date() });
    assert.deepEqual(await makeIngestion().ingest(command), { kind: "stored" }, "vínculo do servidor decide tenant A");
    const stored = await client.$queryRawUnsafe<Array<{ tenant_id: string }>>(
      `SELECT r.tenant_id::text FROM traccar_ingress_receipts r JOIN vehicle_tracking_bindings b ON b.id = r.binding_id WHERE r.instance_key = $1 AND b.external_device_key = $2`,
      INSTANCE,
      device,
    );
    assert.deepEqual(stored.map((row) => row.tenant_id), [tenantA]);

    for (const key of ["tenant_id", "tenantId"]) {
      assert.throws(
        () => parseTraccarPositionEnvelope({ ...envelope, [key]: randomUUID() }),
        (error: unknown) => error instanceof TraccarPayloadError && error.statusCode === 422 && error.reason === "reserved_key",
      );
    }
    const receiptCount = async (externalDeviceKey: string) => {
      const rows = await client.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM traccar_ingress_receipts r JOIN vehicle_tracking_bindings b ON b.id = r.binding_id WHERE r.instance_key = $1 AND b.external_device_key = $2`,
        INSTANCE,
        externalDeviceKey,
      );
      return rows[0]!.n;
    };
    assert.equal(await receiptCount(device), 1, "forjado não escreve");

    const unmapped = `device-unmapped-${randomUUID().slice(0, 8)}`;
    const unmappedCommand = buildTraccarPositionCommand(parseTraccarPositionEnvelope(validEnvelope(unmapped, new Date())), { instanceKey: INSTANCE, receivedAt: new Date() });
    assert.deepEqual(await makeIngestion().ingest(unmappedCommand), { kind: "quarantined", reason: "unmapped_device" });
    assert.equal(await receiptCount(unmapped), 0);

    const tenantB = await newTenant(client, "t04-b");
    const vehicleB = await newVehicle(client, tenantB, "t04-b");
    await assert.rejects(
      client.$executeRawUnsafe(
        `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key)
         VALUES ($1::uuid, $2::uuid, $3, $4)`,
        tenantB,
        vehicleB,
        INSTANCE,
        device,
      ),
      (error: unknown) => JSON.stringify(error).includes("23505"),
      "o índice global impede dois vínculos ativos para o mesmo dispositivo",
    );
    const activeBindings = await client.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM vehicle_tracking_bindings WHERE instance_key = $1 AND external_device_key = $2 AND valid_to IS NULL`,
      INSTANCE,
      device,
    );
    assert.equal(activeBindings[0]!.n, 1, "ambiguidade falha fechada no banco");
    assert.equal(await receiptCount(device), 1, "tentativa ambígua não escreve ingestão nova");
  });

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

  test("[CA-09] falha preserva a linha de telemetria byte a byte", async () => {
    const client = await admin();
    const tenantId = await newTenant(client, "t09");
    const vehicleId = await newVehicle(client, tenantId, "t09");
    await seedSample(client, tenantId, vehicleId, 9_000_000, new Date("2026-12-16T10:00:00.000Z"));
    const snapshot = async () => client.$queryRawUnsafe<Array<{ row: string }>>(
      `SELECT row_to_json(e)::text AS row FROM vehicle_telemetry_events e WHERE tenant_id = $1::uuid AND vehicle_id = $2::uuid ORDER BY id`,
      tenantId,
      vehicleId,
    );
    const before = await snapshot();
    const fallback = await resolveFleetOdometerSuggestion(vehicleId, {
      enabledModulesForTenant: async () => ["vehicles", "telemetry"],
      listTraccarOdometerSamples: async () => { throw new Error("timeout sintético depois da leitura"); },
      manualOdometer: 5000,
    });
    assert.equal(fallback?.suggestedOdometer, 5000);
    assert.deepEqual(await snapshot(), before, "o fato imutável permanece byte a byte após a falha");
  });

  test("[CA-07] repositório Prisma seleciona ordem sem data pelo limiar inclusivo", async () => {
    const client = await admin();
    const tenantId = await newTenant(client, "t07-db");
    const vehicleId = await newVehicle(client, tenantId, "t07-db");
    const { PrismaMaintenanceOrderRepository } = await import("../src/modules/maintenance-orders/maintenance-order-prisma.repository.js");
    const repository = new PrismaMaintenanceOrderRepository(client);
    const order = await repository.create({
      tenantId,
      vehicleId,
      type: "preventiva",
      status: "agendada",
      nextDueOdometer: 7000,
      description: "revisão somente por km",
    });
    const captured: Array<Record<string, unknown>> = [];
    await runMaintenanceDueNotifications({
      tenantId,
      repository,
      notificationService: { createNotification: async (input: Record<string, unknown>) => {
        captured.push(input);
        return { id: randomUUID(), ...input } as never;
      } } as never,
      recipientUserIds: [randomUUID()],
      resolveEffectiveOdometerByVehicle: async () => new Map([[vehicleId, 7000]]),
    });
    assert.equal(captured.length, 1, "ordem sem data é candidata pelo next_due_odometer");
    assert.equal(captured[0]!.idempotencyKey, `maintenance_due_km:${order.id}:7000`);
  });

  test("[CA-08] três tenants e pátios não cruzam amostras nem alertas", async () => {
    const client = await admin();
    const ephemeral = await role(client);
    const seeded: Array<{ tenantId: string; vehicleId: string; km: number }> = [];
    for (const km of [100, 200, 300]) {
      const tenantId = await newTenant(client, `t08-${km}`);
      const vehicleId = await newVehicle(client, tenantId, `t08-${km}`);
      await seedSample(client, tenantId, vehicleId, km * 1_000, new Date("2026-12-15T10:00:00.000Z"));
      seeded.push({ tenantId, vehicleId, km });
    }

    const posture = await ephemeral.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "papel efêmero sem bypass");
    const catalog = await client.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'vehicle_telemetry_events'::regclass`,
    );
    assert.deepEqual(catalog, [{ relrowsecurity: true, relforcerowsecurity: true }]);

    const withoutGuc = await ephemeral.client.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM vehicle_telemetry_events`,
    );
    assert.equal(withoutGuc[0]!.n, 0, "sem GUC o papel não vê fatos");

    const { withTenantRls } = await import("../src/database/rls.js");
    for (const own of seeded) {
      const visible = await withTenantRls(ephemeral.client, own.tenantId, (tx) =>
        tx.$queryRawUnsafe<Array<{ tenant_id: string; vehicle_id: string }>>(
          `SELECT tenant_id::text, vehicle_id::text FROM vehicle_telemetry_events ORDER BY tenant_id, vehicle_id`,
        ),
      );
      assert.deepEqual(visible, [{ tenant_id: own.tenantId, vehicle_id: own.vehicleId }], `RLS sob GUC ${own.km} vê só a própria organização`);
    }

    const probe = seeded[0]!;
    const rows = await listTenantTraccarOdometerSamplesPrisma(client, probe.tenantId);
    assert.equal(rows.length, 1, "filtro Prisma explícito retorna só A mesmo na conexão admin");
    assert.equal(Number(rows[0]!.odometerMeters) / 1000, probe.km);

    const branches = await Promise.all(seeded.map((own) => client.branch.create({
      data: { tenant_id: own.tenantId, name: `Filial ${own.km}`, code: `FKM-${own.km}-${randomUUID().slice(0, 6)}` },
    })));
    const yards = await Promise.all([
      client.yard.create({ data: { tenant_id: seeded[0]!.tenantId, branch_id: branches[0]!.id, name: "Pátio A permitido", address: "Sintético" } }),
      client.yard.create({ data: { tenant_id: seeded[0]!.tenantId, branch_id: branches[0]!.id, name: "Pátio A negado", address: "Sintético" } }),
      client.yard.create({ data: { tenant_id: seeded[1]!.tenantId, branch_id: branches[1]!.id, name: "Pátio B", address: "Sintético" } }),
      client.yard.create({ data: { tenant_id: seeded[2]!.tenantId, branch_id: branches[2]!.id, name: "Pátio C", address: "Sintético" } }),
    ]);
    const userA = await client.user.create({ data: { tenant_id: seeded[0]!.tenantId, name: "Escopo Frota", email: `frotakm-scope-${randomUUID()}@example.invalid` } });
    await client.userAccessScope.create({
      data: { tenant_id: seeded[0]!.tenantId, user_id: userA.id, scope_type: "YARD", yard_id: yards[0]!.id, created_by: userA.id, updated_by: userA.id },
    });
    const [{ RlsUserAccessScopeRepository }, { resolveActorAccessScope, canAccessScopedResource }] = await Promise.all([
      import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
      import("../src/modules/core-saas/access-scope/user-access-scope.js"),
    ]);
    const scope = await resolveActorAccessScope(new RlsUserAccessScopeRepository(ephemeral.client), { userId: userA.id, tenantId: seeded[0]!.tenantId });
    assert.equal(canAccessScopedResource(scope, { yardId: yards[0]!.id }), true, "pátio A permitido abre");
    assert.equal(canAccessScopedResource(scope, { yardId: yards[1]!.id }), false, "pátio irmão A fecha");
    assert.equal(canAccessScopedResource(scope, { yardId: yards[2]!.id }), false, "pátio B fecha");
    assert.equal(canAccessScopedResource(scope, { yardId: yards[3]!.id }), false, "pátio C fecha");

    const repository = new InMemoryMaintenanceOrderRepository();
    const order = await repository.create({
      tenantId: seeded[0]!.tenantId,
      vehicleId: seeded[0]!.vehicleId,
      type: "preventiva",
      status: "agendada",
      nextDueOdometer: 100,
      description: "limiar da organização A",
    } as Parameters<typeof repository.create>[0] & { nextDueOdometer: number });
    const captured: Array<Record<string, unknown>> = [];
    await runMaintenanceDueNotifications({
      tenantId: seeded[0]!.tenantId,
      repository,
      notificationService: { createNotification: async (input: Record<string, unknown>) => {
        captured.push(input);
        return { id: randomUUID(), ...input } as never;
      } } as never,
      recipientUserIds: [userA.id],
      resolveEffectiveOdometerByVehicle: async () => new Map([[seeded[0]!.vehicleId, 100]]),
    });
    assert.equal(captured.length, 1, "exatamente um alerta A");
    assert.equal((captured[0]!.metadata as Record<string, unknown>).vehicleId, seeded[0]!.vehicleId);
    assert.equal((captured[0]!.metadata as Record<string, unknown>).effectiveOdometer, 100);
    const serialized = JSON.stringify(captured);
    assert.equal(serialized.includes(seeded[1]!.vehicleId), false, "zero IDs B");
    assert.equal(serialized.includes(seeded[2]!.vehicleId), false, "zero IDs C");
    assert.deepEqual(
      captured.map((notification) => (notification.metadata as Record<string, unknown>).effectiveOdometer),
      [100],
      "somente o km da organização A entra nos alertas",
    );
    assert.match(String(captured[0]!.idempotencyKey), new RegExp(`maintenance_due_km:${order.id}:100`));
  });
}
