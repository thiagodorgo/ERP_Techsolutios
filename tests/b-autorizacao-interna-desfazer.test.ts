// B-AUTORIZACAO-INTERNA-DESFAZER, sem banco — motivo, número e nome não vazam para a cadeia, a auditoria e o aviso; quem só
// consulta não recebe os motivos; e o runtime em memória recusa o mesmo que o banco. Sessão, trava e corrida moram em
// b-autorizacao-interna-desfazer-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryAttachmentRepositoryForTests, resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { toCustodyEventListDto } from "../src/modules/impound/impound.dto.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { isReleaseHalted, isVehicleInYard, mayUndoApproval, parseUndoApproval } from "../src/modules/release/release-approval-undo.js";
import { createUndoNotice } from "../src/modules/release/release-approval.notifications.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = { reason: "MOTIVO-MARCADO abc", number: "NUMERO-MARCADO", note: "NOTA-MARCADA" };
const MARKED = /MARCAD[OA]/;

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
  const impound = getMemoryImpoundRepositoryForTests();
  impound.seedProcessForTests(process);
  const service = createMemoryReleaseService();
  const actor = { tenantId, userId: randomUUID(), permissions: ["impound:read", "release:approve"] };
  const { view } = await service.startForRepair(actor, process.id, { recipient_name: "Quem retira", repair_deadline: new Date(now.getTime() + 864_000_000).toISOString() });
  const authorize = async () => {
    const attached = await attachReleaseDocument(actor, process.id);
    const approved = await service.approve(actor, process.id, { authority_reference: SECRET.number, authority_note: SECRET.note, ...attached });
    return { documentId: attached.document_id, body: { reason: SECRET.reason, approved_at: approved.authorityApprovedAt!.toISOString(), client_action_id: randomUUID() } };
  };
  return { tenantId, processId: process.id, releaseId: view.release.id, process, impound, service, actor, authorize };
}

test("motivo, numero e nome nao vazam", async () => {
  const { tenantId, processId, releaseId, impound, service, actor, authorize } = await opened();
  const { body } = await authorize();
  const { undoId } = await service.undoApproval(actor, processId, body);
  const event = (await impound.listEvents(tenantId, processId)).at(-1)!;
  assert.deepEqual([event.type, event.payload, event.actorId], ["RELEASE_APPROVAL_UNDONE", { releaseId, undoId }, actor.userId]);
  assert.doesNotMatch(JSON.stringify(await impound.listEvents(tenantId, processId)), MARKED, "a cadeia não leva nada escrito pela pessoa");

  const [detail] = await impound.listApprovalUndos(tenantId, processId);
  assert.equal(detail!.reason, SECRET.reason);
  const enriched = [{ ...event, approvalUndo: { ...detail!, samePersonReason: "SOZINHO-MARCADO" } }];
  const reader = toCustodyEventListDto(enriched, false, false, false).items[0] as any;
  assert.deepEqual([reader.approvalUndo.reason, reader.approvalUndo.samePersonReason], [null, null], "quem só consulta recebe os motivos vazios");
  const actsHere = toCustodyEventListDto(enriched, false, false, true).items[0] as any;
  assert.deepEqual([actsHere.approvalUndo.reason, actsHere.approvalUndo.samePersonReason], [SECRET.reason, "SOZINHO-MARCADO"]);
  assert.deepEqual(reader.payload, event.payload, "o conteúdo encadeado sai igual");

  // A auditoria: o que o controlador manda, literalmente.
  const controller = readFileSync(path.join(root, "src/modules/release/release.controller.ts"), "utf8").replaceAll("\r\n", "\n");
  const audit = /action: "release\.internal_approval_undone"[\s\S]*?\n {6}\}\);/.exec(controller)![0];
  assert.match(audit, /severity: "critical"/);
  assert.match(audit, /metadata: \{ status: result\.view\.release\.status, ownAct: result\.ownAct \},\n/);

  const sent: any[] = [];
  const input = { tenantId, processId, releaseId, undoId, undoneById: actor.userId };
  const asked: any[] = [];
  const audience = { plate: "ABC1D23", approverName: "Fulana", recipientUserIds: ["u1", "u2"] };
  const notifications = async () => ({ createManyNotifications: async (items: readonly any[]) => (sent.push(...items), []) });
  await createUndoNotice({ readAudience: async (query) => (asked.push(query), audience), notifications })(input);
  assert.deepEqual(sent.map((item) => [item.recipientUserId, item.message, item.idempotencyKey]), ["u1", "u2"].map((user) => [
    user, "Fulana desfez a autorização de saída do veículo ABC1D23.", `release_approval_undo:${undoId}`,
  ]));
  assert.equal(asked[0].approverId, actor.userId, "quem desfez fica fora da lista");
  assert.doesNotMatch(JSON.stringify(sent), MARKED);
  await createUndoNotice({ readAudience: async () => { throw new Error("fora do ar"); }, notifications })(input);
  assert.equal(sent.length, 2, "a falha não sobe");
});

test("a memoria recusa o mesmo que o banco", async () => {
  const { tenantId, processId, releaseId, process, impound, service, actor, authorize } = await opened();
  const undo = (body: Record<string, unknown>, who = actor) => service.undoApproval(who, processId, body);
  const { documentId, body } = await authorize();
  assert.deepEqual((await service.get(actor, processId)).approvalUndo, { allowed: true });
  const other = { ...actor, userId: randomUUID() };
  assert.deepEqual(await refusal(() => undo(body, other)), [403, "release_undo_not_allowed"]);
  assert.deepEqual((await service.get(other, processId)).approvalUndo, { allowed: false });
  assert.deepEqual(await refusal(() => undo({ ...body, approved_at: new Date(0).toISOString() })), [409, "release_approval_changed"]);
  assert.deepEqual(await refusal(() => service.undoApproval(actor, randomUUID(), body)), [404, "process_not_found"]);

  const first = await undo(body);
  assert.deepEqual([first.replayed, first.ownAct, first.view.release.status, first.view.release.authorityDocumentId], [false, true, "IN_PROGRESS", undefined]);
  const replay = await undo(body);
  assert.deepEqual([replay.replayed, replay.ownAct, replay.undoId], [true, true, first.undoId]);
  assert.deepEqual(await refusal(() => undo({ ...body, reason: "Outro motivo" })), [409, "undo_client_action_payload_mismatch"]);
  assert.deepEqual(await refusal(() => undo({ ...body, client_action_id: randomUUID() })), [409, "release_authority_missing"]);
  assert.equal((await service.get(actor, processId)).approvalUndo, undefined);

  // O documento da história não se apaga, e serve de novo.
  assert.deepEqual(await refusal(() => getMemoryAttachmentRepositoryForTests().deleteAttachment(tenantId, documentId)), [409, "attachment_supports_release"]);
  const again = await service.approve(actor, processId, { authority_reference: "OF-2", document_id: documentId });
  assert.equal(again.authorityDocumentId, documentId);
  const current = { ...body, approved_at: again.authorityApprovedAt!.toISOString(), client_action_id: randomUUID() };
  for (const [status, code] of [["RELEASED_FOR_REPAIR", "vehicle_already_left"], ["JUDICIAL_HOLD", "release_not_active"], ["CANCELLED", "release_not_active"]] as const) {
    impound.seedProcessForTests({ ...process, status });
    assert.deepEqual(await refusal(() => undo(current)), [409, code], status);
    assert.deepEqual((await service.get(actor, processId)).approvalUndo, { allowed: false }, status);
  }
  impound.seedProcessForTests(process);
  await undo(current);
  await getMemoryReleaseRepositoryForTests().approve({ tenantId, releaseId, authorityReference: "OF-PORTAL", authorityCredentialId: randomUUID() });
  const portal = (await service.get(actor, processId));
  assert.equal(portal.approvalUndo, undefined, "a do portal não é daqui");
  assert.deepEqual(
    await refusal(() => undo({ ...body, approved_at: portal.release.authorityApprovedAt!.toISOString(), client_action_id: randomUUID() })), [409, "release_approved_in_portal"]);
});

test("regra pura: quem pode, onde esta o veiculo e o pedido", async () => {
  const may = (approvedBy: string | undefined, permissions: string[]) => mayUndoApproval({ approvedBy, actorId: "eu", permissions });
  assert.deepEqual(
    [
      may("eu", ["release:approve"]), may("eu", []), may("eu", ["release:revert"]), may("outra", ["release:approve"]), may(undefined, ["release:approve"]),
      may("outra", ["release:revert"]), may("outra", ["impound:transition"]), may("outra", ["release:revert", "impound:transition"]), may(undefined, ["release:revert", "impound:transition"]),
    ],
    [true, false, false, false, false, false, false, true, true]);
  assert.deepEqual(
    (["RELEASE_IN_PROGRESS", "ACTIVE_CUSTODY", "RELEASED", "RELEASED_FOR_REPAIR", "JUDICIAL_HOLD", "CANCELLED", "TRANSFERRED_OUT"] as const).map((status) =>
      [status, isVehicleInYard("STANDARD", status), isVehicleInYard("FOR_REPAIR", status), isReleaseHalted("STANDARD", status), isReleaseHalted("FOR_REPAIR", status)]),
    [
      ["RELEASE_IN_PROGRESS", true, false, false, true], ["ACTIVE_CUSTODY", false, true, true, false], ["RELEASED", false, false, false, false],
      ["RELEASED_FOR_REPAIR", false, false, false, false], ["JUDICIAL_HOLD", false, false, true, true], ["CANCELLED", false, false, true, true],
      ["TRANSFERRED_OUT", false, false, false, false],
    ]);
  const good = { reason: "  Errei  ", approved_at: "2026-12-23T12:00:00.123Z", client_action_id: randomUUID() };
  assert.deepEqual(parseUndoApproval(good), { reason: "Errei", approvedAt: new Date(good.approved_at), clientActionId: good.client_action_id });
});
