import { randomUUID } from "node:crypto";

import { createMemoryProfessionalStatementService } from "../professional-statements/professional-statement.service.js";
import { assertDamageChargeable } from "./damage.validators.js";
import type {
  CreateDamageAttachmentInput,
  CreateDamageInput,
  Damage,
  DamageAttachment,
  DecideDamageDiscountInput,
  DecideDamageDiscountResult,
  ListDamagesInput,
  ListDamagesResult,
  UpdateDamageInput,
} from "./damage.types.js";

export interface DamageRepository {
  create(input: CreateDamageInput): Promise<Damage>;
  list(input: ListDamagesInput): Promise<ListDamagesResult>;
  /** Com `visibleTo`, a avaria fora do alcance da pessoa responde como inexistente, aqui e nos anexos. Em memória não há alcance. */
  findById(tenantId: string, damageId: string, visibleTo?: string): Promise<Damage | undefined>;
  update(input: UpdateDamageInput, visibleTo?: string): Promise<Damage | undefined>;
  // B-FROTA-DANO-APROVACAO — decisão do desconto (§4.3 passo 8/9): CAS `pending`→`approved|rejected` + efeito
  // no extrato (decisão `charge`). undefined = fora de `pending` sem ação igual (o serviço devolve 409).
  decideDiscount(input: DecideDamageDiscountInput): Promise<DecideDamageDiscountResult | undefined>;
  createAttachment(input: CreateDamageAttachmentInput, visibleTo?: string): Promise<DamageAttachment | undefined>;
  listAttachments(tenantId: string, damageId: string, visibleTo?: string): Promise<DamageAttachment[]>;
  findAttachmentById(tenantId: string, damageId: string, attachmentId: string, visibleTo?: string): Promise<DamageAttachment | undefined>;
  deleteAttachment(tenantId: string, damageId: string, attachmentId: string, visibleTo?: string): Promise<DamageAttachment | undefined>;
  reset?(): void;
}

export class InMemoryDamageRepository implements DamageRepository {
  private readonly damages = new Map<string, Damage>();
  private readonly attachments = new Map<string, DamageAttachment>();

  async create(input: CreateDamageInput): Promise<Damage> {
    const now = new Date();
    const damage: Damage = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.damages.set(damage.id, damage);

    return damage;
  }

  async list(input: ListDamagesInput): Promise<ListDamagesResult> {
    const filtered = this.sortedDamages()
      .filter((damage) => damage.tenantId === input.tenantId)
      .filter((damage) => input.vehicleId === undefined || damage.vehicleId === input.vehicleId)
      .filter((damage) => input.workOrderId === undefined || damage.workOrderId === input.workOrderId)
      .filter((damage) => input.status === undefined || damage.status === input.status)
      .filter((damage) => input.gravidade === undefined || damage.gravidade === input.gravidade)
      .filter((damage) => input.isActive === undefined || damage.isActive === input.isActive)
      .filter((damage) => matchesSearch(damage, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, damageId: string, _visibleTo?: string): Promise<Damage | undefined> {
    const damage = this.damages.get(damageId);
    return damage?.tenantId === tenantId ? damage : undefined;
  }

  async update(input: UpdateDamageInput): Promise<Damage | undefined> {
    const current = await this.findById(input.tenantId, input.damageId);
    if (!current) return undefined;

    // `responsibleOperatorProfileId` é tri-estado: undefined = não muda; null = LIMPAR (→ undefined);
    // string = setar. Tratado à parte para não vazar `null` no tipo (Damage usa string | undefined).
    const { responsibleOperatorProfileId, ...restInput } = input;
    const nextResponsible =
      responsibleOperatorProfileId === undefined
        ? current.responsibleOperatorProfileId
        : (responsibleOperatorProfileId ?? undefined);

    // B-FROTA-DANO-APROVACAO — a proposta (`discountProposed*`) é tri-estado como o responsável:
    // undefined = não muda; null = LIMPAR a proposta; valor = setar. Tratada à parte para não vazar `null`.
    const { discountProposedAmount, discountProposedInstallments, discountProposedFirstDueDate, ...rest } = restInput;
    const nextProposedAmount = triState(current.discountProposedAmount, discountProposedAmount);
    const nextProposedInstallments = triState(current.discountProposedInstallments, discountProposedInstallments);
    const nextProposedFirstDueDate = triState(current.discountProposedFirstDueDate, discountProposedFirstDueDate);

    const updated: Damage = {
      ...current,
      ...definedFields(rest),
      responsibleOperatorProfileId: nextResponsible,
      discountProposedAmount: nextProposedAmount,
      discountProposedInstallments: nextProposedInstallments,
      discountProposedFirstDueDate: nextProposedFirstDueDate,
      updatedAt: new Date(),
    };
    this.damages.set(updated.id, updated);

    return updated;
  }

  // B-FROTA-DANO-APROVACAO — §4.3 passo 9: a mesma checagem-e-troca síncrona do Prisma + o serviço de extrato
  // em memória. Fora de `pending`/ativo → replay idempotente (mesma ação + mesma situação) ou undefined. O
  // efeito no extrato roda ANTES de gravar: se falhar, o dano segue `pending` (estado anterior preservado).
  async decideDiscount(input: DecideDamageDiscountInput): Promise<DecideDamageDiscountResult | undefined> {
    const current = await this.findById(input.tenantId, input.damageId);
    if (!current || current.responsibleOperatorProfileId !== input.operatorProfileId) return undefined;

    const decidedStatus = input.decision === "charge" ? "approved" : "rejected";

    if (current.discountStatus !== "pending" || !current.isActive) {
      if (current.discountDecisionActionId === input.actionId && current.discountStatus === decidedStatus) {
        return { damage: current, replayed: true };
      }
      return undefined;
    }

    if (input.decision === "charge") {
      assertDamageChargeable(current.custoReal, input.amount as number);
    }

    if (input.decision === "charge" && input.operatorProfileId !== undefined) {
      await createMemoryProfessionalStatementService().createForSource(
        { tenantId: input.tenantId, userId: input.userId, roles: [], permissions: [] },
        {
          operatorProfileId: input.operatorProfileId,
          entryType: "damage",
          direction: "debit",
          sourceType: "damage",
          sourceId: input.damageId,
          amount: input.amount as number,
          installmentTotal: input.installmentTotal as number,
          firstDueDate: input.firstDueDate as Date,
          description: input.description,
        },
      );
    }

    const now = new Date();
    const decided: Damage = {
      ...current,
      discountStatus: decidedStatus,
      discountDecidedBy: input.userId,
      discountDecidedAt: now,
      discountDecisionReason: input.reason,
      discountDecisionActionId: input.actionId,
      updatedAt: now,
    };
    this.damages.set(decided.id, decided);

    return { damage: decided, replayed: false };
  }

  async createAttachment(input: CreateDamageAttachmentInput): Promise<DamageAttachment | undefined> {
    const damage = await this.findById(input.tenantId, input.damageId);
    if (!damage) return undefined;

    const attachment: DamageAttachment = {
      id: randomUUID(),
      tenantId: input.tenantId,
      damageId: input.damageId,
      fileUrl: input.fileUrl,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      checksumSha256: input.checksumSha256,
      storageProvider: input.storageProvider,
      storageKey: input.storageKey,
      marker: input.marker,
      metadata: input.metadata,
      createdBy: input.createdBy,
      createdAt: new Date(),
    };

    this.attachments.set(attachment.id, attachment);

    return attachment;
  }

  async listAttachments(tenantId: string, damageId: string): Promise<DamageAttachment[]> {
    return [...this.attachments.values()]
      .filter((attachment) => attachment.tenantId === tenantId && attachment.damageId === damageId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async findAttachmentById(
    tenantId: string,
    damageId: string,
    attachmentId: string,
  ): Promise<DamageAttachment | undefined> {
    const attachment = this.attachments.get(attachmentId);

    return attachment?.tenantId === tenantId && attachment.damageId === damageId ? attachment : undefined;
  }

  async deleteAttachment(
    tenantId: string,
    damageId: string,
    attachmentId: string,
  ): Promise<DamageAttachment | undefined> {
    const attachment = await this.findAttachmentById(tenantId, damageId, attachmentId);
    if (!attachment) return undefined;

    this.attachments.delete(attachmentId);

    return attachment;
  }

  reset(): void {
    this.damages.clear();
    this.attachments.clear();
  }

  private sortedDamages(): Damage[] {
    return [...this.damages.values()].sort((left, right) => {
      const byCreatedAt = right.createdAt.getTime() - left.createdAt.getTime();
      if (byCreatedAt !== 0) return byCreatedAt;

      return right.updatedAt.getTime() - left.updatedAt.getTime();
    });
  }
}

function matchesSearch(damage: Damage, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();

  return String(damage.descricao).toLowerCase().includes(normalized);
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

// Tri-estado das colunas novas: undefined = não muda; null = LIMPAR (→ undefined); valor = setar.
function triState<T>(current: T | undefined, next: T | null | undefined): T | undefined {
  if (next === undefined) return current;
  return next ?? undefined;
}
