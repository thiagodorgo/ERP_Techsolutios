import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import {
  assertChargeProcessInScope,
  assertChargeProcessInScopeInTx,
  defaultChargeProcessReader,
  type ChargeProcessReader,
} from "./charge.process-access.js";
import { getMemoryChargeRepositoryForTests } from "./charge.service.js";
import { ChargeError, type ChargeActorContext } from "./charge.types.js";
import { maskRawPanInFreeText } from "./card-number-mask.js";
import { parseOptionalUuid, parseRequiredUuid } from "./charge.validators.js";

export type ChargeComment = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly chargeId: string | null;
  readonly authorUserId: string;
  readonly authorName: string;
  readonly body: string;
  readonly alert: boolean;
  readonly createdAt: Date;
};

type CreateComment = Omit<ChargeComment, "id" | "authorName" | "createdAt">;

interface CommentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  chargeBelongsToProcess(tenantId: string, processId: string, chargeId: string): Promise<boolean>;
  list(tenantId: string, processId: string, chargeId?: string): Promise<readonly ChargeComment[]>;
  // B-LEG-M03-03r — `scopeActor`: o recorte de pátio do autor é decidido sob a trava do processo, antes do insert.
  create(input: CreateComment, scopeActor?: ChargeActorContext): Promise<ChargeComment>;
}

/** Identificadores do processo lido no servidor: escritos por inteiro num texto livre, nunca são tomados por cartão. */
export function ownProcessIdentifiers(process: unknown): readonly string[] {
  if (!process || typeof process !== "object") return [];
  const fields = process as Record<string, unknown>;
  return [fields.id, fields.vehiclePlate, fields.vehicleChassis, fields.vehicleRenavam,
    fields.engineNumber, fields.authorityCaseNumber].filter((value): value is string => typeof value === "string" && value.length > 0);
}

export function toChargeCommentDto(comment: ChargeComment, identifiers: readonly string[] = []) {
  return {
    id: comment.id,
    processId: comment.processId,
    chargeId: comment.chargeId,
    authorName: comment.authorName,
    body: maskRawPanInFreeText(comment.body, identifiers) ?? "",
    alert: comment.alert,
    createdAt: comment.createdAt.toISOString(),
  };
}

export class ChargeCommentsService {
  constructor(
    private readonly repository: CommentRepository,
    // B-LEG-M03-03r — o leitor do portão de pátio (o mesmo das demais rotas da cobrança); injetável para teste.
    private readonly getProcess: ChargeProcessReader = defaultChargeProcessReader,
  ) {}

  // B-LEG-M03-03r — portão de pátio dos métodos de ator: fora do recorte = processo de id desconhecido (404).
  private async assertProcessInScope(actor: ChargeActorContext, processId: string): Promise<readonly string[]> {
    return ownProcessIdentifiers(await assertChargeProcessInScope(actor, processId, this.getProcess, processNotFound));
  }

  async list(actor: ChargeActorContext, processIdValue: unknown, chargeIdValue?: unknown) {
    const processId = parseRequiredUuid(processIdValue, "processId");
    const identifiers = await this.assertProcessInScope(actor, processId); // recorte-patio-03r comments-list
    const chargeId = parseOptionalUuid(chargeIdValue, "chargeId");
    if (!(await this.repository.processExists(actor.tenantId, processId))) throw processNotFound();
    return (await this.repository.list(actor.tenantId, processId, chargeId)).map((comment) => toChargeCommentDto(comment, identifiers));
  }

  async create(actor: ChargeActorContext, processIdValue: unknown, bodyValue: unknown) {
    const processId = parseRequiredUuid(processIdValue, "processId");
    const identifiers = await this.assertProcessInScope(actor, processId); // recorte-patio-03r comments-create
    const body = typeof bodyValue === "object" && bodyValue !== null && !Array.isArray(bodyValue)
      ? bodyValue as Record<string, unknown> : {};
    const text = typeof body.body === "string" ? body.body.trim() : "";
    if (!text) throw new ChargeError(400, "CHARGE_INVALID", "required_field", "body is required.");
    if ([...text].length > 2000) throw new ChargeError(400, "CHARGE_INVALID", "field_too_long", "body exceeds 2000 characters.");
    if (body.alert !== undefined && typeof body.alert !== "boolean") {
      throw new ChargeError(400, "CHARGE_INVALID", "invalid_alert", "alert must be boolean.");
    }
    const chargeId = parseOptionalUuid(body.chargeId, "chargeId") ?? null;
    if (!(await this.repository.processExists(actor.tenantId, processId))) throw processNotFound();
    if (chargeId && !(await this.repository.chargeBelongsToProcess(actor.tenantId, processId, chargeId))) {
      throw new ChargeError(422, "CHARGE_INVALID", "comment_charge_mismatch", "Charge does not belong to this process.");
    }
    return toChargeCommentDto(await this.repository.create({
      tenantId: actor.tenantId,
      processId,
      chargeId,
      authorUserId: actor.userId,
      body: maskRawPanInFreeText(text, identifiers) ?? "",
      alert: body.alert === true,
    }, actor), identifiers);
  }
}

function processNotFound() {
  return new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

class MemoryCommentRepository implements CommentRepository {
  private readonly comments: ChargeComment[] = [];
  async processExists(tenantId: string, processId: string) {
    return (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId)) !== undefined;
  }
  async chargeBelongsToProcess(tenantId: string, processId: string, chargeId: string) {
    const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId });
    return charges.some((charge) => charge.id === chargeId);
  }
  async list(tenantId: string, processId: string, chargeId?: string) {
    return this.comments.filter((comment) => comment.tenantId === tenantId && comment.processId === processId && (!chargeId || comment.chargeId === chargeId));
  }
  async create(input: CreateComment) {
    const comment: ChargeComment = { ...input, id: randomUUID(), authorName: "Usuário", createdAt: new Date() };
    this.comments.push(comment);
    return comment;
  }
  reset() { this.comments.length = 0; }
}

export class PrismaCommentRepository implements CommentRepository {
  constructor(private readonly client: PrismaClient) {}
  async processExists(tenantId: string, processId: string) {
    return withTenantRls(this.client, tenantId, async (tx) =>
      (await tx.impoundProcess.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: processId } }, select: { id: true } })) !== null);
  }
  async chargeBelongsToProcess(tenantId: string, processId: string, chargeId: string) {
    return withTenantRls(this.client, tenantId, async (tx) =>
      (await tx.processCharge.findFirst({ where: { tenant_id: tenantId, process_id: processId, id: chargeId }, select: { id: true } })) !== null);
  }
  async list(tenantId: string, processId: string, chargeId?: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.processChargeComment.findMany({
        where: { tenant_id: tenantId, process_id: processId, ...(chargeId ? { charge_id: chargeId } : {}) },
        include: { author: { select: { name: true } } },
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
      });
      return rows.map((row) => ({ id: row.id, tenantId: row.tenant_id, processId: row.process_id,
        chargeId: row.charge_id, authorUserId: row.author_user_id, authorName: row.author.name,
        body: row.body, alert: row.alert, createdAt: row.created_at }));
    });
  }
  async create(input: CreateComment, scopeActor?: ChargeActorContext) {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // Recheck under the write transaction: a charge cannot be attached to a different process.
      // B-LEG-M03-03r — o processo é travado (FOR UPDATE, a mesma ordem dos atos de dinheiro) e o recorte de pátio
      // do autor é decidido nesta tx, antes do insert: movido ou revogado depois do portão = 404, nada gravado.
      const rows = await tx.$queryRaw<Array<{ yard_id: string | null; profile_id: string }>>`
        SELECT yard_id, profile_id FROM impound_processes
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
        FOR UPDATE
      `;
      const process = rows[0];
      if (!process) throw processNotFound();
      if (scopeActor) await assertChargeProcessInScopeInTx(tx as Prisma.TransactionClient, scopeActor, process, processNotFound); // recorte-patio-03r tx-comment
      if (input.chargeId) {
        const charge = await tx.processCharge.findFirst({ where: { tenant_id: input.tenantId, process_id: input.processId, id: input.chargeId }, select: { id: true } });
        if (!charge) throw new ChargeError(422, "CHARGE_INVALID", "comment_charge_mismatch", "Charge does not belong to this process.");
      }
      const row = await tx.processChargeComment.create({ data: { tenant_id: input.tenantId, process_id: input.processId,
        charge_id: input.chargeId, author_user_id: input.authorUserId, body: input.body, alert: input.alert },
        include: { author: { select: { name: true } } } });
      return { id: row.id, tenantId: row.tenant_id, processId: row.process_id, chargeId: row.charge_id,
        authorUserId: row.author_user_id, authorName: row.author.name, body: row.body, alert: row.alert, createdAt: row.created_at };
    });
  }
}

const memoryRepository = new MemoryCommentRepository();
let prismaService: Promise<ChargeCommentsService> | undefined;
export async function createDefaultChargeCommentsService(): Promise<ChargeCommentsService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new ChargeCommentsService(memoryRepository);
  prismaService ??= import("../../database/prisma.js").then(({ prisma }) => new ChargeCommentsService(new PrismaCommentRepository(prisma)));
  return prismaService;
}
export function resetChargeCommentsForTests() { memoryRepository.reset(); prismaService = undefined; }
// B-LEG-IMPRESSOS-F2c-srv — a porta de leitura dos comentários em memória para a tabela de itens do termo
// (charge.term-items.ts): o `list` do repositório acima, sem ator (quem chama já passou pelos portões do termo).
export function getMemoryChargeCommentListForTerm(): (tenantId: string, processId: string) => Promise<readonly ChargeComment[]> {
  return (tenantId, processId) => memoryRepository.list(tenantId, processId);
}
