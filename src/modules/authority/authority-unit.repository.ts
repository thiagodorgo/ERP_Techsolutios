import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  AUTHORITY_UNIT_MAX_DEPTH,
  AuthorityUnitError,
  type AuthorityUnit,
  type AuthorityUnitKind,
} from "./authority-unit.types.js";

// B-LEG-M09-02 — repositório da AuthorityUnit (memory×prisma pelo mesmo env-gate das demais fatias). A tabela
// já existe com RLS ENABLE+FORCE+POLICY (migração 20261203120000) — toda operação Prisma passa por
// withTenantRls(tenant do ator). SEM delete físico: a "exclusão" é o update is_active=false (a FK RESTRICT de
// credenciais/WorkOrders proíbe remover uma unidade em uso; e o histórico não se apaga).
//
// B-FIX-761 — CONTRATO DE ISOLAMENTO EM DUAS CAMADAS INDEPENDENTES (defesa em profundidade). As 4
// operações de leitura/escrita da classe Prisma (findById, list, update e a âncora da CTE de
// descendantUnitIds) carregam o predicado de organização EXPLÍCITO no WHERE, tenant-first, no padrão do
// repositório irmão authority-credential.repository.ts. As duas camadas valem juntas e nenhuma substitui
// a outra: o predicado no SQL filtra mesmo numa conexão que bypassa a política (superuser bypassa RLS
// ainda com FORCE), e a RLS filtra mesmo que uma consulta nova nasça sem o predicado. `create` segue como
// estava — o INSERT já grava a coluna tenant_id explícita e o WITH CHECK da política cobre a escrita.

export type CreateAuthorityUnitInput = {
  readonly tenantId: string;
  readonly kind: AuthorityUnitKind;
  readonly name: string;
  readonly parentUnitId: string | null;
  readonly defaultYardId: string | null;
  readonly createdBy: string | null;
};

export type UpdateAuthorityUnitPatch = {
  readonly kind?: AuthorityUnitKind;
  readonly name?: string;
  readonly parentUnitId?: string | null;
  readonly defaultYardId?: string | null;
  readonly isActive?: boolean;
  readonly updatedBy?: string | null;
};

export type AuthorityUnitListFilter = {
  readonly kind?: AuthorityUnitKind;
  readonly isActive?: boolean;
  readonly parentUnitId?: string;
};

export interface AuthorityUnitRepository {
  create(input: CreateAuthorityUnitInput): Promise<AuthorityUnit>;
  findById(tenantId: string, id: string): Promise<AuthorityUnit | undefined>;
  list(tenantId: string, filter?: AuthorityUnitListFilter): Promise<readonly AuthorityUnit[]>;
  update(tenantId: string, id: string, patch: UpdateAuthorityUnitPatch): Promise<AuthorityUnit | undefined>;
  // self + descendentes (pai→filhos) com TETO de profundidade e guarda de ciclo (dedup). Raiz inexistente
  // (ou de outro tenant — RLS/FK a tornam invisível) → VAZIO: falha fechada, nunca "todas as unidades".
  descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]>;
  // O pátio padrão das unidades pedidas: nome e situação. Unidade sem pátio (ou fora da organização) não aparece.
  yardStates(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, AuthorityUnitYard>>;
}

export type AuthorityUnitYard = { readonly name: string; readonly active: boolean };

// ── InMemory (dev/test) ────────────────────────────────────────────────────────────────────────────────────────
type Row = {
  id: string;
  tenantId: string;
  kind: AuthorityUnitKind;
  name: string;
  parentUnitId: string | null;
  defaultYardId: string | null;
  isActive: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function toEntity(row: Row): AuthorityUnit {
  return { ...row };
}

function matchesFilter(row: Row, filter: AuthorityUnitListFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.kind !== undefined && row.kind !== filter.kind) return false;
  if (filter.isActive !== undefined && row.isActive !== filter.isActive) return false;
  if (filter.parentUnitId !== undefined && row.parentUnitId !== filter.parentUnitId) return false;
  return true;
}

export class InMemoryAuthorityUnitRepository implements AuthorityUnitRepository {
  private readonly rows: Row[] = [];

  async create(input: CreateAuthorityUnitInput): Promise<AuthorityUnit> {
    // Espelha a FK composta tenant-first: pai de OUTRO tenant é invisível (≡ inexistente) — fail-closed.
    if (input.parentUnitId !== null) {
      const parent = this.rows.find((row) => row.tenantId === input.tenantId && row.id === input.parentUnitId);
      if (!parent) {
        throw new Error("Authority unit parent was not found.");
      }
    }
    const now = new Date();
    const row: Row = {
      id: randomUUID(),
      tenantId: input.tenantId,
      kind: input.kind,
      name: input.name,
      parentUnitId: input.parentUnitId,
      defaultYardId: input.defaultYardId,
      isActive: true,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(row);
    return toEntity(row);
  }

  async findById(tenantId: string, id: string): Promise<AuthorityUnit | undefined> {
    const row = this.rows.find((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    return row ? toEntity(row) : undefined;
  }

  async list(tenantId: string, filter?: AuthorityUnitListFilter): Promise<readonly AuthorityUnit[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && matchesFilter(row, filter))
      .map(toEntity);
  }

  async update(tenantId: string, id: string, patch: UpdateAuthorityUnitPatch): Promise<AuthorityUnit | undefined> {
    const row = this.rows.find((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    if (!row) return undefined;
    if (patch.kind !== undefined) row.kind = patch.kind;
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.parentUnitId !== undefined) row.parentUnitId = patch.parentUnitId;
    if (patch.defaultYardId !== undefined) row.defaultYardId = patch.defaultYardId;
    if (patch.isActive !== undefined) row.isActive = patch.isActive;
    if (patch.updatedBy !== undefined) row.updatedBy = patch.updatedBy;
    row.updatedAt = new Date();
    return toEntity(row);
  }

  async descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> {
    const root = this.rows.find((row) => row.tenantId === tenantId && row.id === rootId);
    if (!root) return [];
    // BFS com visited-set (guarda de ciclo) e teto de profundidade por nível (backstop estrutural).
    const visited = new Set<string>([rootId]);
    let frontier: string[] = [rootId];
    for (let depth = 0; depth < AUTHORITY_UNIT_MAX_DEPTH && frontier.length > 0; depth += 1) {
      const next: string[] = [];
      for (const row of this.rows) {
        if (row.tenantId !== tenantId) continue;
        if (row.parentUnitId === null || !frontier.includes(row.parentUnitId)) continue;
        if (visited.has(row.id)) continue; // ciclo: o nó já visto não reentra (não há recursão infinita)
        visited.add(row.id);
        next.push(row.id);
      }
      frontier = next;
    }
    return [...visited];
  }

  // Em memória não há como conferir o pátio: a unidade que tem um vale como ativa.
  async yardStates(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, AuthorityUnitYard>> {
    const withYard = this.rows.filter((row) => row.tenantId === tenantId && unitIds.includes(row.id) && row.defaultYardId !== null);
    return new Map(withYard.map((row) => [row.id, { name: "Pátio", active: true }]));
  }

  reset(): void {
    this.rows.length = 0;
  }
}

// Singleton in-memory COMPARTILHADO (mesmo padrão de authority-credential.repository.ts): o console e o
// resolvedor de escopo do portal veem as mesmas unidades em dev/memory (paridade com o Prisma, 1 tabela só).
const memoryRepository = new InMemoryAuthorityUnitRepository();

export function getMemoryAuthorityUnitRepository(): InMemoryAuthorityUnitRepository {
  return memoryRepository;
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
type PrismaRow = {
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

function fromPrisma(row: PrismaRow): AuthorityUnit {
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

export class PrismaAuthorityUnitRepository implements AuthorityUnitRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async create(input: CreateAuthorityUnitInput): Promise<AuthorityUnit> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      if (input.defaultYardId !== null) {
        const yard = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.defaultYardId}::uuid AND active = true FOR SHARE`;
        if (yard.length === 0) throw yardNotAvailable();
      }
      const rows = await tx.$queryRaw<PrismaRow[]>`
        INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, default_yard_id, is_active, created_by, updated_by)
        VALUES (
          ${input.tenantId}::uuid, ${input.kind}::text, ${input.name}::text,
          ${input.parentUnitId}::uuid, ${input.defaultYardId}::uuid, true,
          ${input.createdBy}::uuid, ${input.createdBy}::uuid
        )
        RETURNING *
      `;
      return fromPrisma(rows[0]!);
    });
  }


  async findById(tenantId: string, id: string): Promise<AuthorityUnit | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_units WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid LIMIT 1
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async list(tenantId: string, filter?: AuthorityUnitListFilter): Promise<readonly AuthorityUnit[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const kind = filter?.kind ?? null;
      const isActive = filter?.isActive ?? null;
      const parentUnitId = filter?.parentUnitId ?? null;
      const rows = await tx.$queryRaw<PrismaRow[]>`
        SELECT * FROM authority_units
        WHERE tenant_id = ${tenantId}::uuid AND (${kind}::text IS NULL OR kind = ${kind}::text)
          AND (${isActive}::boolean IS NULL OR is_active = ${isActive}::boolean)
          AND (${parentUnitId}::uuid IS NULL OR parent_unit_id = ${parentUnitId}::uuid)
        ORDER BY created_at ASC, id ASC
      `;
      return rows.map(fromPrisma);
    });
  }

  async update(tenantId: string, id: string, patch: UpdateAuthorityUnitPatch): Promise<AuthorityUnit | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      // F3 — trocar ou retirar o pátio padrão não arrasta as OS de antes: elas guardam o padrão que já vigorava. A unidade é
      // travada primeiro, e o padrão antigo é lido sob a trava.
      if (patch.defaultYardId !== undefined) {
        const unit = await tx.$queryRaw<Array<{ default_yard_id: string | null }>>`SELECT default_yard_id::text AS default_yard_id FROM authority_units WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR NO KEY UPDATE`; // OS-PATIO-F3:trava-unidade
        const previous = unit[0]?.default_yard_id ?? null;
        if (previous !== null && previous !== patch.defaultYardId?.toLowerCase()) {
          const actorId = patch.updatedBy ?? null;
          const frozen = await tx.$queryRaw<Array<{ id: string }>>`UPDATE work_orders SET yard_id = ${previous}::uuid, updated_by = COALESCE(${actorId}::uuid, updated_by), updated_at = now() WHERE tenant_id = ${tenantId}::uuid AND authority_unit_id = ${id}::uuid AND yard_id IS NULL RETURNING id::text AS id`; // OS-PATIO-F3:padrao-antigo
          if (frozen.length > 0) {
            await tx.workOrderEvent.createMany({
              data: frozen.map((workOrder) => ({
                tenant_id: tenantId,
                work_order_id: workOrder.id,
                event_type: "work_order_yard_changed",
                actor_user_id: actorId,
                message: "Pátio responsável informado pela troca do pátio padrão da unidade.",
                metadata: { fromYardId: null, toYardId: previous, source: "authority_unit_default_yard" },
              })),
            });
          }
        }
      }
      // O pátio escolhido tem de estar ativo, e fica preso até o fim: quem o desativa ao mesmo tempo espera e já vê esta unidade.
      if (patch.defaultYardId) {
        const yard = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${patch.defaultYardId}::uuid AND active = true FOR SHARE`; // CHAMADO-PATIO:ativo
        if (yard.length === 0) throw yardNotAvailable();
      }
      // COALESCE por coluna: campo ausente no patch preserva o valor atual (semântica PATCH).
      const rows = await tx.$queryRaw<PrismaRow[]>`
        UPDATE authority_units SET
          kind = COALESCE(${patch.kind ?? null}::text, kind),
          name = COALESCE(${patch.name ?? null}::text, name),
          parent_unit_id = CASE
            WHEN ${patch.parentUnitId === undefined}::boolean THEN parent_unit_id
            ELSE ${patch.parentUnitId ?? null}::uuid END,
          default_yard_id = CASE
            WHEN ${patch.defaultYardId === undefined}::boolean THEN default_yard_id
            ELSE ${patch.defaultYardId ?? null}::uuid END,
          is_active = COALESCE(${patch.isActive ?? null}::boolean, is_active),
          updated_by = COALESCE(${patch.updatedBy ?? null}::uuid, updated_by),
          updated_at = now()
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
        RETURNING *
      `;
      return rows[0] ? fromPrisma(rows[0]) : undefined;
    });
  }

  async descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      // CTE recursiva com TETO de profundidade (depth <= AUTHORITY_UNIT_MAX_DEPTH) e UNION (dedup de caminho),
      // que também é a guarda de ciclo do SQL: um nó já visitado não reentra na recursão. Raiz inexistente ou de
      // outro tenant (RLS/FK a tornam invisível) → resultado VAZIO: falha fechada, nunca "todas as unidades".
      const maxDepth = AUTHORITY_UNIT_MAX_DEPTH;
      const rows = await tx.$queryRaw<{ id: string }[]>`
        WITH RECURSIVE scope AS (
          SELECT id, 0 AS depth
          FROM authority_units
          WHERE tenant_id = ${tenantId}::uuid AND id = ${rootId}::uuid
          UNION
          SELECT child.id, scope.depth + 1
          FROM authority_units child
          JOIN scope ON child.parent_unit_id = scope.id
          WHERE scope.depth < ${maxDepth}::int
        )
        SELECT DISTINCT id FROM scope
      `;
      return rows.map((row) => row.id);
    });
  }

  async yardStates(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, AuthorityUnitYard>> {
    if (unitIds.length === 0) return new Map();
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ unit_id: string; name: string; active: boolean }>>`
        SELECT u.id::text AS unit_id, y.name, y.active
        FROM authority_units u JOIN yards y ON y.tenant_id = u.tenant_id AND y.id = u.default_yard_id
        WHERE u.tenant_id = ${tenantId}::uuid AND u.id = ANY(${[...unitIds]}::uuid[])
      `;
      return new Map(rows.map((row) => [row.unit_id, { name: row.name, active: row.active }]));
    });
  }
}

function yardNotAvailable(): AuthorityUnitError {
  return new AuthorityUnitError(422, "AUTHORITY_UNIT_INVALID", "yard_not_available", "Este pátio não está mais disponível. Escolha outro.");
}

export async function createPrismaAuthorityUnitRepository(): Promise<PrismaAuthorityUnitRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityUnitRepository(prisma);
}
