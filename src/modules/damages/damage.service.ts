import { env } from "../../config/env.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { createDefaultOperatorProfileService } from "../operator-profiles/operator-profile.service.js";
import { createDefaultProfessionalStatementService } from "../professional-statements/professional-statement.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { createDefaultWorkOrderService } from "../work-orders/work-order.service.js";
import { UploadGateError, uploadGateStatus, verifyUploadContent } from "../evidence/upload-gate.js";
import {
  deleteStoredDamageAttachmentFile,
  readDamageAttachmentStorageConfig,
  resolveDamageAttachmentDownload,
  saveDamageAttachmentFile,
  type DamageAttachmentDownload,
  type DamageAttachmentUpload,
} from "./damage-attachment.storage.js";
import { InMemoryDamageRepository, type DamageRepository } from "./damage.repository.js";
import type {
  Damage,
  DamageActorContext,
  DamageAttachment,
  DamageDiscountStatus,
  DamageStatementDebit,
  ListDamagesInput,
  UpdateDamageInput,
} from "./damage.types.js";
import {
  DAMAGE_DISCOUNT_REASON_MAX,
  DAMAGE_DISCOUNT_REASON_MIN,
  DEFAULT_DAMAGE_STATUS,
  DamageError,
} from "./damage.types.js";
import {
  assertDamageStatusTransition,
  parseCusto,
  parseDamageStatus,
  parseDescricao,
  parseDiscountDecision,
  parseDiscountReason,
  parseGravidade,
  parseLimit,
  parseOffset,
  parseOptionalDamageStatus,
  parseOptionalDate,
  parseOptionalDescricao,
  parseOptionalGravidade,
  parseOptionalSearch,
  parseOptionalText,
  parseOptionalTipo,
  parseOptionalUuid,
  parseRequiredDate,
  parseRequiredUuid,
  parseResponsibleAmount,
  parseResponsibleFirstDueDate,
  parseResponsibleInstallmentTotal,
  readOptionalBoolean,
} from "./damage.validators.js";

type RawRecord = Record<string, unknown>;

/**
 * Ω4C PR-09 (D-Ω4C-DANO-STATEMENT-EFFECT) — payload do efeito de domínio que lança o desconto do dano no
 * extrato do profissional responsável. O serviço fixa entryType='damage'/direction='debit'/sourceType='damage'
 * na fronteira (o dano nunca escreve tipo/direção arbitrários — NÃO-amplificador); `amount` é o valor REAL
 * digitado (responsible_amount ≤ custo_real, nunca fabricado). É service→service (NÃO exige
 * `professional_statements:create` do usuário — mandato §6, idêntico à Multa PR-07).
 */
export type DamageResponsibleStatementInput = {
  readonly damage: Damage;
  readonly operatorProfileId: string;
  readonly amount: number;
  readonly installmentTotal: number;
  readonly firstDueDate: Date;
};

/**
 * Tenant-scoped reads used to enforce cross-entity rules. A cross-tenant /
 * missing id resolves to "not found" and is rejected as an invalid reference.
 * - `resolveVehicle` validates the REQUIRED `vehicle_id` (400 invalid_vehicle_reference).
 * - `resolveWorkOrder` validates the OPTIONAL `work_order_id` (a WorkOrder). There is
 *   no hard FK: it is verified here as an in-tenant OS (400 invalid_work_order_reference).
 * - `resolveResponsible` (Ω4C PR-09) validates the OPTIONAL `responsible_operator_profile_id`
 *   (an operator_profile) → 400 invalid_operator_profile_reference cross-tenant.
 * - the statement resolvers wire the INTERNAL PR-03 rail (createForSource/removeForSource/
 *   findActiveBySource) reused from the Multa (PR-07). No REST route is exposed for them.
 */
export type DamageReferenceResolvers = {
  readonly resolveVehicle?: (actor: DamageActorContext, id: string) => Promise<boolean>;
  readonly resolveWorkOrder?: (actor: DamageActorContext, id: string) => Promise<boolean>;
  readonly resolveResponsible?: (actor: DamageActorContext, id: string) => Promise<boolean>;
  // B-FROTA-DANO-APROVACAO (CA-07) — retorna o `user_id` do PROFISSIONAL responsável (ou undefined quando
  // inexistente/cross-tenant): o motorista do próprio dano também não decide (403 damage_discount_own_debit).
  readonly resolveResponsibleUser?: (actor: DamageActorContext, id: string) => Promise<string | undefined>;
  // Efeito de domínio: cria o débito parcelado do dano no extrato do profissional. Idempotente por origem.
  readonly createResponsibleStatementDebit?: (actor: DamageActorContext, input: DamageResponsibleStatementInput) => Promise<void>;
  // Efeito inverso: retira o débito do extrato (soft-delete do grupo). Respeita RN-EXT-01 (settled → 409).
  readonly removeResponsibleStatementDebit?: (actor: DamageActorContext, damageId: string) => Promise<void>;
  // Débito ATIVO derivado (badge do detalhe + trava). undefined = sem débito (identificação-só/empresa absorve).
  readonly getActiveStatementDebit?: (actor: DamageActorContext, damageId: string) => Promise<DamageStatementDebit | undefined>;
};

export class DamageService {
  constructor(
    private readonly repository: DamageRepository,
    private readonly references: DamageReferenceResolvers = {},
  ) {}

  async list(actor: DamageActorContext, query: RawRecord) {
    const input: ListDamagesInput = {
      tenantId: actor.tenantId,
      vehicleId: parseOptionalUuid(query.vehicle_id ?? query.vehicleId, "vehicleId"),
      workOrderId: parseOptionalUuid(query.work_order_id ?? query.workOrderId, "workOrderId"),
      status: parseOptionalDamageStatus(query.status),
      gravidade: parseOptionalGravidade(query.gravidade),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.list(input);
  }

  async create(actor: DamageActorContext, body: RawRecord): Promise<Damage> {
    const vehicleId = parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    await this.assertVehicleReference(actor, vehicleId);

    const workOrderId = parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId");
    if (workOrderId !== undefined) {
      await this.assertWorkOrderReference(actor, workOrderId);
    }

    // B-FROTA-DANO-APROVACAO (D-DONO-1812-DANO-MOTORISTA-E-APROVACAO) — o dano declara QUEM estava com a
    // viatura: um motorista (operator_profile) OU "Em garagem — sem motorista" (`in_garage: true`).
    const inGarage = readOptionalBoolean(body.in_garage ?? body.inGarage) === true;

    // Ω4C PR-09 — profissional responsável (operator_profile). Setar no create define a escolha "motorista".
    const responsibleOperatorProfileId = parseOptionalUuid(
      body.responsible_operator_profile_id ?? body.responsibleOperatorProfileId,
      "responsibleOperatorProfileId",
    );
    if (responsibleOperatorProfileId !== undefined) {
      await this.assertResponsibleReference(actor, responsibleOperatorProfileId);
    }

    // CA-01 — exatamente UMA escolha: nenhuma → driver_choice_required; as duas → driver_choice_conflict.
    if (inGarage !== true && responsibleOperatorProfileId === undefined) {
      throw discountChoiceError("required");
    }
    if (inGarage === true && responsibleOperatorProfileId !== undefined) {
      throw discountChoiceError("conflict");
    }

    // "Profissional R$" + parcelas + 1ª data — a PROPOSTA de quem registrou (persistida, aguardando a decisão).
    const responsibleAmount = parseResponsibleAmount(body.responsible_amount ?? body.responsibleAmount);
    const responsibleInstallmentTotal = parseResponsibleInstallmentTotal(
      body.responsible_installment_total ?? body.responsibleInstallmentTotal,
    );
    const responsibleFirstDueDate = parseResponsibleFirstDueDate(
      body.responsible_first_due_date ?? body.responsibleFirstDueDate,
    );
    const custoReal = parseCusto(body.custo_real ?? body.custoReal, "custoReal");

    // CA-02 — sem motorista não existe desconto: `in_garage` acompanhado de valor/parcelas/1ª data é recusado.
    const proposalProvided = hasResponsibleProposal(body);
    if (inGarage === true && proposalProvided) {
      throw discountRequiresDriver();
    }

    // Guards de honestidade (D-Ω4C-DANO-MONEY, 422) — antes de gravar: cobrar exige valor total e amount ≤ total.
    const charging = !inGarage && responsibleAmount !== undefined;
    if (charging) {
      this.assertChargeable(custoReal, responsibleAmount as number);
    }

    // A damage always starts on `registrado`; later status changes go through the
    // PATCH state machine (R5.1). A body-supplied status is validated (a bad value
    // is a 400) but only the default is honoured on create.
    parseOptionalDamageStatus(body.status);

    // CA-02/CA-03 — a situação nasce `no_driver` (garagem, proposta nula) ou `pending` (motorista, proposta
    // guardada). NENHUM dos dois caminhos lança no extrato: o débito só nasce na decisão `charge` (§4.3).
    const discountStatus = inGarage ? "no_driver" : "pending";
    const created = await this.repository.create({
      tenantId: actor.tenantId,
      vehicleId,
      workOrderId,
      responsibleOperatorProfileId,
      data: parseRequiredDate(body.data, "data"),
      gravidade: parseGravidade(body.gravidade),
      descricao: parseDescricao(body.descricao),
      status: DEFAULT_DAMAGE_STATUS,
      tipo: parseOptionalTipo(body.tipo),
      origem: parseOptionalText(body.origem, "origem", 200),
      objeto: parseOptionalText(body.objeto, "objeto", 200),
      identificacaoObjeto: parseOptionalText(body.identificacao_objeto ?? body.identificacaoObjeto, "identificacaoObjeto", 200),
      analiseInterna: parseOptionalText(body.analise_interna ?? body.analiseInterna, "analiseInterna", 5000),
      custoEstimado: parseCusto(body.custo_estimado ?? body.custoEstimado, "custoEstimado"),
      custoReal,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      discountStatus,
      discountProposedAmount: inGarage ? undefined : responsibleAmount,
      discountProposedInstallments: inGarage || responsibleAmount === undefined ? undefined : responsibleInstallmentTotal,
      discountProposedFirstDueDate: inGarage || responsibleAmount === undefined ? undefined : responsibleFirstDueDate,
    });

    // D-DONO-1812-DANO-MOTORISTA-E-APROVACAO: salvar não lança no extrato
    return created;
  }

  async get(actor: DamageActorContext, damageId: string): Promise<Damage> {
    return this.getEntity(actor, damageId);
  }

  /** Detail path: the damage plus its photo gallery + the DERIVED active statement debit (safe DTO downstream). */
  async getWithAttachments(
    actor: DamageActorContext,
    damageId: string,
  ): Promise<{ readonly damage: Damage; readonly attachments: readonly DamageAttachment[]; readonly statementDebit?: DamageStatementDebit }> {
    const damage = await this.getEntity(actor, damageId);
    const attachments = await this.repository.listAttachments(actor.tenantId, damage.id);
    const statementDebit = await this.getActiveStatementDebit(actor, damage.id);

    return { damage, attachments, statementDebit };
  }

  async update(actor: DamageActorContext, damageId: string, body: RawRecord): Promise<Damage> {
    const current = await this.getEntity(actor, damageId);

    const workOrderId = parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId");
    if (workOrderId !== undefined && workOrderId !== current.workOrderId) {
      await this.assertWorkOrderReference(actor, workOrderId);
    }

    const nextStatus =
      body.status === undefined || body.status === null || body.status === ""
        ? undefined
        : parseDamageStatus(body.status);

    if (nextStatus !== undefined && nextStatus !== current.status) {
      // R5.1 — restricted, strictly linear state machine (422 on invalid transition).
      assertDamageStatusTransition(current.status, nextStatus);
    }

    // Ω4C PR-09 (D-Ω4C-DANO-TRAVA) — enquanto há débito ATIVO da fonte, campos FINANCEIROS travam com 409.
    const activeDebit = await this.getActiveStatementDebit(actor, current.id);
    const hasActiveDebit = activeDebit !== undefined;
    const deactivating = body.is_active === false || body.isActive === false;
    // (a) desativar o dano (exclusão do AutEM) com débito ativo → 409 (msg AutEM).
    if (hasActiveDebit && deactivating) {
      throw damageStatementLocked();
    }
    // (b) editar custo_real (a BASE do desconto) com débito ativo → 409.
    const custoRealProvided = body.custo_real !== undefined || body.custoReal !== undefined;
    const nextCustoReal = parseCusto(body.custo_real ?? body.custoReal, "custoReal");
    if (hasActiveDebit && custoRealProvided && !numbersEqual(nextCustoReal, current.custoReal)) {
      throw damageStatementLocked();
    }

    // B-FROTA-DANO-APROVACAO — M-09: PATCH que toca motorista, garagem ou proposta num dano DECIDIDO
    // (approved/rejected) → 409 antes de validar ou escrever (o débito não pode sumir por PATCH de quem não decide).
    const responsibleProvided =
      body.responsible_operator_profile_id !== undefined || body.responsibleOperatorProfileId !== undefined;
    const inGarageProvided = body.in_garage !== undefined || body.inGarage !== undefined;
    const proposalProvided = hasResponsibleProposal(body);
    const isDecided = current.discountStatus === "approved" || current.discountStatus === "rejected";
    if (isDecided && (responsibleProvided || inGarageProvided || proposalProvided)) {
      throw damageDiscountDecided();
    }

    const isLegacy = current.discountStatus === "legacy";
    const inGarage = readOptionalBoolean(body.in_garage ?? body.inGarage) === true;
    const responsibleAmount = parseResponsibleAmount(body.responsible_amount ?? body.responsibleAmount);
    const responsibleInstallmentTotal = parseResponsibleInstallmentTotal(
      body.responsible_installment_total ?? body.responsibleInstallmentTotal,
    );
    const responsibleFirstDueDate = parseResponsibleFirstDueDate(
      body.responsible_first_due_date ?? body.responsibleFirstDueDate,
    );

    // Tri-estado do responsável com o override da garagem: `in_garage: true` anula qualquer motorista do corpo.
    let nextResponsible: string | null | undefined;
    if (inGarage) {
      nextResponsible = null;
    } else if (responsibleProvided) {
      // NÃO usar `??`: `null` (limpar) colapsaria para o RHS. Prefere a chave snake quando presente.
      const raw =
        body.responsible_operator_profile_id !== undefined
          ? body.responsible_operator_profile_id
          : body.responsibleOperatorProfileId;
      nextResponsible = raw === null || raw === "" ? null : parseRequiredUuid(raw, "responsibleOperatorProfileId");
    }

    const isSetOrChange = nextResponsible != null && nextResponsible !== current.responsibleOperatorProfileId;
    const isClear = nextResponsible === null && current.responsibleOperatorProfileId !== undefined;

    // PRE-efeitos (antes de gravar): valida referência do motorista novo; NO LEGADO, limpar/trocar o motorista
    // retira o débito antigo sob a trava (settled → 409) mas NUNCA cria débito novo — débito só nasce na decisão.
    if (isSetOrChange) {
      await this.assertResponsibleReference(actor, nextResponsible as string);
      if (isLegacy && current.responsibleOperatorProfileId !== undefined) {
        await this.removeResponsibleStatementEffect(actor, current.id);
      }
    } else if (isClear && isLegacy) {
      await this.removeResponsibleStatementEffect(actor, current.id);
    }

    // Máquina §4.2 — situação e proposta do desconto. `undefined` = não muda (PATCH descritivo ou já decidido).
    let nextDiscountStatus: DamageDiscountStatus | undefined;
    let nextProposedAmount: number | null | undefined;
    let nextProposedInstallments: number | null | undefined;
    let nextProposedFirstDueDate: Date | null | undefined;

    if (!isDecided) {
      if (inGarage) {
        // Em garagem → no_driver, proposta zerada.
        nextDiscountStatus = "no_driver";
        nextProposedAmount = null;
        nextProposedInstallments = null;
        nextProposedFirstDueDate = null;
      } else if (isClear) {
        // Limpar o motorista → no_driver, proposta zerada.
        nextDiscountStatus = "no_driver";
        nextProposedAmount = null;
        nextProposedInstallments = null;
        nextProposedFirstDueDate = null;
      } else if (isSetOrChange) {
        // Motorista novo/trocado → pending. A proposta é a do corpo (se houver valor) ou zerada ao sair de
        // no_driver/legacy sem valor; trocar motorista num `pending` sem valor guarda a proposta atual.
        nextDiscountStatus = "pending";
        if (proposalProvided && responsibleAmount !== undefined) {
          nextProposedAmount = responsibleAmount;
          nextProposedInstallments = responsibleInstallmentTotal;
          nextProposedFirstDueDate = responsibleFirstDueDate;
        } else if (isLegacy || current.discountStatus === "no_driver") {
          nextProposedAmount = null;
          nextProposedInstallments = null;
          nextProposedFirstDueDate = null;
        }
      } else if (proposalProvided) {
        // Só a proposta (motorista intacto): sem motorista (`no_driver`) não há desconto — recusa; num
        // `pending`, sobrescreve a proposta que aguarda a decisão.
        if (current.discountStatus === "no_driver") {
          throw discountRequiresDriver();
        }
        if (responsibleAmount !== undefined) {
          nextProposedAmount = responsibleAmount;
          nextProposedInstallments = responsibleInstallmentTotal;
          nextProposedFirstDueDate = responsibleFirstDueDate;
        }
      }
    }

    const input: UpdateDamageInput = {
      tenantId: actor.tenantId,
      damageId: parseRequiredUuid(damageId, "damageId"),
      workOrderId,
      responsibleOperatorProfileId: nextResponsible,
      data: parseOptionalDate(body.data, "data"),
      gravidade: parseOptionalGravidade(body.gravidade),
      descricao: parseOptionalDescricao(body.descricao),
      status: nextStatus,
      tipo: parseOptionalTipo(body.tipo),
      origem: parseOptionalText(body.origem, "origem", 200),
      objeto: parseOptionalText(body.objeto, "objeto", 200),
      identificacaoObjeto: parseOptionalText(body.identificacao_objeto ?? body.identificacaoObjeto, "identificacaoObjeto", 200),
      analiseInterna: parseOptionalText(body.analise_interna ?? body.analiseInterna, "analiseInterna", 5000),
      custoEstimado: parseCusto(body.custo_estimado ?? body.custoEstimado, "custoEstimado"),
      custoReal: nextCustoReal,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
      discountStatus: nextDiscountStatus,
      discountProposedAmount: nextProposedAmount,
      discountProposedInstallments: nextProposedInstallments,
      discountProposedFirstDueDate: nextProposedFirstDueDate,
    };
    const updated = await this.repository.update(input);

    if (!updated) {
      throw new DamageError(404, "DAMAGE_NOT_FOUND", "not_found", "Damage was not found.");
    }

    // D-DONO-1812-DANO-MOTORISTA-E-APROVACAO: salvar/editar NUNCA lança no extrato (o débito só nasce na
    // decisão `charge`, §4.3). O PATCH persiste só a escolha e a proposta.
    return updated;
  }

  /**
   * B-FROTA-DANO-APROVACAO (D-DONO-1812-DANO-MOTORISTA-E-APROVACAO) — decisão do desconto (§4.3). A permissão
   * `damages:approve_discount` é da ROTA; aqui ficam as guardas de dinheiro/segurança e o CAS atômico com o
   * extrato. `charge` grava `approved` + lança o débito parcelado NA MESMA transação; `waive` grava `rejected`
   * + motivo. Replay pelo mesmo `client_action_id` devolve o estado atual sem efeito novo.
   */
  async decideDiscount(
    actor: DamageActorContext,
    damageId: string,
    body: RawRecord,
  ): Promise<{ readonly damage: Damage; readonly statementDebit?: DamageStatementDebit }> {
    // 1) client_action_id + decisão (400).
    const rawActionId = body.client_action_id ?? body.clientActionId;
    if (rawActionId === undefined || rawActionId === null || rawActionId === "") {
      throw new DamageError(400, "DAMAGE_INVALID", "client_action_id_required", "client_action_id is required.");
    }
    const actionId = parseRequiredUuid(rawActionId, "clientActionId");
    const decision = parseDiscountDecision(body.decision);
    const decidedStatus = decision === "charge" ? "approved" : "rejected";

    // 2) 404 uniforme (outra organização ou inexistente).
    const damage = await this.getEntity(actor, damageId);

    // 3) Replay idempotente / conflito de ação (mesmo damageId já decidido).
    if (damage.discountStatus === "approved" || damage.discountStatus === "rejected") {
      if (damage.discountDecisionActionId === actionId) {
        if (damage.discountStatus === decidedStatus) {
          return { damage, statementDebit: await this.getActiveStatementDebit(actor, damage.id) };
        }
        throw clientActionConflict();
      }
      throw damageDiscountNotPending();
    }

    // 4) inativo ou situação diferente de pending.
    if (!damage.isActive) {
      throw damageInactive();
    }
    if (damage.discountStatus !== "pending") {
      throw damageDiscountNotPending();
    }

    // 5) Segregação (CA-07): quem registrou não decide; o motorista do próprio dano também não.
    if (damage.createdBy === actor.userId) {
      throw damageDiscountSelfApproval();
    }
    const responsibleUserId =
      damage.responsibleOperatorProfileId !== undefined
        ? await this.resolveResponsibleUser(actor, damage.responsibleOperatorProfileId)
        : undefined;
    if (responsibleUserId !== undefined && responsibleUserId === actor.userId) {
      throw damageDiscountOwnDebit();
    }

    // 6/7) termos do cobrar ou motivo do não cobrar.
    let operatorProfileId: string | undefined;
    let amount: number | undefined;
    let installmentTotal: number | undefined;
    let firstDueDate: Date | undefined;
    let reason: string | undefined;

    if (decision === "charge") {
      const rawAmount = body.amount;
      const rawInstallments = body.installment_total ?? body.installmentTotal;
      const rawFirstDueDate = body.first_due_date ?? body.firstDueDate;
      const missingTerms =
        rawAmount === undefined || rawAmount === null || rawAmount === "" ||
        rawInstallments === undefined || rawInstallments === null || rawInstallments === "" ||
        rawFirstDueDate === undefined || rawFirstDueDate === null || rawFirstDueDate === "";
      if (missingTerms) {
        throw discountTermsRequired();
      }
      amount = parseResponsibleAmount(rawAmount) as number;
      installmentTotal = parseResponsibleInstallmentTotal(rawInstallments);
      firstDueDate = parseResponsibleFirstDueDate(rawFirstDueDate) as Date;
      this.assertChargeable(damage.custoReal, amount);
      operatorProfileId = damage.responsibleOperatorProfileId; // pending ⇒ motorista presente (CA-01/CA-02).
    } else {
      reason = parseDiscountReason(body.reason);
      if (reason.length < DAMAGE_DISCOUNT_REASON_MIN) {
        throw discountReasonRequired();
      }
      if (reason.length > DAMAGE_DISCOUNT_REASON_MAX) {
        throw discountReasonRequired();
      }
    }

    // 8/9) CAS + efeito no extrato (uma transação no Prisma; síncrono no InMemory).
    const result = await this.repository.decideDiscount({
      tenantId: actor.tenantId,
      damageId: damage.id,
      userId: actor.userId,
      actionId,
      decision,
      operatorProfileId,
      amount,
      installmentTotal,
      firstDueDate,
      description: `Dano em viatura (${damage.gravidade})`,
      reason,
    });

    if (!result) {
      // Outra decisão venceu o CAS (ou o dano mudou para fora de `pending`).
      throw damageDiscountNotPending();
    }

    return {
      damage: result.damage,
      statementDebit: await this.getActiveStatementDebit(actor, result.damage.id),
    };
  }

  async listAttachments(actor: DamageActorContext, damageId: string): Promise<readonly DamageAttachment[]> {
    // Ensures the damage exists in-tenant (404 otherwise) before listing photos.
    const damage = await this.getEntity(actor, damageId);

    return this.repository.listAttachments(actor.tenantId, damage.id);
  }

  /**
   * Persists the uploaded photo through the checklist STORAGE PROVIDER (D-014),
   * then records the attachment row. On any DB failure the stored object is
   * removed so no orphan blob is left behind.
   */
  async createUploadedAttachment(
    actor: DamageActorContext,
    damageId: string,
    upload: DamageAttachmentUpload,
  ): Promise<DamageAttachment> {
    const damage = await this.getEntity(actor, damageId);

    // B-O6R-07b (Omega6R-SEC-004) — O SCAN NASCE AQUI. Esta via NAO tinha scanner nenhum: nem Noop.
    // `createUploadedAttachment` ia direto de `getEntity` para `saveDamageAttachmentFile`, e a unica
    // checagem de tipo era a allowlist contra o MIME DECLARADO no parser. O gate unico roda depois do
    // `getEntity` (posse antes de verificacao, como nas irmas) e antes do save.
    const verification = await verifyUploadContent({
      via: "V5",
      buffer: upload.file.buffer,
      declaredMimeType: upload.file.mimeType,
      allowedMimeTypes: readDamageAttachmentStorageConfig().allowedMimeTypes,
      scan: {
        tenantId: actor.tenantId,
        evidenceId: damage.id,
        clientEvidenceId: "",
      },
    }).catch((error: unknown) => {
      throw toDamageAttachmentGateError(error);
    });

    const stored = await saveDamageAttachmentFile({
      tenantId: actor.tenantId,
      damageId: damage.id,
      upload: upload.file,
      verification,
    });

    try {
      const attachment = await this.repository.createAttachment({
        tenantId: actor.tenantId,
        damageId: damage.id,
        fileUrl: stored.fileUrl,
        fileName: stored.fileName,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksum,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        marker: upload.marker,
        metadata: {},
        createdBy: actor.userId,
      });

      if (!attachment) {
        throw new DamageError(404, "DAMAGE_NOT_FOUND", "not_found", "Damage was not found.");
      }

      return attachment;
    } catch (error) {
      await deleteStoredDamageAttachmentFile(stored.storageKey, stored.storageProvider);
      throw error;
    }
  }

  async getAttachmentDownload(
    actor: DamageActorContext,
    damageId: string,
    attachmentId: string,
  ): Promise<DamageAttachmentDownload> {
    const attachment = await this.getAttachmentEntity(actor, damageId, attachmentId);

    return resolveDamageAttachmentDownload(attachment);
  }

  /** Removes the attachment row and its stored blob. Returns the removed row. */
  async deleteAttachment(
    actor: DamageActorContext,
    damageId: string,
    attachmentId: string,
  ): Promise<DamageAttachment> {
    const attachment = await this.getAttachmentEntity(actor, damageId, attachmentId);

    const removed = await this.repository.deleteAttachment(actor.tenantId, attachment.damageId, attachment.id);

    if (!removed) {
      throw new DamageError(404, "DAMAGE_ATTACHMENT_NOT_FOUND", "attachment_not_found", "Damage attachment was not found.");
    }

    if (removed.storageKey) {
      await deleteStoredDamageAttachmentFile(
        removed.storageKey,
        removed.storageProvider === "s3" ? "s3" : "local",
      );
    }

    return removed;
  }

  private async getEntity(actor: DamageActorContext, damageId: string): Promise<Damage> {
    const damage = await this.repository.findById(actor.tenantId, parseRequiredUuid(damageId, "damageId"));

    if (!damage) {
      throw new DamageError(404, "DAMAGE_NOT_FOUND", "not_found", "Damage was not found.");
    }

    return damage;
  }

  private async getAttachmentEntity(
    actor: DamageActorContext,
    damageId: string,
    attachmentId: string,
  ): Promise<DamageAttachment> {
    // Resolving the damage first keeps cross-tenant access a 404 (not a leak).
    const damage = await this.getEntity(actor, damageId);
    const attachment = await this.repository.findAttachmentById(
      actor.tenantId,
      damage.id,
      parseRequiredUuid(attachmentId, "attachmentId"),
    );

    if (!attachment) {
      throw new DamageError(404, "DAMAGE_ATTACHMENT_NOT_FOUND", "attachment_not_found", "Damage attachment was not found.");
    }

    return attachment;
  }

  private async assertVehicleReference(actor: DamageActorContext, vehicleId: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId) : false;

    if (!exists) {
      throw new DamageError(
        400,
        "DAMAGE_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }

  private async assertWorkOrderReference(actor: DamageActorContext, workOrderId: string): Promise<void> {
    const resolver = this.references.resolveWorkOrder;
    const exists = resolver ? await resolver(actor, workOrderId) : false;

    if (!exists) {
      throw new DamageError(
        400,
        "DAMAGE_INVALID",
        "invalid_work_order_reference",
        "workOrderId does not reference a work order in this organization.",
      );
    }
  }

  // Ω4C PR-09 — o profissional responsável (operator_profile) deve existir no tenant (a FK composta RESTRICT
  // é o backstop do banco → 23503; aqui é o pré-check → 400 cross-tenant, espelhando vehicle/work-order).
  private async assertResponsibleReference(actor: DamageActorContext, operatorProfileId: string): Promise<void> {
    const resolver = this.references.resolveResponsible;
    const exists = resolver ? await resolver(actor, operatorProfileId) : false;

    if (!exists) {
      throw new DamageError(
        400,
        "DAMAGE_INVALID",
        "invalid_operator_profile_reference",
        "responsibleOperatorProfileId does not reference a professional in this organization.",
      );
    }
  }

  // D-Ω4C-DANO-MONEY (422) — cobrar exige o valor total do dano e o desconto não pode exceder esse total.
  private assertChargeable(custoReal: number | undefined, amount: number): void {
    if (custoReal === undefined) {
      throw new DamageError(
        422,
        "DAMAGE_UNPROCESSABLE",
        "damage_total_required",
        "custoReal (Valor Total do Dano) é obrigatório para lançar o desconto no extrato do profissional.",
      );
    }
    if (amount - custoReal > 1e-9) {
      throw new DamageError(
        422,
        "DAMAGE_UNPROCESSABLE",
        "responsible_amount_exceeds_total",
        "responsibleAmount (Profissional R$) não pode exceder o Valor Total do Dano (custoReal).",
      );
    }
  }

  private async applyResponsibleStatementEffect(
    actor: DamageActorContext,
    damage: Damage,
    amount: number,
    installmentTotal: number,
    firstDueDate: Date | undefined,
  ): Promise<void> {
    const resolver = this.references.createResponsibleStatementDebit;
    if (!resolver || damage.responsibleOperatorProfileId === undefined) return;
    await resolver(actor, {
      damage,
      operatorProfileId: damage.responsibleOperatorProfileId,
      amount,
      installmentTotal,
      firstDueDate: firstDueDate ?? new Date(),
    });
  }

  private async removeResponsibleStatementEffect(actor: DamageActorContext, damageId: string): Promise<void> {
    const resolver = this.references.removeResponsibleStatementDebit;
    if (!resolver) return;
    await resolver(actor, damageId);
  }

  private async getActiveStatementDebit(actor: DamageActorContext, damageId: string): Promise<DamageStatementDebit | undefined> {
    const resolver = this.references.getActiveStatementDebit;
    return resolver ? resolver(actor, damageId) : undefined;
  }

  // B-FROTA-DANO-APROVACAO (CA-07) — segregação: o `user_id` do PROFISSIONAL responsável (motorista do próprio
  // dano) também não pode decidir. undefined = profissional sem user ou cross-tenant → não bloqueia aqui (a
  // FK/CPF já garantiu a existência; só o CPF de "quem decide" importa).
  private async resolveResponsibleUser(actor: DamageActorContext, operatorProfileId: string): Promise<string | undefined> {
    const resolver = this.references.resolveResponsibleUser;
    return resolver ? resolver(actor, operatorProfileId) : undefined;
  }
}

// D-Ω4C-DANO-TRAVA — espelha o alerta amarelo do AutEM: com débito ativo no extrato, a exclusão e algumas
// alterações (o valor total) só voltam a ser possíveis quando as parcelas forem removidas do extrato.
function damageStatementLocked(): DamageError {
  return new DamageError(
    409,
    "DAMAGE_CONFLICT",
    "damage_statement_locked",
    "O valor do dano já se encontra no extrato do profissional. A exclusão e algumas alterações não podem ser feitas até que todas as parcelas sejam removidas do mesmo.",
  );
}

function numbersEqual(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return Math.abs(a - b) < 1e-9;
}

// B-FROTA-DANO-APROVACAO — CA-01: nenhuma escolha → driver_choice_required; as duas → driver_choice_conflict.
function discountChoiceError(kind: "required" | "conflict"): DamageError {
  const reason = kind === "required" ? "driver_choice_required" : "driver_choice_conflict";
  const message =
    kind === "required"
      ? "Informe o motorista responsável ou selecione 'Em garagem — sem motorista'."
      : "Escolha o motorista OU 'Em garagem — sem motorista' (não os dois).";
  return new DamageError(422, "DAMAGE_UNPROCESSABLE", reason, message);
}

// B-FROTA-DANO-APROVACAO — CA-09: decisão já tomada; motorista, garagem e proposta não podem mais mudar.
function damageDiscountDecided(): DamageError {
  return new DamageError(
    409,
    "DAMAGE_CONFLICT",
    "damage_discount_decided",
    "A decisão do desconto já foi registrada. Motorista, garagem e proposta não podem mais ser alterados.",
  );
}

// B-FROTA-DANO-APROVACAO (§4.3) — o dano foi desativado antes/na decisão do desconto.
function damageInactive(): DamageError {
  return new DamageError(
    409,
    "DAMAGE_CONFLICT",
    "damage_inactive",
    "O dano foi desativado e não pode ter o desconto decidido.",
  );
}

// B-FROTA-DANO-APROVACAO (§4.3) — a situação não é mais `pending` (já decidido por outro ator ou outro estado).
function damageDiscountNotPending(): DamageError {
  return new DamageError(
    409,
    "DAMAGE_CONFLICT",
    "damage_discount_not_pending",
    "O desconto deste dano não está mais pendente de decisão.",
  );
}

// B-FROTA-DANO-APROVACAO (§4.3) — replay do mesmo `client_action_id` pedindo resultado diferente.
function clientActionConflict(): DamageError {
  return new DamageError(
    409,
    "DAMAGE_CONFLICT",
    "client_action_conflict",
    "O mesmo client_action_id já foi processado com outra decisão.",
  );
}

// B-FROTA-DANO-APROVACAO (CA-04) — segregação: quem registrou o dano não decide o desconto.
function damageDiscountSelfApproval(): DamageError {
  return new DamageError(
    403,
    "DAMAGE_FORBIDDEN",
    "damage_discount_self_approval",
    "Quem registrou o dano não pode decidir o próprio desconto.",
  );
}

// B-FROTA-DANO-APROVACAO (CA-07) — o motorista do próprio dano (CPF de quem decide) não libera o débito.
function damageDiscountOwnDebit(): DamageError {
  return new DamageError(
    403,
    "DAMAGE_FORBIDDEN",
    "damage_discount_own_debit",
    "O motorista responsável pelo dano não pode decidir o desconto sobre o próprio débito.",
  );
}

// B-FROTA-DANO-APROVACAO (§4.3) — cobrar exige valor, parcelas e 1ª data.
function discountTermsRequired(): DamageError {
  return new DamageError(
    422,
    "DAMAGE_UNPROCESSABLE",
    "discount_terms_required",
    "Para cobrar, informe amount, installment_total e first_due_date.",
  );
}

// B-FROTA-DANO-APROVACAO (§4.3 passo 7) — "não cobrar" exige motivo de 3 a 500 caracteres (K-06).
function discountReasonRequired(): DamageError {
  return new DamageError(
    422,
    "DAMAGE_UNPROCESSABLE",
    "discount_reason_required",
    `Para não cobrar, informe um motivo de ${DAMAGE_DISCOUNT_REASON_MIN} a ${DAMAGE_DISCOUNT_REASON_MAX} caracteres.`,
  );
}

// B-FROTA-DANO-APROVACAO — CA-02: sem motorista não existe desconto; garagem com proposta é recusada.
function discountRequiresDriver(): DamageError {
  return new DamageError(
    422,
    "DAMAGE_UNPROCESSABLE",
    "discount_requires_driver",
    "Valor, parcelas e 1º desconto exigem um motorista responsável (não valem com 'Em garagem').",
  );
}

// B-FROTA-DANO-APROVACAO — detecção de PROPOSTA pelo corpo cru (antes de qualquer default): qualquer um dos
// três campos de desconto presentes com `in_garage` → 422 discount_requires_driver (CA-02).
function hasResponsibleProposal(body: RawRecord): boolean {
  return (
    body.responsible_amount !== undefined ||
    body.responsibleAmount !== undefined ||
    body.responsible_installment_total !== undefined ||
    body.responsibleInstallmentTotal !== undefined ||
    body.responsible_first_due_date !== undefined ||
    body.responsibleFirstDueDate !== undefined
  );
}

const memoryRepository = new InMemoryDamageRepository();
let defaultServicePromise: Promise<DamageService> | undefined;

export function createMemoryDamageService(_coreService: ICoreSaasService): DamageService {
  return new DamageService(memoryRepository, createDefaultReferenceResolvers());
}

export function getMemoryDamageRepositoryForTests(): InMemoryDamageRepository {
  return memoryRepository;
}

export async function createDefaultDamageService(coreService: ICoreSaasService): Promise<DamageService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryDamageService(coreService);
  }

  defaultServicePromise ??= createPrismaDamageService();

  return defaultServicePromise;
}

export function resetDamageRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaDamageService(): Promise<DamageService> {
  const { createPrismaDamageRepository } = await import("./damage-prisma.repository.js");
  const repository = await createPrismaDamageRepository();

  return new DamageService(repository, createDefaultReferenceResolvers());
}

/**
 * Builds tenant-scoped resolvers over the vehicles, work-orders and operator-profiles default services
 * (shared singletons in memory mode). A cross-tenant or missing reference resolves to `false`, surfacing as
 * a 400 invalid reference. The statement resolvers REUSE the internal PR-03 rail (createForSource/
 * removeForSource/findActiveBySource) via the professional-statement default service — the SAME rail the Multa
 * (PR-07) uses. It is a service→service effect: NÃO exige `professional_statements:create` do usuário (mandato §6).
 */
function createDefaultReferenceResolvers(): DamageReferenceResolvers {
  return {
    resolveVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        await service.get(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    resolveWorkOrder: async (actor, id) => {
      try {
        const service = await createDefaultWorkOrderService();
        await service.get(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    resolveResponsible: async (actor, id) => {
      try {
        const service = await createDefaultOperatorProfileService();
        await service.get(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    // B-FROTA-DANO-APROVACAO (CA-07): o CPF do profissional (user_id) para a trava de segregação. undefined
    // quando o perfil não existe/cross-tenant ou não tem user vinculado (não bloqueia a decisão por si só).
    resolveResponsibleUser: async (actor, id) => {
      try {
        const service = await createDefaultOperatorProfileService();
        const profile = await service.get(actor, id);
        return profile.userId;
      } catch {
        return undefined;
      }
    },
    // Efeito de domínio (service→service): lança o débito do dano no extrato do profissional pelo caminho
    // interno reservado da PR-03 (typed damage/debit/damage; amount = valor REAL digitado, nunca fabricado).
    // Idempotente por (source_type='damage', source_id). NÃO cria notificação (Danos não notifica).
    createResponsibleStatementDebit: async (actor, input) => {
      const service = await createDefaultProfessionalStatementService();
      await service.createForSource(actor, {
        operatorProfileId: input.operatorProfileId,
        entryType: "damage",
        direction: "debit",
        sourceType: "damage",
        sourceId: input.damage.id,
        amount: input.amount,
        installmentTotal: input.installmentTotal,
        firstDueDate: input.firstDueDate,
        description: `Dano em viatura (${input.damage.gravidade})`,
      });
    },
    // Efeito inverso: retira o débito do extrato (soft-delete do grupo). Respeita RN-EXT-01 (settled → 409).
    removeResponsibleStatementDebit: async (actor, damageId) => {
      const service = await createDefaultProfessionalStatementService();
      await service.removeForSource(actor, "damage", damageId);
    },
    // Débito ATIVO derivado (nunca persistido; agregado §2.8) — badge do detalhe + trava.
    getActiveStatementDebit: async (actor, damageId) => {
      const service = await createDefaultProfessionalStatementService();
      const entries = await service.findActiveBySource(actor, "damage", damageId);
      return deriveStatementDebit(entries);
    },
  };
}

// Resumo agregado do débito ativo (§2.8): soma das parcelas, plano, 1ª data e se há parcela liquidada.
export function deriveStatementDebit(
  entries: readonly { amount: number; installmentTotal: number; dueDate: Date; status: string }[],
): DamageStatementDebit | undefined {
  if (entries.length === 0) return undefined;
  const totalAmount = Math.round(entries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
  const firstDueDate = entries.reduce(
    (earliest, entry) => (entry.dueDate.getTime() < earliest.getTime() ? entry.dueDate : earliest),
    entries[0]!.dueDate,
  );
  return {
    totalAmount,
    installmentTotal: entries[0]!.installmentTotal,
    firstDueDate,
    hasSettled: entries.some((entry) => entry.status === "settled"),
  };
}

/**
 * B-O6R-07b — recusa neutra do gate -> familia DESTA via (plano §4). As familias 422/503 sao NOVAS aqui
 * (a via nao tinha scanner), espelhando nominalmente o modulo `attachments` (Omega4C PR-01): mesmos
 * `reason`, mesma mensagem, mesma posicao — nada persistido, nenhum orfao no storage.
 */
function toDamageAttachmentGateError(error: unknown): unknown {
  if (!(error instanceof UploadGateError)) return error;
  const status = uploadGateStatus(error.kind);
  if (status === 422) {
    return new DamageError(422, "DAMAGE_ATTACHMENT_REJECTED", "evidence_rejected", "Attachment failed the malware scan.");
  }
  if (status === 503) {
    return new DamageError(503, "DAMAGE_ATTACHMENT_SCAN_UNAVAILABLE", "scan_unavailable", "Attachment scanner is unavailable; retry later.");
  }
  return new DamageError(415, "DAMAGE_ATTACHMENT_UNSUPPORTED_MEDIA_TYPE", error.kind, error.detail);
}
