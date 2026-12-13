import { env } from "../../config/env.js";
import type { ImpoundProcess } from "../impound/impound.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { ReleaseRepository } from "../release/release.repository.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import type { PartyRepository } from "./party.repository.js";
import { getMemoryPartyRepositoryForTests } from "./party.service.js";
import { PartyError, type Party, type PartyActor, type PartyDataAccess } from "./party.types.js";
import { uuid } from "./party.validators.js";
import { assertDocumentAllowed, buildExitDocumentPayload, toPrintRecord } from "./process-document.js";
import { InMemoryProcessDocumentPrintRepository, type ProcessDocumentPrintRepository } from "./process-document.repository.js";
import { parsePrintListQuery, requirePartyId } from "./process-document.validators.js";
import {
  EXIT_DOCUMENT_ACCESS_PURPOSE,
  type ExitDocumentPayload,
  type ExitDocumentType,
  type ListProcessDocumentPrintsResult,
  type ProcessDocumentPrint,
} from "./process-document.types.js";
import type { ProcessPartyRoleRepository } from "./process-party.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "./process-party.service.js";
import type { ProcessPartyRole } from "./process-party.types.js";

type Raw = Record<string, unknown>;

// Papel do processo que alimenta cada termo (a Autorização de Transporte vem do cadastro de
// transportadores autorizados do M08-07, não de um papel — §3.4 do plano).
const ROLE_FOR_DOCUMENT: Record<ExitDocumentType, string | null> = {
  TRANSPORT_AUTHORIZATION: null,
  DRIVER_TERM: "DRIVER",
  REPAIR_SHOP_TERM: "REPAIR_SHOP_CONTACT",
};

// B-LEG-M08-06 — serviço dos documentos de saída. O backend é a AUTORIDADE: permissão, estado do
// processo, existência da pessoa/papel e a máscara de dado pessoal são decididos aqui, nunca na tela.
// O registro de impressão é FAIL-CLOSED: não existe caminho que registre sem conferir as guardas,
// nem que confira e não registre (§3.5).
export class ProcessDocumentService {
  constructor(
    private readonly prints: ProcessDocumentPrintRepository,
    private readonly roles: ProcessPartyRoleRepository,
    private readonly parties: PartyRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById">,
    private readonly releases: Pick<ReleaseRepository, "getActiveReleaseView">,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly processGate?: Pick<ImpoundService, "get">,
  ) {}

  // GET /impound-processes/:id/exit-documents/:documentType
  async issue(
    actor: PartyActor,
    processId: string,
    documentType: ExitDocumentType,
    query: Raw,
  ): Promise<ExitDocumentPayload> {
    const resolution = await this.resolve(actor, processId, documentType, query);
    if (resolution.personal) {
      await this.logPersonalAccess(actor, resolution.party.id);
    }
    return buildExitDocumentPayload({
      process: resolution.process,
      documentType,
      party: resolution.party,
      role: resolution.role,
      release: resolution.release,
      personal: resolution.personal,
      issuedAt: new Date(),
    });
  }

  // POST /impound-processes/:id/exit-documents/:documentType/prints — re-executa TODAS as guardas do
  // GET e só então faz UM insert. A tela chama esta rota ANTES de window.print(): sem 201 não imprime.
  async registerPrint(
    actor: PartyActor,
    processId: string,
    documentType: ExitDocumentType,
    body: Raw,
  ): Promise<ProcessDocumentPrint> {
    const resolution = await this.resolve(actor, processId, documentType, body);
    const record = toPrintRecord({
      tenantId: actor.tenantId,
      processId: resolution.process.id,
      documentType,
      partyId: resolution.party.id,
      role: resolution.role,
      withPersonalData: resolution.personal,
      printedBy: actor.userId,
    });
    // NG-1 (junta do PR #828): a impressão e a trilha de acesso a dado pessoal nascem na MESMA
    // transação — se a trilha falhar, a resposta é erro e a impressão não fica.
    if (resolution.personal) {
      return this.prints.createWithAccessLog(record, this.personalAccessInput(actor, resolution.party.id));
    }
    return this.prints.create(record);
  }

  // GET /impound-processes/:id/exit-documents/prints — só impound:read; a resposta não traz dado
  // pessoal nem nome de usuário (a lista é trilha de auditoria, não cadastro).
  async listPrints(
    actor: PartyActor,
    processId: string,
    query: Raw,
  ): Promise<{ result: ListProcessDocumentPrintsResult; limit: number }> {
    const process = await this.requireProcess(actor, processId); // segrecorte:F04b:document predicate
    const { limit, before } = parsePrintListQuery(query);
    const result = await this.prints.listByProcess({
      tenantId: actor.tenantId,
      processId: process.id,
      limit,
      before,
    });
    return { result, limit };
  }

  private async resolve(
    actor: PartyActor,
    processId: string,
    documentType: ExitDocumentType,
    source: Raw,
  ): Promise<{
    process: ImpoundProcess;
    party: Party;
    role: ProcessPartyRole | null;
    release: Awaited<ReturnType<ReleaseRepository["getActiveReleaseView"]>>;
    personal: boolean;
  }> {
    const process = await this.requireProcess(actor, processId);
    assertDocumentAllowed(process, documentType);
    const requestedPartyId = readPartyId(source);
    const personal = actor.permissions.includes("parties:read_personal");
    const wantedRole = ROLE_FOR_DOCUMENT[documentType];

    if (wantedRole === null) {
      // Autorização de Transporte: a pessoa vem do cadastro de transportadores autorizados (M08-07).
      const partyId = requirePartyId(documentType, requestedPartyId);
      const party = await this.parties.findById(actor.tenantId, partyId);
      if (!party) throw notFound();
      assertAuthorizedTransporter(party);
      const role = await this.findActiveRole(actor.tenantId, process.id, "TRANSPORTER", party.id);
      return { process, party, role, release: undefined, personal };
    }

    const role = await this.requireActiveRole(actor.tenantId, process.id, wantedRole, requestedPartyId);
    const party = await this.parties.findById(actor.tenantId, role.partyId);
    if (!party) throw notFound();
    if (documentType === "REPAIR_SHOP_TERM") {
      // Termo da Oficina sem documento do responsável não sai (o velho exigia a oficina identificada).
      if (role.snapshot.documentType === "NONE") {
        throw new PartyError(
          422,
          "REPAIR_SHOP_DOCUMENT_REQUIRED",
          "repair_shop_document_required",
          "The repair shop contact has no document recorded, so the term cannot be issued.",
        );
      }
      const release = await this.releases.getActiveReleaseView(actor.tenantId, process.id);
      return { process, party, role, release, personal };
    }
    return { process, party, role, release: undefined, personal };
  }

  // Processo inexistente OU de outra organização ⇒ 404 (nunca 403, para não revelar existência).
  private async requireProcess(actor: PartyActor, processId: string): Promise<ImpoundProcess> {
    const normalizedId = uuid(processId, "processId");
    if (env.CORE_SAAS_PERSISTENCE === "prisma" && !this.accessScopes) {
      throw new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    if (this.processGate) {
      try {
        return await this.processGate.get(actor, normalizedId);
      } catch (error) {
        if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404) throw notFound();
        throw error;
      }
    }
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      throw new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) throw notFound();
    return process;
  }

  // Havendo mais de um papel ativo do mesmo tipo, vale o registrado por último (o retrato anterior
  // permanece íntegro para auditoria; encerrar e registrar é o caminho de correção do M08-03).
  private async findActiveRole(
    tenantId: string,
    processId: string,
    role: string,
    partyId?: string,
  ): Promise<ProcessPartyRole | null> {
    const rows = await this.roles.findActiveByRole(tenantId, processId, role);
    const candidates = partyId ? rows.filter((row) => row.partyId === partyId) : rows;
    if (candidates.length === 0) return null;
    return newestRole(candidates);
  }

  // O papel que alimenta os dois termos. Sem nenhum papel ativo ⇒ 422 PROCESS_PARTY_ROLE_MISSING; com
  // papel ativo de OUTRA pessoa que a informada no party_id ⇒ 422 PARTY_ROLE_MISMATCH (§4.1).
  private async requireActiveRole(
    tenantId: string,
    processId: string,
    role: string,
    partyId?: string,
  ): Promise<ProcessPartyRole> {
    const rows = await this.roles.findActiveByRole(tenantId, processId, role);
    if (rows.length === 0) {
      throw new PartyError(
        422,
        "PROCESS_PARTY_ROLE_MISSING",
        "process_party_role_missing",
        `There is no active ${role} person in this process, so the document cannot be issued.`,
      );
    }
    const candidates = partyId ? rows.filter((row) => row.partyId === partyId) : rows;
    if (candidates.length === 0) {
      throw new PartyError(
        422,
        "PARTY_ROLE_MISMATCH",
        "party_role_mismatch",
        "The informed person is not the one holding the active role in this process.",
      );
    }
    return newestRole(candidates);
  }

  // Um acesso por pessoa, ANTES de responder (§3.4). Servir mascarado não grava nada.
  private async logPersonalAccess(actor: PartyActor, partyId: string): Promise<void> {
    await this.parties.logAccess(this.personalAccessInput(actor, partyId));
  }

  private personalAccessInput(actor: PartyActor, partyId: string): Omit<PartyDataAccess, "id" | "accessedAt"> {
    return {
      tenantId: actor.tenantId,
      partyId,
      actorId: actor.userId,
      fieldClass: "PERSONAL_DATA",
      purpose: EXIT_DOCUMENT_ACCESS_PURPOSE,
    };
  }
}

function newestRole(rows: readonly ProcessPartyRole[]): ProcessPartyRole {
  return [...rows].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0]!;
}

function notFound(): PartyError {
  return new PartyError(404, "PARTY_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

// A12: sem o kind, inativa ou fundida (canonical_party_id preenchido) ⇒ não é transportador autorizado.
function assertAuthorizedTransporter(party: Party): void {
  const authorized =
    party.isActive && !party.canonicalPartyId && party.kinds.includes("AUTHORIZED_TRANSPORTER");
  if (!authorized) {
    throw new PartyError(
      422,
      "TRANSPORTER_NOT_AUTHORIZED",
      "transporter_not_authorized",
      "The informed person is not an active authorized transporter.",
    );
  }
}

function readPartyId(source: Raw): string | undefined {
  const raw = source.party_id ?? source.partyId;
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    throw new PartyError(400, "DOCUMENT_VALIDATION_ERROR", "party_id", "party_id must be a string.");
  }
  return uuid(raw.trim(), "party_id");
}

// ── runtime (env-gate memory×prisma), espelha process-party.service.ts ──
const memoryPrintRepository = new InMemoryProcessDocumentPrintRepository((access) =>
  getMemoryPartyRepositoryForTests().logAccess(access),
);
let defaultPromise: Promise<ProcessDocumentService> | undefined;

export function createMemoryProcessDocumentService(): ProcessDocumentService {
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const impound = getMemoryImpoundRepositoryForTests();
  return new ProcessDocumentService(
    memoryPrintRepository,
    getMemoryProcessPartyRoleRepositoryForTests(),
    getMemoryPartyRepositoryForTests(),
    impound,
    getMemoryReleaseRepositoryForTests(),
    scopeReader,
    new ImpoundService(impound, undefined, scopeReader),
  );
}

export function getMemoryProcessDocumentPrintRepositoryForTests(): InMemoryProcessDocumentPrintRepository {
  return memoryPrintRepository;
}

export function resetProcessDocumentRuntimeForTests(): void {
  memoryPrintRepository.reset();
  defaultPromise = undefined;
}

export async function createDefaultProcessDocumentService(): Promise<ProcessDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryProcessDocumentService();
  defaultPromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaProcessDocumentService(prisma));
  return defaultPromise;
}

export async function buildPrismaProcessDocumentService(client: import("@prisma/client").PrismaClient): Promise<ProcessDocumentService> {
    const [
      { RlsPrismaProcessDocumentPrintRepository },
      { RlsPrismaProcessPartyRoleRepository },
      { RlsPrismaPartyRepository },
      { RlsPrismaImpoundRepository },
      { RlsPrismaReleaseRepository },
      { RlsUserAccessScopeRepository },
    ] = await Promise.all([
      import("./process-document-prisma.repository.js"),
      import("./process-party-prisma.repository.js"),
      import("./party-prisma.repository.js"),
      import("../impound/impound-prisma.repository.js"),
      import("../release/release-prisma.repository.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
    ]);
    const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F04b wire
    const impound = new RlsPrismaImpoundRepository(client);
    return new ProcessDocumentService(new RlsPrismaProcessDocumentPrintRepository(client), new RlsPrismaProcessPartyRoleRepository(client), new RlsPrismaPartyRepository(client), impound, new RlsPrismaReleaseRepository(client), scopeReader, new ImpoundService(impound, undefined, scopeReader));
}
