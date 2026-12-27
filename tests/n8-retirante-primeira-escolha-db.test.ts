import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { evaluateYardExitProof, proofInputFromRunDetails } from "../src/modules/checklists/yard-exit-proof.js";

const url = process.env.DATABASE_URL;

test("primeira escolha e trocas persistem versão e eventos no PostgreSQL", { skip: !url && "Defina DATABASE_URL para o PostgreSQL descartável." }, async () => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const { RlsPrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
  const db = createPrismaClient(url!);
  try {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await db.tenant.create({ data: { name: `Retirante ${suffix}`, slug: `retirante-${suffix}`, modules: ["impound"] } });
    const [profile] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
    const [process] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head) VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Sem placa', 'RELEASE_IN_PROGRESS', now(), now(), 1, ${"a".repeat(64)}) RETURNING id`;
    await db.$executeRaw`INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash) VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${"b".repeat(64)}, ${"a".repeat(64)})`;
    const parties = await Promise.all(["A", "B"].map(async (name) => {
      const rows = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES (${tenant.id}::uuid, 'PERSON', ${name}, 'NONE', 'PROVISIONAL') RETURNING id`;
      return rows[0].id;
    }));
    const [release] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO impound_releases (tenant_id, process_id, kind, status) VALUES (${tenant.id}::uuid, ${process.id}::uuid, 'STANDARD', 'IN_PROGRESS') RETURNING id`;
    const repo = new RlsPrismaReleaseRepository(db);
    const input = { tenantId: tenant.id, processId: process.id, releaseId: release.id };
    const first = await repo.setRecipient({ ...input, recipientPartyId: parties[0], recipientName: "A", recipientDocument: "111" });
    assert.equal(await repo.readRecipientVersion(tenant.id, process.id, release.id), 0);
    const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `gestor-${suffix}@example.test`, status: "active" } });
    const [template] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at) VALUES (${tenant.id}::uuid, 'Saida', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id`;
    const [component] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules) VALUES (${tenant.id}::uuid, ${template.id}::uuid, 'vi_assinatura_responsavel', 'signature', 'Assinatura', false, 0, ${JSON.stringify({ signatureRole: "responsible" })}::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id`;
    const [run] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, started_by) VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', 'completed', ${user.id}::uuid) RETURNING id`;
    const [attachment] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO checklist_attachments (tenant_id, run_id, component_id, file_url, file_name, mime_type, metadata) VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${component.id}::uuid, 'storage://assinatura.png', 'assinatura.png', 'image/png', '{}'::jsonb) RETURNING id`;
    const stamp = JSON.stringify({ recipientPartyId: parties[0], recipientVersion: 0 });
    const answer = JSON.stringify({ status: "signed", role: "responsible", name: "A", attachmentId: attachment.id });
    await db.$executeRaw`INSERT INTO checklist_run_answers (tenant_id, run_id, component_id, value, metadata) VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${component.id}::uuid, ${answer}::jsonb, ${stamp}::jsonb)`;
    await db.$executeRaw`INSERT INTO checklist_acknowledgements (tenant_id, run_id, acknowledged_by, message, metadata) VALUES (${tenant.id}::uuid, ${run.id}::uuid, ${user.id}::uuid, 'Ciente', ${stamp}::jsonb)`;
    const details = await new RlsPrismaChecklistRepository(db).getRun(tenant.id, run.id);
    assert.ok(details);
    const releaseProof = { id: release.id, createdAt: first.createdAt, recipientPartyId: parties[0], recipientVersion: 0 };
    const proof = proofInputFromRunDetails(details, releaseProof);
    assert.equal(evaluateYardExitProof(proof).status, "satisfied");
    await repo.setRecipient({ ...input, recipientPartyId: parties[0], recipientName: "A", recipientDocument: "111" });
    assert.equal(await repo.readRecipientVersion(tenant.id, process.id, release.id), 0);
    await repo.setRecipient({ ...input, recipientPartyId: parties[0], recipientDocument: "222" });
    const documentVersion = await repo.readRecipientVersion(tenant.id, process.id, release.id);
    assert.ok(documentVersion > 0);
    assert.equal(evaluateYardExitProof({ ...proof, release: { ...proof.release, recipientVersion: documentVersion } }).status, "signature_recipient_changed");
    await repo.setRecipient({ ...input, recipientPartyId: parties[1], recipientName: "B", recipientDocument: "333" });
    const personVersion = await repo.readRecipientVersion(tenant.id, process.id, release.id);
    assert.ok(personVersion > documentVersion);
    await repo.setRecipient({ ...input, recipientName: "", recipientDocument: "" });
    const clearedVersion = await repo.readRecipientVersion(tenant.id, process.id, release.id);
    assert.ok(clearedVersion > personVersion);
    await repo.setRecipient({ ...input, recipientPartyId: parties[0], recipientName: "A", recipientDocument: "111" });
    assert.equal(await repo.readRecipientVersion(tenant.id, process.id, release.id), clearedVersion);
    const [events] = await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=${tenant.id}::uuid AND process_id=${process.id}::uuid AND type='RELEASE_RECIPIENT_CHANGED'`;
    assert.equal(events.n, 3);
  } finally {
    await db.$disconnect();
  }
});
