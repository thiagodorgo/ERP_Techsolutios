import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// G-ISO985-01 — o acompanhamento do guincho no portal da autoridade mostra posição SÓ dentro da janela do despacho da
// PRÓPRIA remoção (accepted_at ≤ fix ≤ fim do despacho) e nunca com o despacho terminal. Cenário: o mesmo guincho e o
// mesmo motorista atendem, em sequência, pedidos de credenciais e pátios diferentes da mesma organização.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (!connectionString) {
  test("B-J5 recorte de credencial requer DATABASE_URL e banco migrado", { skip: true }, () => {});
} else {
  test("G-ISO985-01 · acompanhamento só na janela do despacho da própria remoção", { timeout: 180_000 }, async (t) => {
    process.env.LOG_LEVEL = "silent";
    const [{ createPrismaClient }, { withTenantRls }, fd, trackingRepo, trackingSvc, routes, portalShared, ingestionSvc, schema, adapter, express] =
      await Promise.all([
        import("../src/database/pg-connection.js"),
        import("../src/database/rls.js"),
        import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js"),
        import("../src/modules/authority/authority-removal-tracking.repository.js"),
        import("../src/modules/authority/authority-removal-tracking.service.js"),
        import("../src/modules/authority/authority-portal.routes.js"),
        import("../src/modules/portal-shared/index.js"),
        import("../src/integrations/traccar/traccar-ingestion.service.js"),
        import("../src/integrations/traccar/traccar-position.schema.js"),
        import("../src/integrations/traccar/traccar-position.adapter.js"),
        import("express"),
      ]);
    const fixture = JSON.parse(
      readFileSync(path.join(ROOT, "infra", "traccar", "fixtures", "6.16.0", "position-osmand.json"), "utf8"),
    ) as { position: Record<string, unknown>; device: Record<string, unknown> };
    const instance = `j5-recorte-${randomUUID().slice(0, 8)}`;
    const secret = `j5-recorte-secret-${randomUUID()}`;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const fixNow = async () => {
      await pause(60);
      const at = new Date();
      await pause(60);
      return at;
    };

    const admin = createPrismaClient(connectionString);
    const tenants: string[] = [];
    const servers: Server[] = [];
    let dropRole: (() => Promise<void>) | undefined;
    try {
      const ephemeral = await createEphemeralRole(admin, connectionString);
      dropRole = ephemeral.drop;
      const role = ephemeral.client as PrismaClient;
      const [principal] = await role.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(principal, { rolsuper: false, rolbypassrls: false });

      const one = async (sql: string, ...params: unknown[]) =>
        (await admin.$queryRawUnsafe<Array<{ id: string }>>(sql, ...params))[0]!.id;
      const org = async (tag: string) => {
        const tenantId = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", `j5-recorte-${tag}-${suffix}`);
        tenants.push(tenantId);
        const operator = await one(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text",
          tenantId, `Motorista ${tag}`, `j5-recorte-${tag}-${suffix}@example.invalid`,
        );
        const vehicle = await one(
          "INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, $2, 'Guincho') RETURNING id::text",
          tenantId, `R${tag}${suffix}`.slice(0, 8),
        );
        const device = `rec${tag}${randomUUID().slice(0, 6)}`;
        await withTenantRls(role, tenantId, (tx) =>
          tx.$executeRaw`INSERT INTO vehicle_tracking_bindings (tenant_id, vehicle_id, instance_key, external_device_key)
            VALUES (${tenantId}::uuid, ${vehicle}::uuid, ${instance}, ${device})`,
        );
        return { tenantId, operator, vehicle, device };
      };
      const unit = async (tenantId: string, tag: string, latitude: number) => {
        const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
        const yard = await one(
          "INSERT INTO yards (tenant_id, branch_id, name, address, latitude, longitude) VALUES ($1::uuid, $4::uuid, $2, 'Rua', $3, -46.6) RETURNING id::text",
          tenantId, `Pátio ${tag}`, latitude, branchId,
        );
        return one(
          "INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES ($1::uuid, 'ORGAO', $2, $3::uuid) RETURNING id::text",
          tenantId, `Unidade ${tag}`, yard,
        );
      };
      const credential = (tenantId: string, unitId: string, tag: string) => one(
        `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id, status)
         VALUES ($1::uuid, 'Órgão', $2, 'test-hash', $3::uuid, 'ACTIVE') RETURNING id::text`,
        tenantId, `j5-recorte-${tag}-${suffix}`, unitId,
      );
      const removal = async (tenantId: string, credentialId: string, unitId: string, tag: string) => {
        const workOrder = await one(
          "INSERT INTO work_orders (tenant_id, code, title, authority_unit_id) VALUES ($1::uuid, $2, 'OS recorte', $3::uuid) RETURNING id::text",
          tenantId, `REC-${tag}-${suffix}`, unitId,
        );
        const request = await one(
          `INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, authority_unit_id, status)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, 'DISPATCHED') RETURNING photo_target_ref::text AS id`,
          tenantId, credentialId, workOrder, `P${tag}${suffix}`.slice(0, 8), unitId,
        );
        return { workOrder, request };
      };
      const repo = <T>(tenantId: string, work: (r: InstanceType<typeof fd.PrismaFieldDispatchRepository>) => Promise<T>) =>
        withTenantRls(role, tenantId, (tx) => work(new fd.PrismaFieldDispatchRepository(tx)));
      const dispatch = async (tenantId: string, workOrderId: string, operatorUserId: string, towVehicleId: string, accept: boolean) => {
        const created = await repo(tenantId, (r) => r.create({ tenantId, workOrderId, operatorUserId, towVehicleId, status: "assigned" }));
        await pause(60);
        if (accept) {
          await repo(tenantId, (r) => r.changeStatus({ tenantId, dispatchId: created.id, status: "accepted" }));
          await pause(60);
        }
        return created.id;
      };
      const ingestion = ingestionSvc.createTraccarIngestionService({
        client: role,
        timeoutMs: 3_000,
        resolver: { maxTenants: 500, hintTtlMs: 600_000, negativeTtlMs: 60_000, cacheMax: 10_000 },
        budgets: { phaseTwo: { maxWait: 5_000, timeout: 10_000 }, discovery: { maxWait: 5_000, timeout: 10_000 } },
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        publish: (async () => ({ event: {}, published: true })) as never,
      });
      const fix = (device: string, at: Date, latitude: number, longitude: number) => {
        const body = structuredClone(fixture);
        body.device.uniqueId = device;
        body.position.fixTime = at.toISOString();
        body.position.deviceTime = at.toISOString();
        body.position.latitude = latitude;
        body.position.longitude = longitude;
        return ingestion.ingest(
          adapter.buildTraccarPositionCommand(schema.parseTraccarPositionEnvelope(body), { instanceKey: instance, receivedAt: new Date() }),
        );
      };
      const serve = async (deploymentTenantId: string) => {
        const repository = new trackingRepo.PrismaAuthorityRemovalTrackingRepository(role);
        const service = new trackingSvc.AuthorityRemovalTrackingService({
          tenantId: deploymentTenantId,
          sessionSecret: secret,
          repository,
          canShowTracking: (tenantId, at) => repository.canShowTracking(tenantId, at),
        });
        const app = express.default();
        app.use(
          "/portal/v1/authority",
          routes.createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, undefined, undefined, async () => service),
        );
        const server = createServer(app);
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return server;
      };
      const get = async (server: Server, requestId: string, credentialId: string) => {
        const token = await portalShared.signAuthoritySession({ credentialId }, { secret });
        const response = await fetch(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority/removals/${requestId}/tracking`,
          { headers: { authorization: `Bearer ${token}` } },
        );
        const text = await response.text();
        return { status: response.status, text, data: response.status === 200 ? JSON.parse(text).data : undefined };
      };

      // ---- semeadura: organização A com dois pátios/credenciais; organização B para o controle entre organizações
      const a = await org("a");
      const b = await org("b");
      const unitA = await unit(a.tenantId, "A", -23.5);
      const unitA2 = await unit(a.tenantId, "A2", -23.8);
      const unitB = await unit(b.tenantId, "B", -22.9);
      const cA = await credential(a.tenantId, unitA, "ca");
      const cA2 = await credential(a.tenantId, unitA2, "ca2");
      const cA3 = await credential(a.tenantId, unitA, "ca3");
      const cB = await credential(b.tenantId, unitB, "cb");
      const rA = await removal(a.tenantId, cA, unitA, "ra");
      const rA2 = await removal(a.tenantId, cA2, unitA2, "ra2");
      const rA3 = await removal(a.tenantId, cA3, unitA, "ra3");
      await removal(b.tenantId, cB, unitB, "rb");

      // 1. o guincho atende rA (credencial cA, Pátio A): um fix dentro da janela; depois o despacho termina.
      const dA = await dispatch(a.tenantId, rA.workOrder, a.operator, a.vehicle, true);
      assert.deepEqual(await fix(a.device, await fixNow(), -23.51, -46.61), { kind: "stored" });
      await repo(a.tenantId, (r) => r.changeStatus({ tenantId: a.tenantId, dispatchId: dA, status: "completed" }));
      await pause(60);
      // 2. o MESMO guincho e motorista atendem rA2 (credencial cA2, Pátio A2); fix durante esse serviço.
      const dA2 = await dispatch(a.tenantId, rA2.workOrder, a.operator, a.vehicle, true);
      assert.deepEqual(await fix(a.device, await fixNow(), -23.79, -46.79), { kind: "stored" });
      // 3. rA3 (credencial cA3) tem despacho do mesmo guincho ainda só "assigned".
      await dispatch(a.tenantId, rA3.workOrder, a.operator, a.vehicle, false);

      const serverA = await serve(a.tenantId);
      const serverB = await serve(b.tenantId);
      const repository = new trackingRepo.PrismaAuthorityRemovalTrackingRepository(role);

      await t.test("T-J5-06 · só contrato vigente libera o mapa no portal", async () => {
        const statusOnly = { status: "accepted", terminal: false };
        assert.deepEqual((await get(serverA, rA2.request, cA2)).data, statusOnly);
        await admin.tenant.update({
          where: { id: a.tenantId },
          data: { modules: ["vehicles", "telemetry"] },
        });
        assert.deepEqual((await get(serverA, rA2.request, cA2)).data, statusOnly);

        const basePlan = await admin.subscriptionPlan.findUniqueOrThrow({ where: { code: "starter" } });
        const trackingPlan = await admin.subscriptionPlan.findUniqueOrThrow({ where: { code: "tracking_basic" } });
        const validFrom = new Date("2026-01-01T00:00:00Z");
        const subscription = await admin.tenantSubscription.create({
          data: { tenant_id: a.tenantId, plan_id: basePlan.id, valid_from: validFrom },
        });
        assert.deepEqual((await get(serverA, rA2.request, cA2)).data, statusOnly);
        await admin.tenantSubscriptionAddon.create({
          data: {
            tenant_id: a.tenantId,
            subscription_id: subscription.id,
            plan_id: trackingPlan.id,
            valid_from: validFrom,
            valid_to: new Date("2026-02-01T00:00:00Z"),
          },
        });
        assert.deepEqual((await get(serverA, rA2.request, cA2)).data, statusOnly);
        await admin.tenantSubscriptionAddon.create({
          data: {
            tenant_id: a.tenantId,
            subscription_id: subscription.id,
            plan_id: trackingPlan.id,
            valid_from: new Date("2026-02-01T00:00:00Z"),
          },
        });
        const accepted = await get(serverA, rA2.request, cA2);
        assert.equal(accepted.status, 200);
        assert.equal(accepted.data.status, "accepted");
        assert.equal(accepted.data.position, null);
        assert.equal(accepted.data.travel, null);
        assert.equal(accepted.data.capturedAt, null);

        await repo(a.tenantId, (r) => r.changeStatus({ tenantId: a.tenantId, dispatchId: dA2, status: "on_route" }));
      });

      await t.test("positivo · cA2 acompanha rA2 em andamento com a posição do próprio serviço", async () => {
        const own = await get(serverA, rA2.request, cA2);
        assert.equal(own.status, 200);
        assert.equal(own.data.status, "on_route");
        assert.equal(own.data.terminal, false);
        assert.deepEqual(own.data.position, { latitude: -23.79, longitude: -46.79 });
        assert.ok(own.data.travel, "distância/tempo seguem para o serviço em andamento");
      });

      await t.test("T-J5-08 · projeção do técnico usa o último fix do serviço próprio", async () => {
        const dispatches = new fd.RlsPrismaFieldDispatchRepository(role);
        const active = await dispatches.readOwnTowTracking(a.tenantId, dA2, a.operator);
        assert.equal(active?.terminal, false);
        assert.ok(active?.capturedAt instanceof Date);
        const complete = await dispatches.readOwnTowTracking(a.tenantId, dA, a.operator);
        assert.equal(complete?.terminal, true);
      });

      await t.test("janela · o registro de rA só enxerga fix até o fim do próprio despacho", async () => {
        const record = await repository.findOwnTracking({ tenantId: a.tenantId, credentialId: cA, requestId: rA.request });
        assert.ok(record);
        assert.equal(record.status, "completed");
        assert.deepEqual([record.latitude, record.longitude], [-23.51, -46.61], "o fix do serviço de rA2 não entra na janela de rA");
      });

      await t.test("terminal · cA vê rA concluído sem posição e sem distância (status mantido)", async () => {
        const ended = await get(serverA, rA.request, cA);
        assert.equal(ended.status, 200);
        assert.equal(ended.data.status, "completed");
        assert.equal(ended.data.terminal, true);
        assert.equal(ended.data.position, null);
        assert.equal(ended.data.travel, null);
        assert.doesNotMatch(ended.text, /-23\.79|-46\.79|-23\.51|-46\.61/, "nenhuma coordenada na resposta terminal");
      });

      await t.test("não aceito · cA3 vê rA3 sem posição (accepted_at nulo)", async () => {
        const record = await repository.findOwnTracking({ tenantId: a.tenantId, credentialId: cA3, requestId: rA3.request });
        assert.ok(record);
        assert.deepEqual([record.latitude, record.longitude], [null, null]);
        const pending = await get(serverA, rA3.request, cA3);
        assert.equal(pending.status, 200);
        assert.equal(pending.data.status, "assigned");
        assert.equal(pending.data.position, null);
        assert.equal(pending.data.travel, null);
        assert.doesNotMatch(pending.text, /-23\.79|-46\.79/);
      });

      await t.test("404 uniforme · outra credencial e outra organização continuam sem acesso", async () => {
        for (const denied of [
          await get(serverA, rA2.request, cA),
          await get(serverA, rA.request, cA2),
          await get(serverA, rA.request, cB),
          await get(serverB, rA.request, cA),
          await get(serverB, rA2.request, cA2),
        ]) {
          assert.equal(denied.status, 404);
          assert.doesNotMatch(denied.text, /latitude|longitude|-23\.|-46\./);
        }
      });

      await t.test("T-J5-06 · J1-01B após cancelamento o despacho em rota retorna só a situação", async () => {
        const subscription = await admin.tenantSubscription.findFirstOrThrow({
          where: { tenant_id: a.tenantId, valid_to: null },
        });
        const endedAt = new Date();
        await admin.$transaction([
          admin.tenantSubscription.update({
            where: { id: subscription.id },
            data: { status: "ended", valid_to: endedAt },
          }),
          admin.tenantSubscriptionAddon.updateMany({
            where: { tenant_id: a.tenantId, subscription_id: subscription.id, valid_to: null },
            data: { valid_to: endedAt },
          }),
        ]);
        const cancelled = await get(serverA, rA2.request, cA2);
        assert.equal(cancelled.status, 200);
        assert.deepEqual(cancelled.data, { status: "on_route", terminal: false });
      });
    } finally {
      for (const server of servers) server.close();
      if (tenants.length > 0) {
        for (const table of [
          "tenant_subscription_addons",
          "tenant_subscriptions",
          "vehicle_telemetry_events",
          "traccar_ingress_receipts",
          "field_operator_locations",
          "vehicle_tracking_bindings",
          "field_dispatch_events",
          "field_dispatches",
          "authority_removal_requests",
          "work_orders",
          "authority_credentials",
          "authority_units",
          "yards",
          "branches",
          "vehicles",
          "users",
        ]) {
          await admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, tenants);
        }
        await admin.$executeRawUnsafe("DELETE FROM traccar_quarantine_items WHERE instance_key = $1", instance);
        await admin.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])", tenants);
        await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
      }
      if (dropRole) await dropRole();
      await admin.$disconnect();
    }
  });
}
