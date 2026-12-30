import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

if (!connectionString) {
  test("B-LEG-M02-04 release DB requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {
  let admin: any;
  let runtime: any;
  let role: EphemeralRole;
  let repo: any;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    repo = new RlsPrismaReleaseRepository(runtime);
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  });

  after(async () => {
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  test("T-06 consume bloqueia saída ausente ou pendente sem qualquer efeito e libera saída final", async () => {
    for (const exitStatus of [undefined, "in_progress", "pending_acknowledgement"] as const) {
      const ctx = await seedRelease(admin, exitStatus, false);
      const beforeState = await state(admin, ctx);
      await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(ctx)), (error: any) =>
        error?.statusCode === 409 && error?.reason === "yard_exit_inspection_pending");
      assert.deepEqual(await state(admin, ctx), beforeState, "409 não deixa efeito parcial");
    }

    const divergencePending = await seedRelease(admin, "completed_with_divergence", false);
    const divergenceBefore = await state(admin, divergencePending);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(divergencePending)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_acknowledgement_pending");
    assert.deepEqual(await state(admin, divergencePending), divergenceBefore, "divergência sem ciência não deixa efeito");

    const acknowledged = await seedRelease(admin, "completed_with_divergence", false, false, true);
    const acknowledgedResult = await repo.consumeReleaseAtomic(consumeInput(acknowledged));
    assert.equal(acknowledgedResult.release.status, "COMPLETED");
    assert.equal((await state(admin, acknowledged)).processStatus, "RELEASED");

    const completed = await seedRelease(admin, "completed", false);
    const result = await repo.consumeReleaseAtomic(consumeInput(completed));
    assert.equal(result.release.status, "COMPLETED");
    assert.equal((await state(admin, completed)).processStatus, "RELEASED");
  });

  test("T-07 consume e reabertura concorrem sob lock e falha reverte diárias", async () => {
    const reopened = await seedRelease(admin, "completed", true);
    const reopenedBefore = await state(admin, reopened);
    await assert.rejects(() => repo.consumeReleaseAtomic(consumeInput(reopened)), (error: any) =>
      error?.statusCode === 409 && error?.reason === "yard_exit_inspection_pending");
    assert.deepEqual(await state(admin, reopened), reopenedBefore, "a versão reaberta vigente impede a anterior");

    const unpostable = await seedRelease(admin, "completed", false, true);
    const beforeClosing = await state(admin, unpostable);
    await assert.rejects(
      () => repo.consumeReleaseAtomic({ ...consumeInput(unpostable), closeDailiesInsideTransaction: true }),
      (error: any) => error?.statusCode === 409 && error?.reason === "release_daily_charges_unpostable",
    );
    assert.deepEqual(await state(admin, unpostable), beforeClosing, "erro do fechamento reverte livro e liberação");
  });

  test("lockRelease mantém a linha bloqueada até o fim da transação", async () => {
    const ctx = await seedRelease(admin);
    const { PrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
    let ready!: () => void;
    let release!: () => void;
    const acquired = new Promise<void>((resolve) => { ready = resolve; });
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const first = admin.$transaction(async (tx: any) => {
      const repository = new PrismaReleaseRepository(tx);
      const locked = await (repository as any).lockRelease(ctx.tenantId, ctx.releaseId);
      assert.ok(locked);
      ready();
      await barrier;
    });
    try {
      await Promise.race([acquired, first.then(() => { throw new Error("transação terminou antes da barreira"); })]);
      await assert.rejects(
        admin.$transaction(async (tx: any) => tx.$queryRaw`SELECT id FROM impound_releases WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.releaseId}::uuid FOR UPDATE NOWAIT`),
        (error: any) => /55P03|could not obtain lock/i.test(JSON.stringify(error)),
        "a segunda transação deve encontrar a linha travada",
      );
    } finally {
      release();
      await first;
    }
  });

  test("T-07b fechamento dentro da tx reverte diárias quando o gate posterior 409", async () => {
    const ctx = await seedRelease(admin, undefined, false, false, false, true);
    const before = await dailyCount(admin, ctx);
    await assert.rejects(
      () => repo.consumeReleaseAtomic({ ...consumeInput(ctx), closeDailiesInsideTransaction: true }),
      (error: any) => error?.statusCode === 409 && error?.reason === "yard_exit_inspection_pending",
    );
    assert.equal(await dailyCount(admin, ctx), before, "diárias fechadas antes do 409 posterior devem reverter na mesma tx");
  });

  test("T-07c diária de tarifa 0,00 lançada na própria saída: o veículo sai e o RELEASE encadeia depois dela", async () => {
    const ctx = await seedRelease(admin, "completed", false, false, false, true, "0.00");
    assert.equal(await dailyCount(admin, ctx), 0, "cenário: a diária ainda não foi lançada");
    const result = await repo.consumeReleaseAtomic({ ...consumeInput(ctx), closeDailiesInsideTransaction: true });
    assert.equal(result.release.status, "COMPLETED");
    const after = await state(admin, ctx);
    assert.deepEqual([after.processStatus, after.releaseEvents], ["RELEASED", 1]);
    const dailies = await admin.processCharge.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId, kind: "DAILY" } });
    assert.ok(dailies.length > 0, "a diária que faltava foi lançada na saída");
    assert.ok(dailies.every((line: any) => line.total_amount.toFixed(2) === "0.00"));
    const events = await admin.custodyEvent.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId }, orderBy: { seq: "asc" } });
    assert.deepEqual(events.map((event: any) => event.seq), events.map((_: any, index: number) => index + 1), "sequência sem buraco");
    for (const [index, event] of events.entries()) if (index > 0) assert.equal(event.prev_hash, events[index - 1].hash);
    const last = events.at(-1);
    assert.ok(events.length > 2, "a diária gravou na cadeia antes da saída");
    assert.equal(last.type, "RELEASE");
    const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: ctx.processId } });
    assert.deepEqual([process.custody_seq_head, process.custody_hash_head], [last.seq, last.hash]);
  });
}

async function dailyCount(admin: any, ctx: { tenantId: string; processId: string }) {
  const rows = await admin.$queryRaw`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid AND kind='DAILY'`;
  return (rows as any[])[0].n;
}

type Seed = {
  tenantId: string;
  processId: string;
  releaseId: string;
  enteredAt: Date;
  frozenAt: Date;
};

async function seedRelease(admin: any, exitStatus?: string, reopened = false, accrualDue = false, acknowledged = false, withDailyClosing = false, dailyPrice = "40.00"): Promise<Seed> {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await admin.tenant.create({ data: { name: `M0204 ${suffix}`, slug: `m0204-${suffix}`, modules: ["impound", "tenant_checklist"] } });
  let dailyServiceCatalogId: string | null = null;
  if (withDailyClosing) {
    const service = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Diária ${suffix}` } });
    dailyServiceCatalogId = service.id;
    const table = await admin.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${suffix}`, currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: dailyPrice, currency: "BRL", origin: "test", status: "active", is_active: true } });
  }
  const enteredAt = new Date(Date.now() - (accrualDue ? 3 * 86_400_000 : withDailyClosing ? 26 * 3_600_000 : 0));
  const frozenAt = new Date();
  const [profile] = await admin.$queryRaw`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_service_catalog_id) VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', ${dailyServiceCatalogId}::uuid) RETURNING id
  `;
  const [process] = await admin.$queryRaw`
    INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
    VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Sem placa', 'RELEASE_IN_PROGRESS', ${enteredAt}, ${frozenAt}, 1, ${"a".repeat(64)}) RETURNING id
  `;
  await admin.$executeRaw`
    INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
    VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${"b".repeat(64)}, ${"a".repeat(64)})
  `;
  const [recipientParty] = await admin.$queryRaw`
    INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
    VALUES (${tenant.id}::uuid, 'PERSON', 'Retirante', 'NONE', 'PROVISIONAL') RETURNING id
  `;
  const recipientPartyId = recipientParty.id as string;
  const [release] = await admin.$queryRaw`
    INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name, recipient_phone, recipient_street, recipient_party_id, authority_approved_by, authority_approved_at)
    VALUES (${tenant.id}::uuid, ${process.id}::uuid, 'STANDARD', 'AUTHORIZED', 'Retirante', '11987654321', 'Rua Um', ${recipientPartyId}::uuid, gen_random_uuid(), now()) RETURNING id
  `;
  await admin.$executeRaw`
    INSERT INTO release_requirement_checks (tenant_id, release_id, code, label, required, satisfied)
    VALUES (${tenant.id}::uuid, ${release.id}::uuid, 'YARD_EXIT_INSPECTION', 'Vistoria de saída', true, false)
  `;
  await admin.$executeRaw`
    INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at)
    VALUES (${tenant.id}::uuid, ${process.id}::uuid, 'REMOVAL', 1, 10.00, 10.00, now())
  `;
  if (exitStatus) {
    const [template] = await admin.$queryRaw`
      INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at)
      VALUES (${tenant.id}::uuid, 'Saída', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id
    `;
    // B-LEG-M02-04b-serv: o portão do consume passou a exigir a assinatura `responsible` (com a imagem na
    // própria run/componente) e a ciência do retirante atual em TODA saída ligada — o seed das saídas finais
    // ganha o componente de assinatura, o anexo, a resposta assinada e o carimbo {recipientPartyId,
    // recipientVersion:0} (a liberação do seed nunca trocou de retirante). Preparo do cenário: as asserções
    // de 409/200 continuam exatamente as mesmas.
    const [signatureComponent] = await admin.$queryRaw`
      INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules)
      VALUES (${tenant.id}::uuid, ${template.id}::uuid, 'vi_assinatura_responsavel', 'signature', 'Assinatura de quem retira', false, 0, ${JSON.stringify({ signatureRole: "responsible" })}::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id
    `;
    const [run] = await admin.$queryRaw`
      INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status)
      VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', ${exitStatus}) RETURNING id
    `;
    await admin.$executeRaw`
      INSERT INTO impound_process_checklist_links (tenant_id, process_id, checklist_run_id, link_source)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, ${run.id}::uuid, 'AUTO')
    `;
    if (exitStatus === "completed" || exitStatus === "completed_with_divergence") {
      const [attachment] = await admin.$queryRaw`
        INSERT INTO checklist_attachments (tenant_id, run_id, component_id, file_url, file_name, mime_type, metadata)
        VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${signatureComponent.id}::uuid, ${`storage://assinatura-${suffix}.png`}, 'assinatura.png', 'image/png', '{}'::jsonb) RETURNING id
      `;
      await admin.$executeRaw`
        INSERT INTO checklist_run_answers (tenant_id, run_id, component_id, value, metadata)
        VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${signatureComponent.id}::uuid,
                ${JSON.stringify({ status: "signed", role: "responsible", name: "Retirante", attachmentId: attachment.id })}::jsonb,
                ${JSON.stringify({ recipientPartyId, recipientVersion: 0 })}::jsonb)
      `;
    }
    // A saída ligada SEMPRE passa pela ciência (E2.4/A-12): o `completed` simples também precisa dela; a
    // divergência sem ciência continua sendo o caso que o teste cobra em `yard_exit_acknowledgement_pending`.
    if (exitStatus === "completed" || (acknowledged && exitStatus === "completed_with_divergence")) {
      await admin.$executeRaw`
        INSERT INTO checklist_acknowledgements (tenant_id, run_id, acknowledged_by, message, observation, metadata)
        VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${randomUUID()}::uuid, 'Ciente', ${exitStatus === "completed_with_divergence" ? "Avaria mostrada ao retirante" : null}, ${JSON.stringify({ recipientPartyId, recipientVersion: 0 })}::jsonb)
      `;
    }
    if (reopened) {
      await admin.$executeRaw`
        INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, reopened_from_run_id, reopen_reason)
        VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', 'in_progress', ${run.id}::uuid, 'Correção')
      `;
    }
  }
  return { tenantId: tenant.id, processId: process.id, releaseId: release.id, enteredAt, frozenAt };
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
  const [process] = await admin.$queryRaw`SELECT status FROM impound_processes WHERE tenant_id=${ctx.tenantId}::uuid AND id=${ctx.processId}::uuid`;
  const [release] = await admin.$queryRaw`SELECT status FROM impound_releases WHERE tenant_id=${ctx.tenantId}::uuid AND id=${ctx.releaseId}::uuid`;
  const [events] = await admin.$queryRaw`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid AND type='RELEASE'`;
  const [charges] = await admin.$queryRaw`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id=${ctx.tenantId}::uuid AND process_id=${ctx.processId}::uuid`;
  return { processStatus: process.status, releaseStatus: release.status, releaseEvents: events.n, charges: charges.n };
}
