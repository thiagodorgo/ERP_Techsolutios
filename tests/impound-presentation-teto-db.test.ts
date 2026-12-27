// B-FIX-M08-05-TETO-10000 — testes -db do teto silencioso de 10.000 linhas (T-DB1..T-DB3).
// Roda sob papel efêmero NOSUPERUSER NOBYPASSRLS (createEphemeralRole) contra o DATABASE_URL migrado.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();
const PRESENTATION_KIND = "REPAIR_PRESENTATION_OVERDUE";

if (!connectionString) {
  test("impound-presentations -db exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (PostgreSQL migrado) para executar T-DB1..T-DB3.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";

  type Escoped = {
    readonly tenantId: string;
    readonly profileId: string;
  };

  const tenantIds: string[] = [];
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let role: EphemeralRole | undefined;
  let fixturesPromise: Promise<{ admin: ReturnType<typeof createPrismaClient>; role: EphemeralRole }> | undefined;

  const fixtures = async () => {
    if (!fixturesPromise) {
      fixturesPromise = bootstrap();
    }
    return fixturesPromise;
  };

  async function bootstrap() {
    const createdAdmin = createPrismaClient(connectionString!);
    const createdRole = await createEphemeralRole(createdAdmin, connectionString!);
    const [identity] = await createdRole.client.$queryRawUnsafe<Array<{ su: boolean; by: boolean }>>(
      "SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(identity, { su: false, by: false }, "o papel do teste precisa ser NOSUPERUSER NOBYPASSRLS");
    admin = createdAdmin;
    role = createdRole;
    return { admin: createdAdmin, role: createdRole };
  }

  async function createEscoped(tag: string): Promise<Escoped> {
    const { admin: db } = await fixtures();
    const tenantId = randomUUID();
    const profileId = randomUUID();
    tenantIds.push(tenantId);
    const suffix = `${tag}-${randomUUID().slice(0, 8)}`;
    await db.$executeRawUnsafe(
      "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)",
      tenantId,
      `teto10k-${suffix}`,
    );
    await db.$executeRawUnsafe(
      "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')",
      profileId,
      tenantId,
      `Perfil ${suffix}`,
    );
    return { tenantId, profileId };
  }

  async function seedBulk(escoped: Escoped, count: number, dueAt: Date, issuedAt: Date): Promise<void> {
    const { admin: db } = await fixtures();
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, status, entered_at)
         SELECT $1::uuid, $2::uuid, 'TST' || LPAD(g::text, 5, '0'), 'Marca Sintética', 'Modelo Sintético', 'Cor Sintética', 'Autoridade Sintética', false, 'RELEASED_FOR_REPAIR', $3::timestamptz
         FROM generate_series(1, $4::int) AS g`,
        escoped.tenantId,
        escoped.profileId,
        new Date("2026-11-01T00:00:00.000Z"),
        count,
      );
      await tx.$executeRawUnsafe("ANALYZE impound_processes");
      await tx.$executeRawUnsafe(
        `INSERT INTO impound_releases (tenant_id, process_id, kind, status, repair_deadline)
         SELECT tenant_id, id, 'FOR_REPAIR', 'AUTHORIZED', $2::timestamptz
         FROM impound_processes WHERE tenant_id = $1::uuid`,
        escoped.tenantId,
        dueAt,
      );
      await tx.$executeRawUnsafe("ANALYZE impound_releases");
      await tx.$executeRawUnsafe(
        `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
         SELECT r.tenant_id, r.process_id, r.id, $2::timestamptz
         FROM impound_releases r WHERE r.tenant_id = $1::uuid`,
        escoped.tenantId,
        dueAt,
      );
      await tx.$executeRawUnsafe("ANALYZE impound_presentations");
      await tx.$executeRawUnsafe(
        `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
         SELECT p.tenant_id, p.process_id, $2, 'ISSUED', $3::timestamptz, $4::timestamptz, 'POSTAL'
         FROM impound_presentations p WHERE p.tenant_id = $1::uuid`,
        escoped.tenantId,
        PRESENTATION_KIND,
        dueAt,
        issuedAt,
      );
      await tx.$executeRawUnsafe("ANALYZE process_notifications");
      await linkSeedNotices(tx, escoped.tenantId);
    }, { timeout: 120_000, maxWait: 15_000 });
    await db.$executeRawUnsafe("ANALYZE impound_processes, impound_presentations, process_notifications");
  }

  async function seedSmall(escoped: Escoped, dueAt: Date, issuedAt: Date): Promise<{ plate: string; processId: string; notificationStatus: "ISSUED" | "DUE" | null }[]> {
    const { admin: db } = await fixtures();
    const seeds = [
      { plate: "ABC1D23", status: "ISSUED" as const, due: dueAt },
      { plate: "ABC2D34", status: "DUE" as const, due: dueAt },
      { plate: "ABC3D45", status: "ISSUED" as const, due: new Date("2026-12-20T00:00:00.000Z") },
    ];
    const created: { plate: string; processId: string; notificationStatus: "ISSUED" | "DUE" | null }[] = [];
    for (const seed of seeds) {
      const processId = randomUUID();
      const releaseId = randomUUID();
      created.push({ plate: seed.plate, processId, notificationStatus: seed.status });
      await db.$executeRawUnsafe(
        `INSERT INTO impound_processes (id, tenant_id, profile_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Marca A', 'Modelo B', 'Cor C', 'Autoridade Sintética', false, 'RELEASED_FOR_REPAIR', $5::timestamptz)`,
        processId,
        escoped.tenantId,
        escoped.profileId,
        seed.plate,
        new Date("2026-11-01T00:00:00.000Z"),
      );
      await db.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz)`,
        releaseId,
        escoped.tenantId,
        processId,
        seed.due,
      );
      await db.$executeRawUnsafe(
        `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`,
        escoped.tenantId,
        processId,
        releaseId,
        seed.due,
      );
      await db.$executeRawUnsafe(
        `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::timestamptz, $6::timestamptz, 'POSTAL')`,
        escoped.tenantId,
        processId,
        PRESENTATION_KIND,
        seed.status,
        seed.due,
        seed.status === "ISSUED" ? issuedAt : null,
      );
    }
    await linkSeedNotices(db, escoped.tenantId);
    return created;
  }

  async function linkSeedNotices(
    db: Pick<ReturnType<typeof createPrismaClient>, "$executeRaw">,
    tenantId: string,
  ): Promise<void> {
    await db.$executeRaw`
      UPDATE impound_presentations p SET notification_id = n.id
      FROM process_notifications n
      WHERE p.tenant_id = ${tenantId}::uuid AND n.tenant_id = p.tenant_id
        AND n.process_id = p.process_id AND n.due_at = p.due_at AND n.kind = ${PRESENTATION_KIND}
    `;
  }

  async function fullOrderedIds(tenantId: string): Promise<string[]> {
    const { admin: db } = await fixtures();
    const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "SELECT p.id::text AS id FROM impound_presentations p WHERE p.tenant_id = $1::uuid ORDER BY p.due_at ASC, p.id ASC",
      tenantId,
    );
    return rows.map((row) => row.id);
  }

  after(async () => {
    if (admin) {
      for (const tenantId of tenantIds) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const table of ["process_notifications", "impound_presentation_versions", "impound_presentations", "impound_releases", "custody_events", "impound_processes", "jurisdiction_profiles", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
        }, { timeout: 120_000, maxWait: 15_000 });
      }
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  test("vencimento no banco respeita o dia de São Paulo", async () => {
    const escoped = await createEscoped("dia-sp");
    const due = new Date("2026-12-10T12:00:00Z");
    await seedBulk(escoped, 1, due, due);
    const { role } = await fixtures();
    const repository = new RlsPrismaPresentationRepository(role.client);
    const before = new Date("2026-12-11T02:59:59Z");
    const after = new Date("2026-12-11T03:00:00Z");
    const query = { tenantId: escoped.tenantId, state: "OVERDUE" as const, limit: 10, offset: 0 };
    assert.equal((await repository.list({ ...query, now: before })).total, 0);
    assert.equal((await repository.list({ ...query, now: after })).total, 1);
    assert.equal((await repository.listOverdueCandidates(escoped.tenantId, before, 10)).length, 0);
    assert.equal((await repository.listOverdueCandidates(escoped.tenantId, after, 10)).length, 1);
  });
  test("T-DB1 notified=true além da linha 10.000 devolve a página e o total real", async () => {
    const { role: dbRole } = await fixtures();
    const escoped = await createEscoped("tdb1");
    const dueAt = new Date("2026-12-01T00:00:00.000Z");
    const now = new Date("2026-12-10T00:00:00.000Z");
    await seedBulk(escoped, 10_050, dueAt, new Date("2026-12-03T12:00:00.000Z"));

    const repository = new RlsPrismaPresentationRepository(dbRole.client);
    const page401 = await repository.list({ tenantId: escoped.tenantId, notified: true, limit: 25, offset: 10_000, now });
    assert.equal(page401.total, 10_050);
    assert.equal(page401.items.length, 25, "offset 10.000 com page_size 25 sobre 10.050 itens devolve os 25 seguintes");
    const expected = (await fullOrderedIds(escoped.tenantId)).slice(10_000, 10_025);
    assert.deepEqual(page401.items.map((item) => item.presentation.id), expected);
    assert.ok(page401.items.every((item) => item.notification?.status === "ISSUED"));
  });

  test("T-DB2 páginas vizinhas ao teto não sobrepõem nem saltam com due_at empatado", async () => {
    const { role: dbRole } = await fixtures();
    const escoped = await createEscoped("tdb2");
    const dueAt = new Date("2026-12-01T00:00:00.000Z");
    const now = new Date("2026-12-10T00:00:00.000Z");
    await seedBulk(escoped, 10_050, dueAt, new Date("2026-12-03T12:00:00.000Z"));

    const repository = new RlsPrismaPresentationRepository(dbRole.client);
    const page400 = await repository.list({ tenantId: escoped.tenantId, notified: true, limit: 25, offset: 9_975, now });
    const page401 = await repository.list({ tenantId: escoped.tenantId, notified: true, limit: 25, offset: 10_000, now });
    const ordered = await fullOrderedIds(escoped.tenantId);
    assert.deepEqual(page400.items.map((item) => item.presentation.id), ordered.slice(9_975, 10_000));
    assert.deepEqual(page401.items.map((item) => item.presentation.id), ordered.slice(10_000, 10_025));
    const union = new Set([...page400.items, ...page401.items].map((item) => item.presentation.id));
    assert.equal(union.size, 50);
  });

  test("M05-08a T-D08: corrigir o prazo retém os avisos vinculados e reagenda apenas DUE", async () => {
    const { admin: db, role: dbRole } = await fixtures();
    const { tenantId, profileId } = await createEscoped("td08");
    const actorId = randomUUID();
    await db.$executeRaw`
      INSERT INTO users (id, tenant_id, name, email, status)
      VALUES (${actorId}::uuid, ${tenantId}::uuid, 'Operador sintético', ${actorId + "@example.invalid"}, 'active')
    `;
    const dueAt = new Date("2026-12-01T00:00:00.000Z");
    const issuedAt = new Date("2026-12-05T12:00:00.000Z");
    const now = new Date("2026-12-10T00:00:00.000Z");
    const future = new Date("2026-12-20T00:00:00.000Z");
    await seedSmall({ tenantId, profileId }, dueAt, issuedAt);

    const repository = new RlsPrismaPresentationRepository(dbRole.client);
    const before = await repository.list({ tenantId, now, limit: 10, offset: 0 });
    const issued = before.items.find((item) => item.notification?.status === "ISSUED")!;
    const pending = before.items.find((item) => item.notification?.status === "DUE")!;
    for (const { presentation } of [issued, pending]) {
      await repository.correct({
        tenantId, processId: presentation.processId, presentationId: presentation.id,
        patch: { dueAt: future.toISOString() }, expectedVersion: 1, reason: "Novo prazo autorizado", actorId, occurredAt: now,
      });
    }
    const result = await repository.list({ tenantId, now, limit: 10, offset: 0 });
    const afterIssued = result.items.find((item) => item.presentation.id === issued.presentation.id)!;
    const afterPending = result.items.find((item) => item.presentation.id === pending.presentation.id)!;
    assert.deepEqual(afterIssued.notification, issued.notification);
    assert.equal(afterIssued.state, "NOTIFIED");
    assert.equal(afterIssued.overdue, false);
    assert.deepEqual(afterPending.notification, pending.notification);
    const dates = await withTenantRls(dbRole.client, tenantId, (tx) =>
      tx.processNotification.findMany({
        where: { tenant_id: tenantId, id: { in: [issued.notification!.id, pending.notification!.id] } },
        select: { id: true, due_at: true },
      }),
    );
    assert.deepEqual(new Map(dates.map((row) => [row.id, row.due_at])), new Map([
      [issued.notification!.id, dueAt],
      [pending.notification!.id, future],
    ]));
  });

  test("T-DB3 item da lista -db traz veículo e notificação; notified=false + state combinam com total real", async () => {
    const { role: dbRole } = await fixtures();
    const escoped = await createEscoped("tdb3");
    const dueAt = new Date("2026-12-01T00:00:00.000Z");
    const now = new Date("2026-12-10T00:00:00.000Z");
    const seeded = await seedSmall(escoped, dueAt, new Date("2026-12-05T12:00:00.000Z"));

    const repository = new RlsPrismaPresentationRepository(dbRole.client);
    const all = await repository.list({ tenantId: escoped.tenantId, limit: 100, offset: 0, now });
    assert.equal(all.total, 3);
    assert.equal(all.items.length, 3);
    for (const item of all.items) {
      const seed = seeded.find((entry) => entry.processId === item.presentation.processId)!;
      assert.ok(seed, "item retornado corresponde a um processo semeado");
      assert.deepEqual(
        { plate: item.plate, brand: item.brand, model: item.model, color: item.color },
        { plate: seed.plate, brand: "Marca A", model: "Modelo B", color: "Cor C" },
      );
    }
    const issuedOpen = all.items.find((item) => item.presentation.processId === seeded[2]!.processId)!;
    assert.equal(issuedOpen.notification?.status, "ISSUED");
    assert.equal((issuedOpen as typeof issuedOpen & { overdue?: boolean }).overdue, false);
    const issuedOverdue = all.items.find((item) => item.presentation.processId === seeded[0]!.processId)!;
    assert.equal((issuedOverdue as typeof issuedOverdue & { overdue?: boolean }).overdue, true);

    // O filtro próprio deve atuar antes de count/offset e incluir o aviso emitido.
    const filtered = await repository.list({ tenantId: escoped.tenantId, overdue: true, limit: 1, offset: 0, now });
    const filteredNext = await repository.list({ tenantId: escoped.tenantId, overdue: true, limit: 1, offset: 1, now });
    assert.equal(filtered.total, 2);
    assert.equal(filteredNext.total, 2);
    assert.equal(new Set([...filtered.items, ...filteredNext.items].map((item) => item.presentation.id)).size, 2);
    const filteredQuiet = await repository.list({ tenantId: escoped.tenantId, overdue: true, notified: false, limit: 100, offset: 0, now });
    assert.equal(filteredQuiet.total, 1);
    assert.deepEqual(filteredQuiet.items.map((item) => item.presentation.processId), [seeded[1]!.processId]);
    const filteredFuture = await repository.list({ tenantId: escoped.tenantId, overdue: false, limit: 100, offset: 0, now });
    assert.equal(filteredFuture.total, 1);
    assert.deepEqual(filteredFuture.items.map((item) => item.presentation.processId), [seeded[2]!.processId]);

    const overdueNotNotified = await repository.list({ tenantId: escoped.tenantId, state: "OVERDUE", notified: false, limit: 100, offset: 0, now });
    assert.equal(overdueNotNotified.total, 1);
    assert.deepEqual(overdueNotNotified.items.map((item) => item.presentation.processId), [seeded[1]!.processId]);

    const overdueNotified = await repository.list({ tenantId: escoped.tenantId, state: "OVERDUE", notified: true, limit: 100, offset: 0, now });
    assert.equal(overdueNotified.total, 1);
    assert.deepEqual(overdueNotified.items.map((item) => item.presentation.processId), [seeded[0]!.processId]);
  });
}
