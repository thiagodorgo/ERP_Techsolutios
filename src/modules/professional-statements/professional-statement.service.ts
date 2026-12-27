import { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { getMemoryOperatorProfileRepositoryForTests } from "../operator-profiles/operator-profile.service.js";
import {
  InMemoryProfessionalStatementRepository,
  clientActionConflictError,
  groupNotFoundError,
  operatorProfileNotFoundError,
  operatorProfileRequiredError,
  statementEntryLockedError,
  statementRetryError,
  type ProfessionalStatementRepository,
} from "./professional-statement.repository.js";
import type {
  CreateProfessionalStatementForSourceInput,
  CreateProfessionalStatementGroupInput,
  OperatorProfileLookup,
  ProfessionalStatementActorContext,
  ProfessionalStatementEntry,
  ProfessionalStatementSummary,
} from "./professional-statement.types.js";
import {
  PROFESSIONAL_STATEMENT_DIRECTIONS,
  PROFESSIONAL_STATEMENT_ENTRY_TYPES,
  PROFESSIONAL_STATEMENT_SOURCE_TYPES,
  ProfessionalStatementError,
} from "./professional-statement.types.js";
import {
  buildInstallmentPlan,
  parseAmount,
  parseCurrency,
  parseDirection,
  parseFilterToken,
  parseFirstDueDate,
  parseInstallmentTotal,
  parseLimit,
  parseOffset,
  parseOptionalClientActionId,
  parseOptionalFilterDate,
  parseRequiredDescription,
  parseRequiredUuid,
  roundMoney,
} from "./professional-statement.validators.js";

type RawRecord = Record<string, unknown>;

// RN-EXT-01 — chaves de campo FINANCEIRO no PATCH: qualquer uma presente trava com 409 (só description é
// editável). Cobre snake_case e camelCase.
const LOCKED_PATCH_FIELDS = [
  "amount",
  "entry_type",
  "entryType",
  "direction",
  "installment_total",
  "installmentTotal",
  "installment_number",
  "installmentNumber",
  "first_due_date",
  "firstDueDate",
  "due_date",
  "dueDate",
  "competencia",
  "source_type",
  "sourceType",
  "source_id",
  "sourceId",
  "currency",
  "operator_profile_id",
  "operatorProfileId",
  "status",
  "settled_at",
  "settledAt",
  "settlement_ref",
  "settlementRef",
] as const;

// Ω4C PR-07 — allowlists do caminho interno (constrange o efeito de origem: nunca tipo/direção/origem arbitrários).
const ENTRY_TYPE_ALLOWLIST = new Set<string>(PROFESSIONAL_STATEMENT_ENTRY_TYPES);
const DIRECTION_ALLOWLIST = new Set<string>(PROFESSIONAL_STATEMENT_DIRECTIONS);
const SOURCE_TYPE_ALLOWLIST = new Set<string>(PROFESSIONAL_STATEMENT_SOURCE_TYPES);

function assertAllowed(value: string, allowlist: ReadonlySet<string>, reason: string, field: string): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!allowlist.has(normalized)) {
    throw new ProfessionalStatementError(400, "PROFESSIONAL_STATEMENT_INVALID", reason, `${field} is invalid.`);
  }
  return normalized;
}

export type PreparedProfessionalStatementSourceEntry = {
  readonly entryType: string;
  readonly direction: string;
  readonly sourceType: string;
  readonly operatorProfileId: string;
  readonly sourceId: string;
  readonly installments: ReturnType<typeof buildInstallmentPlan>;
};

export function prepareProfessionalStatementSourceEntry(
  input: CreateProfessionalStatementForSourceInput,
): PreparedProfessionalStatementSourceEntry {
  const entryType = assertAllowed(input.entryType, ENTRY_TYPE_ALLOWLIST, "invalid_entry_type", "entry_type");
  const direction = assertAllowed(input.direction, DIRECTION_ALLOWLIST, "invalid_direction", "direction");
  const sourceType = assertAllowed(input.sourceType, SOURCE_TYPE_ALLOWLIST, "invalid_source_type", "source_type");
  // AJUSTE (source_type='manual') não passa por aqui — é o POST público. Origem exige um alvo real.
  if (sourceType === "manual") {
    throw new ProfessionalStatementError(
      400,
      "PROFESSIONAL_STATEMENT_INVALID",
      "invalid_source_type",
      "createForSource requires a real source_type (not manual).",
    );
  }
  const operatorProfileId = parseRequiredUuid(input.operatorProfileId, "operatorProfileId");
  const sourceId = parseRequiredUuid(input.sourceId, "sourceId");
  const totalAmount = parseAmount(input.amount);
  const installmentTotal = parseInstallmentTotal(input.installmentTotal);
  const firstDueDate = parseFirstDueDate(input.firstDueDate);
  const installments = buildInstallmentPlan(totalAmount, installmentTotal, firstDueDate);
  return {
    entryType,
    direction,
    sourceType,
    operatorProfileId,
    sourceId,
    installments,
  };
}

export async function createProfessionalStatementForSourceInRepository(
  repository: ProfessionalStatementRepository,
  operatorProfileLookup: (tenantId: string, operatorProfileId: string) => Promise<{ readonly fullName?: string } | undefined>,
  actor: ProfessionalStatementActorContext,
  input: CreateProfessionalStatementForSourceInput,
): Promise<ProfessionalStatementEntry[]> {
  const prepared = prepareProfessionalStatementSourceEntry(input);

  // Posse do profissional no tenant (defesa; o módulo-fonte já validou) → 404 cross-tenant.
  const professional = await operatorProfileLookup(actor.tenantId, prepared.operatorProfileId);
  if (!professional) {
    throw operatorProfileNotFoundError();
  }

  // Idempotência de origem: já existe débito ATIVO desta fonte → devolve o grupo existente (não duplica).
  const existing = await repository.findActiveBySource(actor.tenantId, prepared.sourceType, prepared.sourceId);
  if (existing.length > 0) {
    return existing;
  }

  return repository.createGroup({
    tenantId: actor.tenantId,
    operatorProfileId: prepared.operatorProfileId,
    groupId: randomUUID(),
    entryType: prepared.entryType,
    direction: prepared.direction,
    description: input.description,
    currency: "BRL",
    sourceType: prepared.sourceType,
    sourceId: prepared.sourceId,
    createdBy: actor.userId,
    updatedBy: actor.userId,
    installments: prepared.installments,
  });
}

// B-GRV-EXTRATO-AJUSTE-REENVIO — resultado do ajuste: `replayed` = o pedido já estava gravado e nada novo nasceu.
export type ProfessionalStatementAdjustmentResult = {
  readonly group: ProfessionalStatementEntry[];
  readonly replayed: boolean;
};

export type ProfessionalStatementLedgerResult = {
  readonly operatorProfileId: string;
  readonly professionalName: string | undefined;
  /** Se quem pede também pode lançar e retirar (ver o extrato não basta). */
  readonly manageable: boolean;
  readonly summary: ProfessionalStatementSummary;
  readonly items: readonly { readonly entry: ProfessionalStatementEntry; readonly runningBalance: number }[];
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export class ProfessionalStatementService {
  constructor(
    private readonly repository: ProfessionalStatementRepository,
    private readonly operatorProfileLookup: OperatorProfileLookup,
    private readonly resolveReach: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  private async resolveTarget(
    actor: ProfessionalStatementActorContext,
    operatorProfileId: string,
    notFound: typeof operatorProfileNotFoundError,
  ) {
    const professional = await this.operatorProfileLookup(actor.tenantId, operatorProfileId);
    if (!professional) throw notFound();
    const reach = await this.resolveReach({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      userIds: [professional.userId],
    });
    return {
      professional,
      actorScope: reach.actorScope,
      targetScope: reach.scopeOf(professional.userId),
      sameUser: isSamePerson(actor.userId, professional.userId),
    };
  }

  // EXT-03/EXT-05 — extrato de UM profissional. operatorProfileId OBRIGATÓRIO (400) + validado no tenant (404
  // cross-tenant). Saldo/runningBalance DERIVADOS server-side sobre o conjunto ATIVO ordenado; página fatiada.
  async getStatement(actor: ProfessionalStatementActorContext, query: RawRecord): Promise<ProfessionalStatementLedgerResult> {
    const rawOperatorProfileId = query.operator_profile_id ?? query.operatorProfileId;
    if (rawOperatorProfileId === undefined || rawOperatorProfileId === null || rawOperatorProfileId === "") {
      throw operatorProfileRequiredError();
    }
    const operatorProfileId = parseRequiredUuid(rawOperatorProfileId, "operatorProfileId");
    const { professional, actorScope, targetScope, sameUser } = await this.resolveTarget(actor, operatorProfileId, operatorProfileNotFoundError);
    if (!canReadUserTarget(actorScope, targetScope, sameUser)) throw operatorProfileNotFoundError(); // usuario-alvo=extrato-ler

    const limit = parseLimit(query.limit);
    const offset = parseOffset(query.offset);
    const ledger = await this.repository.findLedger({
      tenantId: actor.tenantId,
      operatorProfileId,
      entryType: parseFilterToken(query.entry_type ?? query.entryType),
      from: parseOptionalFilterDate(query.from ?? query.dueFrom, "from"),
      to: parseOptionalFilterDate(query.to ?? query.dueTo, "to"),
    });

    const { summary, itemsWithBalance } = deriveLedger(ledger);
    return {
      operatorProfileId,
      professionalName: professional.fullName,
      manageable: canManageUserTarget(actorScope, targetScope, sameUser),
      summary,
      items: itemsWithBalance.slice(offset, offset + limit),
      limit,
      offset,
      total: ledger.length,
    };
  }

  async getGroup(actor: ProfessionalStatementActorContext, groupId: string): Promise<ProfessionalStatementEntry[]> {
    return this.loadGroup(actor, groupId, "read");
  }

  private async loadGroup(
    actor: ProfessionalStatementActorContext,
    groupId: string,
    mode: "read" | "manage",
  ): Promise<ProfessionalStatementEntry[]> {
    const group = await this.repository.findGroup(actor.tenantId, parseRequiredUuid(groupId, "groupId"));
    const head = group[0];
    if (!head) throw groupNotFoundError();
    const { actorScope, targetScope, sameUser } = await this.resolveTarget(actor, head.operatorProfileId, groupNotFoundError);
    if (!canReadUserTarget(actorScope, targetScope, sameUser)) throw groupNotFoundError(); // usuario-alvo=extrato-grupo
    if (mode === "manage" && !canManageUserTarget(actorScope, targetScope, sameUser)) throw targetNotManageableError(); // usuario-alvo=extrato-grupo-gerir
    return group;
  }

  // D-Ω4C-EXTRATO-CREATE-SCOPE — o POST público cria SÓ adjustment (AJUSTE manual). damage/fine/remuneration
  // entram só por caminhos internos das integrações (PR-09/12/13/14/15). direction explícito (débito OU crédito).
  async createAdjustment(actor: ProfessionalStatementActorContext, body: RawRecord): Promise<ProfessionalStatementEntry[]> {
    return (await this.createAdjustmentOrReplay(actor, body)).group;
  }

  // B-GRV-EXTRATO-AJUSTE-REENVIO — reenviar o MESMO pedido (mesma client_action_id, pessoa e dados) devolve o ajuste já
  // gravado, sem outro desconto nem outro crédito. Reenvio e corrida usam um caminho só: o INSERT decide, pelo índice
  // único. Se colidir, a transação já se desfez; relê-se o dono da chave e responde-se 200 ou 409. As conferências
  // (permissão na rota, profissional na organização) valem antes, também para a repetição.
  async createAdjustmentOrReplay(actor: ProfessionalStatementActorContext, body: RawRecord): Promise<ProfessionalStatementAdjustmentResult> {
    const operatorProfileId = parseRequiredUuid(body.operator_profile_id ?? body.operatorProfileId, "operator_profile_id");
    const { actorScope, targetScope, sameUser } = await this.resolveTarget(actor, operatorProfileId, operatorProfileNotFoundError);
    if (!canReadUserTarget(actorScope, targetScope, sameUser)) throw operatorProfileNotFoundError(); // usuario-alvo=extrato-ajuste
    if (!canManageUserTarget(actorScope, targetScope, sameUser)) throw targetNotManageableError();

    const direction = parseDirection(body.direction);
    const description = parseRequiredDescription(body.description);
    const totalAmount = parseAmount(body.amount);
    const installmentTotal = parseInstallmentTotal(body.installment_total ?? body.installmentTotal);
    const firstDueDate = parseFirstDueDate(body.first_due_date ?? body.firstDueDate);
    const currency = parseCurrency(body.currency);
    const installments = buildInstallmentPlan(totalAmount, installmentTotal, firstDueDate);

    const input: CreateProfessionalStatementGroupInput = {
      tenantId: actor.tenantId,
      operatorProfileId,
      groupId: randomUUID(),
      entryType: "adjustment",
      direction,
      description,
      currency,
      // AJUSTE manual: source_type='manual', source_id NULL (sempre livre da idempotência de origem — EXT-06).
      sourceType: "manual",
      clientActionId: parseOptionalClientActionId(body.client_action_id ?? body.clientActionId),
      createdBy: actor.userId,
      updatedBy: actor.userId,
      installments,
    };

    try {
      return { group: await this.repository.createGroup(input), replayed: false };
    } catch (error) {
      if (input.clientActionId === undefined || !isSourceAlreadyLaunched(error)) throw error;
      const holder = await this.repository.findActiveByClientAction(actor.tenantId, input.clientActionId);
      if (holder.length === 0) throw statementRetryError();
      if (!isSameAdjustment(holder, input)) throw clientActionConflictError();
      return { group: holder, replayed: true };
    }
  }

  // Ω4C PR-07 (D-Ω4C-MULSEG-STATEMENT-API) — caminho INTERNO das integrações (realiza a reserva
  // D-Ω4C-EXTRATO-CREATE-SCOPE). É um efeito de domínio service→service, NÃO a rota pública POST — logo NÃO
  // exige `professional_statements:create` do usuário (mandato §6; espelha o next-due do PR-06 que não exige
  // `notifications:create`). É TIPADO/CONSTRANGIDO: entryType/direction/sourceType vêm do allowlist (a multa
  // passa fine/debit/fine), amount é o valor REAL da fonte (parseAmount → Decimal(12,2) > 0, nunca fabricado),
  // e o efeito é single-profissional (zero fan-out). Idempotente por ORIGEM: reprocessar a MESMA fonte devolve o
  // grupo existente (pré-check findActiveBySource — garante idempotência no InMemory E no Prisma; o índice
  // parcial da 20260823000000 é o backstop DURO no Prisma → P2002 → 409 source_already_launched).
  async createForSource(
    actor: ProfessionalStatementActorContext,
    input: CreateProfessionalStatementForSourceInput,
  ): Promise<ProfessionalStatementEntry[]> {
    return createProfessionalStatementForSourceInRepository(
      this.repository,
      this.operatorProfileLookup,
      actor,
      input,
    );
  }

  // Ω4C PR-07 — desfazer o lançamento por ORIGEM (RN-MUL-01/RN-EXT-01). Sem débito ativo da fonte → no-op
  // idempotente ([]). Com ≥ 1 parcela liquidada (settled) → 409 statement_entry_locked (não se desfaz atribuição
  // já liquidada; reversão só por AJUSTE compensatório). Caso contrário soft-deleta o grupo inteiro atomicamente.
  async removeForSource(
    actor: ProfessionalStatementActorContext,
    sourceType: string,
    sourceId: string,
  ): Promise<ProfessionalStatementEntry[]> {
    const normalizedSourceId = parseRequiredUuid(sourceId, "sourceId");
    const group = await this.repository.findActiveBySource(actor.tenantId, sourceType, normalizedSourceId);
    if (group.length === 0) {
      return [];
    }
    if (group.some((entry) => entry.status === "settled")) {
      throw statementEntryLockedError();
    }
    const removed = await this.repository.softDeleteGroup(actor.tenantId, group[0]!.groupId, actor.userId);
    return removed ?? [];
  }

  // Ω4C PR-07 — parcelas ATIVAS por origem (badge/derivação de disposição + guarda either/or). Vazio = sem débito.
  async findActiveBySource(
    actor: ProfessionalStatementActorContext,
    sourceType: string,
    sourceId: string,
  ): Promise<ProfessionalStatementEntry[]> {
    return this.repository.findActiveBySource(actor.tenantId, sourceType, parseRequiredUuid(sourceId, "sourceId"));
  }

  // RN-EXT-01(a) — só description é editável. Qualquer campo financeiro no corpo → 409 statement_entry_locked.
  async updateGroupDescription(actor: ProfessionalStatementActorContext, groupId: string, body: RawRecord): Promise<ProfessionalStatementEntry[]> {
    const normalizedGroupId = parseRequiredUuid(groupId, "groupId");
    if (LOCKED_PATCH_FIELDS.some((field) => body[field] !== undefined)) {
      throw statementEntryLockedError();
    }
    const description = parseRequiredDescription(body.description);
    await this.loadGroup(actor, normalizedGroupId, "manage");
    const updated = await this.repository.updateGroupDescription(actor.tenantId, normalizedGroupId, description, actor.userId);
    if (!updated) {
      throw groupNotFoundError();
    }
    return updated;
  }

  // RN-EXT-01(b) — DELETE (soft, "retirar do extrato"): permitido só se NENHUMA parcela do grupo estiver
  // settled; com ≥ 1 settled → 409. Soft-deleta o grupo inteiro atomicamente (withTenantRls tx no Prisma).
  async removeGroup(actor: ProfessionalStatementActorContext, groupId: string): Promise<ProfessionalStatementEntry[]> {
    const normalizedGroupId = parseRequiredUuid(groupId, "groupId");
    const group = await this.loadGroup(actor, normalizedGroupId, "manage");
    if (group.some((entry) => entry.status === "settled")) {
      throw statementEntryLockedError();
    }
    const removed = await this.repository.softDeleteGroup(actor.tenantId, normalizedGroupId, actor.userId);
    if (!removed) {
      throw groupNotFoundError();
    }
    return removed;
  }
}

function targetNotManageableError(): ProfessionalStatementError {
  return new ProfessionalStatementError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
}

// Colisão de índice único, na forma que o repositório devolve. No AJUSTE (sem origem) só pode ser a da chave do pedido.
function isSourceAlreadyLaunched(error: unknown): boolean {
  return error instanceof ProfessionalStatementError && error.reason === "source_already_launched";
}

// O pedido repetido é o MESMO? Mesma pessoa, mesmo cabeçalho e, parcela a parcela, mesmo valor (em centavos) e vencimento
// do plano recém-calculado. Autor ausente nunca é igual. Qualquer diferença é recusa: na dúvida, não devolve nada.
function isSameAdjustment(holder: readonly ProfessionalStatementEntry[], input: CreateProfessionalStatementGroupInput): boolean {
  const head = holder[0]!;
  return (
    input.createdBy !== undefined &&
    head.createdBy === input.createdBy &&
    head.operatorProfileId === input.operatorProfileId &&
    head.direction === input.direction &&
    head.description === input.description &&
    head.currency === input.currency &&
    holder.length === input.installments.length &&
    input.installments.every((installment, index) => {
      const saved = holder[index]!;
      return (
        Math.round(saved.amount * 100) === Math.round(installment.amount * 100) &&
        saved.dueDate.getTime() === installment.dueDate.getTime()
      );
    })
  );
}

// EXT-05 — Saldo = Σcredit − Σdebit (DERIVADO). runningBalance acumula (credit:+ / debit:−) na ordem asc por
// due_date; parcela cancelled não move o saldo (defensivo — cancelled não é alcançável no PR-03). Tudo em 2 casas.
function deriveLedger(entries: readonly ProfessionalStatementEntry[]): {
  summary: ProfessionalStatementSummary;
  itemsWithBalance: { entry: ProfessionalStatementEntry; runningBalance: number }[];
} {
  let running = 0;
  let totalDebits = 0;
  let totalCredits = 0;
  const itemsWithBalance = entries.map((entry) => {
    if (entry.status !== "cancelled") {
      if (entry.direction === "credit") {
        running = roundMoney(running + entry.amount);
        totalCredits = roundMoney(totalCredits + entry.amount);
      } else {
        running = roundMoney(running - entry.amount);
        totalDebits = roundMoney(totalDebits + entry.amount);
      }
    }
    return { entry, runningBalance: running };
  });
  return {
    summary: {
      currentBalance: roundMoney(totalCredits - totalDebits),
      totalDebits,
      totalCredits,
      count: entries.length,
    },
    itemsWithBalance,
  };
}

const memoryRepository = new InMemoryProfessionalStatementRepository();
// Lookup InMemory: consulta o repositório InMemory de Profissionais (mesmo singleton do módulo operator-profiles);
// O usuário vinculado serve à conferência de alcance. O nome é o único rótulo exposto.
const memoryOperatorProfileLookup: OperatorProfileLookup = async (tenantId, operatorProfileId) => {
  const profile = await getMemoryOperatorProfileRepositoryForTests().findById(tenantId, operatorProfileId);
  return profile ? { userId: profile.userId, fullName: profile.fullName } : undefined;
};
let defaultServicePromise: Promise<ProfessionalStatementService> | undefined;

export function createMemoryProfessionalStatementService(): ProfessionalStatementService {
  return new ProfessionalStatementService(memoryRepository, memoryOperatorProfileLookup);
}

export function getMemoryProfessionalStatementRepositoryForTests(): InMemoryProfessionalStatementRepository {
  return memoryRepository;
}

export async function createDefaultProfessionalStatementService(): Promise<ProfessionalStatementService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryProfessionalStatementService();
  }
  defaultServicePromise ??= createPrismaProfessionalStatementService();
  return defaultServicePromise;
}

export function resetProfessionalStatementRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaProfessionalStatementService(): Promise<ProfessionalStatementService> {
  const { createPrismaProfessionalStatementRepository, createPrismaOperatorProfileLookup } = await import(
    "./professional-statement-prisma.repository.js"
  );
  const [repository, lookup] = await Promise.all([
    createPrismaProfessionalStatementRepository(),
    createPrismaOperatorProfileLookup(),
  ]);
  return new ProfessionalStatementService(repository, lookup);
}
