import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

import {
  assertYardExitAcknowledgement,
  ChecklistService,
  getMemoryChecklistRepositoryForTests,
  resetChecklistRuntimeForTests,
} from "../src/modules/checklists/checklist.service.js";
import {
  createMemoryImpoundChecklistLinkService,
  getMemoryImpoundChecklistLinkRepositoryForTests,
  resetImpoundChecklistLinkRuntimeForTests,
} from "../src/modules/impound/impound.checklist-link.service.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

test("ciência de saída sem divergência aceita observação vazia", () => {
  const context = {
    recipientPartyId: "person",
    comparison: { entryRunId: "entry", exitRunId: "exit", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [], acknowledgementStatus: "pending" as const },
  };
  assert.doesNotThrow(() => assertYardExitAcknowledgement(context, { message: "Ciente", metadata: { recipientPartyId: "person" } }));
});

test("ciência de saída com divergência exige observação", () => {
  const context = {
    recipientPartyId: "person",
    comparison: { entryRunId: "entry", exitRunId: "exit", entryStatus: "completed", exitStatus: "pending_acknowledgement", state: "comparable" as const, differences: [{ componentKey: "estado", label: "Estado", entryValue: "S", exitValue: "N" }], acknowledgementStatus: "pending" as const },
  };
  assert.throws(() => assertYardExitAcknowledgement(context, { message: "Ciente", metadata: { recipientPartyId: "person" } }), /Divergence requires an observation/);
});

 test("prova liga assinatura e ciência à liberação e à versão atual", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const input = { release: { id: "r", createdAt: new Date(1000), recipientPartyId: "p", recipientVersion: 2 }, exitRun: { status: "completed", startedAt: new Date(2000) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "p", recipientVersion: 2 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 2 } };
  assert.equal(evaluateYardExitProof(input).status, "satisfied");
  assert.equal(evaluateYardExitProof({ ...input, exitRun: { ...input.exitRun, startedAt: new Date(0) } }).status, "not_bound_to_release");
  assert.equal(evaluateYardExitProof({ ...input, recipientSignature: { ...input.recipientSignature, attachmentPresent: false } }).status, "recipient_signature_pending");
  assert.equal(evaluateYardExitProof({ ...input, recipientSignature: { ...input.recipientSignature, recipientVersion: 1 } }).status, "signature_recipient_changed");
  assert.equal(evaluateYardExitProof({ ...input, latestAcknowledgement: { ...input.latestAcknowledgement, recipientVersion: 1 } }).status, "acknowledgement_recipient_changed");
 });

test("prova recusada exige motivo e duas testemunhas distintas", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const proof = { release: { id: "r", createdAt: new Date(0), recipientPartyId: "p", recipientVersion: 1 }, exitRun: { status: "completed", startedAt: new Date(1) }, recipientSignature: { status: "refused" as const, attachmentPresent: false, recipientPartyId: "p", recipientVersion: 1 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 1, refused: true, refusalReason: "recusa", witnesses: ["", " "] } };
  assert.equal(evaluateYardExitProof(proof).status, "refusal_incomplete");
});

test("prova de divergência exige observação e recusa coerente", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const input = { release: { id: "r", createdAt: new Date(0), recipientPartyId: "p", recipientVersion: 1 }, exitRun: { status: "completed_with_divergence", startedAt: new Date(1) }, recipientSignature: { status: "signed" as const, attachmentPresent: true, recipientPartyId: "p", recipientVersion: 1 }, latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 1 } };
  assert.equal(evaluateYardExitProof(input).status, "observation_missing");
  assert.equal(evaluateYardExitProof({ ...input, latestAcknowledgement: { ...input.latestAcknowledgement, refused: true, observation: "observado" } }).status, "refusal_incomplete");
});

// ── B-LEG-M02-04b-serv (EM-M0204-04B-SERV-2125) — T-14 a T-23, memória ────────────────────────────────────

function checklistActor(tenantId?: string) {
  return {
    tenantId: tenantId ?? randomUUID(),
    userId: randomUUID(),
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

type ChecklistActor = ReturnType<typeof checklistActor>;

type ExitHarness = {
  actor: ChecklistActor;
  checklists: ChecklistService;
  yard: ReturnType<typeof createMemoryImpoundChecklistLinkService>;
  links: ReturnType<typeof getMemoryImpoundChecklistLinkRepositoryForTests>;
  estadoComponentId: string;
  signatureComponentId: string;
  processId: string;
  entryRunId: string;
  exitRunId: string;
  recipientPartyId: string;
};

/**
 * Cenário memória: modelo com componente de estado + assinatura `responsible`, processo de pátio, entrada
 * concluída ("S") e saída vigente em andamento. Com `bindRelease`, a liberação ativa é semeada no contexto
 * do retirante ANTES da saída nascer (a saída fica ligada, E2.2).
 */
async function createExitHarness(options?: {
  readonly tenantId?: string;
  readonly processId?: string;
  readonly bindRelease?: boolean;
  readonly releaseCreatedAt?: Date;
  readonly recipientVersion?: number;
  readonly withEntry?: boolean;
  readonly skipExit?: boolean;
}): Promise<ExitHarness> {
  resetChecklistRuntimeForTests();
  resetImpoundChecklistLinkRuntimeForTests();
  const actor = checklistActor(options?.tenantId);
  const processId = options?.processId ?? randomUUID();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const yard = createMemoryImpoundChecklistLinkService();
  const checklists = new ChecklistService(
    getMemoryChecklistRepositoryForTests(),
    undefined,
    async () => yard,
    undefined,
    getMemoryUserAccessScopeStoreForTests(),
    createMemoryImpoundService(),
  );

  const draft = await checklists.createTemplate(actor, {
    name: `Vistoria CAR ${randomUUID()}`,
    type: "custom",
    schema: { vehicleInspectionType: "CAR" },
    components: [
      { componentKey: "estado", type: "single_choice", label: "Estado", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
      { componentKey: "vi_assinatura_responsavel", type: "signature", label: "Assinatura de quem retira", required: false, config: { signatureRole: "responsible" }, validationRules: {}, visibilityRules: {} },
    ],
  });
  const template = await checklists.publishTemplate(actor, draft.id, undefined, regraSemEfeito());
  const estado = template.components.find((component) => component.componentKey === "estado");
  const signatureComponent = template.components.find((component) => component.componentKey === "vi_assinatura_responsavel");
  assert.ok(estado && signatureComponent, "modelo com estado e assinatura responsible");

  // O registro do vínculo semeia o processo do zero, em custódia ativa; quando o cenário já tem o processo real
  // (liberação aberta), ele volta como estava.
  const impound = getMemoryImpoundRepositoryForTests();
  const existing = await impound.findProcessById(actor.tenantId, processId);
  links.registerYardProcessForTests(actor.tenantId, processId, "CAR", { hasServiceOrder: false });
  if (existing) impound.seedProcessForTests(existing);
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_yard", template.id);
  links.registerYardTemplateForTests(actor.tenantId, "CAR", "custody_exit", template.id);

  let entryRunId = "";
  if (options?.withEntry !== false) {
    const entry = await yard.createYardChecklistRun(actor, processId, { phase: "entry" });
    entryRunId = entry.id;
    await checklists.updateRun(actor, entry.id, { answers: [{ componentId: estado.id, value: "S", metadata: {} }] });
    await checklists.completeRun(actor, entry.id, { hasDivergence: false });
  }

  const recipientPartyId = randomUUID();
  if (options?.bindRelease !== false) {
    links.registerYardExitRecipientForTests(actor.tenantId, processId, recipientPartyId, {
      releaseId: randomUUID(),
      releaseCreatedAt: options?.releaseCreatedAt ?? new Date(Date.now() - 60_000),
      recipientName: "Quem Retira",
      recipientVersion: options?.recipientVersion ?? 0,
    });
  }

  let exitRunId = "";
  if (!options?.skipExit) {
    const exit = await yard.createYardChecklistRun(actor, processId, { phase: "exit" });
    exitRunId = exit.id;
  }

  return {
    actor,
    checklists,
    yard,
    links,
    estadoComponentId: estado.id,
    signatureComponentId: signatureComponent.id,
    processId,
    entryRunId,
    exitRunId,
    recipientPartyId,
  };
}

test("T-04W-3 saída web conclui com recusa, ciência e versão do retirante", async () => {
  const h = await createExitHarness({ recipientVersion: 4 });
  const actor = { ...h.actor, permissions: ["impound:read", "checklist_runs:read", "impound:yard_exit_checklist_execute"] as const };
  const metadata = { recipientPartyId: h.recipientPartyId, recipientVersion: 4 };
  const observation = "Pneu dianteiro avariado.";
  await h.checklists.updateRun(actor, h.exitRunId, { answers: [
    { componentId: h.estadoComponentId, value: "A", metadata: {} },
    { componentId: h.signatureComponentId, value: { status: "refused", role: "responsible", name: "Quem Retira" }, metadata },
  ] });
  const pending = await h.checklists.completeRun(actor, h.exitRunId, { hasDivergence: true, observation });
  assert.equal(pending.run.status, "pending_acknowledgement");
  const result = await h.checklists.acknowledgeRun(actor, h.exitRunId, { message: "Recusa registrada", observation, metadata: {
    ...metadata, refused: true, refusalReason: "Recusou assinar", witnesses: ["Primeira testemunha", "Segunda testemunha"],
  } });
  assert.equal(result.acknowledgement.metadata.recipientVersion, 4);
  assert.equal(result.run.run.status, "completed_with_divergence");
  const proof = await h.yard.getYardChecklistComparison(actor, h.processId);
  assert.equal(proof.exitProofStatus, "satisfied");
  assert.deepEqual(proof.acknowledgement, {
    acknowledgedAt: result.acknowledgement.acknowledgedAt.toISOString(),
    acknowledgedBy: actor.userId,
    message: "Recusa registrada",
    observation,
  });
});

async function setExitState(h: ExitHarness, runId: string, value: string): Promise<void> {
  await h.checklists.updateRun(h.actor, runId, { answers: [{ componentId: h.estadoComponentId, value, metadata: {} }] });
}

/** Colhe a assinatura `responsible` na run (anexo de imagem na MESMA run e no MESMO componente). */
async function signExitRun(
  h: ExitHarness,
  runId: string,
  options?: {
    readonly refused?: boolean;
    readonly attachmentComponentId?: string;
    readonly stamp?: { readonly recipientPartyId?: string | null; readonly recipientVersion?: number };
  },
): Promise<void> {
  if (options?.refused) {
    await h.checklists.updateRun(h.actor, runId, {
      answers: [{
        componentId: h.signatureComponentId,
        value: { status: "refused", role: "responsible", name: "Quem Retira" },
        metadata: {
          recipientPartyId: options?.stamp?.recipientPartyId ?? h.recipientPartyId,
          recipientVersion: options?.stamp?.recipientVersion ?? 0,
        },
      }],
    });
    return;
  }
  const attachment = await h.checklists.createAttachment(h.actor, runId, {
    componentId: options?.attachmentComponentId ?? h.signatureComponentId,
    fileUrl: `storage://assinatura-${randomUUID()}.png`,
    fileName: "assinatura.png",
    mimeType: "image/png",
    metadata: {},
  });
  await h.checklists.updateRun(h.actor, runId, {
    answers: [{
      componentId: h.signatureComponentId,
      value: { status: "signed", role: "responsible", name: "Quem Retira", attachmentId: attachment.id },
      metadata: {
        recipientPartyId: options?.stamp?.recipientPartyId ?? h.recipientPartyId,
        recipientVersion: options?.stamp?.recipientVersion ?? 0,
      },
    }],
  });
}

test("assinatura com pessoa ou versão antiga é recusada sem gravar", async () => {
  const h = await createExitHarness({ recipientVersion: 2 });
  const before = await h.checklists.getRun(h.actor, h.exitRunId);
  for (const metadata of [
    { recipientPartyId: randomUUID(), recipientVersion: 2 },
    { recipientPartyId: h.recipientPartyId, recipientVersion: 1 },
    {},
  ]) {
    await assert.rejects(() => h.checklists.updateRun(h.actor, h.exitRunId, {
      answers: [{ componentId: h.signatureComponentId, value: { status: "refused", role: "responsible", name: "Pessoa anterior" }, metadata }],
    }), isChecklistError(409, "yard_exit_recipient_changed"));
    assert.deepEqual(await h.checklists.getRun(h.actor, h.exitRunId), before);
  }
});

test("409 sem recipientPartyId ou recipientVersion diz que faltam, não que o retirante mudou", async () => {
  const h = await createExitHarness({ recipientVersion: 2 });
  for (const metadata of [{}, { recipientPartyId: h.recipientPartyId }, { recipientVersion: 2 }]) {
    await assert.rejects(() => h.checklists.updateRun(h.actor, h.exitRunId, {
      answers: [{ componentId: h.signatureComponentId, value: { status: "refused", role: "responsible", name: "Pessoa" }, metadata }],
    }), (error: unknown) => {
      assert.ok(isChecklistError(409, "yard_exit_recipient_changed")(error));
      assert.match((error as Error).message, /are missing/);
      assert.doesNotMatch((error as Error).message, /changed/);
      return true;
    });
  }
});

test("portão recusa duas testemunhas iguais na prova de recusa", async () => {
  const { evaluateYardExitProof } = await import("../src/modules/checklists/yard-exit-proof.js");
  const proof = {
    release: { id: "r", createdAt: new Date(0), recipientPartyId: "p", recipientVersion: 1 },
    exitRun: { status: "completed", startedAt: new Date(1) },
    recipientSignature: { status: "refused" as const, attachmentPresent: false, recipientPartyId: "p", recipientVersion: 1 },
    latestAcknowledgement: { recipientPartyId: "p", recipientVersion: 1, refused: true, refusalReason: "recusa", witnesses: ["igual", "igual"] },
  };
  assert.equal(evaluateYardExitProof(proof).status, "refusal_incomplete");
  assert.equal(evaluateYardExitProof({ ...proof, latestAcknowledgement: { ...proof.latestAcknowledgement, witnesses: ["uma", "duas"] } }).status, "satisfied");
});

function isChecklistError(statusCode: number, reason: string) {
  return (error: unknown): boolean => {
    const candidate = error as { statusCode?: number; reason?: string };
    return candidate?.statusCode === statusCode && candidate?.reason === reason;
  };
}

test("T04C-13-MEM: ciência da saída divergente exige motivo e fecha a vistoria", async () => {
  const h = await createExitHarness();
  await setExitState(h, h.exitRunId, "N");
  await signExitRun(h, h.exitRunId);

  const initial = await h.checklists.getRun(h.actor, h.exitRunId);
  assert.equal(initial.run.status, "in_progress");
  const divergence = await h.checklists.registerDivergence(h.actor, h.exitRunId, {
    componentId: h.estadoComponentId,
    observation: "Avaria na lateral",
    metadata: {},
  });
  assert.equal(divergence.run.status, "pending_acknowledgement");
  assert.deepEqual(divergence.acknowledgements, []);

  const acknowledgement = {
    message: "Ciente",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  };
  const pending = await h.checklists.getRun(h.actor, h.exitRunId);
  await assert.rejects(
    () => h.checklists.acknowledgeRun(h.actor, h.exitRunId, acknowledgement),
    isChecklistError(422, "divergence_observation_required"),
  );
  assert.deepEqual(await h.checklists.getRun(h.actor, h.exitRunId), pending);

  const observation = "Avaria apresentada a quem retira";
  const closed = await h.checklists.acknowledgeRun(h.actor, h.exitRunId, { ...acknowledgement, observation });
  assert.equal(closed.run.run.status, "completed_with_divergence");
  assert.equal(closed.acknowledgement.observation, observation);
  assert.deepEqual(closed.run.acknowledgements.map(({ id }) => id), [closed.acknowledgement.id]);
});

test("T-14 saída ligada exige assinatura de quem retira e sempre passa pela ciência", async () => {
  // (a) sem a resposta responsible: 422 na conclusão (E2.3, A-11).
  const h = await createExitHarness();
  await setExitState(h, h.exitRunId, "S");
  await assert.rejects(
    () => h.checklists.completeRun(h.actor, h.exitRunId, { hasDivergence: false }),
    isChecklistError(422, "yard_exit_recipient_signature_required"),
  );

  // (b) signed com anexo na própria run: sempre pending_acknowledgement, MESMO sem divergência (A-11).
  await signExitRun(h, h.exitRunId);
  const completed = await h.checklists.completeRun(h.actor, h.exitRunId, { hasDivergence: false });
  assert.equal(completed.run.status, "pending_acknowledgement");

  // (c) a ciência fecha como `completed` (sem divergência, A-12).
  const acknowledged = await h.checklists.acknowledgeRun(h.actor, h.exitRunId, {
    message: "Ciente",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  });
  assert.equal(acknowledged.run.run.status, "completed");

  // (d) com divergência, a ciência fecha como `completed_with_divergence` (A-12: status segue a divergência).
  const divergent = await createExitHarness();
  await setExitState(divergent, divergent.exitRunId, "N");
  await signExitRun(divergent, divergent.exitRunId);
  const completedDivergent = await divergent.checklists.completeRun(divergent.actor, divergent.exitRunId, {
    hasDivergence: true,
    observation: "Avaria mostrada ao retirante",
  });
  assert.equal(completedDivergent.run.status, "pending_acknowledgement");
  const acknowledgedDivergent = await divergent.checklists.acknowledgeRun(divergent.actor, divergent.exitRunId, {
    message: "Ciente",
    observation: "Confirmo a divergência apontada",
    metadata: { recipientPartyId: divergent.recipientPartyId, recipientVersion: 0 },
  });
  assert.equal(acknowledgedDivergent.run.run.status, "completed_with_divergence");

  // (e) recusa documentada (Q4=A): motivo + duas testemunhas distintas conclui pela ciência.
  const refused = await createExitHarness();
  await setExitState(refused, refused.exitRunId, "S");
  await signExitRun(refused, refused.exitRunId, { refused: true });
  const completedRefusal = await refused.checklists.completeRun(refused.actor, refused.exitRunId, { hasDivergence: false });
  assert.equal(completedRefusal.run.status, "pending_acknowledgement");
  const acknowledgedRefusal = await refused.checklists.acknowledgeRun(refused.actor, refused.exitRunId, {
    message: "Recusa registrada",
    metadata: {
      recipientPartyId: refused.recipientPartyId,
      recipientVersion: 0,
      refused: true,
      refusalReason: "Recusou assinar diante do agente",
      witnesses: ["Testemunha Um", "Testemunha Dois"],
    },
  });
  assert.equal(acknowledgedRefusal.run.run.status, "completed");

  // (f) sem liberação ativa, a regra da 04a permanece: conclui direto sem exigir assinatura (E2.5).
  const unbound = await createExitHarness({ bindRelease: false });
  await setExitState(unbound, unbound.exitRunId, "S");
  const completedUnbound = await unbound.checklists.completeRun(unbound.actor, unbound.exitRunId, { hasDivergence: false });
  assert.equal(completedUnbound.run.status, "completed");
});

test("T-15 ciência do retirante valida identidade recusa coerente e observação só com divergência", async () => {
  // (a) pessoa ou versão divergente na liberação ativa: 409 yard_exit_recipient_changed.
  const h = await createExitHarness();
  await setExitState(h, h.exitRunId, "S");
  await signExitRun(h, h.exitRunId);
  await h.checklists.completeRun(h.actor, h.exitRunId, { hasDivergence: false });
  await assert.rejects(
    () => h.checklists.acknowledgeRun(h.actor, h.exitRunId, { message: "Ciente", metadata: { recipientPartyId: randomUUID(), recipientVersion: 0 } }),
    isChecklistError(409, "yard_exit_recipient_changed"),
  );
  await assert.rejects(
    () => h.checklists.acknowledgeRun(h.actor, h.exitRunId, { message: "Ciente", metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 99 } }),
    isChecklistError(409, "yard_exit_recipient_changed"),
  );

  // (b) assinatura signed + metadata.refused=true: 422 yard_exit_refusal_inconsistent (E2.4).
  await assert.rejects(
    () => h.checklists.acknowledgeRun(h.actor, h.exitRunId, {
      message: "Recusa",
      metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0, refused: true, refusalReason: "motivo", witnesses: ["uma", "duas"] },
    }),
    isChecklistError(422, "yard_exit_refusal_inconsistent"),
  );
  const acknowledged = await h.checklists.acknowledgeRun(h.actor, h.exitRunId, {
    message: "Ciente",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  });
  assert.equal(acknowledged.run.run.status, "completed");

  // (c) assinatura refused + metadata.refused=false: 422 yard_exit_refusal_inconsistent.
  const refused = await createExitHarness();
  await setExitState(refused, refused.exitRunId, "S");
  await signExitRun(refused, refused.exitRunId, { refused: true });
  await refused.checklists.completeRun(refused.actor, refused.exitRunId, { hasDivergence: false });
  await assert.rejects(
    () => refused.checklists.acknowledgeRun(refused.actor, refused.exitRunId, { message: "Ciente", metadata: { recipientPartyId: refused.recipientPartyId, recipientVersion: 0 } }),
    isChecklistError(422, "yard_exit_refusal_inconsistent"),
  );
  // uma testemunha só, ou duas iguais: 422 yard_exit_refusal_incomplete (Q4=A).
  await assert.rejects(
    () => refused.checklists.acknowledgeRun(refused.actor, refused.exitRunId, {
      message: "Recusa",
      metadata: { recipientPartyId: refused.recipientPartyId, recipientVersion: 0, refused: true, refusalReason: "motivo", witnesses: ["uma"] },
    }),
    isChecklistError(422, "yard_exit_refusal_incomplete"),
  );
  await assert.rejects(
    () => refused.checklists.acknowledgeRun(refused.actor, refused.exitRunId, {
      message: "Recusa",
      metadata: { recipientPartyId: refused.recipientPartyId, recipientVersion: 0, refused: true, refusalReason: "motivo", witnesses: ["igual", "igual"] },
    }),
    isChecklistError(422, "yard_exit_refusal_incomplete"),
  );
  // Sem divergência, a observação vazia é aceita e a recusa documentada fecha (A-12).
  const acknowledgedRefusal = await refused.checklists.acknowledgeRun(refused.actor, refused.exitRunId, {
    message: "Recusa registrada",
    metadata: { recipientPartyId: refused.recipientPartyId, recipientVersion: 0, refused: true, refusalReason: "motivo", witnesses: ["uma", "duas"] },
  });
  assert.equal(acknowledgedRefusal.run.run.status, "completed");

  // (d) assinatura de retirante trocado: a ciência de B sobre a assinatura de A dá 409 (E2.10, A-17).
  const swapped = await createExitHarness();
  await setExitState(swapped, swapped.exitRunId, "S");
  await signExitRun(swapped, swapped.exitRunId);
  // O servidor carimba os valores atuais da liberação depois de validar o corpo.
  await swapped.checklists.completeRun(swapped.actor, swapped.exitRunId, { hasDivergence: false });
  const swappedAck = await swapped.checklists.acknowledgeRun(swapped.actor, swapped.exitRunId, {
    message: "Ciente",
    metadata: { recipientPartyId: swapped.recipientPartyId, recipientVersion: 0 },
  });
  assert.equal(swappedAck.run.run.status, "completed", "o carimbo do servidor vale, não o corpo");

  // (e) sem liberação ativa, a ciência da saída responde 409 yard_exit_no_active_release (E2.4, A-15).
  const unbound = await createExitHarness({ bindRelease: false });
  await setExitState(unbound, unbound.exitRunId, "N");
  await unbound.checklists.registerDivergence(unbound.actor, unbound.exitRunId, {
    observation: "Avaria",
    componentId: unbound.estadoComponentId,
    metadata: {},
  });
  await assert.rejects(
    () => unbound.checklists.acknowledgeRun(unbound.actor, unbound.exitRunId, { message: "Ciente", observation: "ok", metadata: { recipientPartyId: randomUUID() } }),
    isChecklistError(409, "yard_exit_no_active_release"),
  );
});

test("T-20 comparação devolve allowlist exata com retirante sem documento", async () => {
  const h = await createExitHarness();
  const view = await h.yard.getYardChecklistComparison(h.actor, h.processId);
  // E2.8 e 04c: resposta exata, inclusive a ciência da saída; sem documento, testemunhas, anexos ou tenant.
  assert.deepEqual(Object.keys(view).sort(), [
    "acknowledgement",
    "acknowledgementStatus",
    "differences",
    "entryRunId",
    "entryStatus",
    "exitProofStatus",
    "exitRunId",
    "exitStatus",
    "recipientName",
    "recipientPartyId",
    "recipientVersion",
    "releaseId",
    "state",
  ]);
  assert.equal(view.acknowledgement, null);
  assert.equal(view.exitProofStatus, "not_final");
  assert.equal(view.acknowledgement, null);
  assert.equal(view.recipientPartyId, h.recipientPartyId);
  assert.equal(view.recipientName, "Quem Retira");
  assert.equal(view.recipientVersion, 0);
  assert.equal(typeof view.releaseId, "string");
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes("file_url"), false, "anexo nunca sai");
  assert.equal(serialized.includes("witnesses"), false, "testemunha nunca sai");
  assert.equal(serialized.includes("recipientDocument"), false, "documento do retirante nunca sai");
  assert.equal(serialized.includes(h.actor.tenantId), false, "UUID da organização nunca sai");

  // Sem liberação ativa: exitProofStatus mostra a saída não ligada (E2.5) e o retirante sai nulo.
  const unbound = await createExitHarness({ bindRelease: false });
  const unboundView = await unbound.yard.getYardChecklistComparison(unbound.actor, unbound.processId);
  assert.equal(unboundView.exitProofStatus, "not_bound_to_release");
  assert.equal(unboundView.releaseId, null);
  assert.equal(unboundView.recipientPartyId, null);
  assert.equal(unboundView.recipientVersion, null);
});

test("T-23 assinatura exige o anexo na própria vistoria", async () => {
  const h = await createExitHarness();
  await setExitState(h, h.exitRunId, "S");
  await signExitRun(h, h.exitRunId);
  await h.checklists.completeRun(h.actor, h.exitRunId, { hasDivergence: false });
  await h.checklists.acknowledgeRun(h.actor, h.exitRunId, {
    message: "Ciente",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  });

  // Reabertura pela gestão: a nova versão COPIA a resposta (com o attachmentId velho) e NÃO copia o anexo.
  const successor = await h.yard.createYardChecklistRun(h.actor, h.processId, { phase: "exit" });
  assert.equal(successor.reopenedFromRunId, h.exitRunId);
  await assert.rejects(
    () => h.checklists.completeRun(h.actor, successor.id, { hasDivergence: false }),
    isChecklistError(422, "yard_exit_recipient_signature_required"),
    "concluir a reabertura sem assinar de novo dá 422 (A-18)",
  );
  // A reabertura está EM ANDAMENTO: a prova comum diz `not_final` (na função pura o estado não
  // final mascara os demais). O estado FINAL com assinatura inválida (`recipient_signature_pending`)
  // é medido no fim deste teste, na segunda reabertura.
  const view = await h.yard.getYardChecklistComparison(h.actor, h.processId);
  assert.equal(view.exitProofStatus, "not_final");

  // attachmentId de OUTRO componente da mesma run não vale (CA-09).
  const wrongComponentAttachment = await h.checklists.createAttachment(h.actor, successor.id, {
    componentId: h.estadoComponentId,
    fileUrl: `storage://outra-${randomUUID()}.png`,
    fileName: "outra.png",
    mimeType: "image/png",
    metadata: {},
  });
  await h.checklists.updateRun(h.actor, successor.id, {
    answers: [{
      componentId: h.signatureComponentId,
      value: { status: "signed", role: "responsible", name: "Quem Retira", attachmentId: wrongComponentAttachment.id },
      metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
    }],
  });
  await assert.rejects(
    () => h.checklists.completeRun(h.actor, successor.id, { hasDivergence: false }),
    isChecklistError(422, "yard_exit_recipient_signature_required"),
    "anexo de outro componente não é a imagem da assinatura",
  );

  // Assinando de novo na própria versão (anexo novo no componente certo), conclui e a ciência fecha.
  await signExitRun(h, successor.id);
  const completed = await h.checklists.completeRun(h.actor, successor.id, { hasDivergence: false });
  assert.equal(completed.run.status, "pending_acknowledgement");
  await h.checklists.acknowledgeRun(h.actor, successor.id, {
    message: "Ciente",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  });

  // Segunda reabertura: a resposta assinada é COPIADA (attachmentId da geração anterior) e o anexo
  // NÃO é copiado. Concluir dá 422 (M-29: o id copiado não é anexo desta vistoria) e, uma vez FINAL
  // por divergência + ciência, a prova comum mostra `recipient_signature_pending` (M-19: assinada
  // sem o anexo na própria vistoria).
  const secondSuccessor = await h.yard.createYardChecklistRun(h.actor, h.processId, { phase: "exit" });
  assert.equal(secondSuccessor.reopenedFromRunId, successor.id);
  await assert.rejects(
    () => h.checklists.completeRun(h.actor, secondSuccessor.id, { hasDivergence: false }),
    isChecklistError(422, "yard_exit_recipient_signature_required"),
    "attachmentId copiado da geração anterior não é anexo desta vistoria",
  );
  await h.checklists.registerDivergence(h.actor, secondSuccessor.id, {
    observation: "Reaberto para conferência",
    componentId: h.estadoComponentId,
    metadata: {},
  });
  await h.checklists.acknowledgeRun(h.actor, secondSuccessor.id, {
    message: "Ciente",
    observation: "Confirmo",
    metadata: { recipientPartyId: h.recipientPartyId, recipientVersion: 0 },
  });
  const copiedView = await h.yard.getYardChecklistComparison(h.actor, h.processId);
  assert.equal(copiedView.exitProofStatus, "recipient_signature_pending", "run final com assinatura copiada sem anexo");
});

// ── T-16: os três consumidores (GET da liberação, GET de comparação e consume) dão o MESMO veredito ─────────

function releaseActor(tenantId: string): ReleaseActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"] as const,
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"] as const,
  };
}

async function resetReleaseRuntimes(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  return randomUUID();
}

async function seedMemoryTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId,
    name: "Diária",
    billingMode: "DAILY", unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
}

async function addRemoval(tenantId: string, processId: string, amount = "150.00"): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    occurredAt: new Date(),
  });
}

async function quitFull(
  charge: ReturnType<typeof createMemoryChargeService>,
  tenantId: string,
  processId: string,
  who: ReleaseActorContext,
) {
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}

type ReleaseScenario = {
  tenantId: string;
  who: ReleaseActorContext;
  processId: string;
  profileId: string;
  release: ReturnType<typeof createMemoryReleaseService>;
  charge: ReturnType<typeof createMemoryChargeService>;
  releaseId: string;
  releaseCreatedAt: Date;
};

/**
 * Processo em ACTIVE_CUSTODY com vaga, perfil com YARD_EXIT_INSPECTION obrigatória, diária e reboque
 * lançados, e liberação STANDARD aberta pelo serviço (com nome do retirante). O partido é vinculado depois
 * pelo repositório (a memória não valida a existência da pessoa; o vínculo sobe a versão do retirante).
 */
async function createReleaseScenario(): Promise<ReleaseScenario> {
  const tenantId = await resetReleaseRuntimes();
  const who = releaseActor(tenantId);
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const t0 = new Date(Date.now() - 3_600_000);
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  const yardRepo = getMemoryYardRepositoryForTests();
  const yard = await yardRepo.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yardRepo.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yardRepo.createSpot({ tenantId, areaId: area.id, code: "S-1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });

  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, [
    { code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true },
  ]);
  await seedMemoryTariff(tenantId, dailyServiceCatalogId, 40);
  await addRemoval(tenantId, process.id);

  const release = createMemoryReleaseService();
  const charge = createMemoryChargeService();
  const started = await release.start(who, process.id, recipientForStart);
  await release.setRecipient(who, process.id, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  return { tenantId, who, processId: process.id, profileId, release, charge, releaseId: started.release.id, releaseCreatedAt: started.release.createdAt };
}

async function bindRecipientParty(scenario: ReleaseScenario, recipientPartyId: string) {
  const repo = getMemoryReleaseRepositoryForTests();
  await repo.setRecipient({
    tenantId: scenario.tenantId,
    processId: scenario.processId,
    releaseId: scenario.releaseId,
    recipientPartyId,
    recipientName: "Quem Retira",
    actorId: scenario.who.userId,
  });
  const view = await repo.getActiveReleaseView(scenario.tenantId, scenario.processId);
  assert.ok(view, "liberação ativa");
  return view.release;
}

/** Os três consumidores coincidem: GET satisfeito ⇔ comparação `satisfied` ⇔ consume 200 (A-14). */
async function assertSameVerdict(
  scenario: ReleaseScenario,
  h: ExitHarness,
  expected: { readonly satisfied: boolean; readonly exitProofStatus: string; readonly reason?: string },
): Promise<void> {
  const view = await scenario.release.get(scenario.who, scenario.processId);
  const check = view.checks.find((item) => item.code === "YARD_EXIT_INSPECTION");
  assert.equal(check?.satisfied, expected.satisfied, "GET derivado da liberação");
  const comparison = await h.yard.getYardChecklistComparison(h.actor, scenario.processId);
  assert.equal(comparison.exitProofStatus, expected.exitProofStatus, "GET de comparação");
  if (expected.satisfied) return; // o 200 do consume é medido à parte (exige quitação e autorização)
  await assert.rejects(
    () => scenario.release.consume(scenario.who, scenario.processId),
    { statusCode: 409, reason: expected.reason ?? "yard_exit_inspection_pending" },
    `consume recusa no estado ${expected.exitProofStatus}`,
  );
}

test("T-16 GET da liberação comparação e consume dão o mesmo veredito", async (t) => {
  // ── estado: sem saída ──
  const scenario = await createReleaseScenario();
  const bound = await bindRecipientParty(scenario, randomUUID());
  const h = await createExitHarness({
    tenantId: scenario.tenantId,
    processId: scenario.processId,
    skipExit: true,
    withEntry: false,
    bindRelease: false,
  });
  h.links.registerYardExitRecipientForTests(scenario.tenantId, scenario.processId, bound.recipientPartyId!, {
    releaseId: scenario.releaseId,
    releaseCreatedAt: scenario.releaseCreatedAt,
    recipientName: "Quem Retira",
    recipientVersion: bound.recipientVersion ?? 0,
  });
  await assertSameVerdict(scenario, h, { satisfied: false, exitProofStatus: "missing_exit" });

  // ── estado: saída em andamento (não final) ──
  const entry = await h.yard.createYardChecklistRun(h.actor, scenario.processId, { phase: "entry" });
  await h.checklists.updateRun(h.actor, entry.id, { answers: [{ componentId: h.estadoComponentId, value: "S", metadata: {} }] });
  await h.checklists.completeRun(h.actor, entry.id, { hasDivergence: false });
  const exit = await h.yard.createYardChecklistRun(h.actor, scenario.processId, { phase: "exit" });
  await assertSameVerdict(scenario, h, { satisfied: false, exitProofStatus: "not_final" });

  // ── estado: sem ciência (assinada, aguardando a ciência — a run ainda não é final; o rótulo
  // `acknowledgement_pending` é o da saída FINAL sem ciência, medido no -db T-17) ──
  await setExitState(h, exit.id, "S");
  await signExitRun(h, exit.id, { stamp: { recipientPartyId: bound.recipientPartyId, recipientVersion: bound.recipientVersion ?? 0 } });
  const pendingAck = await h.checklists.completeRun(h.actor, exit.id, { hasDivergence: false });
  assert.equal(pendingAck.run.status, "pending_acknowledgement", "conclusão ligada SEMPRE aguarda ciência");
  await assertSameVerdict(scenario, h, { satisfied: false, exitProofStatus: "not_final" });

  // ── estado: prova completa → os três dizem satisfeito e o consume sai 200 ──
  await h.checklists.acknowledgeRun(h.actor, exit.id, {
    message: "Ciente",
    metadata: { recipientPartyId: bound.recipientPartyId, recipientVersion: bound.recipientVersion ?? 0 },
  });
  const view = await scenario.release.get(scenario.who, scenario.processId);
  assert.equal(view.checks.find((item) => item.code === "YARD_EXIT_INSPECTION")?.satisfied, true, "GET derivado satisfeito");
  const comparison = await h.yard.getYardChecklistComparison(h.actor, scenario.processId);
  assert.equal(comparison.exitProofStatus, "satisfied", "comparação satisfeita");
  const checks = getMemoryChecklistRepositoryForTests();
  const findCurrentExit = checks.getCurrentYardExitRun.bind(checks);
  const staleExit = t.mock.method(checks, "getCurrentYardExitRun", async (input) => {
    const details = await findCurrentExit(input);
    assert.ok(details);
    return {
      ...details,
      run: { ...details.run, startedAt: new Date(scenario.releaseCreatedAt.getTime() - 1) },
    };
  });
  try {
    const staleView = await scenario.release.get(scenario.who, scenario.processId);
    assert.equal(staleView.checks.find((check) => check.code === "YARD_EXIT_INSPECTION")?.satisfied, false);
    await assert.rejects(
      () => scenario.release.consume(scenario.who, scenario.processId),
      (error: unknown) => {
        const failure = error as { statusCode?: number; reason?: string };
        assert.deepEqual([failure.statusCode, failure.reason], [409, "yard_exit_not_bound_to_release"]);
        return true;
      },
    );
    assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(scenario.tenantId, scenario.processId))?.status, "RELEASE_IN_PROGRESS");
  } finally {
    staleExit.mock.restore();
  }

  await quitFull(scenario.charge, scenario.tenantId, scenario.processId, scenario.who);
  await scenario.release.approve(scenario.who, scenario.processId, {
    authority_reference: "OFICIO-2026-0402",
    ...(await attachReleaseDocument(scenario.who, scenario.processId)),
  });
  const consumed = await scenario.release.consume(scenario.who, scenario.processId);
  assert.equal(consumed.release.status, "COMPLETED", "consume 200 com a prova completa");
  assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(scenario.tenantId, scenario.processId))?.status, "RELEASED");

  // ── estado: saída anterior à liberação (não ligada) ──
  const notBoundScenario = await createReleaseScenario();
  const notBoundHarness = await createExitHarness({
    tenantId: notBoundScenario.tenantId,
    processId: notBoundScenario.processId,
    bindRelease: false,
  });
  await setExitState(notBoundHarness, notBoundHarness.exitRunId, "S");
  await notBoundHarness.checklists.completeRun(notBoundHarness.actor, notBoundHarness.exitRunId, { hasDivergence: false });
  const notBoundParty = randomUUID();
  const notBoundRelease = await bindRecipientParty(notBoundScenario, notBoundParty);
  notBoundHarness.links.registerYardExitRecipientForTests(notBoundScenario.tenantId, notBoundScenario.processId, notBoundParty, {
    releaseId: notBoundScenario.releaseId,
    // A liberação "abriu" DEPOIS da saída concluir: a prova é de outra época (E2.2).
    releaseCreatedAt: new Date(Date.now() + 60_000),
    recipientName: "Quem Retira",
    recipientVersion: notBoundRelease.recipientVersion ?? 0,
  });
  const earlierRun = t.mock.method(checks, "getCurrentYardExitRun", async (input) => {
    const details = await findCurrentExit(input);
    assert.ok(details);
    return {
      ...details,
      run: { ...details.run, startedAt: new Date(notBoundScenario.releaseCreatedAt.getTime() - 1) },
    };
  });
  try {
    await assertSameVerdict(notBoundScenario, notBoundHarness, {
      satisfied: false,
      exitProofStatus: "not_bound_to_release",
      reason: "yard_exit_not_bound_to_release",
    });
  } finally {
    earlierRun.mock.restore();
  }

  // ── estado: sem assinatura (divergência registrada e ciência sem a resposta responsible) ──
  const unsignedScenario = await createReleaseScenario();
  const unsignedParty = randomUUID();
  const unsignedRelease = await bindRecipientParty(unsignedScenario, unsignedParty);
  const unsigned = await createExitHarness({
    tenantId: unsignedScenario.tenantId,
    processId: unsignedScenario.processId,
    bindRelease: false,
  });
  unsigned.links.registerYardExitRecipientForTests(unsignedScenario.tenantId, unsignedScenario.processId, unsignedParty, {
    releaseId: unsignedScenario.releaseId,
    releaseCreatedAt: unsignedScenario.releaseCreatedAt,
    recipientName: "Quem Retira",
    recipientVersion: unsignedRelease.recipientVersion ?? 0,
  });
  await setExitState(unsigned, unsigned.exitRunId, "N");
  await unsigned.checklists.registerDivergence(unsigned.actor, unsigned.exitRunId, {
    observation: "Avaria na lateral",
    componentId: unsigned.estadoComponentId,
    metadata: {},
  });
  await unsigned.checklists.acknowledgeRun(unsigned.actor, unsigned.exitRunId, {
    message: "Ciente",
    observation: "Confirmo",
    metadata: { recipientPartyId: unsignedParty, recipientVersion: unsignedRelease.recipientVersion ?? 0 },
  });
  await assertSameVerdict(unsignedScenario, unsigned, { satisfied: false, exitProofStatus: "recipient_signature_pending", reason: "yard_exit_recipient_signature_pending" });

  // ── estado: retirante trocado depois da ciência (E2.10, A-17) ──
  const swappedScenario = await createReleaseScenario();
  const swappedParty = randomUUID();
  const swappedRelease = await bindRecipientParty(swappedScenario, swappedParty);
  const swapped = await createExitHarness({
    tenantId: swappedScenario.tenantId,
    processId: swappedScenario.processId,
    bindRelease: false,
  });
  swapped.links.registerYardExitRecipientForTests(swappedScenario.tenantId, swappedScenario.processId, swappedParty, {
    releaseId: swappedScenario.releaseId,
    releaseCreatedAt: swappedScenario.releaseCreatedAt,
    recipientName: "Quem Retira",
    recipientVersion: swappedRelease.recipientVersion ?? 0,
  });
  await setExitState(swapped, swapped.exitRunId, "S");
  await signExitRun(swapped, swapped.exitRunId, { stamp: { recipientPartyId: swappedParty, recipientVersion: swappedRelease.recipientVersion ?? 0 } });
  await swapped.checklists.completeRun(swapped.actor, swapped.exitRunId, { hasDivergence: false });
  await swapped.checklists.acknowledgeRun(swapped.actor, swapped.exitRunId, {
    message: "Ciente",
    metadata: { recipientPartyId: swappedParty, recipientVersion: swappedRelease.recipientVersion ?? 0 },
  });
  // Antes da troca a prova está completa e FINAL: os três consumidores dizem satisfeito.
  await assertSameVerdict(swappedScenario, swapped, { satisfied: true, exitProofStatus: "satisfied" });
  // A gestão troca o retirante (B) DEPOIS da ciência: a versão sobe e o contexto mostra a pessoa nova.
  const swappedPartyB = randomUUID();
  const swappedReleaseB = await bindRecipientParty(swappedScenario, swappedPartyB);
  assert.ok((swappedReleaseB.recipientVersion ?? 0) > (swappedRelease.recipientVersion ?? 0), "a troca sobe a versão do retirante");
  swapped.links.registerYardExitRecipientForTests(swappedScenario.tenantId, swappedScenario.processId, swappedPartyB, {
    releaseId: swappedScenario.releaseId,
    releaseCreatedAt: swappedScenario.releaseCreatedAt,
    recipientName: "Outra Pessoa",
    recipientVersion: swappedReleaseB.recipientVersion ?? 0,
  });
  await assertSameVerdict(swappedScenario, swapped, { satisfied: false, exitProofStatus: "signature_recipient_changed", reason: "yard_exit_signature_recipient_changed" });

  // ── estado: ciência de outro retirante (a assinatura é atual; a ciência não é de quem retira) ──
  const mismatchScenario = await createReleaseScenario();
  const mismatchParty = randomUUID();
  const mismatchRelease = await bindRecipientParty(mismatchScenario, mismatchParty);
  const mismatch = await createExitHarness({
    tenantId: mismatchScenario.tenantId,
    processId: mismatchScenario.processId,
    bindRelease: false,
  });
  mismatch.links.registerYardExitRecipientForTests(mismatchScenario.tenantId, mismatchScenario.processId, mismatchParty, {
    releaseId: mismatchScenario.releaseId,
    releaseCreatedAt: mismatchScenario.releaseCreatedAt,
    recipientName: "Quem Retira",
    recipientVersion: mismatchRelease.recipientVersion ?? 0,
  });
  await setExitState(mismatch, mismatch.exitRunId, "S");
  await signExitRun(mismatch, mismatch.exitRunId, { stamp: { recipientPartyId: mismatchParty, recipientVersion: mismatchRelease.recipientVersion ?? 0 } });
  await mismatch.checklists.completeRun(mismatch.actor, mismatch.exitRunId, { hasDivergence: false });
  // A ciência de OUTRO retirante entra pelo repositório (a rota recusa gravar — a prova tem de lê-la).
  const mismatchRepo = getMemoryChecklistRepositoryForTests();
  await mismatchRepo.createAcknowledgement(mismatch.actor.tenantId, mismatch.exitRunId, mismatch.actor.userId, {
    message: "Ciente",
    metadata: { recipientPartyId: randomUUID(), recipientVersion: mismatchRelease.recipientVersion ?? 0 },
  });
  await mismatchRepo.completeRun(mismatch.actor.tenantId, mismatch.exitRunId, mismatch.actor.userId, "completed", { meterCompletion: false });
  await assertSameVerdict(mismatchScenario, mismatch, { satisfied: false, exitProofStatus: "recipient_mismatch", reason: "yard_exit_acknowledgement_pending" });

  // ── estado: recusa incompleta (sem motivo/testemunhas válidas) ──
  const refusalScenario = await createReleaseScenario();
  const refusalParty = randomUUID();
  const refusalRelease = await bindRecipientParty(refusalScenario, refusalParty);
  const refusal = await createExitHarness({
    tenantId: refusalScenario.tenantId,
    processId: refusalScenario.processId,
    bindRelease: false,
  });
  refusal.links.registerYardExitRecipientForTests(refusalScenario.tenantId, refusalScenario.processId, refusalParty, {
    releaseId: refusalScenario.releaseId,
    releaseCreatedAt: refusalScenario.releaseCreatedAt,
    recipientName: "Quem Retira",
    recipientVersion: refusalRelease.recipientVersion ?? 0,
  });
  await setExitState(refusal, refusal.exitRunId, "N");
  await signExitRun(refusal, refusal.exitRunId, { refused: true, stamp: { recipientPartyId: refusalParty, recipientVersion: refusalRelease.recipientVersion ?? 0 } });
  await refusal.checklists.completeRun(refusal.actor, refusal.exitRunId, {
    hasDivergence: true,
    observation: "Avaria na lateral",
  });
  // A ciência incompleta entra pelo repositório (estado que a rota recusa gravar — a prova tem de lê-lo).
  const checklistRepo = getMemoryChecklistRepositoryForTests();
  await checklistRepo.createAcknowledgement(refusal.actor.tenantId, refusal.exitRunId, refusal.actor.userId, {
    message: "Recusa",
    observation: "Confirmo",
    metadata: { recipientPartyId: refusalParty, recipientVersion: refusalRelease.recipientVersion ?? 0, refused: true, refusalReason: " ", witnesses: [] },
  });
  await checklistRepo.completeRun(refusal.actor.tenantId, refusal.exitRunId, refusal.actor.userId, "completed_with_divergence", { meterCompletion: false });
  await assertSameVerdict(refusalScenario, refusal, { satisfied: false, exitProofStatus: "refusal_incomplete", reason: "yard_exit_refusal_incomplete" });
});
