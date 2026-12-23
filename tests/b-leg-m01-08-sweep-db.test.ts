import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MS_PER_DAY = 86_400_000;

if (!connectionString) {
  test("B-LEG-M01-08b · a varredura de notificações (-db) exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrações para executar este teste.",
  });
} else {
  const base = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres";
  const dbName = `${base}_m0108b_sweep_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
  const admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });
  let targetUrl = "";
  let db: PrismaClient | undefined;

  after(async () => {
    await db?.$disconnect();
    if (targetUrl) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.$disconnect();
  });

  test("runImpoundNotifyDueScan (prisma): o worker real registra o horário da fila por organização ativa", async () => {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    const u = new URL(connectionString);
    u.pathname = `/${dbName}`;
    targetUrl = u.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });

    process.env.DATABASE_URL = targetUrl;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";

    const { prisma } = await import("../src/database/prisma.js");
    db = prisma;
    const { runImpoundNotifyDueScan, IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS } = await import("../src/modules/impound/impound.notifications.sweep.service.js");
    const { createDefaultNotificationService } = await import("../src/modules/impound/impound.notifications.service.js");
    const { readNotificationSweep, resetNotificationSweepStatus } = await import("../src/modules/impound/impound.notifications.runtime.js");
    const { toToNotifyResultDto } = await import("../src/modules/impound/impound.notifications.dto.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    type NotificationActorContext = import("../src/modules/impound/impound.notifications.types.js").NotificationActorContext;

    resetNotificationSweepStatus();

    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `M0108b sweep A ${suffix}`, slug: `m0108b-sweep-a-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `M0108b sweep B ${suffix}`, slug: `m0108b-sweep-b-${suffix}`, status: "suspended" } });
    const profileId = await withTenantRls(prisma, tenantA.id, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope, owner_notif_days, notice_edict_day)
        VALUES (${tenantA.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT', 10, 30) RETURNING id
      `;
      return rows[0].id;
    });
    const enteredAt = new Date(Date.now() - 12 * MS_PER_DAY);
    await withTenantRls(prisma, tenantA.id, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_unidentified, status, entered_at)
        VALUES (${tenantA.id}::uuid, ${profileId}::uuid, 'Autoridade sintética', 'TST8B01', false, 'ACTIVE_CUSTODY', ${enteredAt})
      `;
    });

    const service = await createDefaultNotificationService();
    // B-SEG-RECORTE-PATIO F07a — a fila recorta por alcance: os atores recebem a concessão de organização inteira.
    const organizationUser = (tenantId: string) =>
      withTenantRls(prisma, tenantId, async (tx) => {
        const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Operador sintético", email: `m0108b-${randomUUID()}@example.com` } });
        await tx.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
        return user.id;
      });
    const actorA: NotificationActorContext = { tenantId: tenantA.id, userId: await organizationUser(tenantA.id), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };
    const actorB: NotificationActorContext = { tenantId: tenantB.id, userId: await organizationUser(tenantB.id), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };

    const beforeA = toToNotifyResultDto(await service.listToNotify(actorA, {}));
    assert.equal(beforeA.lastAutomaticRefreshAt, null, "antes da varredura não há horário");

    const before = Date.now();
    await runImpoundNotifyDueScan(new Date());
    const after = Date.now();

    const resultA = toToNotifyResultDto(await service.listToNotify(actorA, {}));
    assert.ok(resultA.lastAutomaticRefreshAt, "a varredura registrou o horário da organização A");
    const lastMs = new Date(resultA.lastAutomaticRefreshAt!).getTime();
    assert.ok(lastMs >= before && lastMs <= after, "última atualização entre antes/depois da chamada");
    assert.ok(resultA.nextAutomaticRefreshAt, "próxima atualização prevista");
    assert.equal(new Date(resultA.nextAutomaticRefreshAt!).getTime() - lastMs, IMPOUND_NOTIFY_DUE_SCAN_INTERVAL_MS, "próxima = última + intervalo");
    assert.ok(resultA.items.some((item) => item.kind === "OWNER_INITIAL" && item.notificationStatus === "DUE"), "o marco inicial vencido foi materializado");

    const resultB = toToNotifyResultDto(await service.listToNotify(actorB, {}));
    assert.equal(resultB.lastAutomaticRefreshAt, null, "organização suspensa não é varrida, fica sem horário");
    assert.equal(readNotificationSweep(tenantB.id), undefined);
    assert.equal(readNotificationSweep(randomUUID()), undefined, "organização inexistente não tem horário");
  });
}
