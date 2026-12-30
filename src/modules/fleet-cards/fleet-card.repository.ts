import { randomUUID } from "node:crypto";

import { getMemoryFinancialTitleRepositoryForTests } from "../financial-titles/financial-title.service.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import { titleOpenBalanceCents } from "../financial-titles/financial-title.dto.js";
import type { FuelLog } from "../fuel-logs/fuel-log.types.js";
import { invoiceStatus } from "./fleet-card.rules.js";
import {
  duplicateFleetCardError,
  type CreateFleetCardInput,
  type FleetCard,
  type FleetCardInvoice,
  type FleetCardInvoiceKey,
  type FleetCardInvoicePage,
  type FleetCardInvoiceStatus,
  type FleetCardInvoiceTitles,
  type FleetCardReader,
  type ListFleetCardInvoicesInput,
  type UpdateFleetCardInput,
} from "./fleet-card.types.js";

/** A conferência roda com a linha do cartão travada, sobre o cadastro como ele vai ficar. */
export type FleetCardWriteCheck = (next: FleetCard) => void;

export interface FleetCardRepository {
  /** Quem vê só alguns pátios não mexe no cartão, que serve à empresa inteira. */
  isOrganizationWide(reader: FleetCardReader): Promise<boolean>;
  create(input: CreateFleetCardInput): Promise<FleetCard>;
  update(input: UpdateFleetCardInput, check: FleetCardWriteCheck): Promise<FleetCard | undefined>;
  list(tenantId: string): Promise<readonly FleetCard[]>;
  findById(tenantId: string, fleetCardId: string): Promise<FleetCard | undefined>;
  listInvoices(input: ListFleetCardInvoicesInput): Promise<FleetCardInvoicePage>;
  listInvoiceTitles(input: FleetCardInvoiceKey & { readonly reader: FleetCardReader; readonly limit: number; readonly offset: number }): Promise<FleetCardInvoiceTitles>;
}

export function labelKey(label: string): string {
  return label.trim().toLowerCase();
}

export function emptySummary(): Record<FleetCardInvoiceStatus, { invoices: number; cents: number }> {
  return { open: { invoices: 0, cents: 0 }, overdue: { invoices: 0, cents: 0 }, paid: { invoices: 0, cents: 0 } };
}

/** Em memória não há pátios nem alcance: o recorte por pátio vive no banco (testes -db). */
export class InMemoryFleetCardRepository implements FleetCardRepository {
  private readonly cards = new Map<string, FleetCard>();

  async isOrganizationWide(): Promise<boolean> {
    return true;
  }

  async create({ tenantId, userId, ...fields }: CreateFleetCardInput): Promise<FleetCard> {
    this.assertLabel(tenantId, fields.label);
    const now = new Date();
    const card: FleetCard = { ...fields, id: randomUUID(), tenantId, createdBy: userId, updatedBy: userId, createdAt: now, updatedAt: now };
    this.cards.set(card.id, card);
    return card;
  }

  async update(input: UpdateFleetCardInput, check: FleetCardWriteCheck): Promise<FleetCard | undefined> {
    const current = await this.findById(input.tenantId, input.fleetCardId);
    if (!current) return undefined;
    const next = mergeFleetCard(current, input);
    check(next);
    this.assertLabel(input.tenantId, next.label, next.id);
    this.cards.set(next.id, next);
    return next;
  }

  async list(tenantId: string): Promise<readonly FleetCard[]> {
    return [...this.cards.values()].filter((card) => card.tenantId === tenantId)
      .sort((left, right) => left.label.localeCompare(right.label, "pt-BR"));
  }

  async findById(tenantId: string, fleetCardId: string): Promise<FleetCard | undefined> {
    const card = this.cards.get(fleetCardId);
    return card?.tenantId === tenantId ? card : undefined;
  }

  async listInvoices(input: ListFleetCardInvoicesInput): Promise<FleetCardInvoicePage> {
    const groups = new Map<string, FleetCardInvoice>();
    for (const { log, title } of await this.purchases(input.reader.tenantId)) {
      if (input.fleetCardId && log.fleetCardId !== input.fleetCardId) continue;
      const card = this.cards.get(log.fleetCardId!)!;
      const key = `${card.id}|${log.paymentDueDate}|${title.yardId ?? ""}`;
      const before = groups.get(key);
      const openCents = (before?.openCents ?? 0) + titleOpenBalanceCents(title);
      groups.set(key, {
        fleetCardId: card.id, cardLabel: card.label, operatorName: card.operatorName, lastDigits: card.lastDigits,
        dueDate: log.paymentDueDate!, yardId: title.yardId, purchases: (before?.purchases ?? 0) + 1,
        totalCents: (before?.totalCents ?? 0) + Math.round(title.amount * 100), openCents,
        status: invoiceStatus(openCents, log.paymentDueDate!, input.today),
      });
    }
    const invoices = [...groups.values()].sort((left, right) =>
      right.dueDate.localeCompare(left.dueDate) || left.cardLabel.localeCompare(right.cardLabel, "pt-BR"));
    const summary = emptySummary();
    for (const { status, openCents, totalCents } of invoices) {
      summary[status].invoices += 1;
      summary[status].cents += status === "paid" ? totalCents : openCents;
    }
    const matching = invoices.filter(({ status }) => !input.status || status === input.status);
    return { items: matching.slice(input.offset, input.offset + input.limit), total: matching.length, summary };
  }

  async listInvoiceTitles(input: Parameters<FleetCardRepository["listInvoiceTitles"]>[0]): Promise<FleetCardInvoiceTitles> {
    const titles = (await this.purchases(input.reader.tenantId))
      .filter(({ log, title }) => log.fleetCardId === input.fleetCardId && log.paymentDueDate === input.dueDate && title.yardId === input.yardId)
      .map(({ title }) => title);
    return { items: titles.slice(input.offset, input.offset + input.limit), total: titles.length };
  }

  reset(): void {
    this.cards.clear();
  }

  private async purchases(tenantId: string): Promise<Array<{ readonly log: FuelLog; readonly title: FinancialTitle }>> {
    const { getMemoryFuelLogRepositoryForTests } = await import("../fuel-logs/fuel-log.service.js");
    const { items } = await getMemoryFuelLogRepositoryForTests().list({ tenantId, paymentMode: "fleet_card", limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const rows = [];
    for (const log of [...items].reverse()) {
      if (!log.fleetCardId) continue;
      const title = await getMemoryFinancialTitleRepositoryForTests().findActiveBySource(tenantId, "fuel_log", log.id, "payable");
      if (title && title.status !== "cancelled") rows.push({ log, title });
    }
    return rows;
  }

  private assertLabel(tenantId: string, label: string, ownId?: string): void {
    for (const card of this.cards.values()) {
      if (card.tenantId === tenantId && card.id !== ownId && labelKey(card.label) === labelKey(label)) throw duplicateFleetCardError();
    }
  }
}

export function mergeFleetCard(current: FleetCard, input: UpdateFleetCardInput): FleetCard {
  return {
    ...current,
    label: input.label ?? current.label,
    operatorName: input.operatorName ?? current.operatorName,
    lastDigits: input.lastDigits === undefined ? current.lastDigits : input.lastDigits ?? undefined,
    closingDay: input.closingDay ?? current.closingDay,
    dueDay: input.dueDay ?? current.dueDay,
    isActive: input.isActive ?? current.isActive,
    updatedBy: input.userId,
    updatedAt: new Date(),
  };
}

const memoryRepository = new InMemoryFleetCardRepository();

export function getMemoryFleetCardRepositoryForTests(): InMemoryFleetCardRepository {
  return memoryRepository;
}
