import type { PrismaClient } from "@prisma/client";

import { canAccessScopedResource, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { legacyM04MoneyToCents } from "../legacy-import/importers/m04.js";
import { legacyArchiveNotFound, legacyArchiveScopeUnavailable } from "./legacy-archive.service.js";
import type {
  LegacyPayoutCandidate,
  LegacyPayoutCursor,
  LegacyPayoutGroupDto,
  LegacyPayoutHistoryReader,
  LegacyPayoutListInput,
  LegacyPayoutPartDto,
  LegacyPayoutPartRow,
  LegacyPayoutScopeCandidate,
} from "./legacy-payout-history.types.js";
import { encodeLegacyPayoutCursor } from "./legacy-payout-history.validators.js";

export const LEGACY_PAYOUT_WARNING = "Valor histórico; o sistema antigo usava percentual fixo.";

export function canReadLegacyPayoutCandidate(scope: EffectiveUserAccessScope, candidate: LegacyPayoutScopeCandidate): boolean {
  return canAccessScopedResource(scope, { branchId: candidate.branchId, yardId: candidate.yardId });
}

export class LegacyPayoutHistoryService {
  constructor(private readonly reader: LegacyPayoutHistoryReader, private readonly scopes: UserAccessScopeReader) {}

  async list(actor: AuthenticatedActor, input: LegacyPayoutListInput) {
    const scope = await this.scopeOf(actor);
    const { limit, cursor, ...filter } = input;
    // O alcance vem antes da página e do total: quem é de um pátio não descobre nem quantos repasses os outros têm.
    const allowed = (await this.reader.listCandidates(actor.tenantId, filter)).filter((candidate) => canReadLegacyPayoutCandidate(scope, candidate));
    const start = cursor ? allowed.findIndex((candidate) => comesAfter(candidate, cursor)) : 0;
    const page = start < 0 ? [] : allowed.slice(start, start + limit);
    const last = page.at(-1);
    const hasMore = start >= 0 && allowed.length > start + limit;
    return {
      groups: await this.load(actor.tenantId, page),
      total: allowed.length,
      nextCursor: hasMore && last ? encodeLegacyPayoutCursor(last) : null,
    };
  }

  async get(actor: AuthenticatedActor, groupId: string): Promise<LegacyPayoutGroupDto> {
    const scope = await this.scopeOf(actor);
    const candidate = await this.reader.findCandidate(actor.tenantId, groupId);
    if (!candidate || !canReadLegacyPayoutCandidate(scope, candidate)) throw legacyArchiveNotFound();
    const [group] = await this.load(actor.tenantId, [candidate]);
    if (!group) throw legacyArchiveNotFound();
    return group;
  }

  private async scopeOf(actor: AuthenticatedActor): Promise<EffectiveUserAccessScope> {
    if (!actor.userId) throw legacyArchiveScopeUnavailable();
    return resolveEffectiveActorAccessScope(this.scopes, { userId: actor.userId, tenantId: actor.tenantId });
  }

  private async load(tenantId: string, candidates: readonly LegacyPayoutCandidate[]): Promise<LegacyPayoutGroupDto[]> {
    const rows = new Map<string, LegacyPayoutPartRow[]>();
    for (const row of await this.reader.listPartsForGroups(tenantId, candidates.map(({ groupKey }) => groupKey))) {
      rows.set(row.groupKey, [...(rows.get(row.groupKey) ?? []), row]);
    }
    return candidates.flatMap((candidate) => {
      const own = rows.get(candidate.groupKey);
      return own ? [toGroup(candidate, own)] : [];
    });
  }
}

/** Mesma ordem do banco: data mais nova primeiro, sem data no fim, e o identificador desempata. */
function comesAfter(candidate: LegacyPayoutCandidate, cursor: LegacyPayoutCursor): boolean {
  if (candidate.date === cursor.date) return candidate.id > cursor.id;
  if (cursor.date === null) return false;
  return candidate.date === null || candidate.date < cursor.date;
}

const ROLE_ORDER = { yard: 0, manager: 1, unknown: 2 } as const;

function toGroup(candidate: LegacyPayoutCandidate, rows: readonly LegacyPayoutPartRow[]): LegacyPayoutGroupDto {
  const parts = rows.map(toPart).sort((left, right) => ROLE_ORDER[left.role] - ROLE_ORDER[right.role]);
  return {
    id: candidate.id,
    processId: candidate.processId,
    legacyChargeLabel: `Cobrança ${rows.map(({ payload }) => payload.cc_id ?? "sem número").sort().join(" / ")}`,
    date: candidate.date,
    status: sameInAll(parts.map(({ status }) => status)),
    amountCents: sameInAll(parts.map(({ amountCents }) => amountCents)),
    taxCents: selectStoredTax(parts),
    municipalTaxCents: sameInAll(parts.map(({ municipalTaxCents }) => municipalTaxCents)),
    parts,
    incomplete: !isWholePair(parts),
    warning: LEGACY_PAYOUT_WARNING,
  };
}

function toPart(part: LegacyPayoutPartRow): LegacyPayoutPartDto {
  return {
    role: roleOf(part.payload.cc_tipo_pessoa),
    status: part.payload.cc_status_nome?.trim() || null,
    amountCents: parseLegacyMoney(part.payload.cc_valor),
    balanceCents: parseLegacyMoney(part.payload.cc_saldo),
    feeCents: parseLegacyMoney(part.payload.cc_plataforma),
    taxCents: parseLegacyMoney(part.payload.cc_impostos),
    municipalTaxCents: parseLegacyMoney(part.payload.cc_municipio),
    issuedAt: storedDate(part.payload.cc_emissao),
    dueAt: storedDate(part.payload.cc_vencto),
    paidAt: storedDate(part.payload.cc_pagto),
  };
}

function roleOf(value: string | null | undefined): LegacyPayoutPartDto["role"] {
  const role = value?.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return role === "patio" ? "yard" : role === "gestor" ? "manager" : "unknown";
}

/** Valor ilegível fica ausente e deixa o grupo incompleto; nunca vira zero. */
function parseLegacyMoney(value: string | number | null | undefined): number | null {
  try {
    const cents = legacyM04MoneyToCents(value === null || value === undefined ? null : String(value));
    return cents === null || !Number.isSafeInteger(Number(cents)) ? null : Number(cents);
  } catch {
    return null;
  }
}

/** Só a data, como está escrita. `0000-00-00` é o vazio do sistema antigo. */
function storedDate(value: string | null | undefined): string | null {
  return value?.match(/[1-9]\d{3}-\d{2}-\d{2}/)?.[0] ?? null;
}

function sameInAll<T>(values: readonly (T | null)[]): T | null {
  const [first] = values;
  return first !== undefined && values.every((value) => value === first) ? first : null;
}

/** As duas linhas trazem o imposto inteiro da cobrança: ele conta uma vez, e só quando as linhas concordam. */
function selectStoredTax(parts: readonly LegacyPayoutPartDto[]): number | null {
  return sameInAll(parts.map(({ taxCents }) => taxCents));
}

function isWholePair(parts: readonly LegacyPayoutPartDto[]): boolean {
  const [yard, manager] = parts;
  return parts.length === 2 && yard?.role === "yard" && manager?.role === "manager" &&
    parts.every(({ amountCents, balanceCents }) => amountCents !== null && balanceCents !== null);
}

// Import dinâmico: os repositórios carregam o cliente do banco, e o app precisa montar sem ele.
export async function createLegacyPayoutHistoryService(client: PrismaClient): Promise<LegacyPayoutHistoryService> {
  const [{ RlsPrismaLegacyPayoutHistoryRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./legacy-payout-history.repository.js"), import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new LegacyPayoutHistoryService(new RlsPrismaLegacyPayoutHistoryRepository(client), new RlsUserAccessScopeRepository(client));
}

export async function createDefaultLegacyPayoutHistoryService(): Promise<LegacyPayoutHistoryService> {
  const { prisma } = await import("../../database/prisma.js");
  return createLegacyPayoutHistoryService(prisma);
}
