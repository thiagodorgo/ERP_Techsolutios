import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import type { Attachment, CreateAttachmentInput, CustodyDocumentType } from "../src/modules/attachments/attachment.types.js";
import {
  FEDERAL_RELEASE_REQUIREMENTS,
  JUDICIAL_RELEASE_REQUIREMENT,
} from "../src/modules/jurisdiction/jurisdiction.defaults.js";
import {
  custodyDocumentRequirementRule,
  isAutomaticallyManagedReleaseRequirement,
} from "../src/modules/release/release-document-requirements.js";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";
import { ReleaseService } from "../src/modules/release/release.service.js";
import { ReleaseError, type RequirementSnapshot } from "../src/modules/release/release.types.js";

type Harness = {
  readonly attachments: InMemoryAttachmentRepository;
  readonly releases: InMemoryReleaseRepository;
  start(tenantId: string, processId: string, requirements: readonly RequirementSnapshot[]): Promise<void>;
  view(tenantId: string, processId: string): Promise<NonNullable<Awaited<ReturnType<InMemoryReleaseRepository["getActiveReleaseView"]>>>>;
  add(tenantId: string, processId: string, documentType: CustodyDocumentType): Promise<Attachment>;
};

function harness(): Harness {
  let releases!: InMemoryReleaseRepository;
  const attachments = new InMemoryAttachmentRepository(
    (mutation) => releases.syncCustodyDocumentRequirementForTests(mutation),
    undefined,
    async () => releases,
  );
  releases = new InMemoryReleaseRepository(
    {
      findProcessById: async (tenantId, processId) => ({
        id: processId,
        tenantId,
        profileId: randomUUID(),
        status: "ACTIVE_CUSTODY",
      }) as never,
      applyTransition: async () => undefined as never,
    },
    {
      listSpotsByYard: async () => [],
      vacate: async () => undefined as never,
    },
    (tenantId, processId) => attachments.listAttachments(tenantId, "custody_document", processId),
  );

  return {
    attachments,
    releases,
    async start(tenantId, processId, requirements) {
      await releases.startReleaseAtomic({
        tenantId,
        processId,
        expectedFrom: "ACTIVE_CUSTODY",
        kind: "STANDARD",
        requirements,
        occurredAt: new Date(),
        chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
      });
    },
    async view(tenantId, processId) {
      const view = await releases.getActiveReleaseView(tenantId, processId);
      assert.ok(view);
      return view;
    },
    async add(tenantId, processId, documentType) {
      const input: CreateAttachmentInput = {
        tenantId,
        entityType: "custody_document",
        entityId: processId,
        fileUrl: `internal://${randomUUID()}`,
        status: "stored",
        metadata: { documentType },
        uploadedBy: randomUUID(),
      };
      const attachment = await attachments.createAttachment(input);
      assert.ok(attachment);
      return attachment;
    },
  };
}

const requirements: readonly RequirementSnapshot[] = [
  { code: "OWNER_ID", label: "Documento de identificação", required: true },
  { code: "OWNERSHIP_PROOF", label: "Prova de propriedade", required: true },
  { code: "AUTHORITY_RELEASE", label: "Autorização do órgão", required: true },
  JUDICIAL_RELEASE_REQUIREMENT,
];

test("mapa aprovado documento → exigência é exato e autorização judicial não vira requisito universal", () => {
  assert.deepEqual(custodyDocumentRequirementRule("crlv"), { mode: "satisfies", requirementCode: "OWNERSHIP_PROOF" });
  assert.deepEqual(custodyDocumentRequirementRule("oficio"), { mode: "satisfies", requirementCode: "AUTHORITY_RELEASE" });
  assert.deepEqual(custodyDocumentRequirementRule("mandado"), { mode: "satisfies", requirementCode: "JUDICIAL_RELEASE" });
  assert.deepEqual(custodyDocumentRequirementRule("procuracao"), { mode: "evidence", requirementCode: "OWNER_ID" });
  assert.deepEqual(custodyDocumentRequirementRule("trv"), { mode: "none" });
  assert.equal(FEDERAL_RELEASE_REQUIREMENTS.some(({ code }) => code === "JUDICIAL_RELEASE"), false);
});

test("documento anterior à liberação satisfaz o snapshot; procuração só evidencia e TRV não interfere", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  const crlv = await h.add(tenantId, processId, "crlv");
  const procuracao = await h.add(tenantId, processId, "procuracao");
  await h.add(tenantId, processId, "trv");

  await h.start(tenantId, processId, requirements);
  const checks = (await h.view(tenantId, processId)).checks;
  assert.deepEqual(
    checks.map(({ code, satisfied, attachmentId }) => ({ code, satisfied, attachmentId })),
    [
      { code: "AUTHORITY_RELEASE", satisfied: false, attachmentId: undefined },
      { code: "JUDICIAL_RELEASE", satisfied: false, attachmentId: undefined },
      { code: "OWNER_ID", satisfied: false, attachmentId: procuracao.id },
      { code: "OWNERSHIP_PROOF", satisfied: true, attachmentId: crlv.id },
    ],
  );
});

test("abertura ignora documentos não armazenados e escolhe o stored mesmo quando há pendente mais recente", async () => {
  const pendingOnly = harness();
  const tenantPending = randomUUID();
  const processPending = randomUUID();
  const pending = await pendingOnly.attachments.createAttachment({
    tenantId: tenantPending,
    entityType: "custody_document",
    entityId: processPending,
    fileUrl: "internal://pending-only",
    status: "pending_review",
    metadata: { documentType: "crlv" },
    uploadedBy: randomUUID(),
  });
  assert.ok(pending);
  await pendingOnly.start(tenantPending, processPending, requirements);
  const pendingCheck = (await pendingOnly.view(tenantPending, processPending)).checks.find(
    ({ code }) => code === "OWNERSHIP_PROOF",
  );
  assert.equal(pendingCheck?.satisfied, false);
  assert.equal(pendingCheck?.attachmentId, undefined);

  const mixed = harness();
  const tenantMixed = randomUUID();
  const processMixed = randomUUID();
  const stored = await mixed.add(tenantMixed, processMixed, "crlv");
  const newerPending = await mixed.attachments.createAttachment({
    tenantId: tenantMixed,
    entityType: "custody_document",
    entityId: processMixed,
    fileUrl: "internal://newer-pending",
    status: "pending_review",
    metadata: { documentType: "crlv" },
    uploadedBy: randomUUID(),
  });
  assert.ok(newerPending);
  Object.assign(stored, { createdAt: new Date("2026-01-01T00:00:00.000Z") });
  Object.assign(newerPending, { createdAt: new Date("2026-01-02T00:00:00.000Z") });

  await mixed.start(tenantMixed, processMixed, requirements);
  const mixedCheck = (await mixed.view(tenantMixed, processMixed)).checks.find(
    ({ code }) => code === "OWNERSHIP_PROOF",
  );
  assert.equal(mixedCheck?.satisfied, true);
  assert.equal(mixedCheck?.attachmentId, stored.id);
});

test("confirmação manual de OWNER_ID preserva a procuração quando attachmentId é omitido", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  const procuracao = await h.add(tenantId, processId, "procuracao");
  await h.start(tenantId, processId, requirements);

  const initial = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNER_ID");
  assert.equal(initial?.satisfied, false);
  assert.equal(initial?.attachmentId, procuracao.id);
  assert.ok(initial);

  await h.releases.setRequirementCheck({
    tenantId,
    releaseId: initial.releaseId,
    code: "OWNER_ID",
    satisfied: true,
    occurredAt: new Date("2026-01-03T00:00:00.000Z"),
  });
  await h.releases.setRequirementCheck({
    tenantId,
    releaseId: initial.releaseId,
    code: "OWNER_ID",
    satisfied: false,
    occurredAt: new Date("2026-01-04T00:00:00.000Z"),
  });
  const afterOmittedPatches = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNER_ID");
  assert.equal(afterOmittedPatches?.satisfied, false);
  assert.equal(afterOmittedPatches?.attachmentId, procuracao.id);

  const replacementId = randomUUID();
  const replaced = await h.releases.setRequirementCheck({
    tenantId,
    releaseId: initial.releaseId,
    code: "OWNER_ID",
    satisfied: true,
    attachmentId: replacementId,
    occurredAt: new Date("2026-01-05T00:00:00.000Z"),
  });
  assert.equal(replaced.attachmentId, replacementId);
});

test("anexo posterior satisfaz e só o último documento correspondente removido torna a exigência pendente", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  await h.start(tenantId, processId, requirements);

  const first = await h.add(tenantId, processId, "oficio");
  const second = await h.add(tenantId, processId, "oficio");
  assert.equal((await h.view(tenantId, processId)).checks.find(({ code }) => code === "AUTHORITY_RELEASE")?.satisfied, true);

  await h.attachments.requestPurge(tenantId, first.id);
  assert.equal((await h.view(tenantId, processId)).checks.find(({ code }) => code === "AUTHORITY_RELEASE")?.satisfied, true);

  await h.attachments.requestPurge(tenantId, second.id);
  const pending = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "AUTHORITY_RELEASE");
  assert.equal(pending?.satisfied, false);
  assert.equal(pending?.attachmentId, undefined);
  assert.equal(pending?.attachmentAutomatic, undefined);
});

test("T-ANX-MEM-ORIGEM a projeção não substitui um vínculo explícito do checklist", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  await h.start(tenantId, processId, requirements);
  const { release } = await h.view(tenantId, processId);

  const file = await h.add(tenantId, processId, "crlv");
  const automatic = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNERSHIP_PROOF");
  assert.equal(automatic?.attachmentAutomatic, true);
  await h.releases.setRequirementCheck({
    tenantId,
    releaseId: release.id,
    code: "OWNERSHIP_PROOF",
    satisfied: true,
    attachmentId: file.id,
    occurredAt: new Date(),
  });
  const linked = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNERSHIP_PROOF");
  assert.equal(linked?.attachmentAutomatic, false);
  await h.add(tenantId, processId, "crlv");

  const after = (await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNERSHIP_PROOF");
  assert.equal(after?.attachmentId, file.id);
  assert.deepEqual(after, linked);
  await assert.rejects(h.attachments.requestPurge(tenantId, file.id), { statusCode: 409 });
  assert.deepEqual(await h.attachments.findById(tenantId, file.id), file);
});

test("T-ANX-MEM-RETENCAO checklist protege anexo de outra entidade", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  await h.start(tenantId, processId, requirements);
  const { release } = await h.view(tenantId, processId);
  const file = await h.attachments.createAttachment({
    tenantId, entityType: "maintenance_order", entityId: randomUUID(),
    fileUrl: "internal://fixture", status: "stored",
  });
  assert.ok(file);
  const linked = await h.releases.setRequirementCheck({
    tenantId, releaseId: release.id, code: "OWNER_ID", satisfied: true,
    attachmentId: file.id, occurredAt: new Date(),
  });

  await assert.rejects(h.attachments.requestPurge(tenantId, file.id), {
    statusCode: 409, reason: "attachment_retained_by_reference",
  });
  assert.deepEqual(await h.attachments.findById(tenantId, file.id), file);
  assert.deepEqual((await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNER_ID"), linked);
});

test("isolamento por organização: documento de outra organização nunca satisfaz o checklist", async () => {
  const h = harness();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const processId = randomUUID();
  await h.start(tenantA, processId, requirements);
  await h.start(tenantB, processId, requirements);
  await h.add(tenantB, processId, "mandado");

  const checkA = (await h.view(tenantA, processId)).checks.find(({ code }) => code === "JUDICIAL_RELEASE");
  const checkB = (await h.view(tenantB, processId)).checks.find(({ code }) => code === "JUDICIAL_RELEASE");
  assert.equal(checkA?.satisfied, false);
  assert.equal(checkB?.satisfied, true);
});

test("concorrência de dois documentos e duas remoções converge para pendente sem perder a regra do último", async () => {
  const h = harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  await h.start(tenantId, processId, requirements);
  const [first, second] = await Promise.all([
    h.add(tenantId, processId, "crlv"),
    h.add(tenantId, processId, "crlv"),
  ]);
  assert.equal((await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNERSHIP_PROOF")?.satisfied, true);
  await Promise.all([
    h.attachments.requestPurge(tenantId, first.id),
    h.attachments.requestPurge(tenantId, second.id),
  ]);
  assert.equal((await h.view(tenantId, processId)).checks.find(({ code }) => code === "OWNERSHIP_PROOF")?.satisfied, false);
});

test("cliente não pode declarar requisito derivado de documento como satisfeito ou pendente", async () => {
  assert.equal(isAutomaticallyManagedReleaseRequirement("AUTHORITY_RELEASE"), true);
  assert.equal(isAutomaticallyManagedReleaseRequirement("OWNER_ID"), false);
  const repository = {
    getActiveReleaseView: async () => ({
      release: { id: randomUUID() },
      checks: [],
    }),
    setRequirementCheck: async () => assert.fail("setRequirementCheck não deve ser chamado"),
  } as never;
  const service = new ReleaseService(
    repository,
    { findProcessById: async () => undefined } as never,
    async () => undefined,
    async () => ({ errors: 0 }) as never,
    undefined,
    { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
  );
  for (const satisfied of [true, false]) {
    await assert.rejects(
      service.setRequirement({ tenantId: randomUUID() }, randomUUID(), {
        code: "AUTHORITY_RELEASE",
        satisfied,
      }),
      (error: unknown) => error instanceof ReleaseError && error.reason === "requirement_automatic",
    );
  }
});
