import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { canActOnTitle, directionForbiddenError, type TitleAccessActor } from "../financial-titles/financial-title.access.js";
import { getMemoryFleetCardRepositoryForTests, type FleetCardRepository } from "./fleet-card.repository.js";
import {
  assertNoCardNumber, fleetCardDueDate, invalid, readCivilDay, readFleetCardFields, readInvoiceStatus, readOptionalUuid, readPage, readUuid,
} from "./fleet-card.rules.js";
import { FleetCardError, fleetCardNotFoundError, type FleetCard, type FleetCardInvoicePage, type FleetCardInvoiceTitles } from "./fleet-card.types.js";

type RawRecord = Record<string, unknown>;
export type FleetCardActor = TitleAccessActor & { readonly tenantId: string; readonly userId: string; readonly permissions: readonly Permission[] };

/** O que quem abastece precisa para escolher o cartão: nome, finais e em que vencimento a compra cai. */
export type FleetCardOption = Pick<FleetCard, "id" | "label" | "operatorName" | "lastDigits" | "isActive"> & { readonly dueDate: string };

export class FleetCardService {
  constructor(private readonly repository: FleetCardRepository) {}

  async list(actor: FleetCardActor): Promise<{ readonly items: readonly FleetCard[]; readonly canManage: boolean }> {
    assertReadsPayables(actor);
    const [items, organizationWide] = await Promise.all([this.repository.list(actor.tenantId), this.repository.isOrganizationWide(actor)]);
    return { items, canManage: organizationWide };
  }

  async create(actor: FleetCardActor, body: RawRecord): Promise<FleetCard> {
    await this.assertOrganizationWide(actor);
    const { label, operatorName, lastDigits, closingDay, dueDay, isActive } = readFleetCardFields(body);
    if (!label || !operatorName || !closingDay || !dueDay) {
      const missing = !label ? "label" : !operatorName ? "operatorName" : !closingDay ? "closingDay" : "dueDay";
      throw invalid("required_field", "Informe apelido, operadora, dia de fechamento e dia de vencimento.", missing);
    }
    assertNoCardNumber({ label, operatorName });
    return this.repository.create({
      tenantId: actor.tenantId, userId: actor.userId, label, operatorName, lastDigits: lastDigits ?? undefined, closingDay, dueDay, isActive: isActive ?? true,
    });
  }

  /** A regra nova vale para as próximas compras: conta que já nasceu guarda o vencimento dela. */
  async update(actor: FleetCardActor, fleetCardId: unknown, body: RawRecord): Promise<FleetCard> {
    await this.assertOrganizationWide(actor);
    const saved = await this.repository.update(
      { ...readFleetCardFields(body), tenantId: actor.tenantId, userId: actor.userId, fleetCardId: readUuid(fleetCardId, "fleetCardId") },
      assertNoCardNumber,
    );
    if (!saved) throw fleetCardNotFoundError();
    return saved;
  }

  async options(actor: Pick<FleetCardActor, "tenantId">, query: RawRecord): Promise<readonly FleetCardOption[]> {
    const raw = query.fueled_at ?? query.fueledAt;
    const purchasedAt = parseBusinessDate(raw);
    if (Array.isArray(raw) || Number.isNaN(purchasedAt.getTime())) throw invalid("invalid_date", "Data do abastecimento inválida.", "fueledAt");
    // Na edição, o cartão já usado aparece mesmo desativado: a compra continua sendo dele.
    const keep = readOptionalUuid(query.fleet_card_id ?? query.fleetCardId, "fleetCardId");
    return (await this.repository.list(actor.tenantId)).filter((card) => card.isActive || card.id === keep).map((card) => ({
      id: card.id, label: card.label, operatorName: card.operatorName, lastDigits: card.lastDigits, isActive: card.isActive,
      dueDate: fleetCardDueDate(purchasedAt, card),
    }));
  }

  async listInvoices(actor: FleetCardActor, query: RawRecord, now = new Date()): Promise<FleetCardInvoicePage & { readonly limit: number; readonly offset: number }> {
    assertReadsPayables(actor);
    const page = readPage(query);
    const result = await this.repository.listInvoices({
      reader: actor, today: deriveBusinessDate(now), ...page,
      fleetCardId: readOptionalUuid(query.fleet_card_id ?? query.fleetCardId, "fleetCardId"), status: readInvoiceStatus(query.status),
    });
    return { ...result, ...page };
  }

  /** As contas de uma fatura, no formato que a baixa agrupada recebe. Fatura fora do alcance responde 404, como a inexistente. */
  async listInvoiceTitles(actor: FleetCardActor, query: RawRecord): Promise<FleetCardInvoiceTitles & { readonly limit: number; readonly offset: number }> {
    assertReadsPayables(actor);
    const page = readPage(query, 100);
    const result = await this.repository.listInvoiceTitles({
      reader: actor, ...page,
      fleetCardId: readUuid(query.fleet_card_id ?? query.fleetCardId, "fleetCardId"),
      dueDate: readCivilDay(query.due_date ?? query.dueDate, "dueDate"),
      yardId: readOptionalUuid(query.yard_id ?? query.yardId, "yardId"),
    });
    if (result.total === 0 && page.offset === 0) throw new FleetCardError(404, "FLEET_CARD_NOT_FOUND", "invoice_not_found", "Fatura não encontrada.");
    return { ...result, ...page };
  }

  private async assertOrganizationWide(actor: FleetCardActor): Promise<void> {
    if (!(await this.repository.isOrganizationWide(actor))) {
      throw new FleetCardError(403, "FLEET_CARD_FORBIDDEN", "organization_scope_required", "Só quem vê a empresa inteira cadastra cartão da frota.");
    }
  }
}

function assertReadsPayables(actor: FleetCardActor): void {
  if (!canActOnTitle(actor, "read", "payable")) throw directionForbiddenError();
}

let defaultServicePromise: Promise<FleetCardService> | undefined;

export async function createDefaultFleetCardService(): Promise<FleetCardService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new FleetCardService(getMemoryFleetCardRepositoryForTests());
  defaultServicePromise ??= (async () => {
    const [{ prisma }, { PrismaFleetCardRepository }] = await Promise.all([import("../../database/prisma.js"), import("./fleet-card-prisma.repository.js")]);
    return new FleetCardService(new PrismaFleetCardRepository(prisma));
  })();
  return defaultServicePromise;
}
