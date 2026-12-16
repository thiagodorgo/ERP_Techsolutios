// B-LEG-M02-12a (§7.1) — emissão/reimpressão de termos contra o Postgres 16 real (job `backend-postgres`).
//
// O que este arquivo prova: a emissão FRESH grava UMA versão imutável + UMA impressão ligada pelo
// versioned_document_id na MESMA transação; uma impressão que falha reverte o snapshot; um log de PII que
// falha reverte snapshot E impressão; versões e impressões são append-only (UPDATE/DELETE rejeitados); e o
// tenant B não lê nem imprime documento/processo do tenant A (404 + zero escrita). A leitura é pelo SERVICE
// real em prisma — o filtro `tenant_id` do repositório é o que M12A-06 removeria para vazar.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-12a: emissão de termos no Postgres", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ prisma }, { ImpoundDocumentService }, { createPrismaImpoundDocumentRepository, RlsPrismaImpoundDocumentRepository }, { ImpoundDocumentError }, pg] =
    await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/modules/impound/impound.document.service.js"),
      import("../src/modules/impound/impound.document-prisma.repository.js"),
      import("../src/modules/impound/impound.document.types.js"),
      import("pg"),
    ]);

  const fx = {
    tenantA: "",
    tenantB: "",
    profileA: "",
    profileB: "",
    userA: "",
    userB: "",
    partyA: "",
    processA: "",
  };

  async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await prisma.$queryRawUnsafe(sql, ...params)) as T[];
  }

  async function countVersions(tenantId: string, processId: string): Promise<number> {
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM impound_process_documents WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
      [tenantId, processId],
    );
    return rows[0]!.n;
  }

  async function countPrints(tenantId: string, processId: string): Promise<number> {
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM process_document_prints WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
      [tenantId, processId],
    );
    return rows[0]!.n;
  }

  async function countLogs(tenantId: string): Promise<number> {
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM party_data_access_logs WHERE tenant_id = $1::uuid`,
      [tenantId],
    );
    return rows[0]!.n;
  }

  async function makeProcess(tenantId: string, profileId: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, status, entered_at,
          regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
          regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements)
       VALUES ($1::uuid, $2::uuid, NULL, 'Autoridade Sintética', 'SYN0A01', 'ACTIVE_CUSTODY', now(),
               'PUBLIC_AGREEMENT', 10, 30, 60, 15, 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb)
       RETURNING id`,
      [tenantId, profileId],
    );
    return rows[0]!.id;
  }

  async function makeParty(tenantId: string, name: string, documentKey: string): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
       VALUES ($1::uuid, 'PERSON', $2, 'CPF', $3, 'CONFIRMED') RETURNING id`,
      [tenantId, name, documentKey],
    );
    return rows[0]!.id;
  }

  async function makeCompletedRelease(
    tenantId: string,
    processId: string,
    recipientName: string,
    settledTotal: string,
    recipientPartyId: string,
  ): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO impound_releases
         (tenant_id, process_id, kind, status, recipient_name, recipient_relationship, recipient_party_id, released_at, settled_total, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'STANDARD', 'COMPLETED', $3, 'OWNER', $4::uuid, now(), $5::numeric, $1::uuid, $1::uuid)
       RETURNING id`,
      [tenantId, processId, recipientName, recipientPartyId, settledTotal],
    );
    return rows[0]!.id;
  }

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `M02-12a A ${suffix}`, slug: `m0212a-a-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `M02-12a B ${suffix}`, slug: `m0212a-b-${suffix}` } });
    fx.tenantA = tenantA.id;
    fx.tenantB = tenantB.id;
    const profileA = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: `Perfil A ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    const profileB = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: `Perfil B ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    fx.profileA = profileA.id;
    fx.profileB = profileB.id;
    const userA = await prisma.user.create({ data: { tenant_id: tenantA.id, name: "Operador A Sintético", email: `m0212a-a-${suffix}@example.invalid` } });
    const userB = await prisma.user.create({ data: { tenant_id: tenantB.id, name: "Operador B Sintético", email: `m0212a-b-${suffix}@example.invalid` } });
    fx.userA = userA.id;
    fx.userB = userB.id;
    fx.partyA = await makeParty(tenantA.id, "Maria Souza", "52998224725");
    fx.processA = await makeProcess(tenantA.id, profileA.id);
    await makeCompletedRelease(tenantA.id, fx.processA, "MARIA SOUZA", "120.50", fx.partyA);
  });

  after(async () => {
    try {
      for (const tenantId of [fx.tenantA, fx.tenantB]) {
        if (!tenantId) continue;
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM process_document_prints WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM impound_process_documents WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM party_data_access_logs WHERE tenant_id = $1::uuid", tenantId);
        });
        await prisma.impoundRelease.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.party.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.user.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // O ator de impressão carrega `release:process`: é a porta de domínio da rota E o permRead do
  // descritor `user_term_identity` ("Ler exige o mesmo ato que emite o termo", attachment-entity-resolver.ts).
  // Sem ela, a resolução da identidade do responsável (assinatura/cartão) rejeitaria a emissão com 403,
  // o que não representa um ator real autorizado a imprimir.
  function actorA() {
    return { tenantId: fx.tenantA, userId: fx.userA, roles: [] as readonly string[], permissions: ["release:process"] as readonly string[] };
  }

  function actorB() {
    return { tenantId: fx.tenantB, userId: fx.userB, roles: [] as readonly string[], permissions: ["release:process"] as readonly string[] };
  }

  async function makeService(): Promise<ImpoundDocumentService> {
    return new ImpoundDocumentService(await createPrismaImpoundDocumentRepository());
  }

  // Cada sentença roda dentro de BEGIN/ROLLBACK: o erro não deixa resíduo e a conexão segue utilizável.
  async function expectSqlState(client: any, label: string, code: string, sql: string, params: unknown[]): Promise<void> {
    await client.query("BEGIN");
    let failure: any;
    try {
      await client.query(sql, params);
    } catch (error) {
      failure = error;
    } finally {
      await client.query("ROLLBACK");
    }
    assert.ok(failure, `${label}: a sentença devia ter falhado com ${code}`);
    assert.equal(failure.code, code, `${label}: ${failure.message}`);
  }

  // ── T-12A-07 · emissão cria versão e impressão ligadas (1+1, mesma tx) ───────────────────────────────
  test("T-12A-07: emissão cria versão e impressão ligadas pelo versioned_document_id na mesma transação", async () => {
    const service = await makeService();
    const before = { v: await countVersions(fx.tenantA, fx.processA), p: await countPrints(fx.tenantA, fx.processA) };

    const issued = await service.issueAndRegisterDocumentPrint(actorA() as any, fx.processA, "RELEASE_RECEIPT", {});

    assert.equal(issued.document.version, 1);
    assert.equal(issued.document.documentType, "RELEASE_RECEIPT");
    assert.equal(issued.document.payload.recipientName, "MARIA SOUZA");
    // O vínculo é o coração do contrato: toda nova impressão aponta para a versão imutável que prova o conteúdo.
    assert.equal(issued.print.versionedDocumentId, issued.document.id);
    assert.equal(issued.print.withPersonalData, true);
    assert.equal(issued.print.partyId, fx.partyA);

    assert.equal(await countVersions(fx.tenantA, fx.processA), before.v + 1);
    assert.equal(await countPrints(fx.tenantA, fx.processA), before.p + 1);

    const stored = await query<{ versioned_document_id: string | null }>(
      `SELECT versioned_document_id FROM process_document_prints WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [fx.tenantA, issued.print.id],
    );
    assert.equal(stored[0]!.versioned_document_id, issued.document.id, "a linha gravada guarda o vínculo com a versão");
  });

  // ── T-12A-08 · falha da impressão reverte o snapshot ──────────────────────────────────────────────────
  // A falha é injetada SÓ na escrita da impressão (mesma assinatura do real): o serviço roda o caminho
  // completo registerPrint, e a transação real do banco tem que desfazer o snapshot recém-gravado. Se a
  // impressão fosse movida para fora da transação (M12A-04), o snapshot sobreviveria órfão e aqui ficaria vermelho.
  test("T-12A-08: impressão que falha reverte o snapshot (zero versões e zero impressões)", async () => {
    class FailingPrintRepository extends RlsPrismaImpoundDocumentRepository {
      runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        return super.runInTransaction(tenantId, (tx) =>
          work({
            ...tx,
            createPrint: async () => {
              throw new Error("simulated print failure");
            },
          }),
        );
      }
    }
    const service = new ImpoundDocumentService(new FailingPrintRepository(prisma as any));
    const before = { v: await countVersions(fx.tenantA, fx.processA), p: await countPrints(fx.tenantA, fx.processA) };

    await assert.rejects(
      service.issueAndRegisterDocumentPrint(actorA() as any, fx.processA, "RELEASE_RECEIPT", {}),
      /simulated print failure/,
    );

    assert.equal(await countVersions(fx.tenantA, fx.processA), before.v, "snapshot revertido");
    assert.equal(await countPrints(fx.tenantA, fx.processA), before.p, "impressão revertida");
  });

  // ── T-12A-09 · falha do log de PII reverte snapshot e impressão ───────────────────────────────────────
  test("T-12A-09: log de PII que falha reverte snapshot, impressão e log (zero nas três)", async () => {
    class FailingPiiLogRepository extends RlsPrismaImpoundDocumentRepository {
      runInTransaction<T>(tenantId: string, work: (tx: any) => Promise<T>): Promise<T> {
        return super.runInTransaction(tenantId, (tx) =>
          work({
            ...tx,
            createPersonalDataAccessLog: async () => {
              throw new Error("simulated PII log failure");
            },
          }),
        );
      }
    }
    const service = new ImpoundDocumentService(new FailingPiiLogRepository(prisma as any));
    const before = {
      v: await countVersions(fx.tenantA, fx.processA),
      p: await countPrints(fx.tenantA, fx.processA),
      l: await countLogs(fx.tenantA),
    };

    await assert.rejects(
      service.issueAndRegisterDocumentPrint(actorA() as any, fx.processA, "RELEASE_RECEIPT", {}),
      /simulated PII log failure/,
    );

    assert.equal(await countVersions(fx.tenantA, fx.processA), before.v, "snapshot revertido");
    assert.equal(await countPrints(fx.tenantA, fx.processA), before.p, "impressão revertida");
    assert.equal(await countLogs(fx.tenantA), before.l, "log de PII revertido");
  });

  // ── T-12A-10 · versões e impressões são append-only ──────────────────────────────────────────────────
  test("T-12A-10: versão e impressão são append-only (UPDATE e DELETE dão restrict_violation)", async () => {
    const service = await makeService();
    const issued = await service.issueAndRegisterDocumentPrint(actorA() as any, fx.processA, "RELEASE_RECEIPT", {});

    const client = new pg.Client({ connectionString: connectionString! });
    await client.connect();
    try {
      await expectSqlState(client, "UPDATE em versão", "23001", `UPDATE impound_process_documents SET title = 'x' WHERE id = $1::uuid`, [issued.document.id]);
      await expectSqlState(client, "DELETE de versão", "23001", `DELETE FROM impound_process_documents WHERE id = $1::uuid`, [issued.document.id]);
      await expectSqlState(client, "UPDATE em impressão", "23001", `UPDATE process_document_prints SET with_personal_data = true WHERE id = $1::uuid`, [issued.print.id]);
      await expectSqlState(client, "DELETE de impressão", "23001", `DELETE FROM process_document_prints WHERE id = $1::uuid`, [issued.print.id]);
    } finally {
      await client.end();
    }
  });

  // ── T-12A-11 · tenant B não lê nem imprime documento/processo de A ───────────────────────────────────
  test("T-12A-11: tenant B não lê nem imprime o processo de A (404 e zero escrita)", async () => {
    const service = await makeService();
    const before = {
      v: await countVersions(fx.tenantA, fx.processA),
      p: await countPrints(fx.tenantA, fx.processA),
      l: await countLogs(fx.tenantA),
    };

    await assert.rejects(
      service.issueAndRegisterDocumentPrint(actorB() as any, fx.processA, "RELEASE_RECEIPT", {}),
      (error: any) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.code === "IMPOUND_NOT_FOUND",
      "imprimir processo de outra organização tem que dar 404 uniforme",
    );
    await assert.rejects(
      service.listDocuments(actorB() as any, fx.processA),
      (error: any) => error instanceof ImpoundDocumentError && error.statusCode === 404 && error.code === "IMPOUND_NOT_FOUND",
      "ler documentos de outra organização tem que dar 404 uniforme",
    );

    assert.equal(await countVersions(fx.tenantA, fx.processA), before.v, "nenhuma versão escrita");
    assert.equal(await countPrints(fx.tenantA, fx.processA), before.p, "nenhuma impressão escrita");
    assert.equal(await countLogs(fx.tenantA), before.l, "nenhum log de PII escrito");
  });
}
