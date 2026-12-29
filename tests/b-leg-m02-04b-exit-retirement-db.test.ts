import "dotenv/config";
import "./fixtures/legacy-m01/prisma-mode.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { buildPrismaChecklistService, type ChecklistService } from "../src/modules/checklists/checklist.service.js";

// B-LEG-M02-04b-serv (EM-M0204-04B-SERV-2125) — T-17, T-18, T-19, T-21, T-22 no banco: o portão do consume,
// a ciência após o consumo e a troca do retirante medidos sob RLS FORCE com papel NOSUPERUSER NOBYPASSRLS.

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

if (!connectionString) {
  test("B-LEG-M02-04b retirement DB requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {
  let admin: any;
  let runtime: any;
  let role: EphemeralRole;
  let repo: any;
  let checklistRepo: any;
  let linkRepo: any;
  let checklistService: ChecklistService;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    const { RlsPrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
    const { RlsPrismaImpoundChecklistLinkRepository } = await import("../src/modules/impound/impound.checklist-link-prisma.repository.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    (globalThis as any).prisma = runtime;
    repo = new RlsPrismaReleaseRepository(runtime);
    checklistRepo = new RlsPrismaChecklistRepository(runtime);
    linkRepo = new RlsPrismaImpoundChecklistLinkRepository(runtime);
    // A composição de produção: a vistoria de custódia só responde a quem alcança o processo.
    checklistService = await buildPrismaChecklistService(runtime);
  });

  after(async () => {
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  test("serviço libera prova atual após troca sob papel sem bypass", async () => {
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    const c = await seedScenario(admin, { exitStatus: "completed" });
    await repo.setRecipient({ tenantId: c.tenantId, processId: c.processId, releaseId: c.releaseId, recipientPartyId: c.partyB, recipientName: "Retirante B", actorId: c.userId });
    const version = await repo.readRecipientVersion(c.tenantId, c.processId, c.releaseId);
    assert.ok(version > 0);
    const metadata = JSON.stringify({ recipientPartyId: c.partyB, recipientVersion: version });
    await admin.$executeRaw`UPDATE checklist_run_answers SET metadata=${metadata}::jsonb WHERE run_id=${c.runId}::uuid`;
    await admin.$executeRaw`INSERT INTO checklist_acknowledgements (tenant_id, run_id, acknowledged_by, message, metadata) VALUES (${c.tenantId}::uuid, ${c.runId}::uuid, ${c.userId}::uuid, 'Ciente', ${metadata}::jsonb)`;
    const { createDefaultReleaseService } = await import("../src/modules/release/release.service.js");
    const service = await createDefaultReleaseService();
    const actor: any = { ...ackActor(c), userId: c.userId };
    const view = await service.get(actor, c.processId);
    assert.equal(view.checks.find((check: any) => check.code === "YARD_EXIT_INSPECTION")?.satisfied, true);
    const result = await service.consume(actor, c.processId, undefined);
    assert.equal(result.release.status, "COMPLETED");
    assert.equal((await state(admin, c)).processStatus, "RELEASED");
  });

  test("consume decide a assinatura gravada como texto JSON igual à gravada como objeto", async () => {
    for (const signatureForm of ["object", "text"] as const) {
      const c = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 }, signatureForm });
      const [stored] = await admin.$queryRaw`SELECT jsonb_typeof(value) AS kind FROM checklist_run_answers WHERE tenant_id=${c.tenantId}::uuid AND run_id=${c.runId}::uuid`;
      assert.equal(stored.kind, signatureForm === "text" ? "string" : "object");
      const result = await repo.consumeReleaseAtomic(consumeInput(c));
      assert.equal(result.release.status, "COMPLETED", signatureForm);
    }
    const bad = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 }, signatureForm: "invalid" });
    const before = await state(admin, bad);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(bad)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_recipient_signature_pending");
    assert.deepEqual(await state(admin, bad), before, "texto inválido não deixa efeito parcial");
  });

  test("T-17 consume recusa saída fora da liberação sem ciência ou de retirante trocado sem efeito", async () => {
    // (a) saída concluída ANTES da liberação abrir: prova completa não vale — não nasceu dentro dela (E2.2/CA-04).
    const old = await seedScenario(admin, { exitStatus: "completed", exitStartedBeforeRelease: true, ack: { party: "A", version: 0 } });
    const oldBefore = await state(admin, old);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(old)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_not_bound_to_release");
    assert.deepEqual(await state(admin, old), oldBefore, "409 não deixa efeito parcial");

    // (b) saída ligada e assinada, SEM a ciência do retirante (E2.4: sempre ciência).
    const noAck = await seedScenario(admin, { exitStatus: "completed" });
    const noAckBefore = await state(admin, noAck);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(noAck)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_acknowledgement_pending");
    assert.deepEqual(await state(admin, noAck), noAckBefore, "ciência ausente não deixa efeito parcial");

    // (c) retirante trocado DEPOIS da prova completa de A: o portão recusa e nada se move (E2.10/CA-08).
    const swapped = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } });
    await repo.setRecipient({
      tenantId: swapped.tenantId,
      processId: swapped.processId,
      releaseId: swapped.releaseId,
      recipientPartyId: swapped.partyB,
      actorId: swapped.userId,
    });
    const swappedBefore = await state(admin, swapped);
    assert.equal(swappedBefore.recipientEvents, 1, "a troca entrou na cadeia de custódia");
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(swapped)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_signature_recipient_changed");
    assert.deepEqual(await state(admin, swapped), swappedBefore, "retirante trocado não deixa efeito parcial");
  });

  test("T-18 perfil sem requisito segue legado e ciência após consumo é recusada", async () => {
    // (a) perfil SEM YARD_EXIT_INSPECTION: o portão nem consulta a saída — legado (200 sem vistoria).
    const legacy = await seedScenario(admin, { requirement: false });
    const legacyResult = await repo.consumeReleaseAtomic(consumeInput(legacy));
    assert.equal(legacyResult.release.status, "COMPLETED");
    assert.equal((await state(admin, legacy)).processStatus, "RELEASED");

    // (b) liberação consumida: a ciência da saída que sobrou é recusada — não há liberação ativa (A-15).
    const consumed = await seedScenario(admin, { requirement: false, exitStatus: "pending_acknowledgement" });
    const consumedRun = await repo.consumeReleaseAtomic(consumeInput(consumed));
    assert.equal(consumedRun.release.status, "COMPLETED");
    const consumedBefore = await state(admin, consumed);
    await assert.rejects(
      () => ackRun(consumed, { partyId: consumed.partyA, version: 0 }),
      (error: any) => error?.statusCode === 409 && error?.reason === "yard_exit_no_active_release",
    );
    assert.deepEqual(await state(admin, consumed), consumedBefore, "ciência recusada não grava nada");

    // (c) dossiê FOR_REPAIR (outra liberação em curso, não-STANDARD) NÃO autoriza a ciência da saída (A-15).
    const repair = await seedScenario(admin, { requirement: false, exitStatus: "pending_acknowledgement", repairDossier: true });
    const repairBefore = await state(admin, repair);
    await assert.rejects(
      () => ackRun(repair, { partyId: repair.partyA, version: 0 }),
      (error: any) => error?.statusCode === 409 && error?.reason === "yard_exit_no_active_release",
    );
    assert.deepEqual(await state(admin, repair), repairBefore, "dossiê de reparo não abre a ciência da saída");
  });

  test("T-18 segunda liberação não reaproveita a vistoria da primeira para o mesmo retirante", async () => {
    const first = await seedScenario(admin, {
      exitStatus: "completed",
      ack: { party: "A", version: 0 },
    });
    assert.ok(first.runId);
    const { createDefaultReleaseService } = await import("../src/modules/release/release.service.js");
    const firstView = await (await createDefaultReleaseService()).get(ackActor(first), first.processId);
    assert.equal(firstView.checks.find((check) => check.code === "YARD_EXIT_INSPECTION")?.satisfied, true);

    await admin.$executeRaw`
      UPDATE impound_releases SET status = 'REVOKED'
      WHERE tenant_id = ${first.tenantId}::uuid AND id = ${first.releaseId}::uuid
    `;
    const [release] = await admin.$queryRaw`
      INSERT INTO impound_releases (
        tenant_id, process_id, kind, status, recipient_name, recipient_phone, recipient_street, recipient_party_id,
        authority_approved_by, authority_approved_at, created_at
      )
      SELECT old.tenant_id, old.process_id, 'STANDARD', 'AUTHORIZED', old.recipient_name,
        old.recipient_phone, old.recipient_street, old.recipient_party_id,
        old.authority_approved_by, old.authority_approved_at, run.started_at + interval '1 second'
      FROM impound_releases old
      JOIN checklist_runs run ON run.tenant_id = old.tenant_id AND run.id = ${first.runId}::uuid
      WHERE old.tenant_id = ${first.tenantId}::uuid AND old.id = ${first.releaseId}::uuid
      RETURNING id
    `;
    const second = { ...first, releaseId: release.id as string };
    await admin.releaseRequirementCheck.create({
      data: {
        tenant_id: second.tenantId,
        release_id: second.releaseId,
        code: "YARD_EXIT_INSPECTION",
        label: "Vistoria de saída",
        required: true,
      },
    });

    const before = await state(admin, second);
    assert.equal(before.releaseStatus, "AUTHORIZED");
    assert.equal(before.runStatus, "completed");
    assert.equal(before.acks, 1);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(second)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_not_bound_to_release");
    assert.deepEqual(await state(admin, second), before);
  });


  test("T-19 retirante e ciência isolam três organizações e pátio sob RLS FORCE sem bypass", async () => {
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    const [a, b, c] = await Promise.all([
      seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } }),
      seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } }),
      seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } }),
    ]);

    // O contexto do retirante e a saída vigente não atravessam organizações (leituras sob papel sem bypass).
    assert.equal(await linkRepo.getYardExitRecipientContext(a.tenantId, b.processId), undefined);
    assert.equal(await linkRepo.getYardExitRecipientContext(b.tenantId, c.processId), undefined);
    assert.equal(await checklistRepo.getCurrentYardExitRun({ tenantId: a.tenantId, processId: b.processId }), null);
    const contextA = await linkRepo.getYardExitRecipientContext(a.tenantId, a.processId);
    assert.equal(contextA?.releaseId, a.releaseId);
    assert.equal(contextA?.recipientPartyId, a.partyA);
    assert.equal(contextA?.recipientName, "Retirante A");
    assert.equal(contextA?.recipientVersion, 0);
    assert.equal("recipientDocument" in (contextA ?? {}), false, "o contexto nunca carrega o documento do retirante");

    // Consume com a liberação de B sob o rótulo de A: recusado sem tocar em B (a RLS esconde a linha).
    const bBefore = await state(admin, b);
    await assert.rejects(
      () => repo.consumeReleaseAtomic({ ...consumeInput(a), releaseId: b.releaseId }),
      (error: any) => error?.statusCode === 409 || error?.statusCode === 404,
    );
    assert.deepEqual(await state(admin, b), bBefore, "consume cross-tenant não deixa efeito");

    // Cada organização libera com a SUA prova: o caminho feliz funciona sob RLS FORCE sem bypass.
    const resultA = await repo.consumeReleaseAtomic(consumeInput(a));
    assert.equal(resultA.release.status, "COMPLETED");
    const resultC = await repo.consumeReleaseAtomic(consumeInput(c));
    assert.equal(resultC.release.status, "COMPLETED");

    // As tabelas tocadas pela fatia têm RLS + FORCE.
    const catalog = await admin.$queryRaw`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname IN ('impound_releases','custody_events','checklist_runs','checklist_acknowledgements','checklist_run_answers','checklist_attachments')
      ORDER BY relname
    `;
    assert.equal(catalog.length, 6);
    assert.ok(catalog.every((row: any) => row.relrowsecurity && row.relforcerowsecurity));

    // A ciência de A é invisível sob o rótulo de B.
    const { withTenantRls } = await import("../src/database/rls.js");
    const visible = await withTenantRls(runtime, b.tenantId, (tx: any) => tx.$queryRaw`
      SELECT id FROM checklist_acknowledgements WHERE run_id = ${a.runId}::uuid
    `);
    assert.deepEqual(visible, []);
  });

  test("T-21 assinatura de um retirante não vale para outro", async () => {
    // (a) prova completa de A, retirante trocado para B: o portão recusa (A-17) sem efeito.
    const ctx = await seedScenario(admin, {
      exitStatus: "completed_with_divergence",
      ack: { party: "A", version: 0, observation: "Avaria mostrada ao retirante" },
    });
    await repo.setRecipient({
      tenantId: ctx.tenantId,
      processId: ctx.processId,
      releaseId: ctx.releaseId,
      recipientPartyId: ctx.partyB,
      actorId: ctx.userId,
    });
    const before = await state(admin, ctx);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(ctx)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_signature_recipient_changed");
    assert.deepEqual(await state(admin, ctx), before, "portão 409 não deixa efeito parcial");

    // (b) troca ENTRE a assinatura e a ciência: a ciência de B sobre a assinatura de A é recusada (409, zero efeito).
    const mid = await seedScenario(admin, { exitStatus: "pending_acknowledgement" });
    await repo.setRecipient({
      tenantId: mid.tenantId,
      processId: mid.processId,
      releaseId: mid.releaseId,
      recipientPartyId: mid.partyB,
      actorId: mid.userId,
    });
    const versionB = await repo.readRecipientVersion(mid.tenantId, mid.processId, mid.releaseId);
    const midBefore = await state(admin, mid);
    await assert.rejects(
      () => ackRun(mid, { partyId: mid.partyB, version: versionB }),
      (error: any) => error?.statusCode === 409 && error?.reason === "yard_exit_signature_recipient_changed",
    );
    assert.deepEqual(await state(admin, mid), midBefore, "ciência recusada não grava nada");

    // (c) B assina de novo (carimbo novo na resposta) e dá a ciência: a prova se completa e o consume libera.
    await admin.$executeRaw`
      UPDATE checklist_run_answers
      SET metadata = ${JSON.stringify({ recipientPartyId: mid.partyB, recipientVersion: versionB })}::jsonb
      WHERE tenant_id = ${mid.tenantId}::uuid AND run_id = ${mid.runId}::uuid
    `;
    const acknowledged = await ackRun(mid, { partyId: mid.partyB, version: versionB });
    assert.equal(acknowledged.run.run.status, "completed");
    const result = await repo.consumeReleaseAtomic(consumeInput(mid));
    assert.equal(result.release.status, "COMPLETED");
    assert.equal((await state(admin, mid)).processStatus, "RELEASED");
  });

  test("T-22 trocar o retirante só pelo nome ou voltar ao anterior invalida a prova", async () => {
    // (a) troca SÓ PELO NOME: desvincula o terceiro (M-26), entra na cadeia e sobe a versão (M-27).
    const ctx = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } });
    const before = await state(admin, ctx);
    await repo.setRecipient({
      tenantId: ctx.tenantId,
      processId: ctx.processId,
      releaseId: ctx.releaseId,
      recipientName: "Outra Pessoa",
      actorId: ctx.userId,
    });
    const afterSwap = await state(admin, ctx);
    assert.equal(afterSwap.recipientEvents, before.recipientEvents + 1, "troca só pelo nome entra na cadeia");
    assert.equal(afterSwap.recipientPartyId, null, "informar pessoa sem terceiro desvincula o anterior");
    const versionAfterName = await repo.readRecipientVersion(ctx.tenantId, ctx.processId, ctx.releaseId);
    assert.ok(versionAfterName > 0, "troca só pelo nome sobe a versão do retirante");
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(ctx)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_signature_recipient_changed");

    // (b) voltar ao anterior: a versão CONTINUA subindo — a prova velha (v0) não volta a valer nem com o
    // mesmo terceiro (E2.10: a troca invalida, o retorno não restaura).
    const round = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } });
    await repo.setRecipient({
      tenantId: round.tenantId,
      processId: round.processId,
      releaseId: round.releaseId,
      recipientPartyId: round.partyB,
      recipientName: "Retirante B",
      actorId: round.userId,
    });
    await repo.setRecipient({
      tenantId: round.tenantId,
      processId: round.processId,
      releaseId: round.releaseId,
      recipientPartyId: round.partyA,
      recipientName: "Retirante A",
      actorId: round.userId,
    });
    assert.equal((await state(admin, round)).recipientEvents, 2, "duas trocas, dois eventos na cadeia");
    const roundVersion = await repo.readRecipientVersion(round.tenantId, round.processId, round.releaseId);
    assert.ok(roundVersion > 0, "ida e volta ainda invalida a prova velha");
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(round)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_signature_recipient_changed");

    // (c) corrida troca × consume, três vezes: sob os MESMOS locks, exatamente um vence; o perdedor não
    // deixa efeito parcial (CA-08: nunca sai consume 200 com prova do retirante trocado).
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const race = await seedScenario(admin, { exitStatus: "completed", ack: { party: "A", version: 0 } });
      const [consumeOutcome, swapOutcome] = await Promise.allSettled([
        repo.consumeReleaseAtomic(consumeInput(race)),
        repo.setRecipient({
          tenantId: race.tenantId,
          processId: race.processId,
          releaseId: race.releaseId,
          recipientPartyId: race.partyB,
          actorId: race.userId,
        }),
      ]);
      const after = await state(admin, race);
      if (consumeOutcome.status === "fulfilled") {
        assert.equal(swapOutcome.status, "rejected", "consume vencendo, a troca não toca a liberação concluída");
        assert.equal((swapOutcome as PromiseRejectedResult).reason?.reason, "release_not_active");
        assert.equal(after.processStatus, "RELEASED");
        assert.equal(after.releaseStatus, "COMPLETED");
        assert.equal(after.recipientEvents, 0, "a prova consumida era do retirante vigente no lock");
      } else {
        assert.equal(swapOutcome.status, "fulfilled", "exatamente um dos dois vence a corrida");
        assert.equal((consumeOutcome as PromiseRejectedResult).reason?.reason, "yard_exit_signature_recipient_changed");
        assert.equal(after.processStatus, "RELEASE_IN_PROGRESS");
        assert.equal(after.releaseStatus, "AUTHORIZED");
        assert.equal(after.recipientEvents, 1);
      }
    }
  });

  // ── helpers ────────────────────────────────────────────────────────────────────────────────────────────

  type SeedOptions = {
    signatureForm?: "object" | "text" | "invalid";
    readonly requirement?: boolean;
    readonly exitStatus?: string;
    readonly exitStartedBeforeRelease?: boolean;
    readonly signature?: { readonly party: "A" | "B"; readonly version: number } | null;
    readonly ack?: { readonly party: "A" | "B"; readonly version: number; readonly observation?: string | null } | null;
    readonly repairDossier?: boolean;
  };

  type Seed = {
    tenantId: string;
    userId: string;
    processId: string;
    releaseId: string;
    partyA: string;
    partyB: string;
    templateId: string;
    signatureComponentId: string;
    runId?: string;
    enteredAt: Date;
    frozenAt: Date;
  };

  async function seedScenario(admin: any, options: SeedOptions = {}): Promise<Seed> {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `M04b ${suffix}`, slug: `m04b-${suffix}`, modules: ["impound", "tenant_checklist"] } });
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `gestor-${suffix}@example.test`, status: "active" } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const enteredAt = new Date();
    const frozenAt = new Date();
    const [profile] = await admin.$queryRaw`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const [process] = await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
      VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Sem placa', ${options.repairDossier ? "ACTIVE_CUSTODY" : "RELEASE_IN_PROGRESS"}, ${enteredAt}, ${frozenAt}, 1, ${"a".repeat(64)}) RETURNING id
    `;
    await admin.$executeRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${"b".repeat(64)}, ${"a".repeat(64)})
    `;
    const [partyARow] = await admin.$queryRaw`
      INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
      VALUES (${tenant.id}::uuid, 'PERSON', 'Retirante A', 'NONE', 'PROVISIONAL') RETURNING id
    `;
    const [partyBRow] = await admin.$queryRaw`
      INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
      VALUES (${tenant.id}::uuid, 'PERSON', 'Retirante B', 'NONE', 'PROVISIONAL') RETURNING id
    `;
    const partyA = partyARow.id as string;
    const partyB = partyBRow.id as string;
    const [release] = await admin.$queryRaw`
      INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name, recipient_phone, recipient_street, recipient_party_id, authority_approved_by, authority_approved_at)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, ${options.repairDossier ? "FOR_REPAIR" : "STANDARD"}, ${options.repairDossier ? "IN_PROGRESS" : "AUTHORIZED"}, 'Retirante A', '11987654321', 'Rua Um', ${partyA}::uuid, gen_random_uuid(), now()) RETURNING id
    `;
    if (options.requirement !== false) {
      await admin.$executeRaw`
        INSERT INTO release_requirement_checks (tenant_id, release_id, code, label, required, satisfied)
        VALUES (${tenant.id}::uuid, ${release.id}::uuid, 'YARD_EXIT_INSPECTION', 'Vistoria de saída', true, false)
      `;
    }
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, 'REMOVAL', 1, 10.00, 10.00, now())
    `;

    const [template] = await admin.$queryRaw`
      INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at)
      VALUES (${tenant.id}::uuid, 'Saída 04b', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id
    `;
    const [signatureComponent] = await admin.$queryRaw`
      INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules)
      VALUES (${tenant.id}::uuid, ${template.id}::uuid, 'vi_assinatura_responsavel', 'signature', 'Assinatura de quem retira', false, 0, ${JSON.stringify({ signatureRole: "responsible" })}::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id
    `;

    let runId: string | undefined;
    if (options.exitStatus) {
      const startedAtSql = options.exitStartedBeforeRelease
        ? await admin.$queryRaw`SELECT now() - interval '2 hours' AS at`
        : undefined;
      const [run] = startedAtSql
        ? await admin.$queryRaw`
            INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, started_at, started_by)
            VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', ${options.exitStatus}, ${startedAtSql[0].at}, ${user.id}::uuid) RETURNING id
          `
        : await admin.$queryRaw`
            INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, started_by)
            VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', ${options.exitStatus}, ${user.id}::uuid) RETURNING id
          `;
      runId = run.id as string;
      await admin.$executeRaw`
        INSERT INTO impound_process_checklist_links (tenant_id, process_id, checklist_run_id, link_source, created_by)
        VALUES (${tenant.id}::uuid, ${process.id}::uuid, ${run.id}::uuid, 'AUTO', ${user.id}::uuid)
      `;
      const signature = options.signature === undefined
        ? { party: "A" as const, version: 0 }
        : options.signature;
      if (signature) {
        const signaturePartyId = signature.party === "A" ? partyA : partyB;
        const [attachment] = await admin.$queryRaw`
          INSERT INTO checklist_attachments (tenant_id, run_id, component_id, file_url, file_name, mime_type, metadata)
          VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${signatureComponent.id}::uuid, ${`storage://assinatura-${suffix}.png`}, 'assinatura.png', 'image/png', '{}'::jsonb) RETURNING id
        `;
        const answer = JSON.stringify({ status: "signed", role: "responsible", name: `Retirante ${signature.party}`, attachmentId: attachment.id });
        const storedValue = options.signatureForm === "text" ? JSON.stringify(answer)
          : options.signatureForm === "invalid" ? JSON.stringify("{assinatura") : answer;
        await admin.$executeRaw`
          INSERT INTO checklist_run_answers (tenant_id, run_id, component_id, value, metadata)
          VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${signatureComponent.id}::uuid,
                  ${storedValue}::jsonb,
                  ${JSON.stringify({ recipientPartyId: signaturePartyId, recipientVersion: signature.version })}::jsonb)
        `;
      }
      if (options.ack) {
        const ackPartyId = options.ack.party === "A" ? partyA : partyB;
        await admin.$executeRaw`
          INSERT INTO checklist_acknowledgements (tenant_id, run_id, acknowledged_by, message, observation, metadata)
          VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${user.id}::uuid, 'Ciente', ${options.ack.observation ?? null},
                  ${JSON.stringify({ recipientPartyId: ackPartyId, recipientVersion: options.ack.version })}::jsonb)
        `;
      }
    }

    return {
      tenantId: tenant.id,
      userId: user.id,
      processId: process.id,
      releaseId: release.id,
      partyA,
      partyB,
      templateId: template.id,
      signatureComponentId: signatureComponent.id,
      ...(runId ? { runId } : {}),
      enteredAt,
      frozenAt,
    };
  }

  function consumeInput(ctx: Seed) {
    return {
      tenantId: ctx.tenantId,
      processId: ctx.processId,
      releaseId: ctx.releaseId,
      expectedFrom: "RELEASE_IN_PROGRESS",
      settledTotal: "10.00",
      overAccruedDailyIds: [],
      eventPayload: { event: "RELEASE", releaseId: ctx.releaseId },
      occurredAt: new Date(),
      chargeBasis: { expectedDailyCount: 0, enteredAt: ctx.enteredAt, frozenAt: ctx.frozenAt },
    };
  }

  async function state(admin: any, ctx: Seed) {
    const [process] = await admin.$queryRaw`SELECT status, custody_seq_head FROM impound_processes WHERE tenant_id=${ctx.tenantId}::uuid AND id=${ctx.processId}::uuid`;
    const [release] = await admin.$queryRaw`SELECT status, content_version, recipient_party_id FROM impound_releases WHERE tenant_id=${ctx.tenantId}::uuid AND id=${ctx.releaseId}::uuid`;
    const [events] = await admin.$queryRaw`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid AND type='RELEASE'`;
    const [recipientEvents] = await admin.$queryRaw`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid AND type='RELEASE_RECIPIENT_CHANGED'`;
    const [charges] = await admin.$queryRaw`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid`;
    const [run] = ctx.runId
      ? await admin.$queryRaw`SELECT status FROM checklist_runs WHERE tenant_id=${ctx.tenantId}::uuid AND id=${ctx.runId}::uuid`
      : [{ status: null } as any];
    const [acks] = ctx.runId
      ? await admin.$queryRaw`SELECT count(*)::int AS n FROM checklist_acknowledgements WHERE tenant_id=${ctx.tenantId}::uuid AND run_id=${ctx.runId}::uuid`
      : [{ n: 0 } as any];
    return {
      processStatus: process.status,
      custodySeq: process.custody_seq_head,
      releaseStatus: release.status,
      contentVersion: release.content_version,
      recipientPartyId: release.recipient_party_id,
      releaseEvents: events.n,
      recipientEvents: recipientEvents.n,
      charges: charges.n,
      runStatus: run.status,
      acks: acks.n,
    };
  }

  function ackActor(ctx: Seed) {
    return {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      roles: ["manager"] as const,
      permissions: [
        "impound:yard_checklist_create",
        "impound:read",
        "checklist_runs:read",
        "checklist_runs:update",
        "checklist_runs:complete",
        "checklist_runs:acknowledge",
        "checklist_runs:reopen",
        "impound:transition",
      ] as const,
    };
  }

  function ackRun(ctx: Seed, input: { partyId: string; version: number; observation?: string }) {
    assert.ok(ctx.runId, "cenário com saída semeada");
    return checklistService.acknowledgeRun(ackActor(ctx), ctx.runId, {
      message: "Ciente",
      ...(input.observation !== undefined ? { observation: input.observation } : {}),
      metadata: { recipientPartyId: input.partyId, recipientVersion: input.version },
    });
  }
}
