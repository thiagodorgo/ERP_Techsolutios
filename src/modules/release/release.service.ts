import { env } from "../../config/env.js";
import { createMemoryChargeService } from "../charging/charge.service.js";
import type { AccrueProcessResult, ReleaseChargeState } from "../charging/charge.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { resolveTransition } from "../impound/impound.transitions.js";
import type { CanonicalValue } from "../impound/impound.types.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { InMemoryReleaseRepository, type ReleaseRepository } from "./release.repository.js";
import { isAutomaticallyManagedReleaseRequirement } from "./release-document-requirements.js";
import {
  ReleaseError,
  type ImpoundRelease,
  type ReleaseRequirementCheck,
  type ReleaseView,
} from "./release.types.js";
import {
  maskAuthorityReference,
  optionalString,
  parseAuthorityReference,
  parseOptionalUuid,
  parseRecipientDocument,
  parseRecipientName,
  parseRecipientRelationship,
  parseRepairDeadline,
  parseRequiredUuid,
  parseRequirementCode,
  parseSatisfied,
} from "./release.validators.js";

type RawRecord = Record<string, unknown>;

// Port do estado do ledger p/ o gate I5 (dono = charging). Injetado no runtime; testável por DI.
export type ReleaseChargeStatePort = (tenantId: string, processId: string, now: Date) => Promise<ReleaseChargeState | undefined>;
export type ReleaseCloseDailiesPort = (tenantId: string, processId: string, now: Date, actorId?: string) => Promise<AccrueProcessResult>;

// J-624 C1-01: só o portão 1 (legalidade) de resolveTransition, com o portão 2 neutro. Roda ANTES do fechamento
// das diárias, para que uma chamada recusada pelo estado do processo não escreva no livro.
const LEGALITY_ONLY_CONSUME_GATE = {
  reconciliationPending: false,
  chargesMissing: false,
  noChargesPosted: false,
  debtsUnsettled: false,
  requirementUnmet: false,
  authorityMissing: false,
  recipientMissing: false,
} as const;

export class ReleaseService {
  constructor(
    private readonly repository: ReleaseRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById">,
    private readonly chargeState: ReleaseChargeStatePort,
    private readonly closeDailies: ReleaseCloseDailiesPort,
  ) {}

  // GET /impound-processes/:id/release — a liberação EM CURSO + checklist (impound:read).
  async get(actor: { tenantId: string }, processId: string): Promise<ReleaseView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const view = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    return view;
  }

  // POST /impound-processes/:id/release/start — SALTO A (release:process): abre a liberação + freeze T_stop.
  // Snapshot dos requisitos do perfil (I9). Gate-start: sem liberação em curso + freeze NÃO-retroativo.
  async start(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ReleaseView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const occurredAt = new Date();
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Checagem app do anti-dupla-liberação ANTES da FSM (o partial-unique é o backstop de DB sob corrida). Fica
    // aqui — e não só na guarda — porque, aberta uma liberação, o processo já é RELEASE_IN_PROGRESS e o portão 1
    // (legalidade) barraria com invalid_transition antes da guarda ver o alreadyInProgress. Reason correto p/ a UI.
    const alreadyInProgress = await this.repository.hasActiveRelease(actor.tenantId, normalizedId);
    if (alreadyInProgress) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
    }
    resolveTransition(process, "RELEASE_IN_PROGRESS", { releaseStart: { alreadyInProgress, freezeRetroactive: false } });
    const startClosing = await this.closeDailies(actor.tenantId, normalizedId, occurredAt, actor.userId);
    if (startClosing.errors > 0) {
      throw new ReleaseError(
        409,
        "RELEASE_GUARD_FAILED",
        "release_daily_charges_unpostable",
        "Could not post required daily charges due to missing service or active tariff.",
      );
    }
    const chargeState = await this.chargeState(actor.tenantId, normalizedId, occurredAt);
    if (!chargeState) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_gate_unresolved", "Release gate state could not be resolved.");
    }
    // freeze-retroactive: congelar em now estranharia DAILYs já acumuladas cujo período termina depois de now.
    const freezeRetroactive = chargeState.nDueNow < chargeState.persistedDailyCount;

    // resolveTransition = portão 1 (legalidade ACTIVE_CUSTODY→RELEASE_IN_PROGRESS) + guardReleaseStart (PURA).
    const decision = resolveTransition(process, "RELEASE_IN_PROGRESS", {
      releaseStart: { alreadyInProgress, freezeRetroactive },
    });

    const startFrozenAt = process.frozenAt ?? occurredAt;
    const requirements = (await this.repository.loadReleaseRequirements(actor.tenantId, normalizedId)) ?? [];
    return this.repository.startReleaseAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      kind: "STANDARD", // PR-10a: caminho padrão. FOR_REPAIR = PR-10b.
      requirements,
      recipientName: parseRecipientName(body.recipient_name ?? body.recipientName),
      recipientDocument: parseRecipientDocument(body.recipient_document ?? body.recipientDocument),
      recipientRelationship: parseRecipientRelationship(body.recipient_relationship ?? body.recipientRelationship),
      actorId: actor.userId,
      occurredAt,
      chargeBasis: {
        expectedDailyCount: chargeState.nAccrueAtFreeze,
        enteredAt: process.enteredAt ?? null,
        frozenAt: startFrozenAt,
      },
    });
  }

  // POST /impound-processes/:id/release/recipient — quem retira (release:process).
  async setRecipient(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ImpoundRelease> {
    const view = await this.get(actor, processId);
    return this.repository.setRecipient({
      tenantId: actor.tenantId,
      releaseId: view.release.id,
      recipientName: parseRecipientName(body.recipient_name ?? body.recipientName),
      recipientDocument: parseRecipientDocument(body.recipient_document ?? body.recipientDocument),
      recipientRelationship: parseRecipientRelationship(body.recipient_relationship ?? body.recipientRelationship),
      actorId: actor.userId,
    });
  }

  // POST /impound-processes/:id/release/checks — marca UM requisito do checklist (release:process).
  async setRequirement(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ReleaseRequirementCheck> {
    const view = await this.get(actor, processId);
    const code = parseRequirementCode(body.code);
    if (isAutomaticallyManagedReleaseRequirement(code)) {
      throw new ReleaseError(
        422,
        "RELEASE_REQUIREMENT_AUTOMATIC",
        "requirement_automatic",
        "This release requirement is derived from custody documents and cannot be changed by the client.",
      );
    }
    return this.repository.setRequirementCheck({
      tenantId: actor.tenantId,
      releaseId: view.release.id,
      code,
      satisfied: parseSatisfied(body.satisfied),
      note: optionalString(body.note, 500),
      attachmentId: parseOptionalUuid(body.attachment_id ?? body.attachmentId, "attachmentId"),
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // POST /impound-processes/:id/release/approve — ATO DA AUTORIDADE (release:approve, D-Ω5P-12). Idempotente.
  async approve(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ImpoundRelease> {
    const view = await this.get(actor, processId);
    return this.repository.approve({
      tenantId: actor.tenantId,
      releaseId: view.release.id,
      authorityReference: parseAuthorityReference(body.authority_reference ?? body.authorityReference),
      authorityNote: optionalString(body.authority_note ?? body.authorityNote, 500),
      actorId: actor.userId,
    });
  }

  // POST /impound-processes/:id/release/consume — SALTO B (impound:transition): consuma a liberação (I5 real).
  // As 5 pré-condições viram flags; resolveTransition (guardReleaseGate PURA) lança o 409 DISTINTO; a consumação
  // RE-VERIFICA sob lock e aplica o efeito atômico (RELEASE + release COMPLETED + vacate).
  async consume(actor: { tenantId: string; userId?: string }, processId: string): Promise<ReleaseView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const occurredAt = new Date();
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const view = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    resolveTransition(process, "RELEASED", { releaseGate: LEGALITY_ONLY_CONSUME_GATE });
    const consumeClosing = await this.closeDailies(actor.tenantId, normalizedId, occurredAt, actor.userId);
    if (consumeClosing.errors > 0) {
      throw new ReleaseError(
        409,
        "RELEASE_GUARD_FAILED",
        "release_daily_charges_unpostable",
        "Could not post required daily charges due to missing service or active tariff.",
      );
    }
    const chargeState = await this.chargeState(actor.tenantId, normalizedId, occurredAt);
    const consumeChargeState = chargeState;
    if (!consumeChargeState) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_gate_unresolved", "Release gate state could not be resolved.");
    }

    const chargesMissing = consumeChargeState.dailyShortfall > 0;
    const noChargesPosted = consumeChargeState.exigibleCount === 0;
    const debtsUnsettled = !consumeChargeState.debtsSettled;
    const reconciliationPending = !consumeChargeState.reconciliationConsistent;
    const requirementUnmet = view.checks.some((check) => check.required && !check.satisfied);
    const authorityMissing = view.release.authorityApprovedAt === undefined;
    const recipientMissing = !view.release.recipientName;

    // resolveTransition = portão 1 (RELEASE_IN_PROGRESS→RELEASED) + guardReleaseGate (PURA; 5 reasons distintos).
    const decision = resolveTransition(process, "RELEASED", {
      releaseGate: { reconciliationPending, chargesMissing, noChargesPosted, debtsUnsettled, requirementUnmet, authorityMissing, recipientMissing },
    });

    const settledTotal = consumeChargeState.settledTotal;
    // Snapshot RELEASE §2.8: só refs/hashes/valores-string. ZERO CPF/nome/token do proprietário.
    const eventPayload: CanonicalValue = {
      event: "RELEASE",
      releaseId: view.release.id,
      authorityApprovalRef: maskAuthorityReference(view.release.authorityReference),
      settledTotal,
      requirementCodes: view.checks.filter((check) => check.required).map((check) => check.code).sort(),
      enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
      releasedAt: occurredAt.toISOString(),
    };
    return this.repository.consumeReleaseAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: view.release.id,
      expectedFrom: decision.from,
      settledTotal,
      overAccruedDailyIds: chargeState.overAccruedDailyIds,
      eventPayload,
      actorId: actor.userId,
      occurredAt,
      chargeBasis: {
        expectedDailyCount: chargeState.nAccrueAtFreeze,
        enteredAt: chargeState.enteredAt ?? null,
        frozenAt: chargeState.frozenAt ?? null,
      },
    });
  }

  // POST /impound-processes/:id/release/for-repair/start (impound:transition) — SAÍDA p/ reparo (CTB art. 271 §2º /
  // Res. 1025 art. 23 §1º / D-Ω5P-13). Idempotente-para-frente: (1) sem dossiê FOR_REPAIR ativo → MONTA o dossiê
  // (IN_PROGRESS, sem transição/congelamento) e devolve 201 p/ o operador registrar recipient (release/recipient) e a
  // aprovação da autoridade (release/approve, release:approve); (2) com o dossiê FOR_REPAIR ativo → dispara a SAÍDA
  // (ACTIVE_CUSTODY→RELEASED_FOR_REPAIR) via resolveTransition (guardReleaseForRepairStart PURA) + vacate. NÃO congela
  // (D-Ω5P-REL-07: a diária SEGUE correndo) e NÃO exige quitação (art. 271 §2º ≠ §1º — débitos ficam ABERTOS).
  async startForRepair(
    actor: { tenantId: string; userId?: string },
    processId: string,
    body: RawRecord,
  ): Promise<{ readonly view: ReleaseView; readonly transitioned: boolean }> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existing = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);

    // (1) MONTAR: sem liberação em curso ⇒ cria o dossiê FOR_REPAIR (deadline validado ≤60d) SEM transicionar.
    if (!existing) {
      // Só a partir de ACTIVE_CUSTODY se pode preparar a saída — evita dossiê órfão (reason FSM invalid_transition).
      if (process.status !== "ACTIVE_CUSTODY") {
        throw new ReleaseError(409, "RELEASE_TRANSITION_INVALID", "invalid_transition", `Cannot start a repair release from status ${process.status}.`);
      }
      const repairDeadline = parseRepairDeadline(body.repair_deadline ?? body.repairDeadline);
      const view = await this.repository.startForRepairDossier({
        tenantId: actor.tenantId,
        processId: normalizedId,
        expectedStatus: "ACTIVE_CUSTODY",
        repairDeadline,
        recipientName: parseRecipientName(body.recipient_name ?? body.recipientName),
        recipientDocument: parseRecipientDocument(body.recipient_document ?? body.recipientDocument),
        recipientRelationship: parseRecipientRelationship(body.recipient_relationship ?? body.recipientRelationship),
        actorId: actor.userId,
      });
      return { view, transitioned: false };
    }

    // Há liberação em curso: só a FOR_REPAIR habilita a SAÍDA. Uma STANDARD em curso ⇒ 409 (fluxo distinto).
    if (existing.release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A standard release is already in progress for this process.");
    }

    // (2) SAÍDA: gate PURO (deadline presente + autoridade + quem-transporta). resolveTransition barra a dupla-saída
    // (processo já RELEASED_FOR_REPAIR ⇒ from===to ⇒ 409 invalid_transition).
    const repairDeadlineValid = existing.release.repairDeadline !== undefined;
    const authorityMissing = existing.release.authorityApprovedAt === undefined;
    const recipientMissing = !existing.release.recipientName;
    const decision = resolveTransition(process, "RELEASED_FOR_REPAIR", {
      releaseForRepair: { repairDeadlineValid, authorityMissing, recipientMissing },
    });
    const view = await this.repository.exitForRepairAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: existing.release.id,
      expectedFrom: decision.from,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return { view, transitioned: true };
  }

  // POST /impound-processes/:id/release/for-repair/return (impound:transition) — RETORNO do reparo
  // (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY). Guarda LEVE (só legalidade + dossiê FOR_REPAIR ativo). Marca o dossiê
  // RETURNED (libera o partial-unique p/ a restituição definitiva pelo caminho padrão do PR-10a). NÃO congela.
  async returnFromRepair(actor: { tenantId: string; userId?: string }, processId: string): Promise<ReleaseView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existing = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    const forRepairActive = existing !== undefined && existing.release.kind === "FOR_REPAIR";
    // resolveTransition: portão 1 (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY) + guardReleaseForRepairReturn (forRepairActive).
    const decision = resolveTransition(process, "ACTIVE_CUSTODY", {
      releaseForRepairReturn: { forRepairActive },
    });
    return this.repository.returnFromRepairAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: existing!.release.id,
      expectedFrom: decision.from,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }
}

// ── runtime (env-gate memory×prisma), espelha charge.service.ts / impound.notifications.service.ts ──────────────
const memoryReleaseRepository = new InMemoryReleaseRepository(
  getMemoryImpoundRepositoryForTests(),
  getMemoryYardRepositoryForTests(),
  async (tenantId, processId) => {
    const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
    return getMemoryAttachmentRepositoryForTests().listAttachments(
      tenantId,
      "custody_document",
      processId,
    );
  },
);
const memoryChargeService = createMemoryChargeService();
let defaultReleaseServicePromise: Promise<ReleaseService> | undefined;

export function createMemoryReleaseService(): ReleaseService {
  return new ReleaseService(
    memoryReleaseRepository,
    getMemoryImpoundRepositoryForTests(),
    (tenantId, processId, now) => memoryChargeService.getReleaseChargeState(tenantId, processId, now),
    (tenantId, processId, now, actorId) => memoryChargeService.accrueProcess(tenantId, processId, now, actorId),
  );
}

export function getMemoryReleaseRepositoryForTests(): InMemoryReleaseRepository {
  return memoryReleaseRepository;
}

export async function createDefaultReleaseService(): Promise<ReleaseService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryReleaseService();
  }
  defaultReleaseServicePromise ??= createPrismaReleaseService();
  return defaultReleaseServicePromise;
}

export function resetReleaseRuntimeForTests(): void {
  memoryReleaseRepository.reset();
  defaultReleaseServicePromise = undefined;
}

async function createPrismaReleaseService(): Promise<ReleaseService> {
  const { createPrismaReleaseRepository } = await import("./release-prisma.repository.js");
  const { createPrismaImpoundRepository } = await import("../impound/impound-prisma.repository.js");
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  const [repository, impound, chargeService] = await Promise.all([
    createPrismaReleaseRepository(),
    createPrismaImpoundRepository(),
    createDefaultChargeService(),
  ]);
  return new ReleaseService(
    repository,
    impound,
    (tenantId, processId, now) => chargeService.getReleaseChargeState(tenantId, processId, now),
    (tenantId, processId, now, actorId) => chargeService.accrueProcess(tenantId, processId, now, actorId),
  );
}
