import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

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

export type AuthorityUnitYards = {
  unitId: string;
  defaultYardId: string | null;
  items: readonly { id: string; name: string; active: boolean; selected: boolean }[];
};

export type PortalAuthorityYards = {
  defaultYardId: string | null;
  items: readonly { id: string; name: string }[];
};

export type ReplaceAuthorityUnitYards = {
  yardIds: string[];
  defaultYardId?: string;
};

function validDefaultYard(yardIds: readonly string[], defaultYardId: string | null): string {
  if (!defaultYardId || !yardIds.includes(defaultYardId)) {
    throw new AuthorityUnitError(422, "AUTHORITY_UNIT_YARD_REQUIRED", "authority_unit_yard_required", "Selecione um pátio padrão entre os pátios vinculados.");
  }
  return defaultYardId;
}

function invalidYards(): AuthorityUnitError {
  return new AuthorityUnitError(422, "AUTHORITY_UNIT_YARDS_INVALID", "authority_unit_yards_invalid", "Selecione apenas pátios ativos da organização.");
}

export interface AuthorityUnitRepository {
  listPortalYards(tenantId: string, id: string): Promise<PortalAuthorityYards | undefined>;
  listUnitYards(tenantId: string, id: string): Promise<AuthorityUnitYards | undefined>;
  replaceUnitYards(tenantId: string, id: string, userId: string, input: ReplaceAuthorityUnitYards): Promise<AuthorityUnitYards | undefined>;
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

// Opção do campo UOP na abertura do processo. `linked`: o cadastro liga a unidade a este pátio; sem ligação a pátio
// nenhum, a unidade vale para todos, mas nunca é o padrão.
export type EntryUnitOption = { readonly id: string; readonly name: string; readonly linked: boolean };

export interface EntryUnitReader {
  findById(tenantId: string, id: string): Promise<AuthorityUnit | undefined>;
  listEntryUnits(tenantId: string, yardId: string): Promise<readonly EntryUnitOption[]>;
  unitNames(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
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

export class InMemoryAuthorityUnitRepository implements AuthorityUnitRepository, EntryUnitReader {
  private readonly rows: Row[] = [];
  private readonly selectedYards = new WeakMap<Row, Set<string>>();

  hasActiveYardLink(tenantId: string, unitId: string, yardId: string): boolean {
    const unit = this.rows.find((row) => row.tenantId === tenantId && row.id === unitId);
    return !!unit && (this.selectedYards.get(unit)?.has(yardId) ?? false);
  }

  ensureYardLink(tenantId: string, unitId: string, yardId: string): void {
    const unit = this.rows.find((row) => row.tenantId === tenantId && row.id === unitId);
    if (unit) this.selectedYards.get(unit)?.add(yardId);
  }

  async listPortalYards(tenantId: string, id: string): Promise<PortalAuthorityYards | undefined> {
    const unit = this.rows.find((row) => row.tenantId === tenantId && row.id === id && row.isActive);
    if (!unit) return undefined;
    const yards = await this.listUnitYards(tenantId, id);
    const items = (yards?.items ?? []).filter((yard) => yard.active && yard.selected).slice(0, 500)
      .map(({ id: yardId, name }) => ({ id: yardId, name }));
    return formatPortalYards(items, yards?.defaultYardId ?? null);
  }

  async listUnitYards(tenantId: string, id: string): Promise<AuthorityUnitYards | undefined> {
    const unit = this.rows.find((row) => row.tenantId === tenantId && row.id === id);
    if (!unit) return undefined;
    const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
    const { items } = await getMemoryYardRepositoryForTests().listYards({ tenantId, offset: 0, limit: Number.MAX_SAFE_INTEGER });
    return {
      unitId: id,
      defaultYardId: unit.defaultYardId,
      items: items.map(({ id: yardId, name, active }) => ({
        id: yardId, name, active, selected: this.selectedYards.get(unit)?.has(yardId) ?? false,
      })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    };
  }

  async replaceUnitYards(tenantId: string, id: string, userId: string, input: ReplaceAuthorityUnitYards): Promise<AuthorityUnitYards | undefined> {
    const unit = this.rows.find((row) => row.tenantId === tenantId && row.id === id);
    if (!unit) return undefined;
    const current = (await this.listUnitYards(tenantId, id))!;
    const defaultYardId = validDefaultYard(input.yardIds, input.defaultYardId ?? unit.defaultYardId);
    const active = new Set(current.items.filter((yard) => yard.active).map((yard) => yard.id));
    if (input.yardIds.some((yardId) => !active.has(yardId))) throw invalidYards();
    this.selectedYards.set(unit, new Set(input.yardIds));
    unit.defaultYardId = defaultYardId;
    unit.updatedBy = userId;
    unit.updatedAt = new Date();
    return this.listUnitYards(tenantId, id);
  }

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
    this.selectedYards.set(row, new Set(row.defaultYardId ? [row.defaultYardId] : []));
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
    if (patch.defaultYardId !== undefined) {
      row.defaultYardId = patch.defaultYardId;
      if (patch.defaultYardId) this.selectedYards.get(row)?.add(patch.defaultYardId);
    }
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

  async listEntryUnits(tenantId: string, yardId: string): Promise<readonly EntryUnitOption[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.kind === "UOP" && row.isActive)
      .flatMap((row) => {
        const yards = new Set([...(this.selectedYards.get(row) ?? []), ...(row.defaultYardId ? [row.defaultYardId] : [])]);
        return yards.size === 0 || yards.has(yardId) ? [{ id: row.id, name: row.name, linked: yards.has(yardId) }] : [];
      });
  }

  async unitNames(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return new Map(this.rows.filter((row) => row.tenantId === tenantId && unitIds.includes(row.id)).map((row) => [row.id, row.name]));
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

function formatPortalYards(items: PortalAuthorityYards["items"], defaultYardId: string | null): PortalAuthorityYards | undefined {
  if (items.length === 0) return undefined;
  return { items, defaultYardId: items.some(({ id }) => id === defaultYardId) ? defaultYardId : null };
}

export async function ensureDefaultYardLink(tx: Prisma.TransactionClient, tenantId: string, unitId: string, yardId: string, userId: string | null): Promise<void> {
  const keys = { tenant_id: tenantId, unit_id: unitId, yard_id: yardId };
  await tx.authorityUnitYard.upsert({
    where: { tenant_id_unit_id_yard_id: keys },
    create: { ...keys, created_by: userId, updated_by: userId },
    update: { is_active: true, updated_by: userId },
  });
}

async function readUnitYards(tx: Prisma.TransactionClient, tenantId: string, unitId: string, defaultYardId: string | null): Promise<AuthorityUnitYards> {
  const rows = await tx.$queryRaw<AuthorityUnitYards["items"]>`
    SELECT y.id, y.name, y.active, COALESCE(link.is_active, false) AS selected
    FROM yards y LEFT JOIN authority_unit_yards link
      ON link.tenant_id = y.tenant_id AND link.yard_id = y.id AND link.unit_id = ${unitId}::uuid
    WHERE y.tenant_id = ${tenantId}::uuid
    ORDER BY y.name, y.id
  `;
  return { unitId, defaultYardId, items: rows };
}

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

export class PrismaAuthorityUnitRepository implements AuthorityUnitRepository, EntryUnitReader {
  constructor(private readonly prismaClient: PrismaClient) {}

  listPortalYards(tenantId: string, id: string): Promise<PortalAuthorityYards | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; name: string; default_yard_id: string | null }[]>`
        SELECT y.id, y.name, u.default_yard_id FROM authority_units u
        JOIN authority_unit_yards link ON link.tenant_id = u.tenant_id AND link.unit_id = u.id
        JOIN yards y ON y.tenant_id = link.tenant_id AND y.id = link.yard_id
        WHERE u.tenant_id = ${tenantId}::uuid AND u.id = ${id}::uuid
          AND u.is_active AND link.is_active AND y.active
        ORDER BY y.name, y.id LIMIT 500
      `;
      return formatPortalYards(rows.map(({ id: yardId, name }) => ({ id: yardId, name })), rows[0]?.default_yard_id ?? null);
    });
  }

  listUnitYards(tenantId: string, id: string): Promise<AuthorityUnitYards | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const unit = await tx.authorityUnit.findFirst({
        where: { tenant_id: tenantId, id },
        select: { default_yard_id: true },
      });
      if (!unit) return undefined;
      return readUnitYards(tx, tenantId, id, unit.default_yard_id);
    });
  }

  replaceUnitYards(tenantId: string, id: string, userId: string, input: ReplaceAuthorityUnitYards): Promise<AuthorityUnitYards | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const [unit] = await tx.$queryRaw<{ default_yard_id: string | null }[]>`
        SELECT default_yard_id FROM authority_units
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE
      `;
      if (!unit) return undefined;
      const defaultYardId = validDefaultYard(input.yardIds, input.defaultYardId ?? unit.default_yard_id);
      const yards = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid
          AND id = ANY(${input.yardIds}::uuid[]) AND active = true
        ORDER BY id FOR SHARE
      `;
      if (yards.length !== input.yardIds.length) throw invalidYards();

      if (defaultYardId !== unit.default_yard_id) {
        await this.updateInTx(tx, tenantId, id, { defaultYardId, updatedBy: userId });
      }
      const scope = { tenant_id: tenantId, unit_id: id };
      await tx.authorityUnitYard.updateMany({
        where: { ...scope, is_active: true, yard_id: { notIn: input.yardIds } },
        data: { is_active: false, updated_by: userId },
      });
      await tx.authorityUnitYard.createMany({
        data: input.yardIds.map((yardId) => ({ ...scope, yard_id: yardId, created_by: userId, updated_by: userId })),
        skipDuplicates: true,
      });
      await tx.authorityUnitYard.updateMany({
        where: { ...scope, is_active: false, yard_id: { in: input.yardIds } },
        data: { is_active: true, updated_by: userId },
      });
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId, actor_user_id: userId, action: "authority_unit.yards_replaced",
          entity: "authority_unit", entity_id: id, metadata: { unitId: id, yardIds: input.yardIds },
        },
      });
      return readUnitYards(tx, tenantId, id, defaultYardId);
    });
  }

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
      const unit = fromPrisma(rows[0]!);
      if (unit.defaultYardId) await ensureDefaultYardLink(tx, input.tenantId, unit.id, unit.defaultYardId, input.createdBy);
      return unit;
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
    return withTenantRls(this.prismaClient, tenantId, (tx) => this.updateInTx(tx, tenantId, id, patch));
  }

  private async updateInTx(tx: Prisma.TransactionClient, tenantId: string, id: string, patch: UpdateAuthorityUnitPatch): Promise<AuthorityUnit | undefined> {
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
    if (rows[0] && patch.defaultYardId) {
      await ensureDefaultYardLink(tx, tenantId, id, patch.defaultYardId, patch.updatedBy ?? null);
    }
    return rows[0] ? fromPrisma(rows[0]) : undefined;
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

  async listEntryUnits(tenantId: string, yardId: string): Promise<readonly EntryUnitOption[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.authorityUnit.findMany({
        where: {
          tenant_id: tenantId,
          kind: "UOP",
          is_active: true,
          OR: [
            { default_yard_id: yardId },
            { yard_links: { some: { yard_id: yardId, is_active: true } } },
            { default_yard_id: null, yard_links: { none: { is_active: true } } },
          ],
        },
        select: { id: true, name: true, default_yard_id: true, yard_links: { where: { yard_id: yardId, is_active: true }, select: { yard_id: true } } },
      });
      return rows.map((row) => ({ id: row.id, name: row.name, linked: row.default_yard_id === yardId || row.yard_links.length > 0 }));
    });
  }

  async unitNames(tenantId: string, unitIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (unitIds.length === 0) return new Map();
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.authorityUnit.findMany({ where: { tenant_id: tenantId, id: { in: [...unitIds] } }, select: { id: true, name: true } });
      return new Map(rows.map((row) => [row.id, row.name]));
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
