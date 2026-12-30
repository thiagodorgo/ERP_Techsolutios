import { env } from "../../config/env.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import type { ImpoundDocumentService } from "../impound/impound.document.service.js";
import type { ImpoundProcess } from "../impound/impound.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import {
  buildPrismaProviderVehicleService,
  buildTransactionalProviderVehicleService,
  memoryProviderVehicleService,
  type ProviderVehicleService,
} from "../provider-vehicles/provider-vehicle.service.js";
import type { ReleaseRepository } from "../release/release.repository.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import type { VehicleTypeRepository } from "../vehicle-types/vehicle-types.repository.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../vehicle-types/vehicle-types.service.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { maskDocument, maskEmail, maskName, maskText } from "./party.dto.js";
import type { PartyRepository } from "./party.repository.js";
import { getMemoryPartyRepositoryForTests } from "./party.service.js";
import { PartyError, type Party, type PartyActor, type PartyDataAccess } from "./party.types.js";
import { uuid } from "./party.validators.js";
import { assertDocumentAllowed, buildExitDocumentPayload, formatIssuedDateLong } from "./process-document.js";
import { InMemoryProcessDocumentPrintRepository, type ProcessDocumentPrintRepository } from "./process-document.repository.js";
import { isExitDocumentType, parsePartyId, parsePrintListQuery } from "./process-document.validators.js";
import {
  EXIT_DOCUMENT_ACCESS_PURPOSE,
  type ExitDocumentParty,
  type ExitDocumentPayload,
  type ExitDocumentPrintEnvelope,
  type ExitDocumentType,
  type ListProcessDocumentPrintsResult,
  type ProcessDocumentPrint,
} from "./process-document.types.js";
import type { ProcessPartyRoleRepository } from "./process-party.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "./process-party.service.js";
import type { ProcessPartyRole } from "./process-party.types.js";

type Raw = Record<string, unknown>;
type StandaloneTransportDocuments = Pick<ImpoundDocumentService, "getStandaloneTransportPrint" | "printStandaloneTransport">;
type RetainLogo = (tenantId: string, branchId: string, attachmentId: string) => Promise<boolean>;

// B-LEG-M08-06b — leitores do portão e do envelope do impresso. O formato é o de `ReleaseTermReaders`
// (src/modules/release/release.types.ts), de onde o modo Prisma os reusa; o modo memória falha FECHADO (sem
// concessão de escopo, nenhum processo é visível).
export type ExitDocumentReaders = {
  readonly accessScopes: UserAccessScopeReader;
  readonly yards: Pick<YardRepository, "findYardById">;
  readonly branches: Pick<BranchRepository, "findById">;
  readonly vehicleTypes: Pick<VehicleTypeRepository, "findById">;
  readonly parties: Pick<PartyRepository, "findLegalParty" | "logAccess"> & Partial<Pick<PartyRepository, "findById">>;
  readonly transportAuthorizations?: Pick<ProviderVehicleService, "findCurrentTransportAuthorizations">;
  readonly processParties?: Pick<ProcessPartyRoleRepository, "findActiveByRole">;
  readonly standaloneTransportDocuments?: () => Promise<StandaloneTransportDocuments>;
};

export type TransportAuthorizationPayload = Omit<ExitDocumentPayload, "documentType" | "party" | "personalData"> & {
  readonly documentType: "TRANSPORT_AUTHORIZATION";
  readonly party: ExitDocumentParty;
  readonly personalData: boolean;
};

type Resolution = {
  readonly process: ImpoundProcess;
  readonly party: Party | null;
  readonly role: ProcessPartyRole | null;
  readonly release: Awaited<ReturnType<ReleaseRepository["getActiveReleaseView"]>>;
  readonly personal: boolean;
};

// B-LEG-M08-06 — serviço dos documentos de saída. O backend é a AUTORIDADE: permissão, escopo de pátio e
// autoridade, estado do processo e o conteúdo da carga são decididos aqui, nunca na tela.
// B-LEG-M08-06b (decisoes-dono.md:1197) — os três documentos saem SEM pessoa, iguais ao velho: o serviço não
// lê pessoa, papel, contato nem retrato, não grava trilha de dado pessoal e devolve `party: null`. Um
// `party_id` antigo só é validado como UUID e é IGNORADO.
export class ProcessDocumentService {
  private readonly impound: Pick<ImpoundRepository, "findProcessById">;
  private readonly releases: Pick<ReleaseRepository, "getActiveReleaseView">;
  private readonly readers?: ExitDocumentReaders;
  private readonly accessScopes?: UserAccessScopeReader;
  private readonly processGate?: Pick<ImpoundService, "get">;

  constructor(
    prints: ProcessDocumentPrintRepository,
    impound: Pick<ImpoundRepository, "findProcessById">,
    releases: Pick<ReleaseRepository, "getActiveReleaseView">,
    readers: ExitDocumentReaders,
    processGate?: Pick<ImpoundService, "get">,
  );
  constructor(
    prints: ProcessDocumentPrintRepository,
    legacyRoles: unknown,
    legacyParties: unknown,
    impound: Pick<ImpoundRepository, "findProcessById">,
    releases: Pick<ReleaseRepository, "getActiveReleaseView">,
    accessScopes?: UserAccessScopeReader,
    processGate?: Pick<ImpoundService, "get">,
  );
  constructor(
    private readonly prints: ProcessDocumentPrintRepository,
    second: unknown,
    third: unknown,
    fourth: unknown,
    fifth?: unknown,
    sixth?: UserAccessScopeReader,
    seventh?: Pick<ImpoundService, "get">,
  ) {
    if (isExitDocumentReaders(fourth)) {
      this.impound = second as Pick<ImpoundRepository, "findProcessById">;
      this.releases = third as Pick<ReleaseRepository, "getActiveReleaseView">;
      this.readers = fourth;
      this.accessScopes = fourth.accessScopes;
      this.processGate = fifth as Pick<ImpoundService, "get"> | undefined;
      return;
    }
    this.impound = fourth as Pick<ImpoundRepository, "findProcessById">;
    this.releases = fifth as Pick<ReleaseRepository, "getActiveReleaseView">;
    this.accessScopes = sixth;
    this.processGate = seventh;
  }

  // GET /impound-processes/:id/exit-documents/:documentType
  async issue(
    actor: PartyActor,
    processId: string,
    documentType: ExitDocumentType,
    query: Raw,
    retainLogo?: RetainLogo,
  ): Promise<ExitDocumentPayload> {
    if (documentType === "TRANSPORT_AUTHORIZATION" && query.print_id !== undefined) {
      const process = await this.requireProcess(actor, processId);
      const printId = uuid(String(query.print_id), "print_id");
      return (await this.standaloneTransportDocuments()).getStandaloneTransportPrint(actor, process.id, printId);
    }
    const resolution = await this.resolve(actor, processId, documentType, query);
    const issuedAt = new Date();
    const print = await this.readPrintEnvelope(actor.tenantId, resolution.process, issuedAt, retainLogo);
    if (resolution.party && resolution.personal) {
      await this.logPersonalAccess(actor, resolution.party.id);
    }
    return buildExitDocumentPayload({
      process: resolution.process,
      documentType,
      release: resolution.release,
      issuedAt,
      print,
    });
  }

  // O chamador grava o retrato, a impressão e a trilha na transação em que resolve a fonte.
  async resolveTransportAuthorization(
    actor: PartyActor,
    processId: string,
    partyId: string | undefined,
  ): Promise<TransportAuthorizationPayload> {
    const documentType = "TRANSPORT_AUTHORIZATION";
    const process = await this.requireProcess(actor, processId);
    assertDocumentAllowed(process, documentType);
    const roles = await this.readers?.processParties?.findActiveByRole(actor.tenantId, process.id, "TRANSPORTER") ?? [];
    const partyIds = new Set(roles.map((role) => role.partyId));
    if (partyId !== undefined && !partyIds.has(partyId)) {
      throw transporterNotAuthorized();
    }
    const party = partyId === undefined
      ? await this.findSoleAuthorizedTransporter(actor.tenantId, partyIds)
      : await this.findAuthorizedTransporter(actor.tenantId, partyId);
    if (!party) {
      throw transporterNotAuthorized();
    }

    const issuedAt = new Date();
    const authorizations = await this.readers?.transportAuthorizations?.findCurrentTransportAuthorizations(actor, party.id, issuedAt);
    if (!authorizations?.items.length) throw transporterNotAuthorized();
    if (authorizations.items.length > 1) {
      throw new PartyError(409, "TRANSPORT_AUTHORIZATION_AMBIGUOUS", "transport_authorization_ambiguous",
        "Mais de uma autorização vigente está vinculada ao transportador.");
    }
    const print = await this.readPrintEnvelope(actor.tenantId, process, issuedAt);
    const personal = actor.permissions.includes("parties:read_personal");
    return {
      ...buildExitDocumentPayload({ process, documentType, release: undefined, issuedAt, print }),
      documentType,
      personalData: personal,
      party: {
        id: party.id,
        role: null,
        partyRoleId: null,
        displayName: personal ? party.displayName : maskName(party.displayName),
        tradeName: personal ? party.tradeName ?? null : maskName(party.tradeName),
        documentType: party.documentType,
        document: personal ? party.documentKey ?? null : maskDocument(party.documentKey),
        documentCountry: party.documentCountry ?? null,
        contacts: party.contacts.filter((contact) => contact.isCurrent).map((contact) => ({
          kind: contact.kind,
          street: personal ? contact.street ?? null : maskText(contact.street),
          number: personal ? contact.number ?? null : null,
          complement: personal ? contact.complement ?? null : null,
          neighborhood: personal ? contact.neighborhood ?? null : null,
          city: personal ? contact.city ?? null : maskText(contact.city),
          state: personal ? contact.state ?? null : null,
          postalCode: personal ? contact.postalCode ?? null : maskDocument(contact.postalCode),
          phone: personal ? contact.phone ?? null : maskDocument(contact.phone),
          email: personal ? contact.email ?? null : maskEmail(contact.email),
        })),
      },
    };
  }

  private async findAuthorizedTransporter(tenantId: string, partyId: string): Promise<Party | undefined> {
    const party = await this.readers?.parties.findById?.(tenantId, partyId);
    if (party?.isActive && !party.canonicalPartyId && party.kinds.includes("AUTHORIZED_TRANSPORTER")) return party;
    return undefined;
  }

  private async findSoleAuthorizedTransporter(tenantId: string, partyIds: ReadonlySet<string>): Promise<Party | undefined> {
    let selected: Party | undefined;
    for (const partyId of partyIds) {
      const party = await this.findAuthorizedTransporter(tenantId, partyId);
      if (!party) continue;
      if (selected) {
        throw new PartyError(422, "TRANSPORTER_CHOICE_REQUIRED", "transporter_choice_required",
          "Há mais de um transportador autorizado ativo. É preciso selecionar um transportador para emitir.");
      }
      selected = party;
    }
    return selected;
  }

  // A autorização avulsa usa o mesmo armazenamento de versão dos termos, com o portão original da rota.
  async registerPrint(
    actor: PartyActor,
    processId: string,
    documentType: ExitDocumentType,
    body: Raw,
  ): Promise<ProcessDocumentPrint> {
    if (documentType !== "TRANSPORT_AUTHORIZATION") {
      await this.requireProcess(actor, processId);
      throw new PartyError(409, "DOCUMENT_VERSION_REQUIRED", "versioned_document_required",
        "Emita e imprima este termo pela nova rota de emissão (issue-and-print).");
    }
    const process = await this.requireProcess(actor, processId);
    readPartyId(body);
    const printId = body.print_id === undefined ? undefined : uuid(String(body.print_id), "print_id");
    const print = await (await this.standaloneTransportDocuments()).printStandaloneTransport(actor, process.id, printId);
    return { ...print, documentType, partyRole: print.partyRole as ProcessDocumentPrint["partyRole"] };
  }

  private async standaloneTransportDocuments(): Promise<StandaloneTransportDocuments> {
    if (this.readers?.standaloneTransportDocuments) return this.readers.standaloneTransportDocuments();
    const { createDefaultImpoundDocumentService } = await import("../impound/impound.document.service.js");
    return createDefaultImpoundDocumentService();
  }

  // GET /impound-processes/:id/exit-documents/prints — só impound:read; a resposta não traz dado
  // pessoal nem nome de usuário (a lista é trilha de auditoria, não cadastro).
  async listPrints(
    actor: PartyActor,
    processId: string,
    query: Raw,
  ): Promise<{ result: ListProcessDocumentPrintsResult; limit: number }> {
    const process = await this.requireProcess(actor, processId);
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
  ): Promise<Resolution> {
    const process = await this.requireProcess(actor, processId);
    assertDocumentAllowed(process, documentType);
    // ERRATAS-CONF 1: o party_id antigo só é validado como UUID (400 se malformado) e é IGNORADO — não se
    // consulta pessoa nem papel, e nada dele entra na carga nem no registro (o valor validado não é usado).
    const requestedPartyId = readPartyId(source);
    void requestedPartyId;
    const release =
      documentType === "REPAIR_SHOP_TERM" ? await this.releases.getActiveReleaseView(actor.tenantId, process.id) : undefined;
    return { process, party: null, role: null, release, personal: false };
  }

  // O portão comum preserva o recorte novo da F04b e devolve o mesmo 404 para processo inexistente,
  // de outra organização ou fora do pátio/autoridade concedidos.
  private async requireProcess(actor: PartyActor, processId: string): Promise<ImpoundProcess> {
    const normalizedId = uuid(processId, "processId");
    // EMENDA-READER: sem reader, 503 antes de qualquer consulta delegada, em memória e em Prisma.
    if (!this.accessScopes) {
      throw new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const gate = this.processGate ?? new ImpoundService(this.impound as ImpoundRepository, undefined, this.accessScopes);
    try {
      return await gate.get(actor, normalizedId); // segrecorte:F04b:document predicate
    } catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404) throw notFound();
      throw error;
    }
  }

  // O envelope do impresso (ERRATA-R2 2), lido do MESMO tenant depois do portão, com as fontes do termo de
  // liberação (release.service.ts getTerm) e sem exigir liberação ativa. Pátio ou filial não resolvidos ⇒ 404
  // antes de registrar ou imprimir; valor opcional ausente ⇒ "" (o papel deixa a célula vazia).
  private async readPrintEnvelope(
    tenantId: string,
    process: ImpoundProcess,
    issuedAt: Date,
    retainLogo?: RetainLogo,
  ): Promise<ExitDocumentPrintEnvelope> {
    if (!this.readers) {
      throw new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const yard = process.yardId ? await this.readers.yards.findYardById(tenantId, process.yardId) : undefined;
    if (!yard) throw notFound();
    const branch = yard.branchId ? await this.readers.branches.findById(tenantId, yard.branchId) : undefined;
    if (yard.branchId && !branch) throw notFound();
    const [vehicleType, legalParty] = await Promise.all([
      process.vehicleTypeId ? this.readers.vehicleTypes.findById(tenantId, process.vehicleTypeId) : undefined,
      this.readers.parties.findLegalParty(tenantId, { type: "ORGANIZATION" }),
    ]);
    const address = branch
      ? joinAddress(branch.street, branch.number, branch.district, branch.city, branch.state)
      : joinAddress(yard.street, yard.addressNumber, yard.addressNeighborhood, yard.addressCity, yard.addressState);
    const branchLogoId = branch?.logoAttachmentId;
    const logoAttachmentId = retainLogo
      ? (branch && branchLogoId && await retainLogo(tenantId, branch.id, branchLogoId) ? branchLogoId : null)
      : undefined;
    return {
      issuer: { legalName: legalParty?.displayName ?? "", document: legalParty?.documentKey ?? "" },
      letterhead: {
        branchId: branch?.id ?? null,
        hasLogo: logoAttachmentId === undefined ? Boolean(branchLogoId) : logoAttachmentId !== null,
        ...(logoAttachmentId !== undefined ? { logoAttachmentId } : {}),
        address,
        phone: (branch ?? yard).phone ?? "",
        email: branch ? branch.companyEmail ?? "" : yard.email ?? "",
      },
      yard: {
        name: yard.name,
        street: yard.street ?? "",
        number: yard.addressNumber ?? "",
        neighborhood: yard.addressNeighborhood ?? "",
        city: yard.addressCity ?? "",
        state: yard.addressState ?? "",
        timezone: yard.timezone,
      },
      vehicleTypeName: vehicleType?.name ?? null,
      issuedDateLong: formatIssuedDateLong(issuedAt, yard.timezone),
      // P-M08-06-OUVIDORIA = criar o cadastro em B-EMPRESA-OUVIDORIA; até lá, vazio (nenhum campo de filial
      // é tomado como Ouvidoria).
      ombudsman: { phone: "", email: "" },
    };
  }

  // Um acesso por pessoa, ANTES de responder (§3.4). Só existe quando houver pessoa no documento.
  private async logPersonalAccess(actor: PartyActor, partyId: string): Promise<void> {
    if (!this.readers) {
      throw new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    await this.readers.parties.logAccess(this.personalAccessInput(actor, partyId));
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

function isExitDocumentReaders(value: unknown): value is ExitDocumentReaders {
  return typeof value === "object" && value !== null && "accessScopes" in value && "yards" in value && "parties" in value;
}

function notFound(): PartyError {
  return new PartyError(404, "PARTY_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

function joinAddress(
  street: string | null | undefined,
  number: string | null | undefined,
  district: string | null | undefined,
  city: string | null | undefined,
  state: string | null | undefined,
): string {
  return [street, number, district, city, state].filter(Boolean).join(", ");
}

// ERRATAS-CONF 1 — o party_id antigo é opcional; presente, só se valida como UUID (400 DOCUMENT_VALIDATION_ERROR,
// reason party_id) e o valor é ignorado pelo chamador.
function readPartyId(source: Raw): string | undefined {
  const raw = source.party_id ?? source.partyId;
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    throw new PartyError(400, "DOCUMENT_VALIDATION_ERROR", "party_id", "party_id must be a string.");
  }
  return parsePartyId(raw.trim());
}

function transporterNotAuthorized(): PartyError {
  return new PartyError(422, "TRANSPORTER_NOT_AUTHORIZED", "transporter_not_authorized",
    "Selecione um transportador ativo com autorização de transporte vigente.");
}

// ── runtime (env-gate memory×prisma), espelha process-party.service.ts ──
const memoryPrintRepository = new InMemoryProcessDocumentPrintRepository(
  (access) => getMemoryPartyRepositoryForTests().logAccess(access),
  async (tenantId, processId) => {
    const { getMemoryImpoundDocumentRepositoryForTests } = await import("../impound/impound.document.service.js");
    return getMemoryImpoundDocumentRepositoryForTests().listPrintRecords(tenantId, processId)
      .flatMap((print) => isExitDocumentType(print.documentType) ? [{
        ...print, documentType: print.documentType, partyRole: print.partyRole as ProcessDocumentPrint["partyRole"],
      }] : []);
  },
);
let defaultPromise: Promise<ProcessDocumentService> | undefined;

function memoryExitDocumentReaders(): ExitDocumentReaders {
  return {
    // Fail-closed: o store de memória de escopos do core-saas (sem concessão semeada, nada é visível).
    accessScopes: getMemoryUserAccessScopeStoreForTests(),
    yards: getMemoryYardRepositoryForTests(),
    branches: getMemoryBranchRepositoryForTests(),
    vehicleTypes: getMemoryVehicleTypeRepositoryForTests(),
    parties: getMemoryPartyRepositoryForTests(),
    transportAuthorizations: memoryProviderVehicleService,
    processParties: getMemoryProcessPartyRoleRepositoryForTests(),
  };
}

export function createMemoryProcessDocumentService(): ProcessDocumentService {
  const impound = getMemoryImpoundRepositoryForTests();
  const readers = memoryExitDocumentReaders();
  return new ProcessDocumentService(
    memoryPrintRepository,
    impound,
    getMemoryReleaseRepositoryForTests(),
    readers,
    new ImpoundService(impound, undefined, readers.accessScopes),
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
      { RlsPrismaImpoundRepository },
      { RlsPrismaReleaseRepository },
      { RlsUserAccessScopeRepository },
      { buildPrismaReleaseTermReaders },
  ] = await Promise.all([
    import("./process-document-prisma.repository.js"),
    import("../impound/impound-prisma.repository.js"),
    import("../release/release-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../release/release.service.js"),
  ]);
  const scopeReader: UserAccessScopeReader = new RlsUserAccessScopeRepository(client); // segrecorte:F04b wire
  const impound = new RlsPrismaImpoundRepository(client);
  const termReaders = buildPrismaReleaseTermReaders(client);
  return new ProcessDocumentService(
    new RlsPrismaProcessDocumentPrintRepository(client),
    impound,
    new RlsPrismaReleaseRepository(client),
    {
      accessScopes: scopeReader,
      yards: termReaders.yards,
      branches: termReaders.branches,
      vehicleTypes: termReaders.vehicleTypes,
      parties: termReaders.parties,
      transportAuthorizations: buildPrismaProviderVehicleService(client),
      standaloneTransportDocuments: async () => {
        const { buildPrismaImpoundDocumentService } = await import("../impound/impound.document.service.js");
        return buildPrismaImpoundDocumentService(client);
      },
    },
    new ImpoundService(impound, undefined, scopeReader),
  );
}

// Usa exatamente o serviço M08-06, mas com TODOS os leitores no executor da emissão já aberta.
// A guarda de escopo canônica é a mesma do wrapper RLS, sem transação aninhada.
export async function buildTransactionalProcessDocumentService(tx: import("@prisma/client").Prisma.TransactionClient): Promise<ProcessDocumentService> {
  const [
    { PrismaProcessDocumentPrintRepository }, { PrismaImpoundRepository }, { PrismaReleaseRepository },
    { resolveCanonicalUserAccessScopes }, { PrismaYardRepository }, { PrismaBranchRepository },
    { PrismaVehicleTypeRepository }, { PrismaPartyRepository }, { PrismaProcessPartyRoleRepository },
  ] = await Promise.all([
    import("./process-document-prisma.repository.js"), import("../impound/impound-prisma.repository.js"),
    import("../release/release-prisma.repository.js"), import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../yard/yard-prisma.repository.js"), import("../branches/branch-prisma.repository.js"),
    import("../vehicle-types/vehicle-types-prisma.repository.js"), import("./party-prisma.repository.js"),
    import("./process-party-prisma.repository.js"),
  ]);
  const accessScopes: UserAccessScopeReader = {
    listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId),
  };
  const impound = new PrismaImpoundRepository(tx);
  const branches = new PrismaBranchRepository(tx);
  return new ProcessDocumentService(new PrismaProcessDocumentPrintRepository(tx), impound,
    new PrismaReleaseRepository(tx), {
      accessScopes, yards: new PrismaYardRepository(tx), branches,
      vehicleTypes: new PrismaVehicleTypeRepository(tx), parties: new PrismaPartyRepository(tx),
      transportAuthorizations: buildTransactionalProviderVehicleService(tx),
      processParties: new PrismaProcessPartyRoleRepository(tx),
    }, new ImpoundService(impound, undefined, accessScopes, undefined, undefined, branches));
}
