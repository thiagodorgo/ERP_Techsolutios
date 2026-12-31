import { receitaFields } from './branch-receita-apply.js';
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  Branch,
  CreateBranchInput,
  ListBranchInput,
  ListBranchResult,
  UpdateBranchInput,
} from "./branch.types.js";
import { BranchError } from "./branch.types.js";
import type { BranchRepository } from "./branch.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaBranchRepository implements BranchRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateBranchInput): Promise<Branch> {
    try {
      const receipt = await receitaFields(this.client, input.tenantId, input.receitaLookupId, input.cnpj);
      const branch = await this.client.branch.create({
        data: {
          ...receipt,
          tenant_id: input.tenantId,
          parent_branch_id: input.parentBranchId,
          yard_id: input.yardId,
          name: input.name,
          code: input.code,
          kind: input.kind,
          status: input.status,
          cnpj: input.cnpj ?? null,
          trade_name: input.tradeName ?? null,
          state_registration: input.stateRegistration ?? null,
          phone: input.phone ?? null,
          company_email: input.companyEmail ?? null,
          postal_code: input.postalCode ?? null,
          street: input.street ?? null,
          number: input.number ?? null,
          complement: input.complement ?? null,
          district: input.district ?? null,
          city: input.city ?? null,
          letterhead_geometry: input.letterheadGeometry ?? "letterhead_70x70_120x70",
          term_template: input.termTemplate ?? "DEFAULT",
          term_template_user_selected: input.termTemplate !== undefined,
          city_ibge: input.cityIbge ?? null,
          state: input.state ?? null,
          contact_name: input.contactName ?? null,
          contact_email: input.contactEmail ?? null,
          contact_phone: input.contactPhone ?? null,
          accountant_name: input.accountantName ?? null,
          accountant_email: input.accountantEmail ?? null,
          accountant_phone: input.accountantPhone ?? null,
        },
      });
      return mapBranchRecord(branch);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BranchError(409, "BRANCH_CONFLICT", "duplicate_code", "A branch with this code already exists.");
      }
      throw error;
    }
  }

  async list(input: ListBranchInput): Promise<ListBranchResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.branch.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.branch.count({ where }),
    ]);
    return { items: items.map(mapBranchRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, branchId: string): Promise<Branch | undefined> {
    const branch = await this.client.branch.findFirst({ where: { tenant_id: tenantId, id: branchId } });
    return branch ? mapBranchRecord(branch) : undefined;
  }

  async update(input: UpdateBranchInput): Promise<Branch | undefined> {
    try {
      const where = { tenant_id: input.tenantId, id: input.branchId };
      if (input.receitaLookupId && input.cnpj === undefined) {
        const locked = await this.client.$queryRaw<{cnpj:string | null}[]>`
          SELECT cnpj FROM branches WHERE tenant_id=${input.tenantId}::uuid
          AND id=${input.branchId}::uuid FOR UPDATE`;
        if (!locked[0]) return undefined;
        input = { ...input, cnpj: locked[0].cnpj };
      }
      const receipt = await receitaFields(this.client, input.tenantId, input.receitaLookupId, input.cnpj);
      const updated = await this.client.branch.updateManyAndReturn({
        where,
        data: compactRecord({
          ...receipt,
          name: input.name,
          code: input.code,
          kind: input.kind,
          parent_branch_id: input.parentBranchId,
          yard_id: input.yardId,
          status: input.status,
          cnpj: input.cnpj,
          trade_name: input.tradeName,
          state_registration: input.stateRegistration,
          phone: input.phone,
          company_email: input.companyEmail,
          postal_code: input.postalCode,
          street: input.street,
          number: input.number,
          complement: input.complement,
          district: input.district,
          city: input.city,
          letterhead_geometry: input.letterheadGeometry,
          term_template: input.termTemplate,
          term_template_user_selected: input.termTemplate === undefined ? undefined : true,
          city_ibge: input.cityIbge,
          state: input.state,
          contact_name: input.contactName,
          contact_email: input.contactEmail,
          contact_phone: input.contactPhone,
          accountant_name: input.accountantName,
          accountant_email: input.accountantEmail,
          accountant_phone: input.accountantPhone,
          // INTERNO (rotas de logo): o PATCH público não envia logoAttachmentId (o service não o lê do body).
          logo_attachment_id: input.logoAttachmentId,
        }),
      });
      return updated[0] ? mapBranchRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BranchError(409, "BRANCH_CONFLICT", "duplicate_code", "A branch with this code already exists.");
      }
      throw error;
    }
  }

  async findYardBranchId(tenantId: string, yardId: string, onlyActive = false): Promise<string | undefined> {
    const yard = await this.client.yard.findFirst({
      where: { tenant_id: tenantId, id: yardId, ...(onlyActive ? { active: true } : {}) },
      select: { branch_id: true },
    });
    return yard?.branch_id;
  }
}

export class RlsPrismaBranchRepository implements BranchRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateBranchInput): Promise<Branch> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaBranchRepository(tx).create(input));
  }

  list(input: ListBranchInput): Promise<ListBranchResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaBranchRepository(tx).list(input));
  }

  findById(tenantId: string, branchId: string): Promise<Branch | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaBranchRepository(tx).findById(tenantId, branchId));
  }

  update(input: UpdateBranchInput): Promise<Branch | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaBranchRepository(tx).update(input));
  }

  findYardBranchId(tenantId: string, yardId: string, onlyActive = false): Promise<string | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaBranchRepository(tx).findYardBranchId(tenantId, yardId, onlyActive));
  }
}

export async function createPrismaBranchRepository(): Promise<RlsPrismaBranchRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaBranchRepository(prisma);
}

function buildWhere(input: ListBranchInput): Prisma.BranchWhereInput {
  const where: Prisma.BranchWhereInput = {
    tenant_id: input.tenantId,
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.parentBranchId !== undefined ? { parent_branch_id: input.parentBranchId } : {}),
    ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { code: { contains: input.search, mode: "insensitive" } },
            // B-LEG-M12-11b — busca por CNPJ compara SÓ dígitos (aceita busca mascarada), mínimo de 2
            // dígitos para não casar tudo; o cnpj é gravado sem máscara.
            ...(searchDigits(input.search).length >= 2 ? [{ cnpj: { contains: searchDigits(input.search) } }] : []),
          ],
        }
      : {}),
  };
  if (input.scope !== undefined && !input.scope.organizationWide) {
    const branchIds = [...input.scope.branchIds];
    where.AND = [{
      OR: [
        { id: { in: branchIds } },
        { kind: "SETOR", parent_branch_id: { in: branchIds } },
        { kind: "UOP", parent_branch: { parent_branch_id: { in: branchIds } } },
      ],
    }];
  }
  return where;
}

function searchDigits(search: string): string {
  return search.replace(/\D/g, "");
}

function isLetterheadGeometry(value: string): value is NonNullable<Branch["letterheadGeometry"]> {
  return value === "letterhead_70x70_120x70" || value === "letterhead_270x99";
}

function mapBranchRecord(record: {
  readonly receita_status?: string | null;
  readonly receita_status_date?: Date | null;
  readonly receita_checked_at?: Date | null;
  readonly id: string;
  readonly tenant_id: string;
  readonly parent_branch_id: string | null;
  readonly yard_id: string | null;
  readonly name: string;
  readonly code: string;
  readonly kind: string;
  readonly status: string;
  readonly cnpj: string | null;
  readonly trade_name: string | null;
  readonly state_registration: string | null;
  readonly phone: string | null;
  readonly company_email: string | null;
  readonly postal_code: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly letterhead_geometry: string | null;
  readonly term_template: string;
  readonly city_ibge: string | null;
  readonly state: string | null;
  readonly contact_name: string | null;
  readonly contact_email: string | null;
  readonly contact_phone: string | null;
  readonly accountant_name: string | null;
  readonly accountant_email: string | null;
  readonly accountant_phone: string | null;
  readonly logo_attachment_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Branch {
  if (record.letterhead_geometry !== null && !isLetterheadGeometry(record.letterhead_geometry)) {
    throw new BranchError(500, "BRANCH_INVALID", "invalid_letterhead_geometry", "Stored letterhead geometry is invalid.");
  }
  return {
    id: record.id,
    tenantId: record.tenant_id,
    parentBranchId: record.parent_branch_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    name: record.name,
    code: record.code,
    kind: record.kind as Branch["kind"],
    status: record.status,
    receitaStatus: record.receita_status ?? null,
    receitaStatusDate: record.receita_status_date ?? null,
    receitaCheckedAt: record.receita_checked_at ?? null,
    cnpj: record.cnpj,
    tradeName: record.trade_name,
    stateRegistration: record.state_registration,
    phone: record.phone,
    companyEmail: record.company_email,
    postalCode: record.postal_code,
    street: record.street,
    number: record.number,
    complement: record.complement,
    district: record.district,
    city: record.city,
    letterheadGeometry: record.letterhead_geometry,
    termTemplate: record.term_template as Branch["termTemplate"],
    cityIbge: record.city_ibge,
    state: record.state,
    contactName: record.contact_name,
    contactEmail: record.contact_email,
    contactPhone: record.contact_phone,
    accountantName: record.accountant_name,
    accountantEmail: record.accountant_email,
    accountantPhone: record.accountant_phone,
    logoAttachmentId: record.logo_attachment_id,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
