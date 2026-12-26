import { randomUUID } from "node:crypto";

import type {
  OperatorProfile,
  CreateOperatorProfileInput,
  ListOperatorProfileInput,
  ListOperatorProfileResult,
  UpdateOperatorProfileInput,
} from "./operator-profile.types.js";
import { OperatorProfileError } from "./operator-profile.types.js";

export interface OperatorProfileRepository {
  create(input: CreateOperatorProfileInput): Promise<OperatorProfile>;
  list(input: ListOperatorProfileInput): Promise<ListOperatorProfileResult>;
  // B-SEG-USUARIO-ALVO B1 — userIds do tenant (para o alcance em lote da lista) e perfis por id (para o
  // filtro de custódia do estoque), sem o portão de alcance.
  listUserIds(tenantId: string): Promise<readonly string[]>;
  findByIds(tenantId: string, profileIds: readonly string[]): Promise<readonly OperatorProfile[]>;
  findById(tenantId: string, profileId: string): Promise<OperatorProfile | undefined>;
  // Ω4C PR-10 — ponte payee(User) → operator_profile (a folha). 1:1 pela unique (tenant_id, user_id). Leitura
  // tenant-scoped; undefined = usuário sem perfil profissional (usado pela liquidação de Remunerações).
  findByUserId(tenantId: string, userId: string): Promise<OperatorProfile | undefined>;
  update(input: UpdateOperatorProfileInput & HolderConsentLock): Promise<OperatorProfile | undefined>;
  // B-SAN3-17 (Emenda 1.7, C16-01): o ACEITE do titular, com a regra de ordem decidida e gravada no MESMO passo atômico.
  applyHolderConsentGrant(input: HolderConsentGrantInput): Promise<HolderConsentGrantResult | undefined>;
  reset?(): void;
}

// B-SAN3-17 (Emenda 1.7, C16-01): o aceite do PRÓPRIO consentimento, decidido sobre a linha no instante da escrita.
// `superseded` = o perfil está sem consentimento e a última alteração dele não é anterior à decisão (nada é escrito).
export type HolderConsentGrantInput = {
  readonly tenantId: string;
  readonly profileId: string;
  readonly decidedAt: Date;
  readonly updatedBy: string;
} & HolderConsentLock;
// B-SAN3-17 (J-568, C2-01): a decisão do titular pelo app espera a trava da linha no máximo `lockTimeoutMs` (no
// Postgres, `lock_timeout` local da transação). Ausente = sem prazo próprio (o cadastro web). A memória não tem trava.
export type HolderConsentLock = { readonly lockTimeoutMs?: number };
export type HolderConsentGrantResult = { readonly status: "applied" | "superseded"; readonly profile: OperatorProfile };

export class InMemoryOperatorProfileRepository implements OperatorProfileRepository {
  private readonly profiles = new Map<string, OperatorProfile>();

  async create(input: CreateOperatorProfileInput): Promise<OperatorProfile> {
    // Relação 1-1: um perfil por usuário (espelha a unique (tenant_id,user_id) do Postgres).
    if (this.hasUser(input.tenantId, input.userId)) {
      throw new OperatorProfileError(409, "OPERATOR_PROFILE_CONFLICT", "duplicate_profile", "This user already has an operator profile.");
    }

    const now = new Date();
    const profile: OperatorProfile = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.profiles.set(profile.id, profile);
    return profile;
  }

  async list(input: ListOperatorProfileInput): Promise<ListOperatorProfileResult> {
    const filtered = this.sorted()
      .filter((profile) => profile.tenantId === input.tenantId)
      .filter((profile) => input.userIds === undefined || input.userIds.includes(profile.userId))
      .filter((profile) => input.isActive === undefined || profile.isActive === input.isActive)
      .filter((profile) => input.hasConsent === undefined || profile.trackingConsent === input.hasConsent)
      .filter((profile) => matchesSearch(profile, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, profileId: string): Promise<OperatorProfile | undefined> {
    const profile = this.profiles.get(profileId);
    return profile?.tenantId === tenantId ? profile : undefined;
  }

  async listUserIds(tenantId: string): Promise<readonly string[]> {
    return [...this.profiles.values()].filter((profile) => profile.tenantId === tenantId).map((profile) => profile.userId);
  }

  async findByIds(tenantId: string, profileIds: readonly string[]): Promise<readonly OperatorProfile[]> {
    const wanted = new Set(profileIds);
    return [...this.profiles.values()].filter((profile) => profile.tenantId === tenantId && wanted.has(profile.id));
  }

  async findByUserId(tenantId: string, userId: string): Promise<OperatorProfile | undefined> {
    return [...this.profiles.values()].find(
      (profile) => profile.tenantId === tenantId && profile.userId === userId,
    );
  }

  async update(input: UpdateOperatorProfileInput & HolderConsentLock): Promise<OperatorProfile | undefined> {
    const current = await this.findById(input.tenantId, input.profileId);
    if (!current) return undefined;
    // A memória não tem trava de linha: o prazo de espera (J-568, C2-01) não se aplica e não entra no perfil.
    const { lockTimeoutMs: _lockTimeoutMs, ...fields } = input;

    const updated: OperatorProfile = {
      ...current,
      ...definedFields(fields),
      // Consentimento LGPD: null limpa o carimbo de data; undefined preserva o valor atual.
      trackingConsentAt:
        input.trackingConsentAt === undefined ? current.trackingConsentAt : (input.trackingConsentAt ?? undefined),
      updatedAt: new Date(),
    };
    this.profiles.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.profiles.clear();
  }

  // B-SAN3-17 (Emenda 1.5.1, CX3-568-01): leitura SÍNCRONA do consentimento, no instante da chamada, para a escrita
  // da posição em memória conferir e gravar na mesma volta do laço de eventos. `undefined` = sem perfil. Não muda nada.
  trackingConsentNow(tenantId: string, userId: string): boolean | undefined {
    for (const profile of this.profiles.values()) {
      if (profile.tenantId === tenantId && profile.userId === userId) return profile.trackingConsent === true;
    }
    return undefined;
  }

  // B-SAN3-17 (Emenda 1.7, C16-01): a leitura da linha, a regra de ordem e o `set`, SEM `await` entre eles.
  async applyHolderConsentGrant(input: HolderConsentGrantInput): Promise<HolderConsentGrantResult | undefined> {
    const current = this.profiles.get(input.profileId);
    if (!current || current.tenantId !== input.tenantId) return undefined;
    if (current.trackingConsent !== true && input.decidedAt.getTime() <= current.updatedAt.getTime()) {
      return { status: "superseded", profile: current };
    }
    const updated: OperatorProfile = {
      ...current,
      trackingConsent: true,
      trackingConsentAt: current.trackingConsent ? current.trackingConsentAt : new Date(),
      updatedBy: input.updatedBy,
      updatedAt: new Date(),
    };
    this.profiles.set(updated.id, updated);
    return { status: "applied", profile: updated };
  }

  private hasUser(tenantId: string, userId: string): boolean {
    return [...this.profiles.values()].some((profile) => profile.tenantId === tenantId && profile.userId === userId);
  }

  private sorted(): OperatorProfile[] {
    return [...this.profiles.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(profile: OperatorProfile, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [profile.fullName, profile.cnhNumber]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
