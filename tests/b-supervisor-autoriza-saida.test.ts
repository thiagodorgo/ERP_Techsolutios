// B-SUPERVISOR-AUTORIZA-SAIDA (1ª fatia), sem banco — quem ganha a chave de autorizar, o portal da autoridade intacto, as
// funções puras da regra e a mesma regra no runtime em memória. O que depende de sessão, papel do banco, trava e corrida
// mora em b-supervisor-autoriza-saida-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryAttachmentRepositoryForTests, resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { selectStoredCustodyDocuments } from "../src/modules/release/custody-document-proof.js";
import { approvedWithoutDocument, parseApproval, releaseDocumentTypeFor } from "../src/modules/release/release-approval.js";
import { createSamePersonNotice } from "../src/modules/release/release-approval.notifications.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Escrita à mão, nunca derivada do catálogo: papel novo que passe a autorizar tem de passar por aqui.
const HOLDERS_BEFORE = ["manager", "platform_admin", "super_admin", "tenant_admin"];
const GAINED = ["legacy_unit_manager", "legacy_yard_supervisor"];

const refusal = async (work: () => unknown) => {
  try {
    await work();
  } catch (error) {
    const { statusCode, reason } = error as { statusCode?: number; reason?: string };
    if (reason === undefined) throw error;
    return [statusCode, reason];
  }
  return ["não recusou"];
};

test("portal igual e ninguem mais autoriza", async () => {
  const matrix = ROLE_PERMISSIONS as Record<string, readonly string[]>;
  const holders = Object.keys(matrix).filter((role) => matrix[role]!.includes("release:approve")).sort();
  assert.deepEqual(holders, [...HOLDERS_BEFORE, ...GAINED].sort());
  for (const role of GAINED) {
    assert.ok(matrix[role]!.includes("impound:create"), `${role} já anexa documento`);
    assert.equal(matrix[role]!.includes("legacy_archive:read_people"), false, `${role} não ganha leitura de dado pessoal`);
  }
  assert.equal(matrix.legacy_unit_authority_manager!.includes("release:approve"), false, "Gestor de unidade — autoridade continua de fora");

  // O portal grava pelo `approve` do repositório, que não pede documento nem segunda pessoa.
  const { tenantId, processId, releaseId } = await opened();
  const repository = getMemoryReleaseRepositoryForTests();
  const credentialId = randomUUID();
  const approved = await repository.approve({ tenantId, releaseId, authorityReference: "OF-PORTAL", authorityCredentialId: credentialId });
  assert.deepEqual(
    [approved.status, approved.authorityReference, approved.authorityCredentialId, approved.authorityDocumentId, approved.authoritySamePersonReason],
    ["AUTHORIZED", "OF-PORTAL", credentialId, undefined, undefined]);
  assert.equal(approvedWithoutDocument(approved), false, "a do portal não é marcada");
  // Só o portal chama esse caminho: o serviço passa pela regra do documento.
  const service = readFileSync(path.join(root, "src/modules/release/release.service.ts"), "utf8");
  assert.equal(/repository\.approve\(/.test(service), false);
  assert.equal((await repository.getActiveReleaseView(tenantId, processId))?.release.status, "AUTHORIZED");
});

test("regra pura: numero, documento, motivo, tipo e marca", async () => {
  const documentId = randomUUID();
  assert.deepEqual(await refusal(() => parseApproval({ document_id: documentId })), [422, "authority_reference_required"]);
  for (const document_id of [undefined, "", "abc", 7, null]) {
    assert.deepEqual(await refusal(() => parseApproval({ authority_reference: "OF-1", document_id })), [422, "release_document_required"]);
  }
  const reasonOf = (same_person_reason: unknown) => parseApproval({ authority_reference: "OF-1", document_id: documentId, same_person_reason }).samePersonReason;
  assert.deepEqual(
    ["Só eu aqui", "  abc  ", "a".repeat(500), "a".repeat(501), "ab", "   ", "...", "123", 9].map((value) => reasonOf(value)?.length),
    [10, 3, 500, undefined, undefined, undefined, undefined, undefined, undefined]);

  assert.equal(releaseDocumentTypeFor([]), "oficio");
  assert.equal(releaseDocumentTypeFor([{ code: "OWNERSHIP_PROOF" }]), "oficio");
  assert.equal(releaseDocumentTypeFor([{ code: "OWNERSHIP_PROOF" }, { code: "JUDICIAL_RELEASE" }]), "mandado");

  const at = new Date();
  assert.equal(approvedWithoutDocument({ authorityApprovedAt: at }), true);
  assert.equal(approvedWithoutDocument({ authorityApprovedAt: at, authorityDocumentId: documentId }), false);
  assert.equal(approvedWithoutDocument({ authorityApprovedAt: at, authorityCredentialId: documentId }), false);
  assert.equal(approvedWithoutDocument({}), false, "sem autorização não há o que marcar");
});

async function opened() {
  resetImpoundRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAttachmentRuntimeForTests();
  const now = new Date();
  const tenantId = randomUUID();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal", enteredAt: new Date(now.getTime() - 3_600_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  const service = createMemoryReleaseService();
  const actor = { tenantId, userId: randomUUID(), permissions: ["impound:read", "release:approve"] };
  const { view } = await service.startForRepair(actor, process.id, { recipient_name: "Quem retira", repair_deadline: new Date(now.getTime() + 864_000_000).toISOString() });
  return { tenantId, processId: process.id, releaseId: view.release.id, service, actor };
}

test("a memoria segue a mesma regra do banco", async () => {
  const { tenantId, processId, service, actor } = await opened();
  const attachments = getMemoryAttachmentRepositoryForTests();
  const approve = (body: Record<string, unknown>) => service.approve(actor, processId, { authority_reference: "OF-1", ...body });
  const other = await attachReleaseDocument(actor, randomUUID());
  const warrant = await attachReleaseDocument(actor, processId, undefined, "mandado");
  const erased = await attachReleaseDocument(actor, processId);
  await attachments.deleteAttachment(tenantId, erased.document_id);
  for (const body of [{}, other, warrant, erased, { document_id: randomUUID() }]) {
    assert.deepEqual(await refusal(() => approve(body)), [422, "release_document_required"]);
  }
  const good = await attachReleaseDocument(actor, processId);
  assert.deepEqual((await service.get(actor, processId)).approval?.documents.map((item) => item.id), [good.document_id]);
  assert.equal((await service.get({ ...actor, permissions: ["impound:read"] }, processId)).approval, undefined, "quem não autoriza não recebe a lista");

  getMemoryReleaseRepositoryForTests().setLegacyBilledPeriodForTests(tenantId, processId, { legacyMapped: false, checkedBy: [actor.userId] });
  assert.deepEqual(await refusal(() => approve(good)), [409, "release_second_person_required"]);
  const approved = await approve({ ...good, same_person_reason: "Sozinho no plantão" });
  assert.deepEqual([approved.authorityDocumentId, approved.authoritySamePersonReason], [good.document_id, "Sozinho no plantão"]);
  assert.deepEqual(await refusal(() => attachments.deleteAttachment(tenantId, good.document_id)), [409, "attachment_supports_release"]);
  assert.ok(await attachments.deleteAttachment(tenantId, warrant.document_id), "os outros documentos continuam livres");
});

test("T-LIB-REFERENCIA · autorização interna recusa número formado só por símbolos sem registrar o ato", async () => {
  const { processId, service, actor } = await opened();
  const document = await attachReleaseDocument(actor, processId);
  const before = await service.get(actor, processId);
  assert.deepEqual(await refusal(() => service.approve(actor, processId, {
    ...document, authority_reference: "---",
  })), [422, "authority_reference_required"]);
  assert.deepEqual(await service.get(actor, processId), before);

  const approved = await service.approve(actor, processId, { ...document, authority_reference: "Ofício 12/2026" });
  assert.equal(approved.authorityReference, "Ofício 12/2026");
  assert.equal(approved.authorityDocumentId, document.document_id);
});

test("documento guardado: a regua em memoria recusa cada caso sozinho", async () => {
  const input = { tenantId: randomUUID(), processId: randomUUID(), types: ["oficio" as const] };
  const { document_id: id } = await attachReleaseDocument(input, input.processId);
  const [base] = await getMemoryAttachmentRepositoryForTests().listAttachments(input.tenantId, "custody_document", input.processId);
  const usable = (change: Partial<typeof base>, used: string[] = []) => selectStoredCustodyDocuments([{ ...base!, ...change } as NonNullable<typeof base>], input, new Set(used)).length;
  assert.equal(usable({}), 1);
  assert.equal(usable({}, [id]), 0, "já sustenta outra autorização");
  for (const change of [
    { status: "pending_review" as const }, { deletedAt: new Date() }, { entityId: randomUUID() }, { tenantId: randomUUID() },
    { entityType: "impound_intake_inspection" }, { metadata: { documentType: "crlv" } }, { metadata: { documentType: "inventado" } }, { metadata: {} },
  ]) assert.equal(usable(change), 0, JSON.stringify(change));
});

test("aviso: sai para a lista, sem o motivo, e a falha nao sobe", async () => {
  const approval = { tenantId: randomUUID(), processId: randomUUID(), releaseId: randomUUID(), approverId: randomUUID(), approvedAt: new Date("2026-12-23T12:00:00.123Z") };
  const sent: any[] = [];
  const audience = { plate: "ABC1D23", approverName: "Fulana", recipientUserIds: ["u1", "u2"] };
  const notifications = async () => ({ createManyNotifications: async (inputs: readonly any[]) => (sent.push(...inputs), []) });
  await createSamePersonNotice({ readAudience: async () => audience, notifications })(approval);
  assert.deepEqual(sent.map((item) => [item.recipientUserId, item.message, item.idempotencyKey]), ["u1", "u2"].map((user) => [
    user, "Fulana conferiu o sistema antigo e autorizou a saída do veículo ABC1D23.", `release_same_person:${approval.releaseId}:2026-12-23T12:00:00.123Z`,
  ]));
  await createSamePersonNotice({ readAudience: async () => ({ ...audience, recipientUserIds: [] }), notifications: async () => assert.fail("sem destinatário não abre o serviço") })(approval);
  await createSamePersonNotice({ readAudience: async () => { throw new Error("fora do ar"); }, notifications })(approval);
  assert.equal(sent.length, 2);
});
