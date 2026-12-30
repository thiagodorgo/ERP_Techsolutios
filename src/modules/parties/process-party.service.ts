import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { createMemoryPartyService, getMemoryPartyRepositoryForTests, type PartyService } from "./party.service.js";
import type { PartyRepository } from "./party.repository.js";
import { arrays, assertNotifiableAddress, contacts, document, optional, required, uuid } from "./party.validators.js";
import { InMemoryProcessPartyRoleRepository, type ProcessPartyRoleRepository } from "./process-party.repository.js";
import { toProcessPartyDto } from "./process-party.dto.js";
import { PrismaPartyWriteReceipts } from "./party-write-receipt.js";
import { REGISTERABLE_PROCESS_PARTY_ROLES, type PartyRoleSnapshot, type ProcessPartyRole, type ProcessPartyRoleKind, type SnapshotContact, type SnapshotDocument } from "./process-party.types.js";
import { PartyError, type Party, type PartyActor } from "./party.types.js";
import { resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";

type Raw = Record<string, unknown>;
export type ProcessPartyEntry = { readonly role: ProcessPartyRole; readonly party: Party };
export type ProcessPartyInsight = { readonly partyId: string; readonly erpCount: number; readonly historicalCount: number | null; readonly avgRoleDelayHours: number | null };

type RegistrationRepositories = {
  roles: ProcessPartyRoleRepository;
  partyService: PartyService;
  parties: PartyRepository;
};

type RunRegistration = <T>(
  tenantId: string,
  register: (repositories: RegistrationRepositories) => Promise<T>,
) => Promise<T>;

export class ProcessPartyService {
  constructor(
    private readonly roles: ProcessPartyRoleRepository,
    private readonly partyService: PartyService,
    private readonly parties: PartyRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById" | "listScopedProcesses">,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly processGate?: Pick<ImpoundService, "get">,
    private readonly runRegistration?: RunRegistration,
  ) {}

  // GET /impound-processes/:id/parties — papéis + pessoa; máscara no servidor sem parties:read_personal (D5).
  async list(actor: PartyActor, processId: string): Promise<readonly ProcessPartyEntry[]> {
    const normalizedId = uuid(processId, "processId");
    // segrecorte:F04b predicate
    await this.assertProcessInScope(actor, normalizedId); // segrecorte:F04b:list predicate
    const rows = await this.roles.listByProcess(actor.tenantId, normalizedId);
    const personal = actor.permissions.includes("parties:read_personal");
    const entries: ProcessPartyEntry[] = [];
    const logged = new Set<string>();
    for (const role of rows) {
      const party = await this.parties.findById(actor.tenantId, role.partyId);
      if (!party) continue;
      if (personal && !logged.has(party.id)) {
        logged.add(party.id);
        await this.parties.logAccess({ tenantId: actor.tenantId, partyId: party.id, actorId: actor.userId, fieldClass: "PERSONAL_DATA", purpose: "process_party_roles" });
      }
      entries.push({ role, party });
    }
    return entries;
  }

  // B-LEG-M08-03b — resolvedor de nomes de quem registrou (created_by). Só o controller chama quando autorizado.
  async recordedByNames(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.roles.recordedByNames(tenantId, userIds);
  }

  // B-LEG-M08-03b — insights por pessoa (A-13/A-16): contagem ERP escopada, histórico null e média de atraso.
  async insights(actor: PartyActor, processId: string): Promise<readonly ProcessPartyInsight[]> {
    const normalizedId = uuid(processId, "processId");
    const scope = await this.resolveScope(actor);
    const summaries = await this.impound.listScopedProcesses(
      actor.tenantId,
      scope.organizationWide // segrecorte:F04b:parity predicate
        ? undefined
        : { allowedYardIds: [...scope.yardIds], allowedProfileIds: [...scope.authorityIds], allowedBranchIds: [...scope.branchIds] },
    );
    // EMENDA 03ba-FX (G-1): o processo-alvo passa pelo MESMO recorte de pátio/perfil/filial da
    // lista. Fora do escopo responde 404 indistinguível do inexistente, sem partyId nem contagem.
    if (!summaries.some((summary) => summary.id === normalizedId)) {
      throw new PartyError(404, "PARTY_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const rows = await this.roles.listByProcess(actor.tenantId, normalizedId);
    const partyIds = [...new Set(rows.map((entry) => entry.partyId))];
    const summaryByProcess = new Map(summaries.map((summary) => [summary.id, summary]));
    const insights: ProcessPartyInsight[] = [];
    for (const partyId of partyIds) {
      const roles = await this.roles.listByParty(actor.tenantId, partyId);
      const scopedRoles = roles.filter((role) => summaryByProcess.has(role.processId));
      const processIds = new Set(scopedRoles.map((role) => role.processId));
      const delays = scopedRoles.flatMap((role) => {
        const summary = summaryByProcess.get(role.processId);
        return summary ? [(role.createdAt.getTime() - summary.createdAt.getTime()) / 3_600_000] : [];
      });
      const totalDelay = delays.length > 0 ? delays.reduce((sum, delay) => sum + delay, 0) : 0;
      insights.push({
        partyId,
        erpCount: processIds.size,
        historicalCount: null,
        avgRoleDelayHours: delays.length > 0 ? totalDelay / delays.length : null,
      });
    }
    return insights;
  }

  private async resolveScope(actor: PartyActor): Promise<EffectiveUserAccessScope> {
    // EMENDA-READER: sem reader não há fallback ORGANIZATION, nem em memória.
    if (!this.accessScopes) throw scopeReaderUnavailable();
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  // POST /impound-processes/:id/parties — registra o papel com retrato imutável. Pessoa existente (party_id) ou
  // cadastro inline; documento válido já conhecido REUTILIZA a pessoa sem modificá-la (RN-PP-039: pagador nunca
  // altera o proprietário). ATTORNEY exige procuração. Papel ativo duplicado → 409 (correção = encerrar + registrar).
  async register(actor: PartyActor, processId: string, body: Raw): Promise<ProcessPartyEntry> {
    return this.withRegistration(actor, processId, (id, repositories) =>
      this.registerInScope(actor, id, body, repositories),
    );
  }

  registerResponse(actor: PartyActor, processId: string, body: Raw) {
    return this.withRegistration(actor, processId, (id, repositories) =>
      repositories.partyService.writeResponse(actor, `process-party:register:${id}`, body, async (_service, payload) => {
        const entry = await this.registerInScope(actor, id, payload, repositories);
        return (personal) => toProcessPartyDto(entry, personal);
      }),
    );
  }

  private async withRegistration<T>(
    actor: PartyActor,
    processId: string,
    write: (id: string, repositories: RegistrationRepositories) => Promise<T>,
  ): Promise<T> {
    const normalizedId = uuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // segrecorte:F04b:register predicate
    if (this.runRegistration) return this.runRegistration(actor.tenantId, (repositories) => write(normalizedId, repositories));
    return write(normalizedId, { roles: this.roles, partyService: this.partyService, parties: this.parties });
  }

  private async registerInScope(
    actor: PartyActor,
    normalizedId: string,
    body: Raw,
    { roles, partyService, parties }: RegistrationRepositories,
  ): Promise<ProcessPartyEntry> {
    const role = parseRole(body.role);
    const source = optional(body.source, "source") ?? "operator";
    const procuracaoReference = optional(body.procuracao_reference ?? body.procuracaoReference, "procuracao_reference");
    if (role === "ATTORNEY" && !procuracaoReference) {
      throw new PartyError(422, "PARTY_PROCURACAO_REQUIRED", "procuracao_required", "An attorney role requires the power of attorney reference.");
    }
    const linkedId = optional(body.party_id ?? body.partyId, "party_id");
    let party: Party;
    let snapshot: PartyRoleSnapshot;
    let recordedWithCreate = false;
    if (linkedId) {
      party = await partyService.get(actor, uuid(linkedId, "party_id"));
      if (!party.isActive) {
        throw new PartyError(409, "PARTY_INACTIVE", "party_inactive", "An inactive person cannot take a role in a process.");
      }
      snapshot = snapshotFromParty(party, procuracaoReference);
    } else {
      const displayName = required(body.display_name ?? body.displayName, "display_name");
      const doc = document(body.document_type ?? body.documentType, body.document);
      const parsedContacts = contacts(body.contacts).map(toSnapshotContact);
      const documents = arrays(body.documents, "documents").map((d, i): SnapshotDocument => ({ type: required(d.type, `documents.${i}.type`), value: required(d.value, `documents.${i}.value`), issuer: optional(d.issuer, `documents.${i}.issuer`), source: required(d.source, `documents.${i}.source`) }));
      snapshot = {
        displayName,
        tradeName: optional(body.trade_name ?? body.tradeName, "trade_name"),
        documentType: doc.type,
        documentKey: doc.key,
        documentCountry: optional(body.document_country ?? body.documentCountry, "document_country"),
        documents,
        contacts: parsedContacts,
        procuracaoReference,
        recordedAt: new Date().toISOString(),
      };
      // Reutiliza a pessoa do mesmo documento na MESMA organização, sem alterar nada do cadastro existente.
      // A igualdade é de TIPO DE DOCUMENTO (retrato), não despacho por `type` de ação: comparar pelo campo do
      // retrato evita o falso positivo do censo 07c (analisarTipos trata todo `X.type` como discriminador de lote).
      const existing = doc.key ? (await partyService.list(actor, { document: doc.key })).find((p) => p.documentType === snapshot.documentType) : undefined;
      // F12: o proprietário é quem será notificado; só quem NASCE aqui precisa do endereço (pessoa já cadastrada segue).
      if (!existing && role === "OWNER") assertNotifiableAddress(contacts(body.contacts));
      if (existing) {
        party = existing;
      } else {
        party = await partyService.create(actor, { ...body, kind: body.kind ?? "PERSON" }, "process_party_register");
        recordedWithCreate = true;
      }
    }
    const active = await roles.findActiveByParty(actor.tenantId, normalizedId, party.id);
    if (active.some((r) => r.role === role)) {
      throw new PartyError(409, "PARTY_ROLE_CONFLICT", "role_already_active", "This person already has that active role in this process.");
    }
    if (!recordedWithCreate && actor.permissions.includes("parties:read_personal")) {
      await parties.logAccess({ tenantId: actor.tenantId, partyId: party.id, actorId: actor.userId, fieldClass: "PERSONAL_DATA", purpose: "process_party_register" });
    }
    const row = await roles.create({ tenantId: actor.tenantId, processId: normalizedId, partyId: party.id, role, snapshot, source, actorId: actor.userId });
    return { role: row, party };
  }

  // POST /impound-processes/:id/parties/:roleId/end — encerra o papel; o retrato permanece como foi escrito.
  async end(actor: PartyActor, processId: string, roleId: string): Promise<ProcessPartyRole> {
    const normalizedProcessId = uuid(processId, "processId");
    const normalizedRoleId = uuid(roleId, "roleId");
    await this.assertProcessInScope(actor, normalizedProcessId); // segrecorte:F04b:end predicate
    const current = await this.roles.findById(actor.tenantId, normalizedRoleId);
    if (!current || current.processId !== normalizedProcessId) {
      throw new PartyError(404, "PARTY_ROLE_NOT_FOUND", "role_not_found", "The process party role was not found.");
    }
    const ended = await this.roles.end(actor.tenantId, normalizedRoleId, actor.userId);
    if (!ended) throw new PartyError(404, "PARTY_ROLE_NOT_FOUND", "role_not_found", "The process party role was not found.");
    return ended;
  }

  // ── port consumido pela liberação (B-LEG-M08-03): quem retira entre as pessoas do processo ──
  findParty(tenantId: string, partyId: string): Promise<Party | undefined> {
    return this.parties.findById(tenantId, partyId);
  }

  activeRolesForParty(tenantId: string, processId: string, partyId: string): Promise<readonly ProcessPartyRole[]> {
    return this.roles.findActiveByParty(tenantId, processId, partyId);
  }

  async hasActiveRole(tenantId: string, processId: string, role: string): Promise<boolean> {
    return (await this.roles.findActiveByRole(tenantId, processId, role)).length > 0;
  }

  // Terceiro (fora das pessoas do processo) vira papel RECIPIENT com a autorização explícita no retrato.
  registerRecipient(input: { tenantId: string; processId: string; partyId: string; snapshot: PartyRoleSnapshot; source: string; actorId?: string }): Promise<ProcessPartyRole> {
    return this.roles.create({ ...input, role: "RECIPIENT" });
  }

  private async assertProcessInScope(actor: PartyActor, processId: string): Promise<void> {
    // EMENDA-READER: sem reader, 503 antes de qualquer consulta delegada, em memória e em Prisma.
    if (!this.accessScopes) throw scopeReaderUnavailable();
    const gate = this.processGate ?? new ImpoundService(this.impound as ImpoundRepository, undefined, this.accessScopes);
    try {
      await gate.get(actor, processId);
    } catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404) {
        throw new PartyError(404, "PARTY_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      }
      throw error;
    }
  }
}

function scopeReaderUnavailable(): PartyError {
  return new PartyError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

function parseRole(value: unknown): ProcessPartyRoleKind {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(REGISTERABLE_PROCESS_PARTY_ROLES as readonly string[]).includes(normalized)) {
    throw new PartyError(400, "PARTY_VALIDATION_ERROR", "role", `role must be one of: ${REGISTERABLE_PROCESS_PARTY_ROLES.join(", ")}.`);
  }
  return normalized as ProcessPartyRoleKind;
}

function toSnapshotContact(raw: Raw): SnapshotContact {
  return {
    kind: raw.kind as SnapshotContact["kind"],
    source: String(raw.source),
    street: optional(raw.street, "street"),
    number: optional(raw.number, "number"),
    complement: optional(raw.complement, "complement"),
    neighborhood: optional(raw.neighborhood, "neighborhood"),
    city: optional(raw.city, "city"),
    state: optional(raw.state, "state"),
    postalCode: optional(raw.postal_code ?? raw.postalCode, "postal_code"),
    ibgeCode: optional(raw.ibge_code ?? raw.ibgeCode, "ibge_code"),
    phone: optional(raw.phone, "phone"),
    email: optional(raw.email, "email"),
  };
}

function snapshotFromParty(party: Party, procuracaoReference?: string): PartyRoleSnapshot {
  return buildPartySnapshot(party, { procuracaoReference });
}

// Retrato da pessoa no momento do vínculo — consumido também pela liberação (terceiro autorizado).
// B-LEG-M06-05a: `recordedAt` opcional = instante do ato fotografado (relógio do servidor, um por ato); ausente = agora.
export function buildPartySnapshot(party: Party, extras: { procuracaoReference?: string; authorization?: string; recordedAt?: Date } = {}): PartyRoleSnapshot {
  return {
    displayName: party.displayName,
    tradeName: party.tradeName,
    documentType: party.documentType,
    documentKey: party.documentKey,
    documentCountry: party.documentCountry,
    documents: party.documents.map((d) => ({ type: d.type, value: d.value, issuer: d.issuer, source: d.source })),
    contacts: party.contacts.filter((c) => c.isCurrent).map((c) => ({ kind: c.kind, source: c.source, street: c.street, number: c.number, complement: c.complement, neighborhood: c.neighborhood, city: c.city, state: c.state, postalCode: c.postalCode, ibgeCode: c.ibgeCode, phone: c.phone, email: c.email })),
    procuracaoReference: extras.procuracaoReference,
    authorization: extras.authorization,
    recordedAt: (extras.recordedAt ?? new Date()).toISOString(),
  };
}

// ── runtime (env-gate memory×prisma), espelha party.service.ts ──
const memoryRoleRepository = new InMemoryProcessPartyRoleRepository();
let defaultPromise: Promise<ProcessPartyService> | undefined;

export function createMemoryProcessPartyService(): ProcessPartyService {
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const impound = getMemoryImpoundRepositoryForTests();
  return new ProcessPartyService(memoryRoleRepository, createMemoryPartyService(), getMemoryPartyRepositoryForTests(), impound, scopeReader, new ImpoundService(impound, undefined, scopeReader));
}

export function getMemoryProcessPartyRoleRepositoryForTests(): InMemoryProcessPartyRoleRepository {
  return memoryRoleRepository;
}

export function resetProcessPartyRuntimeForTests(): void {
  memoryRoleRepository.reset();
  defaultPromise = undefined;
}

export async function createDefaultProcessPartyService(): Promise<ProcessPartyService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryProcessPartyService();
  defaultPromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaProcessPartyService(prisma));
  return defaultPromise;
}

export async function buildPrismaProcessPartyService(client: import("@prisma/client").PrismaClient): Promise<ProcessPartyService> {
  const [{ PrismaProcessPartyRoleRepository, RlsPrismaProcessPartyRoleRepository }, { PrismaPartyRepository, RlsPrismaPartyRepository }, { PartyService }, { RlsPrismaImpoundRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./process-party-prisma.repository.js"), import("./party-prisma.repository.js"), import("./party.service.js"),
    import("../impound/impound-prisma.repository.js"), import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F04b wire
  const impound = new RlsPrismaImpoundRepository(client);
  const parties = new RlsPrismaPartyRepository(client);
  const runRegistration: RunRegistration = (tenantId, register) =>
    withTenantRls(client, tenantId, (tx) => {
      const parties = new PrismaPartyRepository(tx);
      return register({
        roles: new PrismaProcessPartyRoleRepository(tx),
        partyService: new PartyService(parties, new PrismaPartyWriteReceipts(tx).run),
        parties,
      });
    }, { isolationLevel: "ReadCommitted" });
  return new ProcessPartyService(
    new RlsPrismaProcessPartyRoleRepository(client),
    new PartyService(parties),
    parties,
    impound,
    scopeReader,
    new ImpoundService(impound, undefined, scopeReader),
    runRegistration,
  );
}
