import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import { PrismaExternalCredentialRepository } from "../src/modules/external-vehicle-status/external-credential.repository.js";
import { EXTERNAL_CREDENTIAL_HEADER } from "../src/modules/external-vehicle-status/external-status.auth.js";
import { PrismaExternalStatusRepository } from "../src/modules/external-vehicle-status/external-status.repository.js";
import { PrismaPortalAccessLogRepository } from "../src/modules/portal-shared/portal-access-log.repository.js";
import { PORTAL_ACTIONS, PORTAL_NAMES } from "../src/modules/portal-shared/portal-access-log.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { garantirPatioDaOs } from "./helpers/work-order-yard.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-4/T-5/T-6/T-7/T-9/T-10 consulta e trilha no PostgreSQL com papel de runtime e CHECKs vigentes",
  { skip: !databaseUrl }, async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { createExternalStatusRouter } = await import("../src/modules/external-vehicle-status/external-status.routes.js");
    const { createPortalApp } = await import("../src/portal-app.js");
    const admin = createPrismaClient(databaseUrl!);
    const role = await createEphemeralRole(admin, databaseUrl!);
    const hmacSecret = randomBytes(32).toString("hex");
    const now = Date.parse("2026-12-27T20:00:00.000Z");
    const hmac = (value: string) => createHmac("sha256", hmacSecret).update(value).digest("hex");

    try {
      const [runtime] = await role.client.$queryRaw<Array<{ superuser: boolean; bypass: boolean }>>`
        SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(runtime, { superuser: false, bypass: false });
      // A trilha append-only permanece na base descartável. A organização sintética é exclusiva desta execução.
      const { id: tenantId } = await admin.tenant.create({
        data: { name: "Consulta externa (teste)", slug: `consulta-externa-${randomUUID()}` },
      });
      const { yardId } = await garantirPatioDaOs(admin, tenantId);
      const profile = await admin.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" },
      });
      const secret = randomBytes(32).toString("base64url");
      const issuer = randomUUID();
      const credentials = new PrismaExternalCredentialRepository(role.client);
      await assert.rejects(credentials.create({
        actor: { tenantId, userId: issuer },
        partnerName: "   ",
        partnerCnpj: "01020304000183",
        secretHash: hashOpaqueValue(secret),
      }), {
        name: "Error",
        message: "Falha ao gravar a credencial de consulta externa.",
      });
      const credential = await withTenantRls(admin, tenantId, (tx) => tx.externalConsultationCredential.create({
        data: {
          tenant_id: tenantId, partner_name: "Parceiro sintético", partner_cnpj: "01020304000183",
          secret_hash: hashOpaqueValue(secret), created_by: issuer, created_at: new Date("2000-01-01T00:00:00Z"),
        },
        select: { id: true },
      }));
      const plate = "ABC1D23";
      const workOrderCode = "LEG-CHM-000042";
      const released = await admin.workOrder.create({
        data: { tenant_id: tenantId, code: workOrderCode, title: "OS liberada", yard_id: yardId },
      });
      const received = await admin.workOrder.create({
        data: { tenant_id: tenantId, code: "OS-000042", title: "OS posterior", yard_id: yardId },
      });
      await admin.workOrder.create({
        data: { tenant_id: tenantId, code: "OS-000043", title: "OS sem passagem", yard_id: yardId },
      });
      const insertPassage = async (
        orderId: string,
        status: string,
        enteredAt: Date | null,
        details: { yard?: string | null; vehiclePlate?: string | null; declared?: Date; voided?: Date } = {},
        scope = { tenantId, profileId: profile.id },
      ) => {
        const yard = details.yard === undefined ? yardId : details.yard;
        const vehiclePlate = details.vehiclePlate === undefined ? plate : details.vehiclePlate;
        const processId = randomUUID();
        await admin.$executeRaw`
          INSERT INTO impound_processes
            (id, tenant_id, profile_id, service_order_id, yard_id, origin_authority,
             vehicle_plate, vehicle_renavam, status, entered_at, declared_entered_at, voided_at)
          VALUES (${processId}::uuid, ${scope.tenantId}::uuid, ${scope.profileId}::uuid, ${orderId}::uuid, ${yard}::uuid,
                  'Autoridade sintética', ${vehiclePlate}, '12345678900', ${status}, ${enteredAt},
                  ${details.declared ?? null}, ${details.voided ?? null})
        `;
        return processId;
      };
      const processId = await insertPassage(released.id, "RELEASED", new Date("2026-12-25T01:30:00.000Z"));
      const recent = new Date("2026-12-27T01:30:00.000Z");
      const legacyStateCode = "LEG-CHM-000049";
      const legacyStateOrder = await admin.workOrder.create({
        data: { tenant_id: tenantId, code: legacyStateCode, title: "OS com estado legado", yard_id: yardId },
      });
      await insertPassage(legacyStateOrder.id, "LEGACY_UNMAPPED", recent);
      await insertPassage(received.id, "ACTIVE_CUSTODY", recent);
      const ineligible = [
        { code: "OS-000044", title: "Entrada só declarada", status: "IN_REMOVAL", enteredAt: null, details: { declared: recent } },
        { code: "OS-000045", title: "Sem pátio histórico", status: "ACTIVE_CUSTODY", enteredAt: recent, details: { yard: null } },
        { code: "OS-000046", title: "Anulada", status: "CANCELLED", enteredAt: recent, details: { voided: recent } },
        { code: "OS-000047", title: "Sem placa histórica", status: "ACTIVE_CUSTODY", enteredAt: recent, details: { vehiclePlate: null } },
      ];
      for (const { code, title, status, enteredAt, details } of ineligible) {
        const order = await admin.workOrder.create({ data: { tenant_id: tenantId, code, title, yard_id: yardId } });
        await insertPassage(order.id, status, enteredAt, details);
      }

      const { id: otherTenantId } = await admin.tenant.create({
        data: { name: "Segundo portal (teste)", slug: `consulta-externa-${randomUUID()}` },
      });
      const otherSecret = randomBytes(32).toString("base64url");
      const otherCredential = await credentials.create({
        actor: { tenantId: otherTenantId, userId: issuer },
        partnerName: "Segundo parceiro sintético",
        partnerCnpj: "01020304000183",
        secretHash: hashOpaqueValue(otherSecret),
      });
      assert(otherCredential);
      const otherYard = await garantirPatioDaOs(admin, otherTenantId);
      const otherProfile = await admin.jurisdictionProfile.create({
        data: { tenant_id: otherTenantId, name: "Segundo perfil", scope: "PUBLIC_AGREEMENT" },
      });
      const otherPlate = "DEF4G56";
      const otherOnlyCode = "OS-000048";
      for (const code of [workOrderCode, otherOnlyCode]) {
        const order = await admin.workOrder.create({
          data: { tenant_id: otherTenantId, code, title: "OS do segundo portal", yard_id: otherYard.yardId },
        });
        await insertPassage(order.id, "ACTIVE_CUSTODY", recent, { yard: otherYard.yardId, vehiclePlate: otherPlate }, {
          tenantId: otherTenantId, profileId: otherProfile.id,
        });
      }

      const accessLog = new PrismaPortalAccessLogRepository(role.client);
      const appForTenant = (portalTenantId: string) => createPortalApp({
        externalRouter: createExternalStatusRouter({
          credentials,
          repository: new PrismaExternalStatusRepository(role.client),
          accessLog, tenantId: portalTenantId, logSecret: hmacSecret, now: () => now,
        }),
      });
      const server = createServer(appForTenant(tenantId)).listen(0, "127.0.0.1");
      const otherServer = createServer(appForTenant(otherTenantId)).listen(0, "127.0.0.1");
      try {
        await Promise.all([once(server, "listening"), once(otherServer, "listening")]);
        const call = async (
          code: string, inputPlate?: string, target = server, accessKey = `${credential.id}.${secret}`,
        ) => {
          const address = target.address();
          assert(address && typeof address !== "string");
          const response = await fetch(`http://127.0.0.1:${address.port}/portal/v1/external/vehicle-status`, {
            method: "POST",
            headers: { "content-type": "application/json", [EXTERNAL_CREDENTIAL_HEADER]: accessKey },
            body: JSON.stringify({ workOrderCode: code, plate: inputPlate }),
          });
          return {
            status: response.status, raw: await response.text(), cache: response.headers.get("cache-control"),
            type: response.headers.get("content-type"), etag: response.headers.get("etag"),
          };
        };

        const first = await call(workOrderCode, plate);
        assert.equal(first.status, 200);
        assert.deepEqual(JSON.parse(first.raw), {
          found: true, situation: "Liberado", yardName: "Pátio sintético", enteredAt: "2026-12-24",
        });
        assert.equal(JSON.parse((await call("OS-000042", plate)).raw).situation, "Sob custódia no pátio");
        const negative = await call(workOrderCode, "XYZ1234");
        assert.equal(negative.status, 200);
        assert.equal(negative.raw, '{"found":false}');
        assert.equal(negative.cache, "no-store");
        for (const code of [released.id, "LEG-CHM-42", "000042", "OS-42", "OS-000043", "OS-999999"]) {
          assert.deepEqual(await call(code, plate), negative);
        }
        for (const { code, title } of ineligible) {
          assert.deepEqual(await call(code, plate), negative, title);
        }
        assert.deepEqual(await call(workOrderCode), negative);
        assert.deepEqual(await call(workOrderCode, otherPlate), negative);
        assert.deepEqual(await call(otherOnlyCode, otherPlate), negative);
        assert.deepEqual(await call(legacyStateCode, otherPlate), negative);
        const otherPortal = await call(workOrderCode, otherPlate, otherServer);
        assert.equal(otherPortal.status, 401);
        assert.equal(otherPortal.raw, '{"error":{"code":"unauthorized"}}');
        assert.equal(otherPortal.cache, "no-store");
        const otherAuthorized = await call(workOrderCode, otherPlate, otherServer, `${otherCredential.id}.${otherSecret}`);
        assert.equal(otherAuthorized.status, 200);
        assert.equal(JSON.parse(otherAuthorized.raw).situation, "Sob custódia no pátio");

        const entries = await withTenantRls(role.client, tenantId, (tx) => tx.portalAccessLog.findMany({
          where: { tenant_id: tenantId, action: "EXTERNAL_STATUS_QUERIED" },
        }));
        assert.equal(entries.length, 17);
        const found = entries.find((item) => item.process_id === processId);
        assert.equal(found?.outcome, "FOUND");
        assert.equal(found?.portal, "EXTERNAL");
        assert.equal(found?.session_id, credential.id);
        assert.equal(found?.occurred_at.getTime(), now);
        assert.equal(found?.ip_hash, hmac("ip\x1e127.0.0.1"));
        assert.equal(found?.query_fingerprint, hmac(JSON.stringify(["external-status:v1", workOrderCode, plate])));
        assert.equal(entries.filter((item) => item.outcome === "NOT_FOUND" && item.process_id === null).length, 15);
        assert(entries.some((item) => item.outcome === "NOT_FOUND" && item.query_fingerprint === null));

        await withTenantRls(admin, tenantId, (tx) => tx.externalConsultationCredential.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: credential.id } },
          data: { revoked_at: new Date(now), revoked_by: issuer, revoke_reason: "Fim do contrato sintético" },
        }));
        const cancelled = await call(workOrderCode, plate);
        assert.equal(cancelled.status, 401);
        assert.equal(cancelled.raw, '{"error":{"code":"unauthorized"}}');
      } finally {
        await Promise.all([server, otherServer].map((instance) => {
          instance.closeAllConnections();
          return new Promise<void>((resolve) => instance.close(() => resolve()));
        }));
      }

      const checks = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'public.portal_access_logs'::regclass
          AND conname IN ('portal_access_logs_action_chk', 'portal_access_logs_portal_chk')
        ORDER BY conname
      `;
      const definition = (column: string, values: readonly string[]) =>
        `CHECK ((${column} = ANY (ARRAY[${values.map((value) => `'${value}'::text`).join(", ")}])))`;
      assert.deepEqual(checks.map((check) => ({ ...check, definition: check.definition.replace(/\s+/g, " ").trim() })), [
        { name: "portal_access_logs_action_chk", definition: definition("action", PORTAL_ACTIONS) },
        { name: "portal_access_logs_portal_chk", definition: definition("portal", PORTAL_NAMES) },
      ]);
      for (const action of PORTAL_ACTIONS) {
        const portal = action === "EXTERNAL_STATUS_QUERIED" ? "EXTERNAL" : action === "LOOKUP" ? "OWNER" : "AUTHORITY";
        await accessLog.append({ tenantId, portal, action, ipHash: hmac("ip\x1e127.0.0.1"), outcome: "NOT_FOUND", occurredAt: new Date(now) });
      }
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  },
);
