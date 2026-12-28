import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import {
  CHEQUE_PENDING_STATUSES,
  chequeNumberExistsError,
  invalidAccountReferenceError,
  invalidTitleReferenceError,
  type ChequeRepository,
  type ChequeTitleUnlinker,
} from "./cheque.repository.js";
import { CHEQUE_ENTRY_LINK_COLUMN_NAMES } from "./cheque.types.js";
import type {
  Cheque,
  ChequeTitleGuard,
  CreateChequeInput,
  ListChequeInput,
  ListChequeResult,
  TransitionChequeInput,
  UpdateChequeInput,
} from "./cheque.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export async function chequeNumberInUseTx(
  client: Prisma.TransactionClient,
  tenantId: string,
  accountId: string,
  chequeNumber: string,
  exceptId?: string,
): Promise<boolean> {
  const duplicate = await client.cheque.findFirst({
    where: { tenant_id: tenantId, account_id: accountId, cheque_number: chequeNumber, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  return duplicate !== null;
}

export class PrismaChequeRepository implements ChequeRepository, ChequeTitleUnlinker {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateChequeInput): Promise<Cheque> {
    try {
      await this.assertUniqueNumber(input.tenantId, input.accountId, input.chequeNumber);
      const record = await this.client.cheque.create({
        data: {
          tenant_id: input.tenantId,
          account_id: input.accountId,
          title_id: input.titleId ?? null,
          yard_id: input.yardId ?? null,
          settlement_batch_id: input.settlementBatchId ?? null,
          direction: input.direction,
          cheque_number: input.chequeNumber,
          bank: input.bank,
          amount: input.amount,
          currency: input.currency,
          due_date: input.dueDate ?? null,
          is_sight: input.isSight ?? null,
          // status nasce 'registered' (nunca vem do corpo).
          status: "registered",
          notes: input.notes ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapRecord(record);
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  private async assertUniqueNumber(tenantId: string, accountId: string, number: string, exceptId?: string): Promise<void> {
    await acquireScopedTransactionLock(this.client, `${tenantId}:${accountId}`, "exclusive");
    if (await chequeNumberInUseTx(this.client, tenantId, accountId, number, exceptId)) throw chequeNumberExistsError();
  }

  async list(input: ListChequeInput): Promise<ListChequeResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.cheque.findMany({
        where,
        orderBy: [{ due_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.cheque.count({ where }),
    ]);
    return { items: items.map(mapRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, chequeId: string): Promise<Cheque | undefined> {
    // Retorna mesmo deletado (GET e o pré-check das mutações decidem 404 no serviço).
    const record = await this.client.cheque.findFirst({ where: { tenant_id: tenantId, id: chequeId } });
    return record ? mapRecord(record) : undefined;
  }

  async findByIdForUpdate(tenantId: string, chequeId: string): Promise<Cheque | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM cheques
      WHERE tenant_id = ${tenantId}::uuid AND id = ${chequeId}::uuid
      FOR UPDATE
    `;
    if (rows.length === 0) return undefined;
    return this.findById(tenantId, chequeId);
  }

  async update(input: UpdateChequeInput): Promise<Cheque | undefined> {
    try {
      if (input.chequeNumber !== undefined) {
        const current = await this.client.cheque.findFirst({ where: { tenant_id: input.tenantId, id: input.chequeId, deleted_at: null } });
        if (current) await this.assertUniqueNumber(input.tenantId, current.account_id, input.chequeNumber, input.chequeId);
      }
      const updated = await this.client.cheque.updateManyAndReturn({
        // B-SAN3-12a (A27) — com `expectedTitleId`, o vínculo LIDO entra no WHERE (`null` → `IS NULL`).
        where: { tenant_id: input.tenantId, id: input.chequeId, status: "registered", deleted_at: null, ...titleCas(input) },
        data: compactRecord({
          cheque_number: input.chequeNumber,
          bank: input.bank,
          title_id: input.titleId,
          yard_id: input.yardId,
          due_date: input.dueDate,
          is_sight: input.isSight,
          notes: input.notes,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapRecord(updated[0]) : undefined;
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async softDelete(tenantId: string, chequeId: string, deletedBy?: string, guard?: ChequeTitleGuard): Promise<Cheque | undefined> {
    const updated = await this.client.cheque.updateManyAndReturn({
      where: { tenant_id: tenantId, id: chequeId, status: "registered", deleted_at: null, ...titleCas(guard ?? {}) },
      data: compactRecord({ deleted_at: new Date(), updated_by: deletedBy }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  // MUTEX atômico: WHERE status=fromStatus garante que só UMA transição concorrente efetiva (rowcount 1); as
  // demais casam 0 linhas → undefined (o serviço traduz para 409 transition_conflict). deleted_at IS NULL.
  async transition(input: TransitionChequeInput): Promise<Cheque | undefined> {
    const updated = await this.client.cheque.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.chequeId, status: input.fromStatus, deleted_at: null, ...titleCas(input) },
      data: {
        status: input.toStatus,
        ...(input.clearedEntryId !== undefined ? { cleared_entry_id: input.clearedEntryId } : {}),
        ...(input.bounceEntryId !== undefined ? { bounce_entry_id: input.bounceEntryId } : {}),
        ...(input.bounceReason !== undefined ? { bounce_reason: input.bounceReason } : {}),
        ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
        ...(input.updatedBy !== undefined ? { updated_by: input.updatedBy } : {}),
      },
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  async attachClearingEntry(tenantId: string, chequeId: string, entryId: string, updatedBy?: string): Promise<Cheque | undefined> {
    return this.attachEntry(tenantId, chequeId, "cleared", { cleared_entry_id: entryId }, updatedBy);
  }

  async attachBounceEntry(tenantId: string, chequeId: string, entryId: string, updatedBy?: string): Promise<Cheque | undefined> {
    return this.attachEntry(tenantId, chequeId, "bounced", { bounce_entry_id: entryId }, updatedBy);
  }

  // B-O6R-02 ciclo 3 · C2 (P5) — o `OR` é MONTADO a partir da fonte única
  // (`CHEQUE_ENTRY_LINK_COLUMNS`), não escrito à mão. Era este literal, e o seu gêmeo na cópia de
  // memória, que faziam duas listas manuais precisarem concordar sem nada obrigá-las a isso.
  // tenant_id explícito (além da RLS) e deleted_at IS NULL, como os vizinhos.
  async findActiveByLinkedEntry(tenantId: string, entryId: string): Promise<Cheque | undefined> {
    const record = await this.client.cheque.findFirst({
      where: {
        tenant_id: tenantId,
        deleted_at: null,
        OR: CHEQUE_ENTRY_LINK_COLUMN_NAMES.map((column) => ({ [column]: entryId }) as Prisma.ChequeWhereInput),
      },
    });
    return record ? mapRecord(record) : undefined;
  }

  // B-SAN3-12a (§4.2) — conjunto pendente do título. tenant_id explícito (além da RLS), deleted_at IS NULL.
  async findPendingByTitle(tenantId: string, titleId: string): Promise<readonly Cheque[]> {
    const records = await this.client.cheque.findMany({
      where: { tenant_id: tenantId, title_id: titleId, deleted_at: null, status: { in: [...CHEQUE_PENDING_STATUSES] } },
      orderBy: [{ due_date: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    });
    return records.map(mapRecord);
  }

  // B-SAN3-12a (§4.3) — CAS de estado do desvínculo: o WHERE carrega o status pendente E o title_id lido.
  async unlinkTitle(input: {
    readonly tenantId: string;
    readonly chequeId: string;
    readonly expectedTitleId: string;
    readonly updatedBy?: string;
  }): Promise<Cheque | undefined> {
    const updated = await this.client.cheque.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.chequeId,
        deleted_at: null,
        status: { in: [...CHEQUE_PENDING_STATUSES] },
        title_id: input.expectedTitleId,
      },
      data: compactRecord({ title_id: null, updated_by: input.updatedBy }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  private async attachEntry(
    tenantId: string,
    chequeId: string,
    expectedStatus: string,
    patch: { readonly cleared_entry_id?: string; readonly bounce_entry_id?: string },
    updatedBy?: string,
  ): Promise<Cheque | undefined> {
    const updated = await this.client.cheque.updateManyAndReturn({
      where: { tenant_id: tenantId, id: chequeId, status: expectedStatus, deleted_at: null },
      data: compactRecord({ ...patch, updated_by: updatedBy }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }
}

export class RlsPrismaChequeRepository implements ChequeRepository, ChequeTitleUnlinker {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateChequeInput): Promise<Cheque> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChequeRepository(tx).create(input));
  }
  list(input: ListChequeInput): Promise<ListChequeResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChequeRepository(tx).list(input));
  }
  findById(tenantId: string, chequeId: string): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).findById(tenantId, chequeId));
  }
  findByIdForUpdate(tenantId: string, chequeId: string): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).findByIdForUpdate(tenantId, chequeId));
  }
  update(input: UpdateChequeInput): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChequeRepository(tx).update(input));
  }
  softDelete(tenantId: string, chequeId: string, deletedBy?: string, guard?: ChequeTitleGuard): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).softDelete(tenantId, chequeId, deletedBy, guard));
  }
  transition(input: TransitionChequeInput): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChequeRepository(tx).transition(input));
  }
  attachClearingEntry(tenantId: string, chequeId: string, entryId: string, updatedBy?: string): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).attachClearingEntry(tenantId, chequeId, entryId, updatedBy));
  }
  attachBounceEntry(tenantId: string, chequeId: string, entryId: string, updatedBy?: string): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).attachBounceEntry(tenantId, chequeId, entryId, updatedBy));
  }
  findActiveByLinkedEntry(tenantId: string, entryId: string): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).findActiveByLinkedEntry(tenantId, entryId));
  }
  findPendingByTitle(tenantId: string, titleId: string): Promise<readonly Cheque[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChequeRepository(tx).findPendingByTitle(tenantId, titleId));
  }
  unlinkTitle(input: { readonly tenantId: string; readonly chequeId: string; readonly expectedTitleId: string; readonly updatedBy?: string }): Promise<Cheque | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChequeRepository(tx).unlinkTitle(input));
  }
}

export async function createPrismaChequeRepository(): Promise<RlsPrismaChequeRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaChequeRepository(prisma);
}

// B-SAN3-12a (A27) — `expectedTitleId` presente → `title_id = <lido>` ou `title_id IS NULL` no WHERE; sob READ COMMITTED o
// UPDATE que bloqueou re-avalia o predicado contra a tupla do vencedor e casa 0 linhas.
function titleCas(input: { readonly expectedTitleId?: string | null }): Prisma.ChequeWhereInput {
  if (!("expectedTitleId" in input) || input.expectedTitleId === undefined) return {};
  return { title_id: input.expectedTitleId };
}

function buildWhere(input: ListChequeInput): Prisma.ChequeWhereInput {
  const and: Prisma.ChequeWhereInput[] = [];
  if (input.accountId !== undefined) and.push({ account_id: input.accountId });
  if (input.titleId !== undefined) and.push({ title_id: input.titleId });
  if (input.direction !== undefined) and.push({ direction: input.direction });
  if (input.status !== undefined) and.push({ status: input.status });
  // B-SEG-FINANCEIRO-PATIO — recorte de pátio; cheque sem pátio fica de fora.
  if (input.yardIds !== undefined) and.push({ yard_id: { in: [...input.yardIds] } });
  if (input.missingSettlement) {
    and.push({ due_date: null, OR: [{ is_sight: false }, { is_sight: null }] });
  }

  return {
    tenant_id: input.tenantId,
    ...(input.includeDeleted ? {} : { deleted_at: null }),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly account_id: string;
  readonly title_id: string | null;
  readonly yard_id: string | null;
  readonly settlement_batch_id: string | null;
  readonly direction: string;
  readonly cheque_number: string;
  readonly bank: string;
  readonly amount: Prisma.Decimal;
  readonly currency: string;
  readonly due_date: Date | null;
  readonly is_sight: boolean | null;
  readonly status: string;
  readonly cleared_entry_id: string | null;
  readonly bounce_entry_id: string | null;
  readonly bounce_reason: string | null;
  readonly notes: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
}): Cheque {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    accountId: record.account_id,
    titleId: record.title_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    settlementBatchId: record.settlement_batch_id ?? undefined,
    direction: record.direction,
    chequeNumber: record.cheque_number,
    bank: record.bank,
    amount: Number(record.amount),
    currency: record.currency,
    dueDate: record.due_date ?? undefined,
    isSight: record.is_sight,
    status: record.status,
    clearedEntryId: record.cleared_entry_id ?? undefined,
    bounceEntryId: record.bounce_entry_id ?? undefined,
    bounceReason: record.bounce_reason ?? undefined,
    notes: record.notes ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at ?? undefined,
  };
}

// P2003 → FK composta inválida (conta inexistente/de outro tenant) → 400 invalid_account_reference (paridade
// com o serviço, que já valida a conta ANTES via accountReader; a FK é a rede final).
function translatePersistenceError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    // O adapter PostgreSQL pode guardar a constraint dentro de driverAdapterError, não em meta.target.
    // O texto do P2002 também contém os campos quando o driver não expõe target diretamente.
    const detail = `${JSON.stringify((error as { meta?: unknown }).meta) ?? ""} ${error instanceof Error ? error.message : ""}`;
    if (detail.includes("cheques_account_number_key") || ["tenant_id", "account_id", "cheque_number"].every((field) => detail.includes(field))) return chequeNumberExistsError();
  }
  if (isPrismaError(error, "P2003")) {
    const constraint = readPrismaConstraint(error);
    if (constraint === "cheques_tenant_id_title_id_fkey") return invalidTitleReferenceError();
    return invalidAccountReferenceError();
  }
  return error;
}

function readPrismaConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("meta" in error)) return undefined;
  const meta = (error as { readonly meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null || !("constraint" in meta)) return undefined;
  const constraint = (meta as { readonly constraint?: unknown }).constraint;
  return typeof constraint === "string" ? constraint : undefined;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
