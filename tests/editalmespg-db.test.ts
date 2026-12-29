import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaNoticeEdictRepository } from "../src/modules/impound/impound.notification-edict.repository.js";
import { buildNoticeEdictPreview } from "../src/modules/impound/impound.notification-edict.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const sharedPlate = "EDT1A01";
const tenantIds = { manaus: randomUUID(), saoPaulo: randomUUID() };

async function seedYard(tx: Prisma.TransactionClient, tenantId: string, timezone: string) {
  const tag = `edital-mes-${tenantId}`;
  await tx.tenant.create({ data: { id: tenantId, name: tag, slug: tag } });
  const profile = await tx.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Perfil do edital", scope: "PUBLIC_AGREEMENT" },
  });
  const yard = await tx.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio do edital", address: "Endereço de teste", timezone },
  });
  return { tenantId, profileId: profile.id, yardId: yard.id };
}

type YardFixture = Awaited<ReturnType<typeof seedYard>>;
type NoticeFixture = {
  occurrence: string;
  dueAt: string;
} & (
  | { status: "ISSUED"; issuedAt: string }
  | { status: "DUE" | "WAIVED" | "FAILED"; issuedAt?: never }
);

async function seedNotice(tx: Prisma.TransactionClient, yard: YardFixture, notice: NoticeFixture) {
  const processId = randomUUID();
  await tx.$executeRaw`
    INSERT INTO impound_processes (
      id, tenant_id, profile_id, yard_id, origin_authority, status, entered_at,
      custody_seq_head, custody_hash_head, removal_document_number, owner_name,
      vehicle_plate, vehicle_chassis, vehicle_brand, vehicle_model, vehicle_color
    ) VALUES (
      ${processId}::uuid, ${yard.tenantId}::uuid, ${yard.profileId}::uuid, ${yard.yardId}::uuid,
      'Autoridade de teste', 'ACTIVE_CUSTODY', '2026-01-01T12:00:00Z'::timestamptz,
      1, ${"a".repeat(64)}, ${notice.occurrence}, 'Proprietário de teste',
      ${sharedPlate}, '9BWZZZ377VT004251', 'Marca', 'Modelo', 'Azul'
    )
  `;
  const channel = notice.status === "ISSUED" ? "EDICT" : null;
  const reason = notice.status === "WAIVED" || notice.status === "FAILED" ? "Motivo de teste" : null;
  // Preserva o microssegundo de fronteira, que um Date do JavaScript perderia.
  await tx.$executeRaw`
    INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel, reason)
    VALUES (
      ${yard.tenantId}::uuid, ${processId}::uuid, 'COMPLEMENTARY_EDICT', ${notice.status},
      ${notice.dueAt}::timestamptz, ${notice.issuedAt ?? null}::timestamptz, ${channel}, ${reason}
    )
  `;
}

let admin: ReturnType<typeof createPrismaClient> | undefined;
let role: EphemeralRole | undefined;
let repository: PrismaNoticeEdictRepository;
let seeded = false;

before(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "Defina DATABASE_URL para um Postgres de testes com migrações aplicadas");
  admin = createPrismaClient(databaseUrl);
  role = await createEphemeralRole(admin, databaseUrl);
  repository = new PrismaNoticeEdictRepository(role.client);

  await admin.$transaction(async (tx) => {
    const manaus = await seedYard(tx, tenantIds.manaus, "America/Manaus");
    const saoPaulo = await seedYard(tx, tenantIds.saoPaulo, "America/Sao_Paulo");

    // Em Manaus, novembro começa e termina às 04:00 UTC. Em São Paulo, às 03:00 UTC.
    const lastInstantInManaus = "2026-12-01T03:59:59.999999Z";
    const monthEdges = [
      { occurrence: "Microssegundo anterior", status: "DUE", dueAt: "2026-11-01T03:59:59.999999Z" },
      { occurrence: "Primeiro instante", status: "ISSUED", dueAt: "2026-11-01T04:00:00Z", issuedAt: "2026-12-02T12:00:00Z" },
      { occurrence: "Último microssegundo", status: "DUE", dueAt: lastInstantInManaus },
      { occurrence: "Primeiro instante seguinte", status: "DUE", dueAt: "2026-12-01T04:00:00Z" },
      { occurrence: "Emissão em novembro", status: "ISSUED", dueAt: "2026-12-10T12:00:00Z", issuedAt: "2026-11-20T12:00:00Z" },
    ] satisfies NoticeFixture[];
    for (const notice of monthEdges) await seedNotice(tx, manaus, notice);
    await seedNotice(tx, saoPaulo, { occurrence: "Mesmo instante em São Paulo", status: "DUE", dueAt: lastInstantInManaus });

    const dueAt = "2026-10-15T12:00:00Z";
    const byStatus = [
      { occurrence: "Exigível", status: "DUE", dueAt },
      { occurrence: "Emitida", status: "ISSUED", dueAt, issuedAt: dueAt },
      { occurrence: "Dispensada", status: "WAIVED", dueAt },
      { occurrence: "Falha", status: "FAILED", dueAt },
    ] satisfies NoticeFixture[];
    for (const notice of byStatus) await seedNotice(tx, manaus, notice);

    const september = "2026-09-15T12:00:00Z";
    await seedNotice(tx, manaus, { occurrence: "Ocorrência Manaus", status: "DUE", dueAt: september });
    await seedNotice(tx, saoPaulo, { occurrence: "Ocorrência São Paulo", status: "DUE", dueAt: september });
  });
  seeded = true;
});

after(async () => {
  if (!admin) return;
  try {
    if (seeded) {
      const tenants = Object.values(tenantIds);
      await admin.$transaction([
        admin.processNotification.deleteMany({ where: { tenant_id: { in: tenants } } }),
        admin.impoundProcess.deleteMany({ where: { tenant_id: { in: tenants } } }),
        admin.yard.deleteMany({ where: { tenant_id: { in: tenants } } }),
        admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: tenants } } }),
        admin.branch.deleteMany({ where: { tenant_id: { in: tenants } } }),
        admin.tenant.deleteMany({ where: { id: { in: tenants } } }),
      ]);
    }
  } finally {
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});

test("T-02b mes do edital segue o vencimento e nao a emissao", async () => {
  const month = "2026-11";
  const rows = await repository.list({ tenantId: tenantIds.manaus, month });
  assert.deepEqual(rows.map(({ occurrenceNumber }) => occurrenceNumber), [
    "Primeiro instante",
    "Último microssegundo",
  ]);
  assert.deepEqual(await repository.list({ tenantId: tenantIds.saoPaulo, month }), []);
});

test("T-02c edital inclui exigiveis e emitidas e exclui dispensadas e falhas", async () => {
  const rows = await repository.list({ tenantId: tenantIds.manaus, month: "2026-10" });
  assert.deepEqual(rows.map(({ occurrenceNumber }) => occurrenceNumber).sort(), ["Emitida", "Exigível", "Microssegundo anterior"]);
});

test("T-06 cada organização recebe sua própria ocorrência para a mesma placa no mês", async () => {
  const month = "2026-09";
  for (const [tenantId, occurrence] of [
    [tenantIds.manaus, "Ocorrência Manaus"],
    [tenantIds.saoPaulo, "Ocorrência São Paulo"],
  ]) {
    const rows = await repository.list({ tenantId, month });
    assert.deepEqual(rows.map(({ occurrenceNumber, plate }) => ({ occurrenceNumber, plate })), [
      { occurrenceNumber: occurrence, plate: sharedPlate },
    ]);
  }
});

test("errata 20 credor sem alienação não deixa a linha incompleta", async () => {
  const month = "2026-09";
  const rows = await repository.list({ tenantId: tenantIds.manaus, month });
  const preview = buildNoticeEdictPreview(month, rows);
  assert.deepEqual(preview.items.map(({ creditor, missingFields }) => ({ creditor, missingFields })), [
    { creditor: "não se aplica", missingFields: [] },
  ]);
  assert.equal(preview.hasIncompleteRequiredFields, false);
});
