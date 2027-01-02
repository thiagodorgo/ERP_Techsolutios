import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-VARREDURA-DIARIA-500 (F2) — a varredura de prazos alcança TODOS os veículos, não só os 500 primeiros.
// O já marcado continua candidato, então sem página seguinte o 501º nunca recebia a notificação devida.
// Parte em memória (leitura paginada injetada) roda sempre; T-11 e T-12 rodam no PostgreSQL migrado, SEM seed, sob o papel
// efêmero NOSUPERUSER NOBYPASSRLS. Dados sintéticos.

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const connectionString = process.env.DATABASE_URL?.trim();
const CASE_TIMEOUT_MS = 300_000;
const DAY_MS = 86_400_000;
const PAGE = 500;

function sortedIds(count: number): string[] {
  return Array.from({ length: count }, () => randomUUID()).sort();
}

// ── memória ──────────────────────────────────────────────────────────────────────────────────────────────────

async function memoryScan(ids: readonly string[], failing: ReadonlySet<string> = new Set()) {
  const { NotificationService } = await import("../src/modules/impound/impound.notifications.service.js");
  const now = new Date("2026-12-20T12:00:00.000Z");
  const marked = new Map<string, number>();
  const cursors: Array<string | undefined> = [];
  const repository = {
    async listNotificationCandidates(_tenantId: string, limit: number, afterId?: string) {
      cursors.push(afterId);
      return ids.filter((id) => afterId === undefined || id > afterId).slice(0, limit);
    },
    async loadScheduleContext(tenantId: string, processId: string) {
      if (failing.has(processId)) throw new Error("falha injetada");
      return { tenantId, processId, enteredAt: new Date(now.getTime() - 15 * DAY_MS), status: "ACTIVE_CUSTODY", scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30 };
    },
    async markDue({ processId }: { processId: string }) {
      const times = marked.get(processId) ?? 0;
      marked.set(processId, times + 1);
      return { created: times === 0 };
    },
  };
  const service = new NotificationService(repository as never);
  return { scan: () => service.markDueTenantScan(randomUUID(), now), marked, cursors };
}

test("varredura (memória): 1.201 notificações devidas marcadas numa passada; a segunda não cria nenhuma", async () => {
  const ids = sortedIds(1201);
  const { scan, marked, cursors } = await memoryScan(ids);
  assert.deepEqual(await scan(), { processed: 1201, marked: 1201, errors: 0 });
  assert.equal(marked.size, 1201);
  assert.deepEqual(cursors, [undefined, ids[499], ids[999]], "cada página começa depois do último visitado");
  assert.deepEqual(await scan(), { processed: 1201, marked: 0, errors: 0 });
});

test("varredura (memória): múltiplo exato da página termina e não deixa ninguém fora", async () => {
  const { scan, marked } = await memoryScan(sortedIds(2 * PAGE));
  assert.deepEqual(await scan(), { processed: 1000, marked: 1000, errors: 0 });
  assert.equal(marked.size, 1000);
});

test("varredura (memória): o processo que falha na borda da página conta erro e não prende o cursor", async () => {
  const ids = sortedIds(501);
  const { scan, marked } = await memoryScan(ids, new Set([ids[0], ids[499]]));
  assert.deepEqual(await scan(), { processed: 499, marked: 499, errors: 2 });
  assert.ok(marked.has(ids[500]), "o 501º foi marcado");
});

async function memoryPresentations(rows: ReadonlyArray<{ id: string; processId: string; dueAt: Date }>, failing: ReadonlySet<string> = new Set()) {
  const { PresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
  const created = new Map<string, Date>();
  const service = new PresentationService(
    {
      async listOverdueCandidates(_tenantId: string, now: Date, limit: number, afterId?: string) {
        return rows.filter((row) => row.dueAt < now && (afterId === undefined || row.id > afterId)).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit);
      },
    } as never,
    {
      async markRepairPresentationOverdue(_tenantId: string, processId: string, dueAt: Date) {
        if (failing.has(processId)) throw new Error("falha injetada");
        if (created.has(processId)) return false;
        created.set(processId, dueAt);
        return true;
      },
    } as never,
  );
  return { mark: () => service.markOverdueTenant(randomUUID(), new Date("2026-12-20T12:00:00.000Z")), created };
}

test("varredura (memória): 1.201 reapresentações vencidas marcadas; uma que falha não prende as outras", async () => {
  const dueAt = new Date("2026-12-01T00:00:00.000Z");
  const rows = sortedIds(1201).map((id) => ({ id, processId: randomUUID(), dueAt }));
  const { mark, created } = await memoryPresentations(rows, new Set([rows[0].processId]));
  assert.equal(await mark(), 1200);
  assert.ok(created.has(rows[1200].processId), "a última foi marcada");
  assert.equal(await mark(), 0, "repetir não duplica");
});

test("varredura (memória): processo com duas obrigações vencidas recebe a notificação do prazo mais antigo", async () => {
  const [low, high] = sortedIds(2);
  const processId = randomUUID();
  const older = new Date("2026-11-01T00:00:00.000Z");
  const { mark, created } = await memoryPresentations([
    { id: low, processId, dueAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: high, processId, dueAt: older },
  ]);
  assert.equal(await mark(), 1);
  assert.equal(created.get(processId)?.toISOString(), older.toISOString());
});

test("varredura (memória): uma única reapresentação presa retorna 0 e pode ser retomada", async () => {
  const processId = randomUUID();
  const failing = new Set([processId]);
  const { mark, created } = await memoryPresentations([{ id: randomUUID(), processId, dueAt: new Date("2026-12-01T00:00:00.000Z") }], failing);
  assert.equal(await mark(), 0);
  assert.equal(created.has(processId), false, "a falha não conta como marcação");
  failing.clear();
  assert.equal(await mark(), 1, "a obrigação continua pendente para a próxima varredura");
  assert.equal(created.has(processId), true);
});

// ── PostgreSQL ───────────────────────────────────────────────────────────────────────────────────────────────

if (!connectionString) {
  test("B-GRV-VARREDURA-DIARIA-500 F2 -db exige DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
  });

  after(async () => {
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          // A trilha de custódia é append-only (gatilho): a limpeza do teste roda em modo réplica, só nesta tx.
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 120_000 },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function seedOrg(count: number, status: "ACTIVE_CUSTODY" | "RELEASED_FOR_REPAIR", enteredAt: Date): Promise<string> {
    const tenantId = randomUUID();
    const profileId = randomUUID();
    const slug = `varredura-prazo-${tenantId.slice(0, 8)}`;
    await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenantId, slug);
    tenants.push(tenantId);
    await admin.$executeRawUnsafe(
      "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope, owner_notif_days, notice_edict_day) VALUES ($1::uuid, $2::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT', 10, 30)",
      profileId,
      tenantId,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, status, entered_at)
       SELECT $1::uuid, $2::uuid, 'TST' || LPAD(g::text, 5, '0'), 'Marca Sintética', 'Modelo Sintético', 'Cor Sintética', 'Autoridade Sintética', false, $3, $4::timestamptz
       FROM generate_series(1, $5::int) AS g`,
      tenantId,
      profileId,
      status,
      enteredAt,
      count,
    );
    return tenantId;
  }

  async function notified(tenantId: string, kind: string): Promise<{ total: number; processes: number }> {
    const [row] = await admin.$queryRawUnsafe<Array<{ total: number; processes: number }>>(
      "SELECT count(*)::int AS total, count(DISTINCT process_id)::int AS processes FROM process_notifications WHERE tenant_id = $1::uuid AND kind = $2 AND status = 'DUE'",
      tenantId,
      kind,
    );
    return row;
  }

  test("varredura: 501 notificacoes devidas marcadas numa passada", { timeout: CASE_TIMEOUT_MS }, async () => {
    const { NotificationService } = await import("../src/modules/impound/impound.notifications.service.js");
    const { RlsPrismaNotificationRepository } = await import("../src/modules/impound/impound.notifications-prisma.repository.js");
    const now = new Date();
    const enteredAt = new Date(now.getTime() - 15 * DAY_MS);
    const tenantId = await seedOrg(501, "ACTIVE_CUSTODY", enteredAt);
    const neighbor = await seedOrg(1, "ACTIVE_CUSTODY", enteredAt);
    const service = new NotificationService(new RlsPrismaNotificationRepository(role.client));

    assert.deepEqual(await service.markDueTenantScan(tenantId, now), { processed: 501, marked: 501, errors: 0 });
    assert.deepEqual(await notified(tenantId, "OWNER_INITIAL"), { total: 501, processes: 501 });
    assert.deepEqual(await service.markDueTenantScan(tenantId, now), { processed: 501, marked: 0, errors: 0 });
    assert.deepEqual(await notified(tenantId, "OWNER_INITIAL"), { total: 501, processes: 501 }, "repetir não duplica");
    assert.deepEqual(await notified(neighbor, "OWNER_INITIAL"), { total: 0, processes: 0 }, "a organização vizinha fica intocada");
  });

  test("varredura: 501 reapresentacoes vencidas marcadas", { timeout: CASE_TIMEOUT_MS }, async () => {
    const { NotificationService } = await import("../src/modules/impound/impound.notifications.service.js");
    const { PresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
    const { RlsPrismaNotificationRepository } = await import("../src/modules/impound/impound.notifications-prisma.repository.js");
    const { RlsPrismaPresentationRepository } = await import("../src/modules/impound/impound.presentation-prisma.repository.js");
    const now = new Date();
    const dueAt = new Date(now.getTime() - DAY_MS);
    // 502 vencidas: a de menor `id` falha na primeira passada, e as outras 501 são marcadas.
    const tenantId = await seedOrg(502, "RELEASED_FOR_REPAIR", new Date(now.getTime() - 5 * DAY_MS));
    await admin.$executeRawUnsafe(
      `INSERT INTO impound_releases (tenant_id, process_id, kind, status, repair_deadline)
       SELECT tenant_id, id, 'FOR_REPAIR', 'AUTHORIZED', $2::timestamptz FROM impound_processes WHERE tenant_id = $1::uuid`,
      tenantId,
      dueAt,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
       SELECT r.tenant_id, r.process_id, r.id, $2::timestamptz FROM impound_releases r WHERE r.tenant_id = $1::uuid`,
      tenantId,
      dueAt,
    );
    const [first] = await admin.$queryRawUnsafe<Array<{ id: string; process_id: string }>>(
      "SELECT id::text, process_id::text FROM impound_presentations WHERE tenant_id = $1::uuid ORDER BY id ASC LIMIT 1",
      tenantId,
    );
    let failing = true;
    class FailingOnce extends RlsPrismaNotificationRepository {
      override markDue(input: Parameters<RlsPrismaNotificationRepository["markDue"]>[0]) {
        if (failing && input.processId === first.process_id) return Promise.reject(new Error("falha injetada"));
        return super.markDue(input);
      }
    }
    const repository = new RlsPrismaPresentationRepository(role.client);
    const service = new PresentationService(repository, new NotificationService(new FailingOnce(role.client)));

    assert.equal(await service.markOverdueTenant(tenantId, now), 501);
    assert.deepEqual(await notified(tenantId, "REPAIR_PRESENTATION_OVERDUE"), { total: 501, processes: 501 });
    assert.equal(await admin.processNotification.count({
      where: { tenant_id: tenantId, process_id: first.process_id, kind: "REPAIR_PRESENTATION_OVERDUE" },
    }), 0, "as 501 marcações são das outras obrigações");
    const [pending] = await repository.listOverdueCandidates(tenantId, now, 1);
    assert.equal(pending?.id, first.id, "a obrigação presa permanece disponível para a varredura");
    failing = false;
    assert.equal(await service.markOverdueTenant(tenantId, now), 1, "a que falhou é tentada de novo");
    assert.equal(await service.markOverdueTenant(tenantId, now), 0, "repetir não duplica");
    assert.deepEqual(await notified(tenantId, "REPAIR_PRESENTATION_OVERDUE"), { total: 502, processes: 502 });
  });
}
