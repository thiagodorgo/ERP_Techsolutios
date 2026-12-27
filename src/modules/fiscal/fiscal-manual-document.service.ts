import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import { isTransientDbError } from "../../database/transient-db-error.js";
import { PrismaFiscalDocumentRepository } from "./fiscal-document-prisma.repository.js";
import { AllowMemoryFiscalYardAuthorizer, getMemoryFiscalDocumentRepositoryForTests } from "./fiscal-document.service.js";
import { PrismaFiscalManualDocumentRepository } from "./fiscal-manual-document-prisma.repository.js";
import {
  InMemoryFiscalManualDocumentRepository,
  type FiscalManualDocumentRepository,
  type ManualFiscalProcess,
} from "./fiscal-manual-document.repository.js";
import { FiscalManualDocumentError, type FiscalManualDocumentAuthorization } from "./fiscal-manual-document.types.js";
import { parseFiscalManualRegistration, parseFiscalManualVoid } from "./fiscal-manual-document.validators.js";
import { systemFiscalClock, type FiscalClock } from "./fiscal-prisma.repository.js";
import {
  AllowMemoryFiscalOrgAuthorizer,
  PrismaFiscalOrgAuthorizer,
  PrismaFiscalYardAuthorizer,
  type FiscalOrgAuthorizer,
  type FiscalYardAuthorizer,
} from "./fiscal.service.js";
import type { FiscalActor } from "./fiscal.types.js";

type ProcessLoader = (tenantId: string, processId: string) => Promise<Pick<ManualFiscalProcess, "yardId" | "status"> | undefined>;
type NotFound = "process_not_found" | "document_not_found";

export class FiscalManualDocumentService {
  constructor(
    private readonly documents: FiscalManualDocumentRepository,
    private readonly loadProcessContext: ProcessLoader,
    private readonly yardAuthorizer: Pick<FiscalYardAuthorizer, "assertAccess">,
    private readonly orgAuthorizer: FiscalOrgAuthorizer,
    private readonly clock: FiscalClock = systemFiscalClock,
  ) {}

  async register(actor: FiscalActor, processId: string, body: unknown) {
    const authorization = this.authorization(actor, "process_not_found");
    await this.assertProcessScope(actor, processId, authorization, "process_not_found");
    const input = parseFiscalManualRegistration(this.actionContext(actor, processId), body);
    return this.write(() => this.documents.register(input, authorization));
  }

  async listForProcess(actor: FiscalActor, processId: string) {
    const authorization = this.authorization(actor, "process_not_found");
    await this.assertProcessScope(actor, processId, authorization, "process_not_found");
    return this.documents.listByProcess(actor.tenantId, processId, { actorId: actor.userId, authorization });
  }

  async void(actor: FiscalActor, processId: string, documentId: string, body: unknown) {
    const notFound = "document_not_found";
    if (!UUID_PATTERN.test(documentId)) throw new FiscalManualDocumentError(404, notFound);
    const authorization = this.authorization(actor, notFound);
    await this.assertProcessScope(actor, processId, authorization, notFound);
    if (!await this.documents.findById(actor.tenantId, processId, documentId)) {
      throw new FiscalManualDocumentError(404, notFound);
    }
    const input = parseFiscalManualVoid({ ...this.actionContext(actor, processId), documentId }, body);
    return this.write(() => this.documents.void(input, authorization));
  }

  async attachmentTarget(actor: FiscalActor, documentId: string, expectedProcessId?: string) {
    const notFound = "document_not_found";
    if (!UUID_PATTERN.test(documentId)) throw new FiscalManualDocumentError(404, notFound);
    const note = await this.documents.findAttachmentTarget(actor.tenantId, documentId);
    if (!note || (expectedProcessId !== undefined && note.processId !== expectedProcessId)) {
      throw new FiscalManualDocumentError(404, notFound);
    }
    await this.assertProcessScope(actor, note.processId, this.authorization(actor, notFound), notFound);
    return note;
  }

  private actionContext(actor: FiscalActor, processId: string) {
    return { tenantId: actor.tenantId, actorId: actor.userId, processId, now: this.clock() };
  }

  private async assertProcessScope(
    actor: FiscalActor, processId: string, authorization: FiscalManualDocumentAuthorization, notFound: NotFound,
  ): Promise<void> {
    if (!UUID_PATTERN.test(processId)) throw new FiscalManualDocumentError(404, notFound);
    const process = await this.loadProcessContext(actor.tenantId, processId);
    if (!process) throw new FiscalManualDocumentError(404, notFound);
    await authorization.authorize({
      tenantId: actor.tenantId, actorId: actor.userId, processId, yardId: process.yardId,
    });
    if (process.yardId === null) throw new FiscalManualDocumentError(422, "yard_required");
  }

  private authorization(actor: FiscalActor, notFound: NotFound): FiscalManualDocumentAuthorization {
    return {
      authorize: async ({ yardId }, tx?: Prisma.TransactionClient) => {
        try {
          if (yardId === null) await this.orgAuthorizer.assertOrganizationWide(actor, tx);
          else await this.yardAuthorizer.assertAccess(actor, yardId, tx);
        } catch {
          // A mesma resposta vale para a primeira leitura e para o alcance relido sob a trava.
          throw new FiscalManualDocumentError(404, notFound);
        }
      },
    };
  }

  private async write<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof FiscalManualDocumentError) throw error;
      // Uma falha de escrita pode conter dados da nota na mensagem do driver.
      // A rota devolve um erro fixo depois do rollback, sem registrar esses dados.
      throw new FiscalManualDocumentPersistenceError(isTransientDbError(error));
    }
  }
}

class FiscalManualDocumentPersistenceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly reason = "manual_document_write_failed";

  constructor(transient: boolean) {
    super("Could not save the manual fiscal document.");
    this.statusCode = transient ? 503 : 500;
    this.code = transient ? "SERVICE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR";
  }
}

export function createPrismaFiscalManualDocumentService(prisma: PrismaClient): FiscalManualDocumentService {
  const processes = new PrismaFiscalDocumentRepository(prisma);
  return new FiscalManualDocumentService(
    new PrismaFiscalManualDocumentRepository(prisma),
    (tenantId, processId) => processes.loadProcessContext(tenantId, processId),
    new PrismaFiscalYardAuthorizer(prisma),
    new PrismaFiscalOrgAuthorizer(prisma),
  );
}

let service: Promise<FiscalManualDocumentService> | undefined;

export function createDefaultFiscalManualDocumentService(): Promise<FiscalManualDocumentService> {
  service ??= env.CORE_SAAS_PERSISTENCE === "prisma"
    ? import("../../database/prisma.js").then(({ prisma }) => createPrismaFiscalManualDocumentService(prisma))
    : createMemoryFiscalManualDocumentService();
  return service;
}

async function loadMemoryProcess(tenantId: string, processId: string) {
  const { getMemoryImpoundRepositoryForTests } = await import("../impound/impound.service.js");
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  return process && { id: process.id, tenantId, yardId: process.yardId ?? null, status: process.status };
}

const memoryDocuments = new InMemoryFiscalManualDocumentRepository({
  loadProcess: loadMemoryProcess,
  issuedUsesAccessKey: (tenantId, key) => getMemoryFiscalDocumentRepositoryForTests().hasActiveAccessKey(tenantId, key),
});

export function getMemoryFiscalManualDocumentRepository() {
  return memoryDocuments;
}

async function createMemoryFiscalManualDocumentService(): Promise<FiscalManualDocumentService> {
  return new FiscalManualDocumentService(
    memoryDocuments,
    loadMemoryProcess,
    new AllowMemoryFiscalYardAuthorizer(),
    new AllowMemoryFiscalOrgAuthorizer(),
  );
}
