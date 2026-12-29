import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { PersistentAuthorizationService } from "../core-saas/services/persistent-authorization.service.js";
import type { AppendPortalAccessLogInput, PortalAccessLogRepository } from "../portal-shared/index.js";
import {
  AuthorityCredentialError,
  type AuthorityAccessStatus,
  type AuthorityCredential,
  type AuthorityCredentialStatus,
} from "./authority-credential.types.js";
import {
  normalizeUnitText,
  planUnitText,
  unitCreateForbidden,
  unitUpdateForbidden,
  unitYardConflict,
  yardNotAvailable,
  yardNotFound,
} from "./authority-unit-text.js";
import { ensureDefaultYardLink, getMemoryAuthorityUnitRepository, type InMemoryAuthorityUnitRepository } from "./authority-unit.repository.js";
import { AUTHORITY_UNIT_PERMISSIONS } from "./authority-unit.routes.js";
import type { AuthorityUnit, AuthorityUnitKind } from "./authority-unit.types.js";

// Ω5P PR-18a — repositório da AuthorityCredential (memory×prisma pelo mesmo env-gate das demais fatias). A tabela é
// MUTÁVEL (rotação/lockout) — SEM trigger append-only (as escritas de provisionamento são auditadas pelo Ω4C; a
// trilha probatória do ACESSO fica no PortalAccessLog, esse sim append-only). RLS FORCE: o portal/console só
// escreve/lê sob o tenant vinculado.

export type CreateAuthorityCredentialInput = {
  readonly tenantId: string;
  readonly authorityName: string;
  readonly username: string; // já normalizado
  readonly passwordHash: string;
  readonly createdBy: string | null;
  // B-LEG-M09-02 — dados do agente + unidade (opcionais; colunas já existem desde 20261203120000).
  readonly registrationNumber?: string | null;
  readonly functionalCard?: string | null;
  readonly agentName?: string | null;
  readonly authorityUnitId?: string | null;
  // B-LEG-M10-01p — "pode lançar foto". OPCIONAL aqui porque outros testes chamam create direto sem o campo; o
  // SERVIÇO sempre computa o boolean (fail-closed `?? false`). Repositórios defaultam false quando ausente.
  readonly canUploadPhotos?: boolean;
  readonly agentPhone?: string | null;
  readonly agentEmail?: string | null;
  // Ausente = PASSWORD_SET: quem chama `create` direto traz o hash de uma senha conhecida. O cadastro do console usa
  // `provisionWithUnitText`, que grava AWAITING_SEND sempre.
  readonly accessStatus?: AuthorityAccessStatus;
};

// B-CRED-AUTORIDADE-LINK — cadastro do console: órgão e unidade em texto, com o pátio escolhido.
export type ProvisionWithUnitTextInput = {
  readonly tenantId: string;
  readonly authorityName: string;
  readonly unitName: string;
  readonly yardId: string;
  readonly username: string; // já normalizado
  readonly passwordHash: string; // de um segredo descartado: a senha nasce no resgate do link
  readonly createdBy: string;
  readonly registrationNumber: string | null;
  readonly functionalCard: string | null;
  readonly agentName: string | null;
  readonly agentPhone: string;
  readonly agentEmail: string;
  readonly canUploadPhotos: boolean;
  // O que o ator pode fazer com a unidade; aplicado sob a trava, quando já se sabe se é preciso criar ou completar.
  readonly mayCreateUnit: boolean;
  // Contexto em memória. A emissão Prisma relê o acesso na sua transação.
  readonly mayUpdateUnit: boolean;
  readonly scope: EffectiveUserAccessScope;
};

export type ProvisionWithUnitTextResult = {
  readonly credential: AuthorityCredential;
  readonly createdUnits: readonly AuthorityUnit[]; // órgão e unidade que nasceram neste cadastro
  readonly yardFilledUnitId: string | null; // unidade que existia sem pátio e recebeu o escolhido
};

function assertMatchingDefaultYard(defaultYardId: string | null, yardId: string, scope: EffectiveUserAccessScope): void {
  if (defaultYardId === null || defaultYardId === yardId) return;
  if (!canAccessRequiredYard(scope, defaultYardId)) throw yardNotFound();
  throw unitYardConflict();
}

// B-LEG-M09-02 — filtros da lista do CONSOLE (status + unidade). Ausente = sem filtro (lista tudo do tenant).
export type AuthorityCredentialListFilter = {
  readonly status?: AuthorityCredentialStatus;
  readonly authorityUnitId?: string;
};

// B-GRAVE-LOC-GATE-AUTORIDADE — aceite do aviso de localização. O repo grava a VERSÃO aceita + o timestamp E o
// PortalAccessLog JSON numa única transação (Prisma) / append-após-successo (memory) — quem chama pré-computa o
// logEntry (hashes HMAC e outcome allowlisted). O update é condicionado a status='ACTIVE' (credencial não-ACTIVE
// não pode aceitar); o UPDATE retorna a linha e o INSERT do log vive na MESMA transação (qualquer falha reverte tudo).
export type AcceptLocationNoticeInput = {
  readonly tenantId: string;
  readonly id: string;
  readonly version: string;
  readonly acceptedAt: Date;
  readonly logEntry: AppendPortalAccessLogInput;
};

// Entrada do incremento ATÔMICO de falha de login. O threshold/duração vêm da config do BFF; o relógio é injetado
// (mesma base do serviço → paridade com o clock de teste). A DECISÃO de lockout mora no repo (não no serviço).
export type RegisterFailedLoginInput = {
  readonly tenantId: string;
  readonly id: string;
  readonly threshold: number; // nº de falhas consecutivas que TRAVA a credencial
  readonly lockDurationMs: number; // duração do lockout quando o teto é atingido
  readonly nowMs: number; // relógio injetado
};

// Estado pós-update devolvido pelo incremento atômico — só o que a decisão de lockout do serviço precisa (§2.8:
// contador/locked_until NUNCA vão para a resposta pública do login).
export type FailedLoginState = {
  readonly failedLoginCount: number;
  readonly lockedUntil: Date | null;
};

// Porta ESTREITA que o BFF de login consome (subset do repositório): lookup + bookkeeping de tentativa. NUNCA
// expõe create/rotate/suspend ao BFF público (SoD: o BFF autentica, o console provisiona).
export interface AuthorityCredentialLoginPort {
  findByUsername(tenantId: string, username: string): Promise<AuthorityCredential | undefined>;
  // Resolve a credencial ativa da sessão JWE por id (tenant-scoped). O BFF do aviso de localização/censo 403 usa
  // isto para ler o aceite SEM expor username/senha (a sessão só carrega credentialId).
  findById(tenantId: string, id: string): Promise<AuthorityCredential | undefined>;
  // Contabiliza UMA falha de login de forma ATÔMICA (incremento no banco + decisão de lockout embutida) e RETORNA o
  // estado pós-update. Fecha a race de lost-update: N falhas CONCORRENTES na mesma credencial somam +N — o incremento
  // é AUTO-REFERENTE (Postgres serializa os updaters via row lock/EvalPlanQual; o InMemory soma sobre o valor ATUAL
  // da linha, sem read-modify-write no serviço). MUTÁVEL, sobrevive a restart (linha sob RLS). reset-na-expiração
  // embutido: se um lockout anterior JÁ expirou, esta falha reinicia a contagem em 1.
  registerFailedLogin(input: RegisterFailedLoginInput): Promise<FailedLoginState>;
  // Zera o estado de falha e carimba o último login OK.
  resetLoginState(tenantId: string, id: string, lastLoginAt: Date): Promise<void>;
  // B-GRAVE-LOC-GATE-AUTORIDADE — aceita o aviso (versão + timestamp) e grava o PortalAccessLog na MESMA unidade de
  // escrita (transação no Prisma / append ao sink no memory, SÓ após o update bem-sucedido). undefined = credencial
  // ausente ou não-ACTIVE no tenant (não aceita).
  acceptLocationNotice(input: AcceptLocationNoticeInput): Promise<AuthorityCredential | undefined>;
  // Memory-only: liga o SINK do PortalAccessLog que o serviço injeta (o singleton é compartilhado entre serviços de
  // teste; o sink é rebindado a cada construção para o log do teste corrente). Prisma ignora (opcional).
  bindAccessLog?(sink: PortalAccessLogRepository): void;
}

export interface AuthorityCredentialRepository extends AuthorityCredentialLoginPort {
  create(input: CreateAuthorityCredentialInput): Promise<AuthorityCredential>;
  // Acha ou cria a unidade digitada e grava a credencial, tudo numa unidade de escrita só.
  provisionWithUnitText(input: ProvisionWithUnitTextInput): Promise<ProvisionWithUnitTextResult>;
  findById(tenantId: string, id: string): Promise<AuthorityCredential | undefined>;
  list(tenantId: string, filter?: AuthorityCredentialListFilter): Promise<readonly AuthorityCredential[]>;
  // B-LEG-M09-02 — edição dos campos do agente/vínculo de unidade (PATCH parcial; undefined = não muda).
  updateAgentFields(
    tenantId: string,
    id: string,
    patch: {
      readonly registrationNumber?: string | null;
      readonly functionalCard?: string | null;
      readonly agentName?: string | null;
      readonly authorityUnitId?: string | null;
    },
  ): Promise<AuthorityCredential | undefined>;
  // Setter ABSOLUTO do estado de falha (last-write-wins) — provisionamento/seed administrativo e testes; NÃO é o
  // caminho contendível do login (esse usa registerFailedLogin, incremento atômico).
  applyFailedLogin(tenantId: string, id: string, failedLoginCount: number, lockedUntil: Date | null): Promise<void>;
  // Suspender/revogar: muda o status. Revogar revoga junto os links de acesso em aberto. undefined se não existir.
  updateStatus(tenantId: string, id: string, status: AuthorityCredentialStatus): Promise<AuthorityCredential | undefined>;
  // B-LEG-M10-01p — set absoluto da permissão de lançar foto (POST dedicado). undefined se não existir.
  updateCanUploadPhotos(tenantId: string, id: string, canUploadPhotos: boolean): Promise<AuthorityCredential | undefined>;
}

// ── InMemory (dev/test) ─────────────────────────────────────────────────────────────────────────────────────────
type Row = {
  id: string;
  tenantId: string;
  authorityName: string;
  username: string;
  passwordHash: string;
  status: AuthorityCredentialStatus;
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  registrationNumber: string | null;
  functionalCard: string | null;
  agentName: string | null;
  authorityUnitId: string | null;
  agentPhone: string | null;
  agentEmail: string | null;
  accessStatus: AuthorityAccessStatus;
  canUploadPhotos: boolean;
  createdBy: string | null;
  locationNoticeVersion: string | null;
  locationNoticeAcceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toEntity(row: Row): AuthorityCredential {
  return { ...row };
}

export type InMemoryAccessLinkRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly credentialId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  sentAt: Date | null;
  usedAt: Date | null;
  revokedAt: Date | null;
};

export type InMemoryAuthorityCredentialOptions = {
  readonly units?: InMemoryAuthorityUnitRepository;
  // Em memória não há cadastro de pátio: sem este leitor, todo pátio vale como ativo.
  readonly yardState?: (tenantId: string, yardId: string) => "active" | "inactive" | undefined;
};

export class InMemoryAuthorityCredentialRepository implements AuthorityCredentialRepository {
  private readonly rows: Row[] = [];
  // Os links moram junto da credencial para a revogação e o resgate serem uma escrita só, como na transação do Prisma.
  readonly accessLinks: InMemoryAccessLinkRow[] = [];
  private provisioning: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: InMemoryAuthorityCredentialOptions = {}) {}
  // Sink do PortalAccessLog injetado pelo serviço (bindAccessLog). O append do aceite só acontece APÓS o update
  // bem-sucedido da linha — paridade com a transação do Prisma (onde INSERT+UPDATE revertem juntos num eventual error).
  private accessLogSink: PortalAccessLogRepository | undefined = undefined;

  async create(input: CreateAuthorityCredentialInput): Promise<AuthorityCredential> {
    // Espelha o UNIQUE(tenant_id, username) — a 2ª credencial com o mesmo username no tenant é 409.
    const clash = this.rows.some((row) => row.tenantId === input.tenantId && row.username === input.username);
    if (clash) {
      throw duplicateUsername();
    }
    const now = new Date();
    const row: Row = {
      id: randomUUID(),
      tenantId: input.tenantId,
      authorityName: input.authorityName,
      username: input.username,
      passwordHash: input.passwordHash,
      status: "ACTIVE",
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: null,
      registrationNumber: input.registrationNumber ?? null,
      functionalCard: input.functionalCard ?? null,
      agentName: input.agentName ?? null,
      authorityUnitId: input.authorityUnitId ?? null,
      agentPhone: input.agentPhone ?? null,
      agentEmail: input.agentEmail ?? null,
      accessStatus: input.accessStatus ?? "PASSWORD_SET",
      // Fail-closed para chamadores diretos (testes de outras fatias): ausente → false. O serviço SEMPRE
      // passa o boolean já calculado (default `?? false` lá, âncora MP-5), então este ternário só é exercido
      // por chamadas diretas ao repositório.
      canUploadPhotos: input.canUploadPhotos === undefined ? false : input.canUploadPhotos,
      createdBy: input.createdBy,
      locationNoticeVersion: null,
      locationNoticeAcceptedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(row);
    return toEntity(row);
  }

  // Um cadastro por vez: espelha a trava consultiva do Prisma.
  provisionWithUnitText(input: ProvisionWithUnitTextInput): Promise<ProvisionWithUnitTextResult> {
    const result = this.provisioning.then(() => this.provisionNow(input));
    this.provisioning = result.catch(() => undefined);
    return result;
  }

  private async provisionNow(input: ProvisionWithUnitTextInput): Promise<ProvisionWithUnitTextResult> {
    const units = this.options.units ?? getMemoryAuthorityUnitRepository();
    const yard = this.options.yardState ? this.options.yardState(input.tenantId, input.yardId) : "active";
    if (!yard) throw yardNotFound();
    if (yard === "inactive") throw yardNotAvailable();
    const plan = planUnitText(await units.list(input.tenantId), input);
    if (plan.mustCreateUnit && !input.mayCreateUnit) throw unitCreateForbidden();
    if (plan.unit) assertMatchingDefaultYard(plan.unit.defaultYardId, input.yardId, input.scope);
    const needsLink = plan.unit !== undefined && !units.hasActiveYardLink(input.tenantId, plan.unit.id, input.yardId);
    if ((plan.mustCreateUnit || plan.mustFillYard || needsLink) && !input.mayUpdateUnit) throw unitUpdateForbidden();
    // Sem transação para desfazer, a repetição do usuário é conferida antes de criar a unidade.
    if (await this.findByUsername(input.tenantId, input.username)) throw duplicateUsername();

    const createdUnits: AuthorityUnit[] = [];
    const createUnit = async (kind: AuthorityUnitKind, name: string, parentUnitId: string | null): Promise<AuthorityUnit> => {
      const unit = await units.create({ tenantId: input.tenantId, kind, name, parentUnitId, defaultYardId: input.yardId, createdBy: input.createdBy });
      createdUnits.push(unit);
      return unit;
    };
    const agency = plan.agency ?? (await createUnit("ORGAO", input.authorityName, null));
    const unit = plan.unit ?? (await createUnit("UOP", input.unitName, agency.id));
    if (plan.mustFillYard) await units.update(input.tenantId, unit.id, { defaultYardId: input.yardId, updatedBy: input.createdBy });
    if (needsLink) units.ensureYardLink(input.tenantId, unit.id, input.yardId);
    const credential = await this.create({ ...input, authorityUnitId: unit.id, accessStatus: "AWAITING_SEND" });
    return { credential, createdUnits, yardFilledUnitId: plan.mustFillYard ? unit.id : null };
  }

  async findByUsername(tenantId: string, username: string): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.username === username);
    return row ? toEntity(row) : undefined;
  }

  async findById(tenantId: string, id: string): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    return row ? toEntity(row) : undefined;
  }

  async list(tenantId: string, filter?: AuthorityCredentialListFilter): Promise<readonly AuthorityCredential[]> {
    return this.rows
      .filter(
        (r) =>
          r.tenantId === tenantId &&
          (filter?.status === undefined || r.status === filter.status) &&
          (filter?.authorityUnitId === undefined || r.authorityUnitId === filter.authorityUnitId),
      )
      .map(toEntity);
  }

  async updateAgentFields(
    tenantId: string,
    id: string,
    patch: {
      readonly registrationNumber?: string | null;
      readonly functionalCard?: string | null;
      readonly agentName?: string | null;
      readonly authorityUnitId?: string | null;
    },
  ): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    if (patch.registrationNumber !== undefined) row.registrationNumber = patch.registrationNumber;
    if (patch.functionalCard !== undefined) row.functionalCard = patch.functionalCard;
    if (patch.agentName !== undefined) row.agentName = patch.agentName;
    if (patch.authorityUnitId !== undefined) row.authorityUnitId = patch.authorityUnitId;
    row.updatedAt = new Date();
    return toEntity(row);
  }

  async applyFailedLogin(tenantId: string, id: string, failedLoginCount: number, lockedUntil: Date | null): Promise<void> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return;
    row.failedLoginCount = failedLoginCount;
    row.lockedUntil = lockedUntil;
    row.updatedAt = new Date();
  }

  async registerFailedLogin(input: RegisterFailedLoginInput): Promise<FailedLoginState> {
    // JS é single-threaded e ESTE corpo é 100% síncrono (sem await entre a leitura e a escrita) → chamadas via
    // Promise.all serializam naturalmente: cada uma soma sobre o `failedLoginCount` ATUAL da linha (não sobre um
    // valor lido antes do await do scrypt no serviço). Espelha a serialização do UPDATE atômico do Postgres.
    const row = this.rows.find((r) => r.tenantId === input.tenantId && r.id === input.id);
    if (!row) return { failedLoginCount: 0, lockedUntil: null };
    // reset-na-expiração: se um lockout anterior JÁ expirou, esta falha reinicia a contagem em 1.
    const expired = row.lockedUntil !== null && row.lockedUntil.getTime() <= input.nowMs;
    const failedLoginCount = expired ? 1 : row.failedLoginCount + 1;
    const lockedUntil = failedLoginCount >= input.threshold ? new Date(input.nowMs + input.lockDurationMs) : null;
    row.failedLoginCount = failedLoginCount;
    row.lockedUntil = lockedUntil;
    row.updatedAt = new Date();
    return { failedLoginCount, lockedUntil };
  }

  async resetLoginState(tenantId: string, id: string, lastLoginAt: Date): Promise<void> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return;
    row.failedLoginCount = 0;
    row.lockedUntil = null;
    row.lastLoginAt = lastLoginAt;
    row.updatedAt = new Date();
  }

  // Escrita do acesso por link (só `InMemoryAuthorityAccessLinkRepository` chama): situação e, no resgate, a senha.
  applyAccess(tenantId: string, id: string, accessStatus: AuthorityAccessStatus, passwordHash?: string): AuthorityCredential | undefined {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    row.accessStatus = accessStatus;
    if (passwordHash !== undefined) {
      row.passwordHash = passwordHash;
      row.failedLoginCount = 0;
      row.lockedUntil = null;
    }
    row.updatedAt = new Date();
    return toEntity(row);
  }

  revokeOpenLinks(tenantId: string, credentialId: string): void {
    for (const link of this.accessLinks) {
      if (link.tenantId === tenantId && link.credentialId === credentialId && !link.usedAt && !link.revokedAt) link.revokedAt = new Date();
    }
  }

  async updateStatus(tenantId: string, id: string, status: AuthorityCredentialStatus): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    row.status = status;
    if (status === "REVOKED") this.revokeOpenLinks(tenantId, id);
    row.updatedAt = new Date();
    return toEntity(row);
  }

  async updateCanUploadPhotos(tenantId: string, id: string, canUploadPhotos: boolean): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    row.canUploadPhotos = canUploadPhotos;
    row.updatedAt = new Date();
    return toEntity(row);
  }

  async acceptLocationNotice(input: AcceptLocationNoticeInput): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === input.tenantId && r.id === input.id && r.status === "ACTIVE");
    if (!row) return undefined;
    const updatedAt = new Date();
    // Só publica a nova versão depois que o append termina: se o sink falhar, a linha em memória continua intacta,
    // espelhando o rollback do UPDATE+INSERT executados pelo Prisma no mesmo withTenantRls.
    if (this.accessLogSink) await this.accessLogSink.append(input.logEntry);
    row.locationNoticeVersion = input.version;
    row.locationNoticeAcceptedAt = input.acceptedAt;
    row.updatedAt = updatedAt;
    return toEntity(row);
  }

  bindAccessLog(sink: PortalAccessLogRepository): void {
    this.accessLogSink = sink;
  }
  reset(): void {
    this.rows.length = 0;
    this.accessLinks.length = 0;
  }
}

// Singleton in-memory COMPARTILHADO entre o serviço de provisionamento (/api/v1) e a porta de login do BFF, para
// que em dev/memory uma credencial provisionada seja vista pelo login (paridade com o Prisma, que é 1 tabela só).
const memoryRepository = new InMemoryAuthorityCredentialRepository();

export function getMemoryAuthorityCredentialRepository(): InMemoryAuthorityCredentialRepository {
  return memoryRepository;
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
export type AuthorityCredentialPrismaRow = {
  id: string;
  tenant_id: string;
  authority_name: string;
  username: string;
  password_hash: string;
  status: string;
  failed_login_count: number;
  locked_until: Date | null;
  last_login_at: Date | null;
  registration_number: string | null;
  functional_card: string | null;
  agent_name: string | null;
  authority_unit_id: string | null;
  agent_phone: string | null;
  agent_email: string | null;
  access_status: string;
  can_upload_photos: boolean;
  created_by: string | null;
  location_notice_version: string | null;
  location_notice_accepted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

type PrismaRow = AuthorityCredentialPrismaRow;

export function authorityCredentialFromPrisma(row: PrismaRow): AuthorityCredential {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    authorityName: row.authority_name,
    username: row.username,
    passwordHash: row.password_hash,
    status: row.status as AuthorityCredentialStatus,
    failedLoginCount: Number(row.failed_login_count),
    lockedUntil: row.locked_until,
    lastLoginAt: row.last_login_at,
    registrationNumber: row.registration_number,
    functionalCard: row.functional_card,
    agentName: row.agent_name,
    authorityUnitId: row.authority_unit_id,
    agentPhone: row.agent_phone,
    agentEmail: row.agent_email,
    accessStatus: row.access_status as AuthorityAccessStatus,
    // B-LEG-M10-01p — mapeamento real Da coluna (EMX-3): sem isto a produção FALHA FECHADA e perde acesso às fotos.
    canUploadPhotos: row.can_upload_photos,
    createdBy: row.created_by,
    locationNoticeVersion: row.location_notice_version,
    locationNoticeAcceptedAt: row.location_notice_accepted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const fromPrisma = authorityCredentialFromPrisma;

function duplicateUsername(): AuthorityCredentialError {
  return new AuthorityCredentialError(409, "AUTHORITY_USERNAME_CONFLICT", "duplicate_username", "A credential with this username already exists.");
}

type UnitPrismaRow = {
  id: string;
  tenant_id: string;
  kind: string;
  name: string;
  parent_unit_id: string | null;
  default_yard_id: string | null;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
};

function unitFromPrisma(row: UnitPrismaRow): AuthorityUnit {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    kind: row.kind as AuthorityUnitKind,
    name: row.name,
    parentUnitId: row.parent_unit_id,
    defaultYardId: row.default_yard_id,
    isActive: row.is_active,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUsernameUniqueViolation(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("authority_credentials_tenant_id_username_key") || text.includes("23505");
}

// Todas as operações passam por withTenantRls(tenant vinculado) — RLS FORCE garante que o console/BFF jamais lê ou
// escreve a credencial de OUTRO tenant (mata a enumeração cross-tenant no login e no provisionamento).
export class PrismaAuthorityCredentialRepository implements AuthorityCredentialRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async create(input: CreateAuthorityCredentialInput): Promise<AuthorityCredential> {
    // Fail-closed p/ chamadores diretos sem o campo. O serviço já passa o boolean calculado.
    const canUploadPhotos = input.canUploadPhotos === undefined ? false : input.canUploadPhotos;
    try {
      return await withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
        const rows = await tx.$queryRaw<PrismaRow[]>`
          INSERT INTO authority_credentials
            (tenant_id, authority_name, username, password_hash, created_by,
             registration_number, functional_card, agent_name, authority_unit_id, can_upload_photos,
             agent_phone, agent_email, access_status)
          VALUES (${input.tenantId}::uuid, ${input.authorityName}, ${input.username}, ${input.passwordHash}, ${input.createdBy}::uuid,
             ${input.registrationNumber ?? null}, ${input.functionalCard ?? null}, ${input.agentName ?? null}, ${input.authorityUnitId ?? null}::uuid,
             ${canUploadPhotos}, ${input.agentPhone ?? null}, ${input.agentEmail ?? null}, ${input.accessStatus ?? "PASSWORD_SET"})
          RETURNING *
        `;
        return fromPrisma(rows[0]);
      });
    } catch (error) {
      if (isUsernameUniqueViolation(error)) throw duplicateUsername();
      throw error;
    }
  }

  // B-CRED-AUTORIDADE-LINK (P-CRED-1 = R1) — as consultas ficam no próprio callback: a guarda T13 só reconhece ali o
  // contexto da organização.
  async provisionWithUnitText(input: ProvisionWithUnitTextInput): Promise<ProvisionWithUnitTextResult> {
    // A trava é por ÓRGÃO, e não por órgão+unidade: duas unidades novas do mesmo órgão novo criariam o órgão duas vezes.
    const lockKey = `authority-unit-text:${input.tenantId}:${normalizeUnitText(input.authorityName)}`;
    try {
      return await withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
        await acquireNamedLockExclusive(tx, lockKey);
        const actor = { tenantId: input.tenantId, userId: input.createdBy };
        const scope = await readEffectiveReachInTx(tx, actor);
        if (!canAccessRequiredYard(scope, input.yardId)) throw yardNotFound();

        const yard = await tx.$queryRaw<Array<{ active: boolean }>>`
          SELECT active FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.yardId}::uuid FOR SHARE
        `;
        if (!yard[0]) throw yardNotFound();
        if (!yard[0].active) throw yardNotAvailable();
        const units = await tx.$queryRaw<UnitPrismaRow[]>`
          SELECT * FROM authority_units WHERE tenant_id = ${input.tenantId}::uuid
        `;
        const plan = planUnitText(units.map(unitFromPrisma), input);
        if (plan.mustCreateUnit && (!input.mayCreateUnit || !scope.organizationWide)) throw unitCreateForbidden();

        const assertMayWriteDefaultLink = async (): Promise<void> => {
          const authorization = new PersistentAuthorizationService(
            {
              listByUserForTenant: async (userId, tenantId) => tx.userRoleAssignment.findMany({
                where: { tenant_id: tenantId, user_id: userId },
                select: { role: { select: { id: true, key: true } } },
              }),
            },
            {
              listPermissionsByRoleId: async (roleId) => tx.rolePermission.findMany({
                where: { role_id: roleId }, select: { permission: { select: { key: true } } },
              }),
            },
            {
              findStatusForTenant: async (userId, tenantId) => {
                const user = await tx.user.findFirst({
                  where: { tenant_id: tenantId, id: userId },
                  select: { status: true, local_auth_credentials: { select: { must_change_password: true } } },
                });
                return user ? {
                  status: user.status,
                  mustChangePassword: user.local_auth_credentials.some((credential) => credential.must_change_password),
                } : null;
              },
            },
            {
              listByUserForTenant: async (userId, tenantId) => tx.userPermissionGrant.findMany({
                where: { tenant_id: tenantId, user_id: userId }, include: { permission: true },
              }),
            },
          );
          const currentScope = await readEffectiveReachInTx(tx, actor);
          if (!canAccessRequiredYard(currentScope, input.yardId)) throw yardNotFound();
          const effective = await authorization.resolveForActor(actor);
          if (!currentScope.organizationWide || !effective.permissions.includes(AUTHORITY_UNIT_PERMISSIONS.update)) {
            throw unitUpdateForbidden();
          }
        };
        if (plan.mustCreateUnit) await assertMayWriteDefaultLink();

        const createdUnits: AuthorityUnit[] = [];
        let agencyId = plan.agency?.id;
        if (!agencyId) {
          // O órgão também nasce com pátio.
          const rows = await tx.$queryRaw<UnitPrismaRow[]>`
            INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, default_yard_id, is_active, created_by, updated_by)
            VALUES (${input.tenantId}::uuid, 'ORGAO', ${input.authorityName}::text, NULL, ${input.yardId}::uuid, true, ${input.createdBy}::uuid, ${input.createdBy}::uuid)
            RETURNING *
          `;
          createdUnits.push(unitFromPrisma(rows[0]!));
          agencyId = rows[0]!.id;
          await ensureDefaultYardLink(tx, input.tenantId, agencyId, input.yardId, input.createdBy);
        }
        let unitId = plan.unit?.id;
        let yardFilledUnitId: string | null = null;
        if (!unitId) {
          const rows = await tx.$queryRaw<UnitPrismaRow[]>`
            INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, default_yard_id, is_active, created_by, updated_by)
            VALUES (${input.tenantId}::uuid, 'UOP', ${input.unitName}::text, ${agencyId}::uuid, ${input.yardId}::uuid, true, ${input.createdBy}::uuid, ${input.createdBy}::uuid)
            RETURNING *
          `;
          createdUnits.push(unitFromPrisma(rows[0]!));
          unitId = rows[0]!.id;
          await ensureDefaultYardLink(tx, input.tenantId, unitId, input.yardId, input.createdBy);
        } else {
          // O editor administrativo trava esta mesma unidade antes de alterar a configuração.
          const [held] = await tx.$queryRaw<Array<{ default_yard_id: string | null }>>`
            SELECT default_yard_id FROM authority_units
            WHERE tenant_id = ${input.tenantId}::uuid AND id = ${unitId}::uuid AND is_active
            FOR NO KEY UPDATE
          `;
          if (!held) throw unitYardConflict();
          assertMatchingDefaultYard(held.default_yard_id, input.yardId, scope);
          const [activeLink] = await tx.$queryRaw<Array<{ unit_id: string }>>`
            SELECT unit_id FROM authority_unit_yards
            WHERE tenant_id = ${input.tenantId}::uuid AND unit_id = ${unitId}::uuid
              AND yard_id = ${input.yardId}::uuid AND is_active
            FOR SHARE
          `;
          if (held.default_yard_id === null || !activeLink) {
            await assertMayWriteDefaultLink();
            if (held.default_yard_id === null) {
              await tx.$executeRaw`
                UPDATE authority_units SET default_yard_id = ${input.yardId}::uuid, updated_by = ${input.createdBy}::uuid, updated_at = now()
                WHERE tenant_id = ${input.tenantId}::uuid AND id = ${unitId}::uuid AND default_yard_id IS NULL
              `;
              yardFilledUnitId = unitId;
            }
            if (!activeLink) await ensureDefaultYardLink(tx, input.tenantId, unitId, input.yardId, input.createdBy);
          }
        }
        const rows = await tx.$queryRaw<PrismaRow[]>`
          INSERT INTO authority_credentials
            (tenant_id, authority_name, username, password_hash, created_by,
             registration_number, functional_card, agent_name, authority_unit_id, can_upload_photos,
             agent_phone, agent_email, access_status)
          VALUES (${input.tenantId}::uuid, ${input.authorityName}, ${input.username}, ${input.passwordHash}, ${input.createdBy}::uuid,
             ${input.registrationNumber}, ${input.functionalCard}, ${input.agentName}, ${unitId}::uuid, ${input.canUploadPhotos},
             ${input.agentPhone}, ${input.agentEmail}, 'AWAITING_SEND')
          RETURNING *
        `;
        return { credential: fromPrisma(rows[0]!), createdUnits, yardFilledUnitId };
      });
    } catch (error) {
      if (isUsernameUniqueViolation(error)) throw duplicateUsername();
      throw error;
    }
  }

  async findByUsername(tenantId: string, username: string): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_credentials WHERE tenant_id = ${tenantId}::uuid AND username = ${username} LIMIT 1
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async findById(tenantId: string, id: string): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_credentials WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid LIMIT 1
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async list(tenantId: string, filter?: AuthorityCredentialListFilter): Promise<readonly AuthorityCredential[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const status = filter?.status ?? null;
      const authorityUnitId = filter?.authorityUnitId ?? null;
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_credentials
        WHERE tenant_id = ${tenantId}::uuid
          AND (${status}::text IS NULL OR status = ${status}::text)
          AND (${authorityUnitId}::uuid IS NULL OR authority_unit_id = ${authorityUnitId}::uuid)
        ORDER BY created_at DESC
      `;
      return rows.map(fromPrisma);
    });
  }

  async updateAgentFields(
    tenantId: string,
    id: string,
    patch: {
      readonly registrationNumber?: string | null;
      readonly functionalCard?: string | null;
      readonly agentName?: string | null;
      readonly authorityUnitId?: string | null;
    },
  ): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      // COALESCE por coluna: campo ausente no patch preserva o valor atual (semântica PATCH).
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials SET
          registration_number = COALESCE(${patch.registrationNumber ?? null}::text, registration_number),
          functional_card = COALESCE(${patch.functionalCard ?? null}::text, functional_card),
          agent_name = COALESCE(${patch.agentName ?? null}::text, agent_name),
          authority_unit_id = CASE
            WHEN ${patch.authorityUnitId === undefined}::boolean THEN authority_unit_id
            ELSE ${patch.authorityUnitId ?? null}::uuid END,
          updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        RETURNING *
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async applyFailedLogin(tenantId: string, id: string, failedLoginCount: number, lockedUntil: Date | null): Promise<void> {
    await withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.$executeRaw`
        UPDATE authority_credentials
        SET failed_login_count = ${failedLoginCount}, locked_until = ${lockedUntil}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
      `,
    );
  }

  async registerFailedLogin(input: RegisterFailedLoginInput): Promise<FailedLoginState> {
    const now = new Date(input.nowMs);
    // O timestamp do lockout é pré-computado em JS e passado como parâmetro Date (timestamptz), como no applyFailedLogin.
    // NÃO usar `${now} + make_interval(...)` no SQL: no CASE, o Postgres infere o parâmetro como `interval` e o resultado
    // vira interval, quebrando a atribuição a locked_until (timestamptz) — 42804. O CASE com um THEN timestamptz + ELSE
    // NULL resolve limpo para timestamptz.
    const lockCandidate = new Date(input.nowMs + input.lockDurationMs);
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      // UM ÚNICO UPDATE atômico: o incremento `failed_login_count + 1` é AUTO-REFERENTE → sob N updaters concorrentes
      // na MESMA linha o Postgres pega o row lock e (via EvalPlanQual) re-lê a versão commitada de cada um, somando
      // +1 determinístico por falha (fecha o lost-update). reset-na-expiração e decisão de lockout embutidos no MESMO
      // statement; READ COMMITTED basta. tenant-scoped sob RLS (não muda tenant_id → RLS intacta).
      const rows = await tx.$queryRaw<Array<{ failed_login_count: number | bigint; locked_until: Date | null }>>`
        UPDATE authority_credentials
        SET failed_login_count = CASE
              WHEN locked_until IS NOT NULL AND locked_until <= ${now} THEN 1
              ELSE failed_login_count + 1 END,
            locked_until = CASE
              WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= ${now} THEN 1
                         ELSE failed_login_count + 1 END) >= ${input.threshold}
                THEN ${lockCandidate}::timestamptz
              ELSE NULL END,
            updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.id}::uuid
        RETURNING failed_login_count, locked_until
      `;
      const row = rows[0];
      // Linha ausente (credencial sumiu entre o lookup e o update — só teórico): trata como não-travado (o login já
      // é `invalid` por senha errada; o serviço não revela nada). Nunca acontece no fluxo real (credencial existe).
      if (!row) return { failedLoginCount: 0, lockedUntil: null };
      return { failedLoginCount: Number(row.failed_login_count), lockedUntil: row.locked_until };
    });
  }

  async resetLoginState(tenantId: string, id: string, lastLoginAt: Date): Promise<void> {
    await withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.$executeRaw`
        UPDATE authority_credentials
        SET failed_login_count = 0, locked_until = NULL, last_login_at = ${lastLoginAt}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
      `,
    );
  }

  async updateStatus(tenantId: string, id: string, status: AuthorityCredentialStatus): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials
        SET status = ${status}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        RETURNING *
      `;
      if (rows[0] && status === "REVOKED") {
        await tx.$executeRaw`
          UPDATE authority_credential_access_links SET revoked_at = now()
          WHERE tenant_id = ${tenantId}::uuid AND credential_id = ${id}::uuid AND used_at IS NULL AND revoked_at IS NULL
        `;
      }
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async updateCanUploadPhotos(tenantId: string, id: string, canUploadPhotos: boolean): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials
        SET can_upload_photos = ${canUploadPhotos}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        RETURNING *
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  // B-GRAVE-LOC-GATE-AUTORIDADE — atomicidade E2 §7: UPDATE da credencial (ACTIVE only) + INSERT do PortalAccessLog
  // na MESMA transação do withTenantRls. O logEntry chega com os hashes JÁ pré-computados pelo serviço (allowlist).
  // Se o INSERT violar o CHECK de action / trigger append-only, a transação INTEIRA reverte (credencial NÃO grava).
  async acceptLocationNotice(input: AcceptLocationNoticeInput): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials
        SET location_notice_version = ${input.version},
            location_notice_accepted_at = ${input.acceptedAt},
            updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.id}::uuid AND status = 'ACTIVE'
        RETURNING *
      `;
      if (!rows[0]) return undefined;
      // O INSERT mora na MESMA transação do UPDATE (§2.8: sem bypass — o repo nunca chama um sink separado aqui).
      await tx.$executeRaw`
        INSERT INTO portal_access_logs
          (tenant_id, portal, action, outcome, process_id, query_fingerprint, ip_hash, user_agent, session_id, occurred_at)
        VALUES (
          ${input.logEntry.tenantId}::uuid,
          ${input.logEntry.portal}::text,
          ${input.logEntry.action}::text,
          ${input.logEntry.outcome}::text,
          ${input.logEntry.processId ?? null}::uuid,
          ${input.logEntry.queryFingerprint ?? null}::text,
          ${input.logEntry.ipHash}::text,
          ${input.logEntry.userAgent ?? null}::text,
          ${input.logEntry.sessionId ?? null}::text,
          ${input.logEntry.occurredAt}::timestamptz
        )
      `;
      return fromPrisma(rows[0]);
    });
  }
}

export async function createPrismaAuthorityCredentialRepository(): Promise<PrismaAuthorityCredentialRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityCredentialRepository(prisma);
}
