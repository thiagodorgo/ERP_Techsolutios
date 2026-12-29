import { env } from "../../config/env.js";
import { allowedTitleDirections, canActOnTitle } from "../financial-titles/financial-title.access.js";
import { optionalString } from "../financial-titles/financial-title.validators.js";
import type { FinancialYardAccess } from "./financial-entry.repository.js";
import { financialYardSlice } from "./financial-yard-scope.js";
import { InMemoryFinancialSettlementRepository, type FinancialSettlementRepository } from "./financial-settlement.repository.js";
import {
  FINANCIAL_SETTLEMENT_VIEW_DIRECTIONS,
  FinancialSettlementError,
  parseSettlementCivilDate,
  parseSettlementLimit,
  parseSettlementOffset,
  parseSettlementListView,
  parseSettlementToken,
  settlementDirectionForbiddenError,
  type FinancialSettlementActorContext,
  type ListFinancialSettlementInput,
  type ListFinancialSettlementResult,
} from "./financial-settlement.types.js";

type RawRecord = Record<string, unknown>;

// B-LEG-M04-03a (§5.1) — a entrada da lista de liquidações, resolvida do ATOR e da query (pura: sem
// repositório, sem relógio). A vista é obrigatória e fixa o lado; o lado que o ator não pode é 403
// ANTES de qualquer consulta; o recorte de lado vai na entrada inteira (linhas E total, R8/M9).
export function buildFinancialSettlementListInput(
  actor: FinancialSettlementActorContext,
  query: RawRecord,
): ListFinancialSettlementInput {
  const view = parseSettlementListView(query.view ?? query.listView);
  const viewDirection = FINANCIAL_SETTLEMENT_VIEW_DIRECTIONS[view];
  const directions = allowedTitleDirections(actor, "read");
  const requestedDirection = parseSettlementToken(query.direction);
  if (requestedDirection !== undefined && !(directions as readonly string[]).includes(requestedDirection)) {
    throw settlementDirectionForbiddenError();
  }
  if (!canActOnTitle(actor, "read", viewDirection)) {
    throw settlementDirectionForbiddenError();
  }
  // `view` x `direction` conflitantes -> recorte vazio (zeros), sem erro novo.
  const scopedDirections = directions.filter(
    (direction) => direction === viewDirection && (requestedDirection === undefined || requestedDirection === direction),
  );

  const personal = actor.permissions.includes("parties:read_personal");
  const partyName = optionalString(query.party_name ?? query.partyName);
  if (partyName !== undefined && !personal) {
    throw new FinancialSettlementError(403, "FINANCIAL_SETTLEMENT_FORBIDDEN", "permission_denied", "A pesquisa por nome exige acesso a dados pessoais.");
  }
  return {
    tenantId: actor.tenantId,
    view,
    directions: scopedDirections,
    partyId: optionalString(query.party_id ?? query.partyId),
    partyName,
    searchDocumentOnly: !personal,
    search: optionalString(query.search),
    costCenterId: optionalString(query.cost_center_id ?? query.costCenterId),
    financialCategoryId: optionalString(query.financial_category_id ?? query.financialCategoryId),
    originCategoryId: optionalString(query.origin_category_id ?? query.originCategoryId),
    documentTypeId: optionalString(query.document_type_id ?? query.documentTypeId),
    accountId: optionalString(query.account_id ?? query.accountId),
    paymentMethod: parseSettlementToken(query.payment_method ?? query.paymentMethod),
    occurredCivilFrom: parseSettlementCivilDate(query.from ?? query.occurredFrom, "from"),
    occurredCivilTo: parseSettlementCivilDate(query.to ?? query.occurredTo, "to"),
    limit: parseSettlementLimit(query.limit),
    offset: parseSettlementOffset(query.offset),
  };
}

export class FinancialSettlementService {
  constructor(private readonly repository: FinancialSettlementRepository, private readonly yardAccess?: FinancialYardAccess) {}

  // Só leitura: nenhuma escrita de dinheiro passa por aqui (a baixa segue no POST /financial-titles/:id/pay).
  async list(actor: FinancialSettlementActorContext, query: RawRecord): Promise<ListFinancialSettlementResult> {
    const input = { ...buildFinancialSettlementListInput(actor, query), ...financialYardSlice(await this.yardAccess?.resolveScope(actor)) };
    // R8 — linhas e totais saem do MESMO predicado: o aggregate recebe a entrada INTEIRA, com o recorte
    // de lado. Aplicar o recorte só nas linhas mudaria o total (M9).
    const [page, aggregate] = await Promise.all([
      this.repository.list(input),
      this.repository.aggregate({ ...input }),
    ]);
    return { ...page, aggregate };
  }
}

const memorySettlementRepository = new InMemoryFinancialSettlementRepository();
let defaultServicePromise: Promise<FinancialSettlementService> | undefined;

export function createMemoryFinancialSettlementService(): FinancialSettlementService {
  return new FinancialSettlementService(memorySettlementRepository);
}

export function getMemoryFinancialSettlementRepositoryForTests(): InMemoryFinancialSettlementRepository {
  return memorySettlementRepository;
}

export async function createDefaultFinancialSettlementService(): Promise<FinancialSettlementService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialSettlementService();
  }
  defaultServicePromise ??= (async () => {
    const [{ createPrismaFinancialSettlementRepository }, { RlsPrismaFinancialYardAccess }, { prisma }] = await Promise.all([
      import("./financial-settlement-prisma.repository.js"),
      import("./financial-entry-prisma.repository.js"),
      import("../../database/prisma.js"),
    ]);
    return new FinancialSettlementService(await createPrismaFinancialSettlementRepository(), new RlsPrismaFinancialYardAccess(prisma));
  })();
  return defaultServicePromise;
}

export function resetFinancialSettlementRuntimeForTests(): void {
  defaultServicePromise = undefined;
}