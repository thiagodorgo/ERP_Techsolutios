import { deriveBusinessDate } from "../../config/business-time.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../financial-titles/financial-title.service.js";
import type { FinancialTitleRepository } from "../financial-titles/financial-title.repository.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import { normalizeSearchText } from "../financial-titles/financial-title.validators.js";
import type { FinancialEntryRepository } from "./financial-entry.repository.js";
import { getMemoryFinancialEntryRepositoryForTests } from "./financial-entry.service.js";
import type { FinancialEntry } from "./financial-entry.types.js";
import type { FinancialAbatementRepository } from "./financial-abatement.repository.js";
import { getMemoryFinancialAbatementRepositoryForTests } from "./financial-entry.service.js";
import type {
  FinancialSettlementAggregate,
  FinancialSettlementItem,
  ListFinancialSettlementInput,
  ListFinancialSettlementPage,
} from "./financial-settlement.types.js";

// B-LEG-M04-03a (§5.1, R8) — o contrato de leitura das liquidações. Duas operações sobre o MESMO
// predicado: a página (com ordem e limit/offset) e os totais do recorte inteiro (sem paginação).
export interface FinancialSettlementRepository {
  list(input: ListFinancialSettlementInput): Promise<ListFinancialSettlementPage>;
  aggregate(input: ListFinancialSettlementInput): Promise<FinancialSettlementAggregate>;
}

// A leitura em memória não tem método novo nos repositórios existentes (fora do PERMITIDO da fatia):
// lê as duas listas completas da organização e aplica o predicado aqui. O limite alto é o mesmo idioma
// dos leitores de relatório em memória deste repositório.
const READ_ALL_LIMIT = 100_000;

export class InMemoryFinancialSettlementRepository implements FinancialSettlementRepository {
  constructor(
    private readonly entries: FinancialEntryRepository = getMemoryFinancialEntryRepositoryForTests(),
    private readonly titles: FinancialTitleRepository = getMemoryFinancialTitleRepositoryForTests(),
    private readonly abatements: FinancialAbatementRepository = getMemoryFinancialAbatementRepositoryForTests(),
  ) {}

  async list(input: ListFinancialSettlementInput): Promise<ListFinancialSettlementPage> {
    const rows = await this.rows(input);
    return {
      items: rows.slice(input.offset, input.offset + input.limit),
      limit: input.limit,
      offset: input.offset,
    };
  }

  // R8 — o total é o recorte INTEIRO (a mesma seleção da página, sem slice) e só soma dinheiro (R2).
  async aggregate(input: ListFinancialSettlementInput): Promise<FinancialSettlementAggregate> {
    const rows = await this.rows(input);
    return {
      count: rows.length,
      amountCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
    };
  }

  private async rows(input: ListFinancialSettlementInput): Promise<FinancialSettlementItem[]> {
    const [entries, titles] = await Promise.all([this.readEntries(input.tenantId), this.readTitles(input.tenantId)]);
    // Estorno ATIVO: um contra-lançamento vivo aponta o original — os dois ficam fora (A3).
    const reversedOriginals = new Set<string>(
      entries.filter((entry) => entry.deletedAt == null && entry.reversalOf !== undefined).map((entry) => entry.reversalOf as string),
    );

    const rows: FinancialSettlementItem[] = [];
    for (const entry of entries) {
      if (entry.deletedAt != null) continue;
      // Avulso (sem título) não é liquidação.
      if (entry.titleId === undefined) continue;
      // Contra-lançamento não é liquidação.
      if (entry.reversalOf !== undefined) continue;
      if (reversedOriginals.has(entry.id)) continue;
      const title = titles.get(entry.titleId);
      if (title === undefined) continue;
      if (!matchesTitle(title, input)) continue;
      if (!matchesEntry(entry, input)) continue;
      // B-SEG-FINANCEIRO-PATIO (§4.4-1) — lançamento E título visíveis: o pátio de cada um precisa estar no alcance.
      if (!matchesYard(entry, title, input)) continue;
      const abatement = await this.abatements.findActiveBySettlementEntry(input.tenantId, entry.id);
      rows.push({
        entryId: entry.id,
        titleId: entry.titleId,
        occurredAt: entry.occurredAt,
        amountCents: Math.round(entry.amount * 100),
        abatementCents: Math.round((abatement?.amount ?? 0) * 100),
        ...(abatement?.origin === "legacy" ? { legacyDifference: true as const, ...(abatement.createdBy ? {} : { authorMissing: true as const }) } : {}),
        paymentMethod: entry.paymentMethod,
        accountId: entry.accountId,
        partyName: title.partyName,
        document: title.document,
      });
    }

    // Ordem do contrato: data do pagamento decrescente, desempate por id decrescente (como o SQL).
    return rows.sort(
      (left, right) =>
        right.occurredAt.getTime() - left.occurredAt.getTime() || (left.entryId < right.entryId ? 1 : left.entryId > right.entryId ? -1 : 0),
    );
  }

  private async readEntries(tenantId: string): Promise<readonly FinancialEntry[]> {
    const page = await this.entries.list({ tenantId, includeDeleted: true, limit: READ_ALL_LIMIT, offset: 0 });
    return page.items;
  }

  private async readTitles(tenantId: string): Promise<Map<string, FinancialTitle>> {
    // O título EXCLUÍDO depois da baixa continua na lista de liquidações (o dinheiro andou): a leitura
    // é do lançamento, e o join não filtra deleted_at do título.
    const page = await this.titles.list({ tenantId, includeDeleted: true, limit: READ_ALL_LIMIT, offset: 0 });
    return new Map(page.items.map((title) => [title.id, title]));
  }
}

// O predicado ÚNICO, dividido nos dois lados do join. Espelha o WHERE do SQL (financial-settlement-prisma).
function matchesTitle(title: FinancialTitle, input: ListFinancialSettlementInput): boolean {
  if (input.directions !== undefined && !input.directions.includes(title.direction)) return false;
  if (input.partyId !== undefined && title.partyId !== input.partyId) return false;
  if (input.costCenterId !== undefined && title.costCenterId !== input.costCenterId) return false;
  if (input.financialCategoryId !== undefined && title.financialCategoryId !== input.financialCategoryId) return false;
  if (input.originCategoryId !== undefined && title.originCategoryId !== input.originCategoryId) return false;
  if (input.documentTypeId !== undefined && title.documentTypeId !== input.documentTypeId) return false;
  if (input.partyName !== undefined && !normalizeSearchText(title.partyName).includes(normalizeSearchText(input.partyName))) return false;
  if (input.search !== undefined) {
    const needle = normalizeSearchText(input.search);
    const document = normalizeSearchText(title.document ?? "");
    const haystack = input.searchDocumentOnly ? document : `${normalizeSearchText(title.partyName)} ${document}`;
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

function matchesYard(entry: FinancialEntry, title: FinancialTitle, input: ListFinancialSettlementInput): boolean {
  if (input.yardIds === undefined) return true;
  const inYards = (yardId: string | undefined): boolean => yardId !== undefined && input.yardIds!.includes(yardId);
  return inYards(entry.yardId) && inYards(title.yardId);
}

function matchesEntry(entry: FinancialEntry, input: ListFinancialSettlementInput): boolean {
  // A conta do filtro é a do LANÇAMENTO (onde o dinheiro andou), não a prevista do título.
  if (input.accountId !== undefined && entry.accountId !== input.accountId) return false;
  // A forma do filtro é a REALIZADA (do lançamento), não a prevista (document_type_id do título).
  if (input.paymentMethod !== undefined && entry.paymentMethod !== input.paymentMethod) return false;
  // R9 — o período das listas de liquidado é a DATA DO PAGAMENTO no fuso do negócio.
  const civil = deriveBusinessDate(entry.occurredAt);
  if (input.occurredCivilFrom !== undefined && civil < input.occurredCivilFrom) return false;
  if (input.occurredCivilTo !== undefined && civil > input.occurredCivilTo) return false;
  return true;
}
