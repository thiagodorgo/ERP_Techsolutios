import { env } from "../../config/env.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach, type UsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { assertCreationRequirements, creationRequirementMissing } from "../creation-requirements/creation-requirements.js";
import {
  InMemoryOperatorProfileRepository,
  type OperatorProfileRepository,
} from "./operator-profile.repository.js";
import type { HolderConsentGrantResult, HolderConsentLock } from "./operator-profile.repository.js";
import type {
  OperatorProfile,
  OperatorProfileActorContext,
  ListOperatorProfileInput,
  ListOperatorProfileResult,
  UpdateOperatorProfileInput,
} from "./operator-profile.types.js";
import { OperatorProfileError } from "./operator-profile.types.js";
import {
  parseLimit,
  parseOffset,
  parseOptionalCnhCategory,
  parseOptionalCnhNumber,
  parseOptionalDate,
  parseOptionalFullName,
  parseOptionalNotes,
  parseOptionalPhone,
  parseOptionalSearch,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./operator-profile.validators.js";

type RawRecord = Record<string, unknown>;

// B-SEG-USUARIO-ALVO B1 — leitor de alcance injetável. Em produção é o `resolveUsersReach` canônico
// (em lote, uma leitura só); o teste sem banco injeta um alcance determinístico no construtor para
// provar a regra (em memória o leitor canônico devolve organização inteira para todos).
export type OperatorProfileReachReader = {
  readonly reachUsers: (input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly userIds: readonly string[];
  }) => Promise<UsersReach>;
};

const defaultReachReader: OperatorProfileReachReader = { reachUsers: resolveUsersReach };

export class OperatorProfileService {
  constructor(
    private readonly repository: OperatorProfileRepository,
    private readonly reachReader: OperatorProfileReachReader = defaultReachReader,
  ) {}

  async list(actor: OperatorProfileActorContext, query: RawRecord): Promise<ListOperatorProfileResult> {
    const hasConsent = readOptionalBoolean(query.has_consent ?? query.hasConsent, "has_consent");
    return this.listVisible(actor, query, { hasConsent });
  }

  /** Lista de escolha de quem não lê o cadastro: a busca olha só o nome e o filtro de rastreamento não tem efeito. */
  listChoices(actor: OperatorProfileActorContext, query: RawRecord): Promise<ListOperatorProfileResult> {
    return this.listVisible(actor, query, { searchNameOnly: true });
  }

  private async listVisible(
    actor: OperatorProfileActorContext,
    query: RawRecord,
    filters: Pick<ListOperatorProfileInput, "hasConsent" | "searchNameOnly">,
  ): Promise<ListOperatorProfileResult> {
    const input: ListOperatorProfileInput = {
      ...filters,
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive, "is_active"),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    const userIds = await this.repository.listUserIds(actor.tenantId);
    const reach = await this.reachReader.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
    const visibleUserIds = userIds.filter((userId) =>
      canReadUserTarget(reach.actorScope, reach.scopeOf(userId), isSamePerson(userId, actor.userId)),
    );
    return this.repository.list({ ...input, userIds: visibleUserIds }); // usuario-alvo=perfil-lista
  }

  async create(actor: OperatorProfileActorContext, body: RawRecord): Promise<OperatorProfile> {
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const trackingConsent = readOptionalBoolean(body.tracking_consent ?? body.trackingConsent, "tracking_consent") ?? false;
    const rawUserId = body.user_id ?? body.userId;
    if (rawUserId == null || (typeof rawUserId === "string" && rawUserId.trim() === "")) {
      throw creationRequirementMissing("operatorProfile", "user_id");
    }
    const userId = parseRequiredUuid(rawUserId, "user_id");
    // B-GRAVE-LOC-CONSENTIMENTO (D-ORQ-568-CONSENTIMENTO-SO-PELO-APP): o cadastro NUNCA nasce com
    // consentimento; ligar é só pelo aceite do titular no app. A recusa espelha a guarda da edição.
    if (trackingConsent === true) {
      throw userId !== actor.userId
        ? new OperatorProfileError(
            422,
            "OPERATOR_PROFILE_CONSENT_HOLDER_ONLY",
            "tracking_consent_holder_only",
            "Only the profile holder can grant tracking consent.",
          )
        : new OperatorProfileError(
            422,
            "OPERATOR_PROFILE_CONSENT_APP_ONLY",
            "tracking_consent_app_only",
            "Tracking consent is granted only by the holder, in the field app.",
          );
    }
    const reach = await this.reachReader.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [userId] });
    this.assertGerivel(actor, userId, reach);
    const input = {
      tenantId: actor.tenantId,
      userId,
      fullName: parseOptionalFullName(body.full_name ?? body.fullName),
      cnhNumber: parseOptionalCnhNumber(body.cnh_number ?? body.cnhNumber),
      cnhCategory: parseOptionalCnhCategory(body.cnh_category ?? body.cnhCategory),
      cnhExpiresAt: parseOptionalDate(body.cnh_expires_at ?? body.cnhExpiresAt, "cnhExpiresAt"),
      trackingConsent: false,
      trackingConsentAt: undefined,
      phone: parseOptionalPhone(body.phone),
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive, "is_active") ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    assertCreationRequirements("operatorProfile", { user_id: userId, full_name: input.fullName, phone: input.phone });
    return this.repository.create(input);
  }

  async get(actor: OperatorProfileActorContext, profileId: string): Promise<OperatorProfile> {
    const loaded = await this.loadReadable(actor, profileId);
    if (!loaded) {
      throw new OperatorProfileError(404, "OPERATOR_PROFILE_NOT_FOUND", "not_found", "Operator profile was not found.");
    }
    return loaded.profile;
  }

  async readableProfiles(actor: OperatorProfileActorContext, ids: readonly string[]) {
    const profiles = await this.repository.findByIds(actor.tenantId, ids);
    const reach = await this.reachReader.reachUsers({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      userIds: profiles.map(profile => profile.userId),
    });
    return new Map(profiles.filter(profile =>
      canReadUserTarget(reach.actorScope, reach.scopeOf(profile.userId), isSamePerson(profile.userId, actor.userId)),
    ).map(profile => [profile.id, profile] as const));
  }

  private async loadReadable(
    actor: OperatorProfileActorContext,
    profileId: string,
  ): Promise<{ readonly profile: OperatorProfile; readonly reach: UsersReach } | undefined> {
    const profile = await this.repository.findById(actor.tenantId, parseRequiredUuid(profileId, "profileId"));
    if (!profile) return undefined;
    const reach = await this.reachReader.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [profile.userId] });
    if (!canReadUserTarget(reach.actorScope, reach.scopeOf(profile.userId), isSamePerson(profile.userId, actor.userId))) {
      return undefined; // usuario-alvo=perfil-detalhe
    }
    return { profile, reach };
  }

  // GERIR (criar e editar): alvo invisível = o 404 do perfil inexistente; visível e não gerenciável = 403.
  private assertGerivel(actor: OperatorProfileActorContext, userId: string, reach: UsersReach): void {
    const same = isSamePerson(userId, actor.userId);
    if (!canReadUserTarget(reach.actorScope, reach.scopeOf(userId), same)) {
      throw new OperatorProfileError(404, "OPERATOR_PROFILE_NOT_FOUND", "not_found", "Operator profile was not found.");
    }
    if (!canManageUserTarget(reach.actorScope, reach.scopeOf(userId), same)) {
      throw new OperatorProfileError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance."); // usuario-alvo=perfil-gerir
    }
  }

  // Ω4C PR-10 — ponte payee(User) → operator_profile tenant-scoped (1:1). Leitura pura: undefined quando o
  // usuário não tem perfil profissional (o chamador — a liquidação de Remunerações — traduz p/ 422).
  async findByUserId(tenantId: string, userId: string): Promise<OperatorProfile | undefined> {
    return this.repository.findByUserId(tenantId, parseRequiredUuid(userId, "userId"));
  }

  // `options.lockTimeoutMs` só vem de quem chama por código (a revogação do titular pelo app, J-568 C2-01), nunca do corpo.
  async update(
    actor: OperatorProfileActorContext,
    profileId: string,
    body: RawRecord,
    options: HolderConsentLock = {},
  ): Promise<OperatorProfile> {
    // A revogação pelo próprio titular no app não autoriza alterações cadastrais.
    const loaded = await this.loadReadable(actor, profileId);
    if (!loaded) {
      throw new OperatorProfileError(404, "OPERATOR_PROFILE_NOT_FOUND", "not_found", "Operator profile was not found.");
    }
    const current = loaded.profile;
    const ownRevocation = isSamePerson(current.userId, actor.userId) &&
      Object.keys(body).length === 1 && (body.tracking_consent === false || body.trackingConsent === false);
    if (!ownRevocation) this.assertGerivel(actor, current.userId, loaded.reach);

    const nextConsent = readOptionalBoolean(body.tracking_consent ?? body.trackingConsent, "tracking_consent");
    // B-SAN3-17 (Emenda 1.8, E17-01; D-ORQ-568-CONSENTIMENTO-SO-PELO-APP): o cadastro DESLIGA o consentimento e nunca o
    // liga, nem quando quem edita é o próprio titular. Ligar é só pelo aceite do titular no app
    // (`POST /mobile/location-consent`, com a regra de ordem decidida na escrita). Com o perfil já ligado, `true` não
    // escreve o campo (no-op), para não desfazer uma revogação que chegue entre a leitura e a escrita (Emenda 1.1).
    if (nextConsent === true && current.trackingConsent !== true) {
      throw current.userId !== actor.userId
        ? new OperatorProfileError(
            422,
            "OPERATOR_PROFILE_CONSENT_HOLDER_ONLY",
            "tracking_consent_holder_only",
            "Only the profile holder can grant tracking consent.",
          )
        : new OperatorProfileError(
            422,
            "OPERATOR_PROFILE_CONSENT_APP_ONLY",
            "tracking_consent_app_only",
            "Tracking consent is granted only by the holder, in the field app.",
          );
    }
    const consent = resolveConsentTransition(current, nextConsent === true ? undefined : nextConsent);

    const input: UpdateOperatorProfileInput = {
      tenantId: actor.tenantId,
      profileId: parseRequiredUuid(profileId, "profileId"),
      // user_id é imutável: não aceita no update (referência estável 1-1).
      fullName: parseOptionalFullName(body.full_name ?? body.fullName),
      cnhNumber: parseOptionalCnhNumber(body.cnh_number ?? body.cnhNumber),
      cnhCategory: parseOptionalCnhCategory(body.cnh_category ?? body.cnhCategory),
      cnhExpiresAt: parseOptionalDate(body.cnh_expires_at ?? body.cnhExpiresAt, "cnhExpiresAt"),
      trackingConsent: consent.trackingConsent,
      trackingConsentAt: consent.trackingConsentAt,
      phone: parseOptionalPhone(body.phone),
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive, "is_active"),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(options.lockTimeoutMs === undefined ? input : { ...input, lockTimeoutMs: options.lockTimeoutMs });
    if (!updated) {
      throw new OperatorProfileError(404, "OPERATOR_PROFILE_NOT_FOUND", "not_found", "Operator profile was not found.");
    }
    return updated;
  }

  // B-SAN3-17 (Emenda 1.7, C16-01): o ACEITE do PRÓPRIO consentimento. A regra de ordem é decidida pelo repositório NA
  // escrita, sobre a linha travada (Postgres) ou sem `await` (memória). Só o titular chega aqui.
  async applyOwnTrackingConsentGrant(
    actor: OperatorProfileActorContext,
    profileId: string,
    decidedAt: Date,
    options: HolderConsentLock = {},
  ): Promise<HolderConsentGrantResult> {
    const current = await this.get(actor, profileId);
    if (!isSamePerson(current.userId, actor.userId)) {
      throw new OperatorProfileError(
        422,
        "OPERATOR_PROFILE_CONSENT_HOLDER_ONLY",
        "tracking_consent_holder_only",
        "Only the profile holder can grant tracking consent.",
      );
    }
    const result = await this.repository.applyHolderConsentGrant({
      tenantId: actor.tenantId,
      profileId: parseRequiredUuid(profileId, "profileId"),
      decidedAt,
      updatedBy: actor.userId,
      ...(options.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: options.lockTimeoutMs }),
    });
    if (!result) {
      throw new OperatorProfileError(404, "OPERATOR_PROFILE_NOT_FOUND", "not_found", "Operator profile was not found.");
    }
    return result;
  }
}

// LGPD — máquina de consentimento de rastreamento:
//  - body sem tracking_consent            → não toca no flag nem no carimbo.
//  - concede (false→true)                 → grava tracking_consent_at = agora.
//  - reafirma (true→true)                 → mantém o carimbo existente (não re-carimba).
//  - revoga (→false)                      → limpa tracking_consent_at (null).
function resolveConsentTransition(
  current: OperatorProfile,
  nextConsent: boolean | undefined,
): { trackingConsent: boolean | undefined; trackingConsentAt: Date | null | undefined } {
  if (nextConsent === undefined) {
    return { trackingConsent: undefined, trackingConsentAt: undefined };
  }
  if (nextConsent === false) {
    return { trackingConsent: false, trackingConsentAt: null };
  }
  // nextConsent === true
  if (current.trackingConsent) {
    return { trackingConsent: true, trackingConsentAt: undefined };
  }
  return { trackingConsent: true, trackingConsentAt: new Date() };
}

const memoryRepository = new InMemoryOperatorProfileRepository();
let defaultServicePromise: Promise<OperatorProfileService> | undefined;

export function createMemoryOperatorProfileService(): OperatorProfileService {
  return new OperatorProfileService(memoryRepository);
}

export function getMemoryOperatorProfileRepositoryForTests(): InMemoryOperatorProfileRepository {
  return memoryRepository;
}

export async function createDefaultOperatorProfileService(): Promise<OperatorProfileService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryOperatorProfileService();
  }
  defaultServicePromise ??= createPrismaOperatorProfileService();
  return defaultServicePromise;
}

export function resetOperatorProfileRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

// A OS aceita tanto o perfil de campo quanto o UUID direto da pessoa.
// A autorização dos dois campos da atribuição é feita em lote pelo serviço de OS.
export async function resolveAssignmentUserId(tenantId: string, operatorId: string): Promise<string> {
  const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
    ? await (await import("./operator-profile-prisma.repository.js")).createPrismaOperatorProfileRepository()
    : memoryRepository;
  return (await repository.findById(tenantId, operatorId))?.userId ?? operatorId;
}

async function createPrismaOperatorProfileService(): Promise<OperatorProfileService> {
  const { createPrismaOperatorProfileRepository } = await import("./operator-profile-prisma.repository.js");
  const repository = await createPrismaOperatorProfileRepository();
  return new OperatorProfileService(repository);
}
