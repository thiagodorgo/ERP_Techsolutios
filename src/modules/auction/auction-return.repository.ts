import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

import {
  assertCanLaunch, assertSameLaunch, returnEntryDecided, returnEntryNotFound, returnSituation,
  type LaunchReturnInput, type ReturnEntry, type ReturnEvent, type ReturnItem, type ReviewReturnInput,
} from "./auction-return.types.js";

/** Chamado pela gravação da venda, na MESMA transação: ou a venda e a conferência ficam, ou nenhuma das duas. */
export type ConfirmReturnInSale = (tx: Prisma.TransactionClient | undefined, saleId: string) => Promise<void>;

export interface AuctionReturnRepository {
  findEvent(tenantId: string, eventId: string): Promise<ReturnEvent | undefined>;
  listItems(tenantId: string, eventId: string): Promise<readonly ReturnItem[]>;
  findEntry(tenantId: string, eventId: string, entryId: string): Promise<{ readonly entry: ReturnEntry; readonly yardId: string | null } | undefined>;
  launch(input: LaunchReturnInput): Promise<{ readonly entryId: string; readonly created: boolean }>;
  sendBack(input: ReviewReturnInput & { readonly reason: string }): Promise<void>;
  confirmInSale(input: ReviewReturnInput): ConfirmReturnInSale;
}

type SeedItem = Omit<ReturnItem, "situation" | "entry" | "soldAmount"> & { readonly tenantId: string; readonly eventId: string };

export class InMemoryAuctionReturnRepository implements AuctionReturnRepository {
  readonly events = new Map<string, ReturnEvent & { readonly tenantId: string }>();
  readonly items: (SeedItem & { withdrawn?: boolean })[] = [];
  private readonly entries: (ReturnEntry & { readonly tenantId: string; readonly saleId?: string })[] = [];

  async findEvent(tenantId: string, eventId: string): Promise<ReturnEvent | undefined> {
    const event = this.events.get(eventId);
    return event?.tenantId === tenantId ? event : undefined;
  }

  async listItems(tenantId: string, eventId: string): Promise<readonly ReturnItem[]> {
    return this.readItems(tenantId, eventId);
  }

  private readItems(tenantId: string, eventId: string): readonly ReturnItem[] {
    return this.items.filter((item) => item.tenantId === tenantId && item.eventId === eventId).map((item) => {
      const entry = this.entries.filter((row) => row.tenantId === tenantId && row.itemId === item.itemId).at(-1);
      const situation = returnSituation({
        withdrawn: item.withdrawn === true, lotted: true, roundNumber: item.roundNumber, defaulted: false,
        roundOutcome: entry?.status === "CONFIRMED" ? "SOLD" : null, hasPending: entry?.status === "PENDING",
      });
      return { ...item, situation, soldAmount: situation === "sold" ? entry!.saleAmount : null, entry };
    });
  }

  async findEntry(tenantId: string, eventId: string, entryId: string) {
    const entry = this.entries.find((row) => row.tenantId === tenantId && row.eventId === eventId && row.id === entryId);
    const item = entry && this.items.find((row) => row.tenantId === tenantId && row.itemId === entry.itemId);
    return entry && item ? { entry, yardId: item.yardId } : undefined;
  }

  // Nenhum 'await' entre conferir e gravar: é o que faz aqui o papel da trava do processo no banco.
  async launch(input: LaunchReturnInput) {
    const saved = this.entries.find((row) => row.tenantId === input.tenantId && row.clientActionId === input.clientActionId);
    if (saved) {
      assertSameLaunch(saved, input);
      return { entryId: saved.id, created: false };
    }
    const item = this.readItems(input.tenantId, input.eventId).find((row) => row.itemId === input.itemId);
    assertCanLaunch(item, input.scope);
    const entry = {
      id: randomUUID(), tenantId: input.tenantId, eventId: input.eventId, itemId: input.itemId, processId: item.processId,
      roundNumber: item.roundNumber, clientActionId: input.clientActionId, saleAmount: input.saleAmount, winner: input.winner,
      status: "PENDING" as const, createdBy: input.actorId, createdAt: new Date(),
    };
    this.entries.push(entry);
    return { entryId: entry.id, created: true };
  }

  async sendBack(input: ReviewReturnInput & { readonly reason: string }): Promise<void> {
    this.decide(input, { status: "RETURNED", reviewReason: input.reason });
  }

  confirmInSale(input: ReviewReturnInput): ConfirmReturnInSale {
    return async (_tx, saleId) => this.decide(input, { status: "CONFIRMED", saleId });
  }

  private decide(input: ReviewReturnInput, change: { readonly status: "RETURNED" | "CONFIRMED"; readonly reviewReason?: string; readonly saleId?: string }) {
    const index = this.entries.findIndex((row) => row.tenantId === input.tenantId && row.id === input.entryId);
    const entry = this.entries[index];
    if (!entry) throw returnEntryNotFound();
    if (entry.status !== "PENDING" || (change.status === "CONFIRMED" && entry.createdBy === input.actorId)) throw returnEntryDecided();
    this.entries[index] = { ...entry, ...change, reviewedBy: input.actorId, reviewedAt: input.occurredAt };
  }
}
