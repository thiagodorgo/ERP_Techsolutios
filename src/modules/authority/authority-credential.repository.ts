import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AppendPortalAccessLogInput, PortalAccessLogRepository } from "../portal-shared/index.js";
import {
  AuthorityCredentialError,
  type AuthorityCredential,
  type AuthorityCredentialStatus,
} from "./authority-credential.types.js";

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
};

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
  // Rotação de senha: troca o hash E zera o lockout (senha nova = conta destravada). undefined se não existir.
  rotatePassword(tenantId: string, id: string, passwordHash: string): Promise<AuthorityCredential | undefined>;
  // Suspender/revogar: muda o status. undefined se não existir.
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

export class InMemoryAuthorityCredentialRepository implements AuthorityCredentialRepository {
  private readonly rows: Row[] = [];
  // Sink do PortalAccessLog injetado pelo serviço (bindAccessLog). O append do aceite só acontece APÓS o update
  // bem-sucedido da linha — paridade com a transação do Prisma (onde INSERT+UPDATE revertem juntos num eventual error).
  private accessLogSink: PortalAccessLogRepository | undefined = undefined;

  async create(input: CreateAuthorityCredentialInput): Promise<AuthorityCredential> {
    // Espelha o UNIQUE(tenant_id, username) — a 2ª credencial com o mesmo username no tenant é 409.
    const clash = this.rows.some((row) => row.tenantId === input.tenantId && row.username === input.username);
    if (clash) {
      throw new AuthorityCredentialError(409, "AUTHORITY_USERNAME_CONFLICT", "duplicate_username", "A credential with this username already exists.");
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

  async rotatePassword(tenantId: string, id: string, passwordHash: string): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    row.passwordHash = passwordHash;
    row.failedLoginCount = 0;
    row.lockedUntil = null;
    row.updatedAt = new Date();
    return toEntity(row);
  }

  async updateStatus(tenantId: string, id: string, status: AuthorityCredentialStatus): Promise<AuthorityCredential | undefined> {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!row) return undefined;
    row.status = status;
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
  }
}

// Singleton in-memory COMPARTILHADO entre o serviço de provisionamento (/api/v1) e a porta de login do BFF, para
// que em dev/memory uma credencial provisionada seja vista pelo login (paridade com o Prisma, que é 1 tabela só).
const memoryRepository = new InMemoryAuthorityCredentialRepository();

export function getMemoryAuthorityCredentialRepository(): InMemoryAuthorityCredentialRepository {
  return memoryRepository;
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
type PrismaRow = {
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
  can_upload_photos: boolean;
  created_by: string | null;
  location_notice_version: string | null;
  location_notice_accepted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function fromPrisma(row: PrismaRow): AuthorityCredential {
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
    // B-LEG-M10-01p — mapeamento real Da coluna (EMX-3): sem isto a produção FALHA FECHADA e perde acesso às fotos.
    canUploadPhotos: row.can_upload_photos,
    createdBy: row.created_by,
    locationNoticeVersion: row.location_notice_version,
    locationNoticeAcceptedAt: row.location_notice_accepted_at,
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
             registration_number, functional_card, agent_name, authority_unit_id, can_upload_photos)
          VALUES (${input.tenantId}::uuid, ${input.authorityName}, ${input.username}, ${input.passwordHash}, ${input.createdBy}::uuid,
             ${input.registrationNumber ?? null}, ${input.functionalCard ?? null}, ${input.agentName ?? null}, ${input.authorityUnitId ?? null}::uuid,
             ${canUploadPhotos})
          RETURNING *
        `;
        return fromPrisma(rows[0]);
      });
    } catch (error) {
      if (isUsernameUniqueViolation(error)) {
        throw new AuthorityCredentialError(409, "AUTHORITY_USERNAME_CONFLICT", "duplicate_username", "A credential with this username already exists.");
      }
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

  async rotatePassword(tenantId: string, id: string, passwordHash: string): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials
        SET password_hash = ${passwordHash}, failed_login_count = 0, locked_until = NULL, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        RETURNING *
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async updateStatus(tenantId: string, id: string, status: AuthorityCredentialStatus): Promise<AuthorityCredential | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_credentials
        SET status = ${status}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        RETURNING *
      `;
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
