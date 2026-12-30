import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { randomUUID } from "node:crypto";

import type {
  AuctionLotDispatchCreateInput,
  AuctionLotDispatchCreateResult,
  AuctionLotDispatchListItem,
  AuctionLotDispatchRecord,
  AuctionLotSendAttemptInput,
  AuctionLotSendAttemptResult,
  DispatchAuctioneer,
} from "./auction-lot-dispatch.types.js";

export class AuctionLotDispatchPackageOutdatedError extends Error {
  constructor() {
    super("lot_dispatch_package_outdated");
    this.name = "AuctionLotDispatchPackageOutdatedError";
  }
}

// B-LEG-M06-09 (F1) — porta do repositório de dispatch. Fail-closed: todo acesso é tenant-first
// e passa pelo contexto RLS (a implementação Prisma usa `withTenantRls`).
export interface AuctionLotDispatchRepository {
  findEvent(tenantId: string, eventId: string): Promise<{ readonly id: string; readonly branchId: string | null } | undefined>;
  findAuctioneer(tenantId: string, auctioneerId: string): Promise<DispatchAuctioneer | undefined>;
  createDispatch(input: AuctionLotDispatchCreateInput): Promise<AuctionLotDispatchCreateResult>;
  listDispatches(tenantId: string, eventId: string, scope: EffectiveUserAccessScope, now: Date): Promise<readonly AuctionLotDispatchListItem[]>;
  findDispatch(tenantId: string, eventId: string, dispatchId: string): Promise<AuctionLotDispatchRecord | undefined>;
  listAuthorizedCopyEmails(tenantId: string, branchId: string | null): Promise<readonly string[]>;
  createSendAttempt(input: AuctionLotSendAttemptInput): Promise<AuctionLotSendAttemptResult>;
}

// Implementação memory: SEM evento/leiloeiro semeado — `findEvent`/`findAuctioneer` devolvem
// undefined (a rota GET responde 404 event_not_found) e o POST é born-blocked na rota. Honesta
// para dev; o comportamento real das tabelas RLS-FORCE é provado pelos testes DB-gated.
export class InMemoryAuctionLotDispatchRepository implements AuctionLotDispatchRepository {
  private readonly dispatches = new Map<string, Omit<AuctionLotDispatchListItem, "downloadedAt" | "missingPhotoLots"> & { tenantId: string }>();

  async findEvent(_tenantId: string, _eventId: string): Promise<{ id: string; branchId: string | null } | undefined> {
    return undefined;
  }

  async findAuctioneer(_tenantId: string, _auctioneerId: string): Promise<DispatchAuctioneer | undefined> {
    return undefined;
  }

  async createDispatch(input: AuctionLotDispatchCreateInput): Promise<AuctionLotDispatchCreateResult> {
    const id = randomUUID();
    const now = new Date();
    this.dispatches.set(`${input.tenantId}:${id}`, {
      tenantId: input.tenantId,
      id,
      eventId: input.eventId,
      auctioneerId: input.auctioneerId,
      recipientEmail: input.recipientEmail,
      status: "PREPARING",
      itemCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { id };
  }

  async listDispatches(tenantId: string, eventId: string, _scope: EffectiveUserAccessScope): Promise<readonly AuctionLotDispatchListItem[]> {
    return [...this.dispatches.values()]
      .filter((dispatch) => dispatch.tenantId === tenantId && dispatch.eventId === eventId)
      .map(({ id, eventId: ev, auctioneerId, recipientEmail, status, itemCount, createdAt, updatedAt }) => ({
        id,
        eventId: ev,
        auctioneerId,
        recipientEmail,
        status,
        itemCount,
        downloadedAt: null,
        missingPhotoLots: null,
        createdAt,
        updatedAt,
      }));
  }

  async findDispatch(tenantId: string, eventId: string, dispatchId: string): Promise<AuctionLotDispatchRecord | undefined> {
    const row = this.dispatches.get(`${tenantId}:${dispatchId}`);
    if (!row || row.eventId !== eventId) return undefined;
    return { ...row, tenantId, eventBranchId: null, vehicleYardIds: [], branchId: null, artifactRef: "memory-artifact", version: 1 };
  }

  async listAuthorizedCopyEmails(): Promise<readonly string[]> { return []; }

  async createSendAttempt(_input: AuctionLotSendAttemptInput): Promise<AuctionLotSendAttemptResult> {
    return { attemptId: randomUUID(), attemptNo: 1 };
  }
}

let memoryRepository: InMemoryAuctionLotDispatchRepository | undefined;

export function getMemoryAuctionLotDispatchRepositoryForTests(): InMemoryAuctionLotDispatchRepository {
  memoryRepository ??= new InMemoryAuctionLotDispatchRepository();
  return memoryRepository;
}

export function resetMemoryAuctionLotDispatchRepositoryForTests(): void {
  memoryRepository = undefined;
}
