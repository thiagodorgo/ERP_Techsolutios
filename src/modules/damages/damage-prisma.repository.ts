import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { vehicleReachFilter } from "../vehicles/vehicle-reach.js";
import { assertExpenseNotWithdrawn } from "../expense-management/withdrawn-expense-effect.js";
import { PrismaOperatorProfileRepository } from "../operator-profiles/operator-profile-prisma.repository.js";
import { createProfessionalStatementForSourceInRepository } from "../professional-statements/professional-statement.service.js";
import { PrismaProfessionalStatementRepository } from "../professional-statements/professional-statement-prisma.repository.js";
import { assertDamageDiscountResponsibleAccess } from "./damage-discount-access.js";
import type {
  CreateDamageAttachmentInput,
  CreateDamageInput,
  Damage,
  DamageAttachment,
  DamageDiscountStatus,
  DamageGravidade,
  DamageMarker,
  DamageStatus,
  DamageTipo,
  DecideDamageDiscountInput,
  DecideDamageDiscountResult,
  JsonRecord,
  ListDamagesInput,
  ListDamagesResult,
  UpdateDamageInput,
} from "./damage.types.js";
import { DamageError } from "./damage.types.js";
import type { DamageRepository } from "./damage.repository.js";
import { assertDamageChargeable, damageStatementLocked } from "./damage.validators.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaDamageRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateDamageInput): Promise<Damage> {
    try {
      const damage = await this.client.damage.create({
        data: {
          tenant_id: input.tenantId,
          vehicle_id: input.vehicleId,
          work_order_id: input.workOrderId ?? null,
          responsible_operator_profile_id: input.responsibleOperatorProfileId ?? null,
          data: input.data,
          gravidade: input.gravidade,
          descricao: input.descricao,
          status: input.status,
          tipo: input.tipo ?? null,
          origem: input.origem ?? null,
          objeto: input.objeto ?? null,
          identificacao_objeto: input.identificacaoObjeto ?? null,
          analise_interna: input.analiseInterna ?? null,
          custo_estimado: input.custoEstimado ?? null,
          custo_real: input.custoReal ?? null,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
          // B-FROTA-DANO-APROVACAO — situação da máquina de decisão (obrigatória, sem DEFAULT) e a PROPOSTA
          // de quem registrou. Os campos DECIDIDOS nascem nulos (só `decideDiscount` os grava).
          discount_status: input.discountStatus,
          discount_proposed_amount: input.discountProposedAmount ?? null,
          discount_proposed_installments: input.discountProposedInstallments ?? null,
          discount_proposed_first_due_date: input.discountProposedFirstDueDate ?? null,
        },
      });

      return mapDamageRecord(damage);
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw invalidResponsibleReference();
      }

      throw error;
    }
  }

  async list(input: ListDamagesInput): Promise<ListDamagesResult> {
    const where = await this.visibleWhere(input.tenantId, input.visibleTo, buildWhere(input));
    const [items, total] = await Promise.all([
      this.client.damage.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.damage.count({ where }),
    ]);

    return {
      items: items.map(mapDamageRecord),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, damageId: string, visibleTo?: string): Promise<Damage | undefined> {
    const damage = await this.client.damage.findFirst({
      where: await this.visibleWhere(tenantId, visibleTo, { tenant_id: tenantId, id: damageId }),
    });

    return damage ? mapDamageRecord(damage) : undefined;
  }

  private async visibleWhere(tenantId: string, visibleTo: string | undefined, where: Prisma.DamageWhereInput): Promise<Prisma.DamageWhereInput> {
    const reach = await vehicleReachFilter(this.client, tenantId, visibleTo);
    return reach ? { AND: [where, reach] } : where;
  }

  // O anexo segue a avaria: quem não a vê não lista, não baixa e não apaga.
  private async hides(tenantId: string, damageId: string, visibleTo: string | undefined): Promise<boolean> {
    return visibleTo !== undefined && !(await this.findById(tenantId, damageId, visibleTo));
  }

  async update(input: UpdateDamageInput, visibleTo?: string): Promise<Damage | undefined> {
    try {
      if (input.isActive === true) {
        await assertExpenseNotWithdrawn(this.client, { tenantId: input.tenantId, kind: "damage", id: input.damageId },
          (reason, message) => new DamageError(409, "DAMAGE_CONFLICT", reason, message));
      }
      const updated = await this.client.damage.updateManyAndReturn({
        where: await this.visibleWhere(input.tenantId, visibleTo, { tenant_id: input.tenantId, id: input.damageId }),
        data: compactRecord({
          vehicle_id: input.vehicleId,
          work_order_id: nullable(input.workOrderId),
          responsible_operator_profile_id: nullable(input.responsibleOperatorProfileId),
          data: input.data,
          gravidade: input.gravidade,
          descricao: input.descricao,
          status: input.status,
          tipo: nullable(input.tipo),
          origem: nullable(input.origem),
          objeto: nullable(input.objeto),
          identificacao_objeto: nullable(input.identificacaoObjeto),
          analise_interna: nullable(input.analiseInterna),
          custo_estimado: nullable(input.custoEstimado),
          custo_real: nullable(input.custoReal),
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
          // B-FROTA-DANO-APROVACAO — transições da §4.2 (movem a situação e limpam a proposta). Tri-estado:
          // `nullable` mapeia undefined → indefinido (não muda) e null → NULL (limpa). Decididos ficam de fora.
          discount_status: input.discountStatus,
          discount_proposed_amount: nullable(input.discountProposedAmount),
          discount_proposed_installments: nullable(input.discountProposedInstallments),
          discount_proposed_first_due_date: nullable(input.discountProposedFirstDueDate),
        }),
      });

      return updated[0] ? mapDamageRecord(updated[0]) : undefined;
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw invalidResponsibleReference();
      }

      throw error;
    }
  }

  async createAttachment(input: CreateDamageAttachmentInput, visibleTo?: string): Promise<DamageAttachment | undefined> {
    const damage = await this.findById(input.tenantId, input.damageId, visibleTo);
    if (!damage) return undefined;

    const attachment = await this.client.damageAttachment.create({
      data: {
        tenant_id: input.tenantId,
        damage_id: input.damageId,
        file_url: input.fileUrl,
        file_name: input.fileName ?? null,
        mime_type: input.mimeType ?? null,
        size_bytes: input.sizeBytes ?? null,
        checksum_sha256: input.checksumSha256 ?? null,
        storage_provider: input.storageProvider ?? null,
        storage_key: input.storageKey ?? null,
        marker: markerToJson(input.marker),
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        created_by: input.createdBy ?? null,
      },
    });

    return mapAttachmentRecord(attachment);
  }

  async listAttachments(tenantId: string, damageId: string, visibleTo?: string): Promise<DamageAttachment[]> {
    if (await this.hides(tenantId, damageId, visibleTo)) return [];
    const items = await this.client.damageAttachment.findMany({
      where: {
        tenant_id: tenantId,
        damage_id: damageId,
      },
      orderBy: [{ created_at: "asc" }],
    });

    return items.map(mapAttachmentRecord);
  }

  async findAttachmentById(
    tenantId: string,
    damageId: string,
    attachmentId: string,
    visibleTo?: string,
  ): Promise<DamageAttachment | undefined> {
    if (await this.hides(tenantId, damageId, visibleTo)) return undefined;
    const attachment = await this.client.damageAttachment.findFirst({
      where: {
        tenant_id: tenantId,
        damage_id: damageId,
        id: attachmentId,
      },
    });

    return attachment ? mapAttachmentRecord(attachment) : undefined;
  }

  async deleteAttachment(
    tenantId: string,
    damageId: string,
    attachmentId: string,
    visibleTo?: string,
  ): Promise<DamageAttachment | undefined> {
    const attachment = await this.findAttachmentById(tenantId, damageId, attachmentId, visibleTo);
    if (!attachment) return undefined;

    await this.client.damageAttachment.deleteMany({
      where: {
        tenant_id: tenantId,
        damage_id: damageId,
        id: attachmentId,
      },
    });

    return attachment;
  }
}

export class RlsPrismaDamageRepository implements DamageRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateDamageInput): Promise<Damage> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDamageRepository(tx).create(input));
  }

  list(input: ListDamagesInput): Promise<ListDamagesResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDamageRepository(tx).list(input));
  }

  findById(tenantId: string, damageId: string, visibleTo?: string): Promise<Damage | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaDamageRepository(tx).findById(tenantId, damageId, visibleTo));
  }

  update(input: UpdateDamageInput, visibleTo?: string): Promise<Damage | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      if (input.custoReal !== undefined) {
        const locked = await lockDamageCost(tx, input.tenantId, input.damageId);
        if (!locked) return undefined;

        if (!locked.custo_real?.equals(input.custoReal)) {
          const entries = await new PrismaProfessionalStatementRepository(tx)
            .findActiveBySource(input.tenantId, "damage", input.damageId);
          if (entries.length > 0) throw damageStatementLocked();
        }
      }

      return new PrismaDamageRepository(tx).update(input, visibleTo);
    });
  }

  /**
   * B-FROTA-DANO-APROVACAO — §4.3 passo 8: uma ÚNICA transação faz o CAS `pending`→`approved|rejected`
   * e, se `charge`, lança o débito parcelado no extrato do profissional pelo caminho INTERNO reservado
   * (typed damage/debit/damage), tudo no MESMO `tx`. Erro do extrato → a transação inteira volta e o dano
   * segue `pending`. Zero linhas no CAS → relê: replay idempotente (mesma ação + mesma situação) ou
   * `undefined` (o serviço devolve 409 `damage_discount_not_pending`).
   */
  async decideDiscount(input: DecideDamageDiscountInput): Promise<DecideDamageDiscountResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const decidedStatus = input.decision === "charge" ? "approved" : "rejected";
      const locked = await lockDamageCost(tx, input.tenantId, input.damageId);
      if (!locked) return undefined;

      const damage = await new PrismaDamageRepository(tx).findById(input.tenantId, input.damageId, input.userId);
      if (!damage) return undefined;
      const profiles = new PrismaOperatorProfileRepository(tx);
      await assertDamageDiscountResponsibleAccess(
        input,
        {
          responsibleOwners: (tenantId, ids) => profiles.findByIds(tenantId, ids),
          reachUsers: (reach) => resolveUsersReach(reach, tx),
        },
        damage.responsibleOperatorProfileId,
      );
      if (damage.responsibleOperatorProfileId !== input.operatorProfileId) return undefined;

      if (damage.isActive && damage.discountStatus === "pending" && input.decision === "charge") {
        assertDamageChargeable(locked.custo_real, input.amount as number);
      }

      const updated = await tx.damage.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.damageId,
          responsible_operator_profile_id: input.operatorProfileId ?? null,
          discount_status: "pending", is_active: true,
        },
        data: compactRecord({
          discount_status: decidedStatus,
          discount_decided_by: input.userId,
          discount_decided_at: new Date(),
          discount_decision_reason: nullable(input.reason),
          discount_decision_action_id: input.actionId,
        }),
      });

      if (updated[0]) {
        const decided = mapDamageRecord(updated[0]);

        if (input.decision === "charge" && input.operatorProfileId !== undefined) {
          await createProfessionalStatementForSourceInRepository(
            new PrismaProfessionalStatementRepository(tx),
            async (tenantId, operatorProfileId) => {
              const profile = await tx.operatorProfile.findFirst({
                where: { tenant_id: tenantId, id: operatorProfileId },
                select: { full_name: true },
              });
              return profile ? { fullName: profile.full_name ?? undefined } : undefined;
            },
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

        return { damage: decided, replayed: false };
      }

      const record = await tx.damage.findFirst({
        where: { tenant_id: input.tenantId, id: input.damageId },
      });
      if (!record) return undefined;
      const current = mapDamageRecord(record);
      if (
        current.responsibleOperatorProfileId === input.operatorProfileId &&
        current.discountDecisionActionId === input.actionId &&
        current.discountStatus === decidedStatus
      ) {
        return { damage: current, replayed: true };
      }
      return undefined;
    });
  }

  createAttachment(input: CreateDamageAttachmentInput, visibleTo?: string): Promise<DamageAttachment | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaDamageRepository(tx).createAttachment(input, visibleTo));
  }

  listAttachments(tenantId: string, damageId: string, visibleTo?: string): Promise<DamageAttachment[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaDamageRepository(tx).listAttachments(tenantId, damageId, visibleTo));
  }

  findAttachmentById(tenantId: string, damageId: string, attachmentId: string, visibleTo?: string): Promise<DamageAttachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaDamageRepository(tx).findAttachmentById(tenantId, damageId, attachmentId, visibleTo),
    );
  }

  deleteAttachment(tenantId: string, damageId: string, attachmentId: string, visibleTo?: string): Promise<DamageAttachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaDamageRepository(tx).deleteAttachment(tenantId, damageId, attachmentId, visibleTo),
    );
  }
}

export async function createPrismaDamageRepository(): Promise<RlsPrismaDamageRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaDamageRepository(prisma);
}

// A decisão e a edição de custo travam primeiro a linha do dano e só então
// consultam ou gravam o extrato na mesma transação.
async function lockDamageCost(
  tx: Prisma.TransactionClient,
  tenantId: string,
  damageId: string,
): Promise<{ custo_real: Prisma.Decimal | null } | undefined> {
  const [locked] = await tx.$queryRaw<{ custo_real: Prisma.Decimal | null }[]>`
    SELECT custo_real
    FROM damages
    WHERE tenant_id = ${tenantId}::uuid AND id = ${damageId}::uuid
    FOR UPDATE
  `;
  return locked;
}

function buildWhere(input: ListDamagesInput): Prisma.DamageWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.vehicleId ? { vehicle_id: input.vehicleId } : {}),
    ...(input.workOrderId ? { work_order_id: input.workOrderId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.gravidade ? { gravidade: input.gravidade } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search ? { descricao: { contains: input.search, mode: "insensitive" } } : {}),
  };
}

function mapDamageRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly vehicle_id: string;
  readonly work_order_id: string | null;
  readonly responsible_operator_profile_id: string | null;
  readonly data: Date;
  readonly gravidade: string;
  readonly descricao: string;
  readonly status: string;
  readonly tipo: string | null;
  readonly origem: string | null;
  readonly objeto: string | null;
  readonly identificacao_objeto: string | null;
  readonly analise_interna: string | null;
  readonly custo_estimado: unknown;
  readonly custo_real: unknown;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly discount_status: string;
  readonly discount_proposed_amount: unknown;
  readonly discount_proposed_installments: number | null;
  readonly discount_proposed_first_due_date: Date | null;
  readonly discount_decided_by: string | null;
  readonly discount_decided_at: Date | null;
  readonly discount_decision_reason: string | null;
  readonly discount_decision_action_id: string | null;
}): Damage {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    vehicleId: record.vehicle_id,
    workOrderId: record.work_order_id ?? undefined,
    responsibleOperatorProfileId: record.responsible_operator_profile_id ?? undefined,
    data: record.data,
    gravidade: record.gravidade as DamageGravidade,
    descricao: record.descricao,
    status: record.status as DamageStatus,
    tipo: (record.tipo as DamageTipo | null) ?? undefined,
    origem: record.origem ?? undefined,
    objeto: record.objeto ?? undefined,
    identificacaoObjeto: record.identificacao_objeto ?? undefined,
    analiseInterna: record.analise_interna ?? undefined,
    custoEstimado: optionalDecimal(record.custo_estimado),
    custoReal: optionalDecimal(record.custo_real),
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    discountStatus: record.discount_status as DamageDiscountStatus,
    discountProposedAmount: optionalDecimal(record.discount_proposed_amount),
    discountProposedInstallments: record.discount_proposed_installments ?? undefined,
    discountProposedFirstDueDate: record.discount_proposed_first_due_date ?? undefined,
    discountDecidedBy: record.discount_decided_by ?? undefined,
    discountDecidedAt: record.discount_decided_at ?? undefined,
    discountDecisionReason: record.discount_decision_reason ?? undefined,
    discountDecisionActionId: record.discount_decision_action_id ?? undefined,
  };
}

// P2003 — a FK composta (tenant_id, responsible_operator_profile_id) → operator_profiles falhou: o perfil
// não existe / é de outro tenant. O serviço já pré-valida (400); este é o backstop do banco (espelha a Multa).
function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "P2003"
  );
}

function invalidResponsibleReference(): DamageError {
  return new DamageError(
    400,
    "DAMAGE_INVALID",
    "invalid_operator_profile_reference",
    "responsibleOperatorProfileId does not reference a professional in this organization.",
  );
}

function mapAttachmentRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly damage_id: string;
  readonly file_url: string;
  readonly file_name: string | null;
  readonly mime_type: string | null;
  readonly size_bytes: number | null;
  readonly checksum_sha256: string | null;
  readonly storage_provider: string | null;
  readonly storage_key: string | null;
  readonly marker: unknown;
  readonly metadata: unknown;
  readonly created_by: string | null;
  readonly created_at: Date;
}): DamageAttachment {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    damageId: record.damage_id,
    fileUrl: record.file_url,
    fileName: record.file_name ?? undefined,
    mimeType: record.mime_type ?? undefined,
    sizeBytes: record.size_bytes ?? undefined,
    checksumSha256: record.checksum_sha256 ?? undefined,
    storageProvider: record.storage_provider ?? undefined,
    storageKey: record.storage_key ?? undefined,
    marker: markerFromJson(record.marker),
    metadata: isJsonRecord(record.metadata) ? record.metadata : {},
    createdBy: record.created_by ?? undefined,
    createdAt: record.created_at,
  };
}

function markerToJson(marker: DamageMarker | undefined): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return marker === undefined ? Prisma.DbNull : (marker as unknown as Prisma.InputJsonValue);
}

function markerFromJson(value: unknown): DamageMarker | undefined {
  if (!isJsonRecord(value)) return undefined;
  const { x, y, description } = value;
  if (typeof x !== "number" || typeof y !== "number") return undefined;

  return {
    x,
    y,
    ...(typeof description === "string" ? { description } : {}),
  };
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalDecimal(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : undefined;
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
