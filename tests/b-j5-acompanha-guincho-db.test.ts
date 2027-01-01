import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-J5 requer DATABASE_URL e banco migrado", { skip: true }, () => {});
} else {
  test("T-J5-01 · despacho vincula somente viatura da própria organização, com ou sem rastreador", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const {
      PrismaFieldDispatchRepository,
      RlsPrismaFieldDispatchRepository,
      findOperatorsForVehicleAt,
    } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
    const { PrismaAuthorityRemovalTrackingRepository } = await import(
      "../src/modules/authority/authority-removal-tracking.repository.js"
    );
    const { FieldDispatchError } = await import("../src/modules/field-dispatch/field-dispatch.types.js");

    const admin = createPrismaClient(connectionString);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    let app: ReturnType<typeof createPrismaClient> | undefined;
    let dropEphemeralRole: (() => Promise<void>) | undefined;
    try {
      const ephemeral = await createEphemeralRole(admin, connectionString);
      app = ephemeral.client;
      dropEphemeralRole = ephemeral.drop;
      const [principal] = await app.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(principal, { rolsuper: false, rolbypassrls: false });

      const seeded = await seed(admin, suffix);
      const repository = new RlsPrismaFieldDispatchRepository(app);
      const event = {
        eventType: "field_dispatch_created" as const,
        toStatus: "assigned" as const,
        actorUserId: seeded.managerA,
        message: "Despacho operacional criado.",
        metadata: { operatorUserId: seeded.operatorA, towVehicleId: seeded.towVehicleA },
      };

      const atomicBefore = await countDispatches(admin, seeded.tenantA);
      await assert.rejects(
        new RlsPrismaFieldDispatchRepository(admin).createWithEvent(
          {
            dispatch: {
              tenantId: seeded.tenantA,
              workOrderId: seeded.workOrderA,
              operatorUserId: seeded.operatorA,
              towVehicleId: seeded.towVehicleA,
              status: "assigned",
              createdBy: seeded.managerA,
            },
            event,
          },
          { beforeCommit: async () => { throw new Error("forced_admin_before_commit_failure"); } },
        ),
        /forced_admin_before_commit_failure/,
      );
      await t.test("T-J5-03 · falha reverte despacho evento e vínculo", async () => {
        assert.equal(await countDispatches(admin, seeded.tenantA), atomicBefore, "a transação mãe reverte antes do erro HTTP");
        assert.equal(await countEvents(admin, seeded.tenantA), 0, "evento não escapa da transação mãe");
      });

      const created = await repository.createWithEvent({
        dispatch: {
          tenantId: seeded.tenantA,
          workOrderId: seeded.workOrderA,
          operatorUserId: seeded.operatorA,
          towVehicleId: seeded.towVehicleA,
          status: "assigned",
          createdBy: seeded.managerA,
          updatedBy: seeded.managerA,
        },
        event,
      });
      assert.equal(created.dispatch.towVehicleId, seeded.towVehicleA, "T-J5-01: grava viatura rastreada do tenant");

      const beforeInvalid = await countDispatches(admin, seeded.tenantA);
      await assert.rejects(
        repository.createWithEvent({
          dispatch: {
            tenantId: seeded.tenantA,
            workOrderId: seeded.workOrderA,
            operatorUserId: seeded.operatorA,
            towVehicleId: seeded.towVehicleB,
            status: "assigned",
            createdBy: seeded.managerA,
          },
          event,
        }),
        /Este veículo não está disponível\./,
      );
      assert.equal(await countDispatches(admin, seeded.tenantA), beforeInvalid, "T-J5-01: viatura B deixa zero escrita");
      await assert.rejects(
        new PrismaFieldDispatchRepository(admin).createWithEvent({
          dispatch: {
            tenantId: seeded.tenantA,
            workOrderId: seeded.workOrderA,
            operatorUserId: seeded.operatorA,
            towVehicleId: seeded.towVehicleB,
            status: "assigned",
            createdBy: seeded.managerA,
          },
          event,
        }),
        (error: unknown) => error instanceof FieldDispatchError && error.reason === "tow_vehicle_unavailable",
        "T-J5-01: predicado tenant-first da aplicação recusa B antes da FK",
      );
      await assert.rejects(
        repository.createWithEvent({
          dispatch: {
            tenantId: seeded.tenantA,
            // OS sem chamado ativo: a OS A já tem o dela, e um segundo chamado é recusado antes do gancho.
            workOrderId: seeded.workOrderRollbackA,
            operatorUserId: seeded.operatorA,
            towVehicleId: seeded.untrackedVehicleA,
            status: "assigned",
            createdBy: seeded.managerA,
          },
          event,
        }, { beforeCommit: async () => { throw new Error("carro_sem_rastreador_aceito"); } }),
        /carro_sem_rastreador_aceito/,
        "T-J5-01: carro ativo sem rastreador pode ser escolhido",
      );
      assert.equal(await countDispatches(admin, seeded.tenantA), beforeInvalid, "T-J5-01: a reversão não deixa escrita");

      const acceptedAt = new Date(Date.now() + 1_000);
      const fixAt = new Date(acceptedAt.getTime() + 1_000);
      await admin.$executeRawUnsafe(
        "UPDATE field_dispatches SET accepted_at = $1 WHERE tenant_id = $2::uuid AND id = $3::uuid",
        acceptedAt,
        seeded.tenantA,
        created.dispatch.id,
      );
      const operator = await withTenantRls(app, seeded.tenantA, (tx) =>
        findOperatorsForVehicleAt(tx, {
          tenantId: seeded.tenantA,
          vehicleId: seeded.towVehicleA,
          at: fixAt,
        }),
      );
      await t.test("T-J5-02 · fix Traccar resolve motorista pelo guincho do despacho", () => {
        assert.deepEqual(operator, { kind: "single", operatorUserId: seeded.operatorA }, "usa guincho, não veículo da OS");
      });

      const beforeRollback = await countDispatches(admin, seeded.tenantA);
      await assert.rejects(
        repository.createWithEvent(
          {
            dispatch: {
              tenantId: seeded.tenantA,
              workOrderId: seeded.workOrderRollbackA,
              operatorUserId: seeded.operatorA,
              towVehicleId: seeded.towVehicleA,
              status: "assigned",
              createdBy: seeded.managerA,
            },
            event,
          },
          { beforeCommit: async () => { throw new Error("forced_before_commit_failure"); } },
        ),
        /forced_before_commit_failure/,
      );
      assert.equal(await countDispatches(admin, seeded.tenantA), beforeRollback, "T-J5-03: resposta de erro não deixa despacho");
      assert.equal(await countEvents(admin, seeded.tenantA), 1, "T-J5-03: evento também volta");

      const tracking = new PrismaAuthorityRemovalTrackingRepository(app);
      const ownTracking = await tracking.findOwnTracking({
        tenantId: seeded.tenantA,
        credentialId: seeded.credentialA,
        requestId: seeded.requestA,
      });
      const otherCredentialTracking = await tracking.findOwnTracking({
        tenantId: seeded.tenantA,
        credentialId: seeded.credentialA,
        requestId: seeded.requestOtherCredential,
      });
      const otherTenantTracking = await tracking.findOwnTracking({
        tenantId: seeded.tenantA,
        credentialId: seeded.credentialA,
        requestId: seeded.requestB,
      });
      await t.test("T-J5-06 · credencial A nunca acompanha pedido B", () => {
        assert.ok(ownTracking);
        assert.equal(otherCredentialTracking, undefined, "pedido de outra credencial é 404 uniforme no serviço");
        assert.equal(otherTenantTracking, undefined, "pedido de outra organização é invisível");
      });

      await t.test("T-J5-08 · a chegada ao pátio é lida da linha do tempo da OS", async () => {
        const target = {
          tenantId: seeded.tenantA,
          credentialId: seeded.credentialA,
          requestId: seeded.requestA,
        };
        assert.ok(ownTracking && typeof ownTracking === "object");
        assert.equal(ownTracking.yardArrived, false);

        await admin.workOrderEvent.create({
          data: {
            tenant_id: seeded.tenantA,
            work_order_id: seeded.workOrderA,
            event_type: "work_order_yard_arrival",
            actor_user_id: seeded.operatorA,
            message: "Chegada ao pátio registrada pelo técnico.",
            metadata: { source: "mobile_sync" },
          },
        });

        const afterArrival = await tracking.findOwnTracking(target);
        assert.ok(afterArrival && typeof afterArrival === "object");
        assert.equal(afterArrival.status, ownTracking.status);
        assert.equal(afterArrival.yardArrived, true);
      });

      const legacy = await withTenantRls(app, seeded.tenantA, (tx) =>
        new PrismaFieldDispatchRepository(tx).findById(seeded.tenantA, seeded.legacyDispatchA),
      );
      assert.equal(legacy?.towVehicleId, null, "T-J5-01: linha antiga nula segue legível");
    } finally {
      if (dropEphemeralRole) await dropEphemeralRole();
      else if (app) await app.$disconnect();
      await admin.$disconnect();
    }
  });
}

type Db = ReturnType<typeof import("../src/database/pg-connection.js")["createPrismaClient"]>;

async function seed(admin: Db, suffix: string) {
  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    (await admin.$queryRawUnsafe<Array<{ id: string }>>(sql, ...params))[0]!.id;
  const tenantA = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", `j5-a-${suffix}`);
  const tenantB = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", `j5-b-${suffix}`);
  const user = (tenantId: string, label: string) => one(
    "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text",
    tenantId,
    label,
    `${label}-${suffix}@example.invalid`,
  );
  const managerA = await user(tenantA, "manager-a");
  const operatorA = await user(tenantA, "operator-a");
  const operatorB = await user(tenantB, "operator-b");
  const vehicle = (tenantId: string, plate: string) => one(
    "INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, $2, 'Guincho') RETURNING id::text",
    tenantId,
    plate,
  );
  const towVehicleA = await vehicle(tenantA, `A${suffix.slice(0, 6)}`);
  const attendedVehicleA = await vehicle(tenantA, `C${suffix.slice(0, 6)}`);
  const towVehicleB = await vehicle(tenantB, `B${suffix.slice(0, 6)}`);
  const bindingA = await one(
    `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key, valid_from)
     VALUES ($1::uuid, $2::uuid, $3, $4, '2026-12-19T20:00:00Z') RETURNING id::text`,
    tenantA, towVehicleA, `instance-a-${suffix}`, `device-a-${suffix}`,
  );
  await one(
    `INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key, valid_from)
     VALUES ($1::uuid, $2::uuid, $3, $4, '2026-12-19T20:00:00Z') RETURNING id::text`,
    tenantB, towVehicleB, `instance-b-${suffix}`, `device-b-${suffix}`,
  );
  const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA);
  const yardA = await one(
    "INSERT INTO yards (tenant_id, branch_id, name, address, latitude, longitude) VALUES ($1::uuid, $2::uuid, 'Pátio A', 'Rua A', -23.5, -46.6) RETURNING id::text",
    tenantA, branchA,
  );
  const unitA = await one(
    "INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES ($1::uuid, 'ORGAO', 'Unidade A', $2::uuid) RETURNING id::text",
    tenantA, yardA,
  );
  const unitB = await one(
    "INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Unidade B') RETURNING id::text",
    tenantB,
  );
  const credential = (tenantId: string, unitId: string, username: string) => one(
    `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id, status)
     VALUES ($1::uuid, 'Órgão', $2, 'test-hash', $3::uuid, 'ACTIVE') RETURNING id::text`,
    tenantId, username, unitId,
  );
  const credentialA = await credential(tenantA, unitA, `cred-a-${suffix}`);
  const credentialOtherA = await credential(tenantA, unitA, `cred-a2-${suffix}`);
  const credentialB = await credential(tenantB, unitB, `cred-b-${suffix}`);
  const workOrderA = await one(
    `INSERT INTO work_orders (tenant_id, code, title, vehicle_id, authority_unit_id)
     VALUES ($1::uuid, $2, 'OS J5 A', $3::uuid, $4::uuid) RETURNING id::text`,
    tenantA, `WO-A-${suffix}`, attendedVehicleA, unitA,
  );
  const workOrderOtherA = await one(
    `INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
     VALUES ($1::uuid, $2, 'OS J5 A2', $3::uuid) RETURNING id::text`,
    tenantA, `WO-A2-${suffix}`, unitA,
  );
  const workOrderRollbackA = await one(
    `INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
     VALUES ($1::uuid, $2, 'OS J5 rollback', $3::uuid) RETURNING id::text`,
    tenantA, `WO-ROLLBACK-${suffix}`, unitA,
  );
  const workOrderB = await one(
    `INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
     VALUES ($1::uuid, $2, 'OS J5 B', $3::uuid) RETURNING id::text`,
    tenantB, `WO-B-${suffix}`, unitB,
  );
  const request = (tenantId: string, credentialId: string, workOrderId: string, plate: string) => one(
    `INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, authority_unit_id, status)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, 'DISPATCHED') RETURNING photo_target_ref::text AS id`,
    tenantId, credentialId, workOrderId, plate, tenantId === tenantA ? unitA : unitB,
  );
  const requestA = await request(tenantA, credentialA, workOrderA, `P${suffix.slice(0, 6)}`);
  const requestOtherCredential = await request(tenantA, credentialOtherA, workOrderOtherA, `Q${suffix.slice(0, 6)}`);
  const requestB = await request(tenantB, credentialB, workOrderB, `R${suffix.slice(0, 6)}`);
  const legacyDispatchA = await one(
    `INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, status, completed_at, metadata)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'completed', now(), '{}'::jsonb) RETURNING id::text`,
    tenantA, workOrderA, operatorA,
  );
  await one(
    `INSERT INTO field_dispatches (tenant_id, work_order_id, operator_user_id, tow_vehicle_id, status, metadata)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'on_route', '{}'::jsonb) RETURNING id::text`,
    tenantA, workOrderOtherA, operatorA, towVehicleA,
  );
  void bindingA;
  void operatorB;
  return {
    tenantA, tenantB, managerA, operatorA, towVehicleA, towVehicleB, untrackedVehicleA: attendedVehicleA, workOrderA,
    credentialA, requestA, requestOtherCredential, requestB, legacyDispatchA, workOrderRollbackA,
  };
}

async function countDispatches(admin: Db, tenantId: string): Promise<number> {
  const [row] = await admin.$queryRawUnsafe<Array<{ count: bigint }>>(
    "SELECT count(*)::bigint AS count FROM field_dispatches WHERE tenant_id = $1::uuid",
    tenantId,
  );
  return Number(row!.count);
}

async function countEvents(admin: Db, tenantId: string): Promise<number> {
  const [row] = await admin.$queryRawUnsafe<Array<{ count: bigint }>>(
    "SELECT count(*)::bigint AS count FROM field_dispatch_events WHERE tenant_id = $1::uuid",
    tenantId,
  );
  return Number(row!.count);
}
