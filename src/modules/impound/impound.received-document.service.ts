import { deriveBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "./impound.service.js";
import { InMemoryReceivedDocumentRepository, type ReceivedDocumentRepository } from "./impound.received-document.repository.js";
import { ReceivedDocumentError, type ImpoundReceivedDocument } from "./impound.received-document.types.js";
import type { ImpoundActorContext } from "./impound.types.js";

type RawRecord = Record<string, unknown>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
// Piso das datas aceitas (a carga do sistema anterior tem datas lixo como 0000/1899 — elas vão para a área de espera,
// nunca para cá).
const MIN_BUSINESS_DATE = "1990-01-01";
export const RECEIVED_DOCUMENT_DESCRIPTION_MAX = 1000;
export const RECEIVED_DOCUMENT_SENDER_MAX = 200;
export const RECEIVED_DOCUMENT_REASON_MAX = 500;

// B-LEG-M01-08 — ofícios recebidos por processo. Ler sob impound:read; registrar e anular sob impound:notify (o ofício
// faz parte do rito de notificação/comunicação com órgãos — mesmo eixo da emissão/dispensa). A organização vem SEMPRE
// do ator autenticado; o processo de outra organização responde 404.
export class ReceivedDocumentService {
  constructor(
    private readonly repository: ReceivedDocumentRepository,
    private readonly today: () => string = () => deriveBusinessDate(new Date()),
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly processGate?: Pick<ImpoundService, "get">,
  ) {}

  todayBusinessDate(): string {
    return this.today();
  }

  async list(actor: ImpoundActorContext, processId: string, includeVoided: boolean): Promise<readonly ImpoundReceivedDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    return this.repository.listForProcess(actor.tenantId, validProcessId, includeVoided);
  }

  // Usado pelo módulo de anexos para provar a posse do ofício (404 fora da organização ou do pátio do ator).
  async get(actor: ImpoundActorContext, documentId: string): Promise<ImpoundReceivedDocument> {
    const validId = parseUuid(documentId, "documentId");
    const notFound = () => new ReceivedDocumentError(404, "RECEIVED_DOCUMENT_NOT_FOUND", "received_document_not_found", "Received document was not found.");
    const document = await this.repository.findById(actor.tenantId, validId);
    if (!document) throw notFound();
    try {
      // O ofício de processo fora do pátio/autoridade do ator é igual ao ausente (404 sem oráculo).
      await this.requireProcess(actor, document.processId); // segrecorte:F11 predicate
    } catch (error) {
      if (error instanceof ReceivedDocumentError && error.statusCode === 404) throw notFound();
      throw error;
    }
    return document;
  }

  async create(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundReceivedDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const today = this.today();
    const receivedOn = parseBusinessDay(body.receivedOn ?? body.received_on, "receivedOn");
    if (receivedOn > today) {
      throw new ReceivedDocumentError(422, "RECEIVED_DOCUMENT_INVALID", "received_on_in_future", "receivedOn cannot be after today.");
    }
    const responseRaw = body.responseDueOn ?? body.response_due_on;
    const responseDueOn = responseRaw === undefined || responseRaw === null || responseRaw === "" ? undefined : parseBusinessDay(responseRaw, "responseDueOn");
    if (responseDueOn !== undefined && responseDueOn < receivedOn) {
      throw new ReceivedDocumentError(422, "RECEIVED_DOCUMENT_INVALID", "response_before_received", "responseDueOn cannot be before receivedOn.");
    }
    return this.repository.create({
      tenantId: actor.tenantId,
      processId: validProcessId,
      receivedOn,
      description: requiredText(body.description, "description", RECEIVED_DOCUMENT_DESCRIPTION_MAX),
      sender: optionalText(body.sender, "sender", RECEIVED_DOCUMENT_SENDER_MAX),
      responseDueOn,
      createdBy: actor.userId,
    });
  }

  async voidDocument(actor: ImpoundActorContext, processId: string, documentId: string, body: RawRecord): Promise<ImpoundReceivedDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validId = parseUuid(documentId, "documentId");
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      throw new ReceivedDocumentError(422, "RECEIVED_DOCUMENT_INVALID", "reason_required", "Voiding a received document requires a reason.");
    }
    if (reason.length > RECEIVED_DOCUMENT_REASON_MAX) {
      throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "field_too_long", `reason must be at most ${RECEIVED_DOCUMENT_REASON_MAX} characters.`);
    }
    return this.repository.voidDocument({
      tenantId: actor.tenantId,
      processId: validProcessId,
      documentId: validId,
      reason,
      voidedBy: actor.userId,
      voidedAt: new Date(),
    });
  }

  // B-SEG-RECORTE-PATIO (F06) — portão das rotas de ofício: organização + pátio/autoridade do ator, pelo mesmo
  // `ImpoundService.get` do processo. Sem leitor de escopo falha fechada (503) antes de qualquer consulta.
  private async requireProcess(actor: ImpoundActorContext, processId: string): Promise<string> {
    if (!this.accessScopes || !this.processGate) {
      throw new ReceivedDocumentError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const validProcessId = parseUuid(processId, "processId");
    try {
      await this.processGate.get(actor, validProcessId); // segrecorte:F06 predicate
    } catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404) {
        throw new ReceivedDocumentError(404, "IMPOUND_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      }
      throw error;
    }
    return validProcessId;
  }
}

function parseUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!uuidPattern.test(normalized)) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

// Dia de calendário AAAA-MM-DD real (2026-02-30 é recusado: a ida e volta pelo calendário tem de bater).
export function parseBusinessDay(value: unknown, field: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!DATE_ONLY.test(raw)) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "invalid_date", `${field} must be a date in the format YYYY-MM-DD.`);
  }
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw || raw < MIN_BUSINESS_DATE) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "invalid_date", `${field} must be a valid calendar date.`);
  }
  return raw;
}

function requiredText(value: unknown, field: string, max: number): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > max) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "field_too_long", `${field} must be at most ${max} characters.`);
  }
  return normalized;
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > max) {
    throw new ReceivedDocumentError(400, "RECEIVED_DOCUMENT_INVALID", "field_too_long", `${field} must be at most ${max} characters.`);
  }
  return normalized;
}

// ── runtime (memória × Prisma), espelha impound.notifications.service.ts ────────────────────────────────────
const memoryRepository = new InMemoryReceivedDocumentRepository(getMemoryImpoundRepositoryForTests());
let defaultServicePromise: Promise<ReceivedDocumentService> | undefined;

export function createMemoryReceivedDocumentService(): ReceivedDocumentService {
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const processGate = new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopeReader);
  return new ReceivedDocumentService(memoryRepository, undefined, scopeReader, processGate);
}

export function getMemoryReceivedDocumentRepositoryForTests(): InMemoryReceivedDocumentRepository {
  return memoryRepository;
}

export async function createDefaultReceivedDocumentService(): Promise<ReceivedDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryReceivedDocumentService();
  }
  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaReceivedDocumentService(prisma));
  return defaultServicePromise;
}

export async function buildPrismaReceivedDocumentService(client: import("@prisma/client").PrismaClient): Promise<ReceivedDocumentService> {
  const [{ RlsPrismaReceivedDocumentRepository }, { RlsPrismaImpoundRepository }, { RlsPrismaBranchRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./impound.received-document-prisma.repository.js"),
    import("./impound-prisma.repository.js"),
    import("../branches/branch-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F06 wire
  const processGate = new ImpoundService(new RlsPrismaImpoundRepository(client), undefined, scopeReader, undefined, undefined, new RlsPrismaBranchRepository(client));
  return new ReceivedDocumentService(new RlsPrismaReceivedDocumentRepository(client), undefined, scopeReader, processGate);
}

export function resetReceivedDocumentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}
