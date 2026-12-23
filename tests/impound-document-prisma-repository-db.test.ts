import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaImpoundDocumentRepository } from "../src/modules/impound/impound.document-prisma.repository.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-07 · conserto V5 — a derivação autoritativa do ato formal vive SÓ no repositório Prisma
// (`findCompletedReleaseSubject` e `findEffectiveSaleSubject`) e NENHUM teste o executava. Este arquivo
// executa o repositório de produção contra um Postgres PRÓPRIO (CREATE DATABASE + `prisma migrate deploy`,
// molde de `tests/impound-document-migration-drill-db.test.ts`) e prende as duas regras:
//   1. termo de liberação SÓ de liberação COMPLETED (recipient_name/released_at/settled_total preenchidos);
//   2. termo do arrematante SÓ da rodada SOLD EFETIVA — a inadimplida (NO_PAYMENT.defaulted_sale_round) sai.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function seedTenantAndProcess(db: any): Promise<{ tenantId: string; processId: string }> {
  const slug = `leg-doc-prisma-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [{ id: tenantId }] = (await db.$queryRawUnsafe(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`,
    slug,
  )) as Array<{ id: string }>;
  return withTenantRls(db, tenantId, async (tx) => {
    const [profile] = (await tx.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`,
      tenantId,
    )) as Array<{ id: string }>;
    const [proc] = (await tx.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
      tenantId,
      profile.id,
      "a".repeat(64),
    )) as Array<{ id: string }>;
    return { tenantId, processId: proc.id };
  });
}

async function insertRelease(
  db: any,
  tenantId: string,
  processId: string,
  release: { status: string; recipientName: string; releasedAt: Date; settledTotal: number },
): Promise<void> {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO impound_releases (tenant_id, process_id, status, recipient_name, released_at, settled_total)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
      tenantId,
      processId,
      release.status,
      release.recipientName,
      release.releasedAt,
      release.settledTotal,
    );
  });
}

async function insertAttempt(
  db: any,
  tenantId: string,
  processId: string,
  attempt: { round: number; outcome: string; winnerRef?: string; soldAmount?: number; note?: string; defaultedSaleRound?: number },
): Promise<void> {
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, winner_ref, sold_amount, sale_note_reference, defaulted_sale_round)
       VALUES ($1::uuid, $2::uuid, $3::int, $4, $5, $6, $7, $8)`,
      tenantId,
      processId,
      attempt.round,
      attempt.outcome,
      attempt.winnerRef ?? null,
      attempt.soldAmount ?? null,
      attempt.note ?? null,
      attempt.defaultedSaleRound ?? null,
    );
  });
}

if (!connectionString) {
  test("B-LEG-M01-07 · repositório Prisma dos atos versionados exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o teste do repositório Prisma (findCompletedReleaseSubject/findEffectiveSaleSubject).",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let drillUrl: string | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_doc_prisma_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
  });

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("[R1] findCompletedReleaseSubject: termo de liberação só de liberação COMPLETED com retrato completo", async () => {
    assert.ok(db, "depende do setup");
    const semente = await seedTenantAndProcess(db);
    const completedReleasedAt = new Date("2026-11-29T10:00:00.000Z");

    await insertRelease(db, semente.tenantId, semente.processId, {
      status: "COMPLETED",
      recipientName: "MARIA SOUZA",
      releasedAt: completedReleasedAt,
      settledTotal: 120.5,
    });
    await insertRelease(db, semente.tenantId, semente.processId, {
      status: "AUTHORIZED",
      recipientName: "OUTRO RETIRANTE",
      releasedAt: new Date("2026-11-28T09:00:00.000Z"),
      settledTotal: 999.99,
    });

    const subject = await withTenantRls(db, semente.tenantId, async (tx) =>
      new PrismaImpoundDocumentRepository(tx).findCompletedReleaseSubject(semente.tenantId, semente.processId),
    );

    assert.ok(subject, "a liberação COMPLETED tem de ser o retrato");
    assert.equal(subject.recipientName, "MARIA SOUZA");
    assert.equal(subject.settledTotal, "120.50");
    assert.equal(subject.releasedAt.getTime(), completedReleasedAt.getTime());

    // Processo com SÓ liberação não concluída (mas com os demais campos preenchidos): não há retrato.
    const outro = await seedTenantAndProcess(db);
    await insertRelease(db, outro.tenantId, outro.processId, {
      status: "IN_PROGRESS",
      recipientName: "RETIRANTE",
      releasedAt: new Date("2026-11-27T08:00:00.000Z"),
      settledTotal: 10,
    });
    const vazio = await withTenantRls(db, outro.tenantId, async (tx) =>
      new PrismaImpoundDocumentRepository(tx).findCompletedReleaseSubject(outro.tenantId, outro.processId),
    );
    assert.equal(vazio, undefined, "liberação NÃO concluída não embasa o termo de liberação");
  });

  test("[R2] findEffectiveSaleSubject: só a rodada SOLD efetiva (inadimplida descontada)", async () => {
    assert.ok(db, "depende do setup");
    const semente = await seedTenantAndProcess(db);

    // Rodada 1 SOLD, superada por inadimplência na rodada 2 (NO_PAYMENT.defaulted_sale_round = 1).
    await insertAttempt(db, semente.tenantId, semente.processId, { round: 1, outcome: "SOLD", winnerRef: "ARR-001", soldAmount: 1500, note: "NOTA-1" });
    await insertAttempt(db, semente.tenantId, semente.processId, { round: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1 });

    const defaulted = await withTenantRls(db, semente.tenantId, async (tx) =>
      new PrismaImpoundDocumentRepository(tx).findEffectiveSaleSubject(semente.tenantId, semente.processId),
    );
    assert.equal(defaulted, undefined, "a rodada SOLD inadimplida não embasa o termo do arrematante");

    // Rodada 3 SOLD efetiva (posterior à inadimplida): é o retrato escolhido.
    await insertAttempt(db, semente.tenantId, semente.processId, { round: 3, outcome: "SOLD", winnerRef: "ARR-003", soldAmount: 2500, note: "NOTA-3" });

    const effective = await withTenantRls(db, semente.tenantId, async (tx) =>
      new PrismaImpoundDocumentRepository(tx).findEffectiveSaleSubject(semente.tenantId, semente.processId),
    );
    assert.ok(effective, "a rodada SOLD efetiva tem de ser o retrato");
    assert.equal(effective.winnerRef, "ARR-003");
    assert.equal(effective.soldAmount, "2500.00");
    assert.equal(effective.roundNumber, 3);
    assert.equal(effective.saleNoteReference, "NOTA-3");
  });
}
