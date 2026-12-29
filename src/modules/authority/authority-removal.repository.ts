import { getMemoryAuthorityUnitRepository } from "./authority-unit.repository.js";

import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { originateSystemRemovalWorkOrder, type InMemoryWorkOrderRepository } from "../work-orders/work-order.repository.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { runRemovalUnit, type KnownRemovalSubmission, type LockedRemoval, type RemovalUnit } from "./authority-removal-unit.js";
import {
  TERMINAL_WORK_ORDER_STATUSES,
  isActiveRemoval,
  type AuthorityConsumptionContext,
  type AuthorityRemovalConsumptionPort,
  type AuthorityRemovalRepository,
  type AuthorityRemovalStatus,
  type CreateAuthorityRemovalInput,
  type CreateAuthorityRemovalResult,
  type JoinedRemovalEntry,
} from "./authority-removal.types.js";

// Ω5P PR-18b — repositório da AuthorityRemovalRequest (memory×prisma pelo mesmo env-gate das demais fatias) + porta
// de CONSUMO estreita. O pedido do policial entra SEMPRE (decisoes-dono.md:3034): grava um pedido novo ou junta o conteúdo
// ao pedido vivo da mesma placa, numa transação só. A OS NÃO nasce aqui: nasce no aceite da triagem.

// ── porta de CONSUMO (resolve credencial + catálogo de remoção do tenant, sob RLS) ──────────────────────────────

// Resolve o catálogo de remoção do tenant (D-Ω5P-AUTH-06, fail-closed): o ÚNICO service_catalog ATIVO com
// custody_profile_id IS NOT NULL. `null` quando há 0 ou ≥2 — NUNCA se chuta um catálogo (jurisdição/tarifa erradas).
export type RemovalCatalogResolver = (tenantId: string) => Promise<string | null>;

// Porta de leitura da credencial que o consumo precisa (subset — NUNCA o repo cheio de provisionamento).
export interface AuthorityCredentialConsumptionReader {
  findById(tenantId: string, id: string): Promise<{ readonly status: string; readonly authorityName: string; readonly authorityUnitId: string | null } | undefined>;
}

// Adapter genérico (memory×prisma): a leitura da credencial vem de um reader estreito; o catálogo, de um resolver
// injetado. No Prisma ambos correm sob RLS. Em memory/dev o resolver default devolve null (a triagem escolhe).
export class AuthorityRemovalConsumptionAdapter implements AuthorityRemovalConsumptionPort {
  constructor(
    private readonly credentials: AuthorityCredentialConsumptionReader,
    private readonly resolveCatalog: RemovalCatalogResolver,
  ) {}

  async findConsumptionContext(tenantId: string, credentialId: string): Promise<AuthorityConsumptionContext | undefined> {
    const credential = await this.credentials.findById(tenantId, credentialId);
    if (!credential) return undefined;
    const removalServiceCatalogId = await this.resolveCatalog(tenantId);
    return { status: credential.status, authorityName: credential.authorityName, removalServiceCatalogId, authorityUnitId: credential.authorityUnitId };
  }
}

// Resolver Prisma do catálogo de remoção (sob RLS FORCE — tenant vinculado). LIMIT 2: distingue 0/1/≥2 sem varrer.
export function createPrismaRemovalCatalogResolver(prismaClient: PrismaClient): RemovalCatalogResolver {
  return async (tenantId: string) =>
    withTenantRls(prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM service_catalog
        WHERE tenant_id = ${tenantId}::uuid AND is_active = true AND custody_profile_id IS NOT NULL
        LIMIT 2
      `;
      return rows.length === 1 ? rows[0].id : null;
    });
}

function buildEntry(
  input: CreateAuthorityRemovalInput,
  yardId: string | null,
  joined: boolean,
  authorPhotoTargetRef: string,
): JoinedRemovalEntry {
  return {
    id: randomUUID(),
    receivedAt: input.requestedAt.toISOString(),
    credentialId: input.credentialId,
    authorityUnitId: input.authorityUnitId ?? null,
    yardId,
    clientActionId: input.clientActionId ?? null,
    fields: input.rawInput?.fields ?? {},
    truncated: input.rawInput?.truncated ?? [],
    hash: input.rawInput?.hash ?? "",
    photoTargetRef: authorPhotoTargetRef,
    joined,
  };
}

function yardsOf(...ids: ReadonlyArray<string | null>): string[] {
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

// ── InMemory (dev/test): as mesmas regras de entrada e de repetição (processo único de teste, sem corrida) ──────
type Row = {
  readonly id: string;
  readonly tenantId: string;
  readonly credentialId: string;
  readonly photoTargetRef: string;
  workOrderId: string | null;
  readonly plate: string | null;
  readonly ownerName: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly serviceCatalogId: string | null;
  readonly clientActionId: string | null;
  readonly rawInput: CreateAuthorityRemovalInput["rawInput"] | null;
  readonly joinedEntries: JoinedRemovalEntry[];
  mergedIntoId: string | null;
  readonly legalBasis: string | null;
  readonly locationNote: string | null;
  readonly address: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly vehicleQuantity: number | null;
  readonly vehicleDetail: Record<string, unknown> | null;
  readonly authorityUnitId: string | null;
  readonly yardId: string | null; // null = a triagem escolhe
  status: AuthorityRemovalStatus;
  readonly sessionRef: string | null;
  readonly requestedAt: Date;
  authorityArrivalConfirmedAt: Date | null;
  authorityArrivalConfirmedBy: string | null;
};

export class InMemoryAuthorityRemovalRepository implements AuthorityRemovalRepository {
  private readonly rows: Row[] = [];

  // O InMemoryWorkOrderRepository do modo memory: diz se a OS do pedido ainda está em andamento.
  constructor(private readonly workOrders: InMemoryWorkOrderRepository) {}

  async createRemoval(input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult> {
    const linkedYard = input.requestedLinkedYardId && input.authorityUnitId
      ? (await getMemoryAuthorityUnitRepository().listPortalYards(input.tenantId, input.authorityUnitId))?.items
        .find((yard) => yard.id === input.requestedLinkedYardId)
      : undefined;
    const selectedYardId = linkedYard?.id ?? input.yardId;
    const yard = selectedYardId ? await getMemoryYardRepositoryForTests().findYardById(input.tenantId, selectedYardId) : undefined;
    const yardId = yard && yard.active !== false ? yard.id : null;
    const mine = this.rows.filter((row) => row.tenantId === input.tenantId);
    const orderStatus = new Map<string, string | null>();
    for (const row of mine) {
      orderStatus.set(row.id, row.workOrderId ? ((await this.workOrders.findById(input.tenantId, row.workOrderId))?.status ?? null) : null);
    }
    const isActive = (row: Row) => isActiveRemoval({ ...row, workOrderStatus: orderStatus.get(row.id) ?? null });
    const principalOf = (row: Row): Row => (row.mergedIntoId ? (mine.find((other) => other.id === row.mergedIntoId) ?? row) : row);

    let body = input;
    let active: Row | undefined;
    if (input.clientActionId) {
      const action = input.clientActionId;
      const hash = input.rawInput?.hash ?? "";
      const own = mine.filter((row) => row.credentialId === input.credentialId && (row.clientActionId ?? row.rawInput?.clientActionId) === action);
      const ownRepeat = own.find((row) => (row.rawInput?.hash ?? "") === hash);
      if (ownRepeat) return repeatedResult(ownRepeat.id, principalOf(ownRepeat).id, ownRepeat.photoTargetRef, false);
      for (const row of mine) {
        const entry = row.joinedEntries.find((item) => matchesEntry(item, input.credentialId, action, hash));
        if (entry?.photoTargetRef) return repeatedResult(row.id, principalOf(row).id, entry.photoTargetRef, entry.joined);
      }
      for (const row of own) {
        body = { ...input, clientActionId: undefined };
        if (isActive(principalOf(row))) active = principalOf(row);
      }
    }
    active ??= input.plate ? mine.find((row) => row.plate === input.plate && isActive(row)) : undefined;
    if (active) {
      const own = active.credentialId === input.credentialId ? active : mine.find((row) => row.mergedIntoId === active.id && row.credentialId === input.credentialId);
      const contentYardId = active.credentialId === input.credentialId ? yardId ?? active.yardId : yardId;
      const photoTargetRef = own?.photoTargetRef ?? randomUUID();
      const entry = buildEntry(input, contentYardId, own !== undefined, photoTargetRef);
      active.joinedEntries.push(entry);
      if (own && own !== active) own.joinedEntries.push(entry);
      const requestId = own?.id ?? this.push(body, yardId, active.id, photoTargetRef, input.clientActionId);
      return { requestId, principalId: active.id, photoTargetRef, created: false, changed: true, joined: own !== undefined, yardIds: yardsOf(active.yardId, contentYardId), contentYardId };
    }
    for (const row of mine) {
      const status = orderStatus.get(row.id);
      if (row.plate !== null && row.plate === input.plate && row.status === "OPEN" && status && (TERMINAL_WORK_ORDER_STATUSES as readonly string[]).includes(status)) {
        row.status = status === "completed" ? "DISPATCHED" : "CANCELLED";
      }
    }
    const photoTargetRef = randomUUID();
    const requestId = this.push(body, yardId, null, photoTargetRef, input.clientActionId);
    return { requestId, principalId: requestId, photoTargetRef, created: true, changed: true, joined: false, yardIds: yardsOf(yardId), contentYardId: yardId ?? null };
  }

  private push(input: CreateAuthorityRemovalInput, yardId: string | null, mergedIntoId: string | null, photoTargetRef: string, sourceActionId?: string): string {
    const id = randomUUID();
    this.rows.push({
      id,
      tenantId: input.tenantId,
      credentialId: input.credentialId,
      photoTargetRef,
      workOrderId: null,
      plate: input.plate ?? null,
      ownerName: input.ownerName ?? null,
      vehicleModel: input.vehicleModel ?? null,
      vehicleColor: input.vehicleColor ?? null,
      serviceCatalogId: input.removalServiceCatalogId,
      clientActionId: input.clientActionId ?? null,
      rawInput: input.rawInput ? { ...input.rawInput, clientActionId: sourceActionId ?? input.clientActionId ?? null } : null,
      joinedEntries: [],
      mergedIntoId,
      legalBasis: input.legalBasis ?? null,
      locationNote: input.locationNote ?? null,
      address: input.address ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      towType: input.towType ?? null,
      occurrenceType: input.occurrenceType ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      vehicleQuantity: input.vehicleQuantity ?? null,
      vehicleDetail: input.vehicleDetail ?? null,
      authorityUnitId: input.authorityUnitId ?? null,
      yardId,
      status: mergedIntoId ? "CANCELLED" : "OPEN",
      sessionRef: input.sessionRef ?? null,
      requestedAt: input.requestedAt,
      authorityArrivalConfirmedAt: null,
      authorityArrivalConfirmedBy: null,
    });
    return id;
  }

  // O console de triagem só existe no banco; os testes de memória que precisam da OS a criam por aqui, como o aceite faz.
  async acceptForTests(tenantId: string, requestId: string): Promise<string> {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === requestId);
    if (!row?.plate || !row.serviceCatalogId) throw new Error("O pedido de teste precisa de placa e serviço.");
    const workOrder = await originateSystemRemovalWorkOrder(this.workOrders, {
      tenantId,
      plate: row.plate,
      serviceCatalogId: row.serviceCatalogId,
      removalRequestedAt: row.requestedAt,
      authorityUnitId: row.authorityUnitId,
      yardId: row.yardId,
    });
    row.workOrderId = workOrder.id;
    row.status = "RECEIVED";
    return workOrder.id;
  }

  // As OS dos pedidos da credencial; o pedido juntado a outro vale pela OS do principal.
  workOrderIdsOfCredential(tenantId: string, credentialId: string): readonly string[] {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.credentialId === credentialId)
      .map((row) => (row.mergedIntoId ? this.rows.find((other) => other.tenantId === tenantId && other.id === row.mergedIntoId) : row)?.workOrderId)
      .filter((id): id is string => typeof id === "string");
  }

  /** O chamado aberto acompanha o veículo que mudou de pátio; devolve os que mudaram. */
  moveOpenCallsToYard(tenantId: string, workOrderId: string, yardId: string): string[] {
    const staged = this.stageOpenCallYardChanges(tenantId, workOrderId, yardId);
    staged.commit();
    return staged.changes.map(({ id }) => id);
  }

  stageOpenCallYardChanges(tenantId: string, workOrderId: string, yardId: string) {
    const updates = this.rows.flatMap((row, index) => {
      if (row.tenantId !== tenantId || row.workOrderId !== workOrderId || !["OPEN", "RECEIVED"].includes(row.status)) return [];
      return [{ index, change: { id: row.id, fromYardId: row.yardId, toYardId: yardId } }];
    });
    return {
      changes: updates.map(({ change }) => change),
      commit: () => {
        for (const { index } of updates) this.rows[index] = { ...this.rows[index]!, yardId };
      },
    };
  }

  /** A chegada confirmada pelo órgão: só a primeira grava; a repetição devolve o instante que já estava lá. */
  confirmAuthorityArrival(tenantId: string, requestId: string, at: Date, credentialId: string): { readonly changed: boolean; readonly confirmedAt: Date } {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === requestId);
    if (!row) throw new Error("Authority removal request not found.");
    if (row.authorityArrivalConfirmedAt) return { changed: false, confirmedAt: row.authorityArrivalConfirmedAt };
    row.authorityArrivalConfirmedAt = at;
    row.authorityArrivalConfirmedBy = credentialId;
    return { changed: true, confirmedAt: at };
  }

  readForTests(): readonly Row[] {
    return this.rows.map((row) => ({ ...row }));
  }

  reset(): void {
    this.rows.length = 0;
  }
}

// Singleton in-memory COMPARTILHADO (mesmo espírito de getMemoryAuthorityCredentialRepository/getMemoryWorkOrder
// RepositoryForTests): permite que o runtime de authority-release-approval (PR-19) enxergue as MESMAS solicitações
// que o runtime de authority-removal (PR-18b) originou em modo dev/memory (paridade com o Prisma, 1 tabela só).
let memoryRemovalRepositories = new WeakMap<InMemoryWorkOrderRepository, InMemoryAuthorityRemovalRepository>();

export function getMemoryAuthorityRemovalRepository(workOrders: InMemoryWorkOrderRepository): InMemoryAuthorityRemovalRepository {
  let repository = memoryRemovalRepositories.get(workOrders);
  if (!repository) {
    repository = new InMemoryAuthorityRemovalRepository(workOrders);
    memoryRemovalRepositories.set(workOrders, repository);
  }
  return repository;
}

export function resetMemoryAuthorityRemovalRepositoryForTests(): void {
  memoryRemovalRepositories = new WeakMap();
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
const ENTRY_ATTEMPTS = 3;

// O pedido achado mudou de placa ou de estado enquanto a entrada esperava a trava: refaz tudo pela placa do policial.
class RemovalEntryChangedError extends Error {}

// Casa SÓ o nome das duas chaves de repetição (não "23505" solto — qualquer outra violação seria engolida; achado F1 da
// junta do PR-18b). Nenhuma delas vira sucesso: a entrada refaz a transação inteira.
function isEntryConflict(error: unknown): boolean {
  if (error instanceof RemovalEntryChangedError) return true;
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("authority_removal_requests_open_plate_key") || text.includes("authority_removal_requests_client_action_key");
}

export class PrismaAuthorityRemovalRepository implements AuthorityRemovalRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async createRemoval(input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await runRemovalUnit(this.prismaClient, input.tenantId, (unit) => writeEntry(unit, input)); // TRI:m-02
      } catch (error) {
        // Esgotadas as tentativas é falha técnica: 5xx, e o portal diz que o pedido NÃO foi enviado.
        if (!isEntryConflict(error) || attempt >= ENTRY_ATTEMPTS) throw error; // TRI:m-05e
      }
    }
  }
}

async function writeEntry(unit: RemovalUnit, input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult> {
  const plate = input.plate ?? null;
  await unit.lockPlates([plate]); // TRI:m-05c TRI:m-05g

  const repeated = await findRepeated(unit, input);
  if (repeated.done) return repeated.done;

  const activeId = repeated.activeId ?? (plate ? (await unit.findActiveIdsByPlate(plate)).find(isActiveRemoval)?.id : undefined);
  if (activeId) {
    const ownMergedId = await unit.findOwnMergedId(input.credentialId, activeId);
    const rows = await unit.lockRemovalRows(ownMergedId ? [activeId, ownMergedId] : [activeId]);
    const active = rows.find((row) => row.id === activeId);
    if (!active || !isActiveRemoval(active) || (!repeated.activeId && active.plate !== plate)) throw new RemovalEntryChangedError(); // TRI:m-05f
    const ownMerged = rows.find((row) => row.id === ownMergedId);
    if (ownMergedId && (!ownMerged || ownMerged.mergedIntoId !== active.id)) throw new RemovalEntryChangedError();
    return joinEntry(unit, input, active, ownMerged, repeated.reuseAction);
  }

  const yardId = await unit.resolveEntryYard(input.yardId ?? null, input.authorityUnitId ?? null, input.requestedLinkedYardId);
  if (plate) await unit.closeFinished(plate);
  const photoTargetRef = randomUUID();
  const requestId = await unit.insert({ ...input, clientActionId: repeated.reuseAction ? input.clientActionId : undefined, sourceActionId: input.clientActionId, yardId, mergedIntoId: null, photoTargetRef });
  await unit.audit({ actorUserId: null, action: "authority_removal.requested", callId: requestId, metadata: { joined: false } });
  return { requestId, principalId: requestId, photoTargetRef, created: true, changed: true, joined: false, yardIds: yardsOf(yardId), contentYardId: yardId ?? null };
}

// O mesmo envio de novo: conteúdo igual tem um efeito só; conteúdo diferente vai ao pedido vivo desse envio, ou vira pedido
// novo sem repetir o identificador. Nunca se descarta.
async function findRepeated(
  unit: RemovalUnit,
  input: CreateAuthorityRemovalInput,
): Promise<{ readonly done?: CreateAuthorityRemovalResult; readonly activeId?: string; readonly reuseAction: boolean }> {
  const action = input.clientActionId;
  if (!action) return { reuseAction: true };
  const hash = input.rawInput?.hash ?? "";
  const known = await unit.findByClientAction(input.credentialId, action); // TRI:m-06
  const ownRepeat = known.find((row) => isOwnRepeat(row, input, hash));
  if (ownRepeat) {
    return { done: repeatedResult(ownRepeat.id, ownRepeat.principalId, ownRepeat.photoTargetRef, false), reuseAction: true };
  }
  for (const row of known) {
    const entry = row.entries.find((item) => matchesEntry(item, input.credentialId, action, hash));
    if (!entry) continue;
    // Entradas que já têm referência não precisam de trava nem consultam a ordem dos pedidos.
    const photoTargetRef = entry.photoTargetRef ?? await unit.pinLegacyPhotoTarget(
      entry,
      await unit.lockRemovalRows(known.map((candidate) => candidate.id)),
    );
    return { done: repeatedResult(row.id, row.principalId, photoTargetRef, entry.joined), reuseAction: true };
  }
  return { activeId: known.find(isActiveRemoval)?.principalId, reuseAction: known.length === 0 };
}

function isOwnRepeat(row: KnownRemovalSubmission, input: CreateAuthorityRemovalInput, hash: string): boolean {
  return row.own && row.ownAction === input.clientActionId && (row.ownHash ?? "") === hash;
}

function matchesEntry(entry: JoinedRemovalEntry, credentialId: string, action: string, hash: string): boolean {
  return entry.credentialId === credentialId && entry.clientActionId === action && entry.hash === hash;
}

function repeatedResult(requestId: string, principalId: string, photoTargetRef: string, joined: boolean): CreateAuthorityRemovalResult {
  return { requestId, principalId, photoTargetRef, created: false, changed: false, joined, yardIds: [], contentYardId: null };
}

async function joinEntry(
  unit: RemovalUnit,
  input: CreateAuthorityRemovalInput,
  active: LockedRemoval,
  ownMerged: LockedRemoval | undefined,
  reuseAction: boolean,
): Promise<CreateAuthorityRemovalResult> {
  const yardId = await unit.resolveEntryYard(input.yardId ?? null, input.authorityUnitId ?? null, input.requestedLinkedYardId);
  const samePerson = active.credentialId === input.credentialId;
  const contentYardId = samePerson ? yardId ?? active.yardId : yardId;
  // De outra credencial, o pedido anterior não é revelado: quem pede ganha linha própria e a resposta de pedido novo.
  const own = samePerson ? active : ownMerged;
  const joined = own !== undefined;
  const photoTargetRef = own?.photoTargetRef ?? randomUUID();
  const entry = buildEntry(input, contentYardId, joined, photoTargetRef);
  await unit.appendEntries(active.id, [entry]);
  if (own && own.id !== active.id) await unit.appendEntries(own.id, [entry]);
  const requestId = own?.id ?? await unit.insert({
    ...input,
    clientActionId: reuseAction ? input.clientActionId : undefined,
    sourceActionId: input.clientActionId,
    yardId,
    mergedIntoId: active.id,
    photoTargetRef,
  });
  await unit.audit({ actorUserId: null, action: "authority_removal.joined", callId: active.id, metadata: { joined: true, sameCredential: samePerson } });
  return { requestId, principalId: active.id, photoTargetRef, created: false, changed: true, joined, yardIds: yardsOf(active.yardId, contentYardId), contentYardId };
}

export async function createPrismaAuthorityRemovalRepository(): Promise<PrismaAuthorityRemovalRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityRemovalRepository(prisma);
}
