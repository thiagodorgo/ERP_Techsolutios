import { env } from "../../../config/env.js";
import { importGeographicCatalog, type GeographicImportInput, type HeldGeographicEntry } from "./geographic-code.import.js";
import { InMemoryGeographicCodeRepository, type GeographicCodeRepository } from "./geographic-code.repository.js";
import type {
  GeographicCode,
  GeographicCodeActorContext,
  ListGeographicCodeInput,
  ListGeographicCodeResult,
  UpdateGeographicCodeInput,
} from "./geographic-code.types.js";
import { GeographicCodeError } from "./geographic-code.types.js";
import {
  parseCode,
  parseKind,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalSearch,
  parseRequiredUuid,
  parseUf,
  parseVersion,
  readOptionalBoolean,
} from "./geographic-code.validators.js";

type RawRecord = Record<string, unknown>;

export class GeographicCodeService {
  constructor(private readonly repository: GeographicCodeRepository) {}

  async list(actor: GeographicCodeActorContext, query: RawRecord): Promise<ListGeographicCodeResult> {
    const input: ListGeographicCodeInput = {
      tenantId: actor.tenantId,
      kind: query.kind === undefined ? undefined : parseKind(query.kind),
      uf: parseUf(query.uf),
      attendedOnly: readOptionalBoolean(query.attended_only ?? query.attendedOnly),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: GeographicCodeActorContext, body: RawRecord): Promise<GeographicCode> {
    const kind = parseKind(body.kind);
    // Linha criada pela rota de organização é SEMPRE da organização do ator (cidade atendida);
    // o catálogo global é escrito pelo importador da plataforma, nunca por aqui.
    return this.repository.create({
      rlsTenantId: actor.tenantId,
      tenantId: actor.tenantId,
      kind,
      code: parseCode(kind, body.code),
      name: parseName(body.name),
      uf: parseUf(body.uf),
      version: parseVersion(body.version),
      isAttended: readOptionalBoolean(body.is_attended ?? body.isAttended) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: GeographicCodeActorContext, codeId: string): Promise<GeographicCode> {
    const code = await this.repository.findById(actor.tenantId, parseRequiredUuid(codeId, "codeId"));
    if (!code) {
      throw new GeographicCodeError(404, "GEO_NOT_FOUND", "not_found", "Geographic code was not found.");
    }
    return code;
  }

  async importCatalog(
    actor: GeographicCodeActorContext,
    input: GeographicImportInput,
  ): Promise<{ globalCreated: number; attendedCreated: number; held: readonly HeldGeographicEntry[] }> {
    assertPlatformCatalogWriter(actor);
    // Carga do catálogo: linhas globais (tenant_id NULL) = catálogo IBGE; atendidas = organização do ator.
    const result = importGeographicCatalog(input);
    for (const row of result.global) {
      await this.repository.create({
        rlsTenantId: actor.tenantId,
        tenantId: null,
        kind: row.kind,
        code: parseCode(row.kind, row.code),
        name: row.name,
        uf: row.uf,
        version: row.version,
        isAttended: row.isAttended,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
    }
    for (const row of result.attended) {
      await this.repository.create({
        rlsTenantId: actor.tenantId,
        tenantId: actor.tenantId,
        kind: row.kind,
        code: parseCode(row.kind, row.code),
        name: row.name,
        uf: row.uf,
        version: row.version,
        isAttended: row.isAttended,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });
    }
    return { globalCreated: result.global.length, attendedCreated: result.attended.length, held: result.held };
  }

  async update(actor: GeographicCodeActorContext, codeId: string, body: RawRecord): Promise<GeographicCode> {
    const input: UpdateGeographicCodeInput = {
      tenantId: actor.tenantId,
      codeId: parseRequiredUuid(codeId, "codeId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      uf: parseUf(body.uf),
      isAttended: readOptionalBoolean(body.is_attended ?? body.isAttended),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new GeographicCodeError(404, "GEO_NOT_FOUND", "not_found", "Geographic code was not found.");
    }
    return updated;
  }
}

function assertPlatformCatalogWriter(actor: GeographicCodeActorContext): void {
  const isPlatformActor = actor.roles.some((role) => role === "platform_admin" || role === "super_admin");
  if (!isPlatformActor || !actor.permissions.includes("geographic:manage")) {
    throw new GeographicCodeError(
      403,
      "GEO_FORBIDDEN",
      "platform_role_required",
      "Only a platform administrator can import the global geographic catalog.",
    );
  }
}

const memoryRepository = new InMemoryGeographicCodeRepository();
let defaultServicePromise: Promise<GeographicCodeService> | undefined;

export function createMemoryGeographicCodeService(): GeographicCodeService {
  return new GeographicCodeService(memoryRepository);
}

export function getMemoryGeographicCodeRepositoryForTests(): InMemoryGeographicCodeRepository {
  return memoryRepository;
}

export async function createDefaultGeographicCodeService(): Promise<GeographicCodeService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryGeographicCodeService();
  }
  defaultServicePromise ??= createPrismaGeographicCodeService();
  return defaultServicePromise;
}

export function resetGeographicCodeRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaGeographicCodeService(): Promise<GeographicCodeService> {
  const { createPrismaGeographicCodeRepository } = await import("./geographic-code-prisma.repository.js");
  const repository = await createPrismaGeographicCodeRepository();
  return new GeographicCodeService(repository);
}