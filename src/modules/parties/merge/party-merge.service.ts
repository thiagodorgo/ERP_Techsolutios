// B-LEG-M08-04 — fila de sugestões, aviso de pessoa parecida, fusão, desfusão e o resolvedor da carga.
// A organização vem SEMPRE do ator autenticado; nenhum corpo de requisição escolhe organização.
import { env } from "../../../config/env.js";
import { getMemoryPartyRepositoryForTests } from "../party.service.js";
import { PartyError, type Party, type PartyActor, type PartyContact } from "../party.types.js";
import { contacts as parseContacts, optional, required, uuid } from "../party.validators.js";
import { addressKey, contactSignals, emailKey, nameKey, phoneKey, suggestDuplicatePairs, type PartyDuplicatePair, type PartyDuplicateSignal } from "./party-dedup.js";
import { InMemoryPartyMergeRepository } from "./party-merge.repository.js";
import { mergeReason } from "./party-merge.rules.js";
import {
  PROCESS_PARTY_ROLES,
  type ActiveMerge,
  type AttachEntryRoleResult,
  type EntryIdentityInput,
  type PartyMergeEventRecord,
  type PartyMergeRepository,
  type ProcessPartyRoleKind,
} from "./party-merge.types.js";

type Raw = Record<string, unknown>;

// Teto de pessoas lidas por pedido da fila (pré-filtradas no banco por nome repetido).
export const DUPLICATE_CANDIDATE_CAP = 2000;

export type DuplicateQueue = {
  readonly rows: readonly PartyDuplicatePair[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly pending: number;
  readonly truncated: boolean;
};

export type SimilarParty = { readonly party: Party; readonly signals: readonly PartyDuplicateSignal[] };

function positiveInt(value: unknown, field: string, fallback: number, max: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new PartyError(400, "PARTY_VALIDATION_ERROR", field, `${field} is invalid.`);
  return parsed;
}

function optionalUuid(value: unknown, field: string): string | undefined {
  const text = optional(value, field);
  return text === undefined ? undefined : uuid(text, field);
}

export class PartyMergeService {
  constructor(private readonly repository: PartyMergeRepository) {}

  async duplicates(actor: PartyActor, query: Raw): Promise<DuplicateQueue> {
    const page = positiveInt(query.page, "page", 1, 100000);
    const pageSize = positiveInt(query.page_size ?? query.pageSize, "page_size", 25, 100);
    const partyId = optionalUuid(query.party_id ?? query.partyId, "party_id");
    const candidates = await this.repository.duplicateCandidates(actor.tenantId, DUPLICATE_CANDIDATE_CAP);
    const all = suggestDuplicatePairs(candidates);
    const filtered = partyId ? all.filter((pair) => pair.target.id === partyId || pair.merged.id === partyId) : all;
    const start = (page - 1) * pageSize;
    return {
      rows: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
      pending: all.length,
      truncated: candidates.length >= DUPLICATE_CANDIDATE_CAP,
    };
  }

  async similar(actor: PartyActor, body: Raw): Promise<readonly SimilarParty[]> {
    const name = required(body.display_name ?? body.displayName, "display_name");
    const key = nameKey(name);
    if (key.length < 3) return [];
    const exclude = optionalUuid(body.exclude_party_id ?? body.excludePartyId, "exclude_party_id");
    const typed = {
      phones: new Set([phoneKey(optional(body.phone, "phone"))].filter((v): v is string => Boolean(v))),
      emails: new Set([emailKey(optional(body.email, "email"))].filter((v): v is string => Boolean(v))),
      addresses: new Set(
        [addressKey(optional(body.postal_code ?? body.postalCode, "postal_code"), optional(body.number, "number"))].filter((v): v is string => Boolean(v)),
      ),
    };
    const rows = await this.repository.sameName(actor.tenantId, key, 6);
    return rows
      .filter((party) => party.id !== exclude)
      .slice(0, 5)
      .map((party) => {
        const keys = {
          phones: new Set(party.contacts.map((c) => phoneKey(c.phone)).filter((v): v is string => Boolean(v))),
          emails: new Set(party.contacts.map((c) => emailKey(c.email)).filter((v): v is string => Boolean(v))),
          addresses: new Set(party.contacts.map((c) => addressKey(c.postalCode, c.number)).filter((v): v is string => Boolean(v))),
        };
        return { party, signals: ["same_name" as const, ...contactSignals(typed, keys)] };
      });
  }

  async merge(actor: PartyActor, body: Raw): Promise<PartyMergeEventRecord> {
    const targetPartyId = uuid(required(body.target_party_id ?? body.targetPartyId, "target_party_id"), "target_party_id");
    const mergedPartyId = uuid(required(body.merged_party_id ?? body.mergedPartyId, "merged_party_id"), "merged_party_id");
    if (targetPartyId === mergedPartyId) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "same_party", "A person cannot be merged into itself.");
    return this.repository.merge({ tenantId: actor.tenantId, targetPartyId, mergedPartyId, reason: mergeReason(body.reason), actorId: actor.userId });
  }

  async unmerge(actor: PartyActor, partyId: string, body: Raw): Promise<PartyMergeEventRecord> {
    return this.repository.unmerge({ tenantId: actor.tenantId, mergedPartyId: uuid(partyId, "partyId"), reason: mergeReason(body.reason), actorId: actor.userId });
  }

  async activeMerges(actor: PartyActor, query: Raw): Promise<readonly ActiveMerge[]> {
    const partyId = optionalUuid(query.party_id ?? query.partyId, "party_id");
    return this.repository.activeMerges({ tenantId: actor.tenantId, limit: positiveInt(query.limit, "limit", 20, 100), ...(partyId ? { partyId } : {}) });
  }

  // Resolvedor da carga (M08-08) e de quem registra pessoas por entrada: a mesma pessoa com o MESMO
  // CPF/CNPJ válido na organização vira UM cadastro e ganha mais um retrato; qualquer outra coisa
  // (sem documento, documento inválido, estrangeiro) cria uma pessoa provisória — nunca funde sozinho.
  async attachEntryRole(actor: PartyActor, raw: Raw): Promise<AttachEntryRoleResult> {
    const processId = uuid(required(raw.process_id ?? raw.processId, "process_id"), "process_id");
    const role = required(raw.role, "role");
    if (!(PROCESS_PARTY_ROLES as readonly string[]).includes(role)) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "role", "role is invalid.");
    const snapshot = raw.snapshot;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "snapshot", "snapshot must be an object.");
    const identityRaw = raw.identity;
    if (!identityRaw || typeof identityRaw !== "object" || Array.isArray(identityRaw)) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "identity", "identity must be an object.");
    const identity = identityRaw as Raw;
    const kind = identity.kind === "COMPANY" ? "COMPANY" : identity.kind === "PERSON" || identity.kind === undefined ? "PERSON" : undefined;
    if (!kind) throw new PartyError(400, "PARTY_VALIDATION_ERROR", "identity.kind", "identity.kind is invalid.");
    const documentKey = optional(identity.document ?? identity.documentKey, "identity.document")?.replace(/\D/g, "");
    const parsed: EntryIdentityInput = {
      kind,
      displayName: required(identity.display_name ?? identity.displayName, "identity.display_name"),
      documentType: optional(identity.document_type ?? identity.documentType, "identity.document_type") ?? "NONE",
      ...(documentKey ? { documentKey } : {}),
      contacts: parseContacts(identity.contacts).map((c): Omit<PartyContact, "id" | "validFrom" | "validTo" | "isCurrent"> => ({
        kind: c.kind as PartyContact["kind"],
        source: String(c.source),
        ...pick(c, "street"),
        ...pick(c, "number"),
        ...pick(c, "complement"),
        ...pick(c, "neighborhood"),
        ...pick(c, "city"),
        ...pick(c, "state"),
        ...pickAs(c, "postal_code", "postalCode"),
        ...pickAs(c, "ibge_code", "ibgeCode"),
        ...pick(c, "phone"),
        ...pick(c, "email"),
      })),
    };
    return this.repository.attachEntryRole({
      tenantId: actor.tenantId,
      processId,
      role: role as ProcessPartyRoleKind,
      snapshot: snapshot as Record<string, unknown>,
      source: required(raw.source, "source"),
      actorId: actor.userId,
      identity: parsed,
    });
  }

  canReadPersonal(actor: PartyActor): boolean {
    return actor.permissions.includes("parties:read_personal");
  }
}

function pick(raw: Raw, field: string): Record<string, string> {
  const value = optional(raw[field], field);
  return value === undefined ? {} : { [field]: value };
}

function pickAs(raw: Raw, field: string, as: string): Record<string, string> {
  const value = optional(raw[field] ?? raw[as], field);
  return value === undefined ? {} : { [as]: value };
}

let memoryMerge: InMemoryPartyMergeRepository | undefined;
let defaultPromise: Promise<PartyMergeService> | undefined;

export function getMemoryPartyMergeRepositoryForTests(): InMemoryPartyMergeRepository {
  memoryMerge ??= new InMemoryPartyMergeRepository(getMemoryPartyRepositoryForTests());
  return memoryMerge;
}

export function resetPartyMergeRuntimeForTests(): void {
  memoryMerge?.reset();
  defaultPromise = undefined;
}

export async function createDefaultPartyMergeService(): Promise<PartyMergeService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new PartyMergeService(getMemoryPartyMergeRepositoryForTests());
  defaultPromise ??= import("./party-merge-prisma.repository.js").then(async (m) => new PartyMergeService(await m.createPrismaPartyMergeRepository()));
  return defaultPromise;
}
