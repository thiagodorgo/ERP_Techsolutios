// B-LEG-IMPRESSOS-F2c-srv — a tabela de ITENS COBRADOS do termo de liberação (plano F2, Emenda 3, E3.2; respostas do
// dono D-DONO-0612-RESPOSTAS-TARDE: P-F2c-2 = A, P-F2c-3 = A).
//
// Três peças:
//   buildChargeTermItems(input)      função PURA (zero I/O): livro + comentários + catálogo + teto da diária → tabela;
//   createChargeTermItemsReader(...) o leitor (tenantId, processId, now) sobre três portas que já existem;
//   createMemoryChargeTermItemsReader() e buildPrismaChargeTermItemsReader(client) as duas composições.
//
// Regras R-T1 a R-T8 do plano. Dinheiro em centavos inteiros e quantidade em centésimos inteiros; nunca ponto
// flutuante na conta. A saída não leva id nenhum (encargo, catálogo, tarifa, comentário, autor, organização — §2.8):
// o frontend não transforma id em descrição, não soma, não multiplica e não agrupa.
import type { PrismaClient } from "@prisma/client";

import { RlsPrismaServiceCatalogRepository } from "../service-catalog/service-catalog-prisma.repository.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import type { TariffResolver } from "../tariffs/tariff-resolution.js";
import { maskRawPanInFreeText } from "./card-number-mask.js";
import { RlsPrismaChargeRepository } from "./charge-prisma.repository.js";
import { getMemoryChargeCommentListForTerm, PrismaCommentRepository } from "./charge.comments.js";
import { formatHundredths, termHundredths, toHundredths } from "./charge.item-terms.js";
import { chargePayableCents, dailyNetCents, isRemovalExitAdjustment } from "./charge.repository.js";
import { ChargeService, createMemoryChargeService } from "./charge.service.js";
import { ChargeError, type ChargeKind, type ProcessCharge } from "./charge.types.js";
import { moneyToCents } from "./charge.validators.js";

export type ChargeTermItem = {
  readonly name: string;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly maxQuantity: string | null;
  readonly unitAmount: string;
  readonly total: string;
  readonly periodText: string;
};

export type ChargeTermItems = {
  readonly items: readonly ChargeTermItem[];
  readonly showMaxQuantity: boolean;
  readonly showPeriod: boolean;
  readonly total: string;
  readonly currency: string;
  readonly observation: string;
};

export type ChargeTermComment = {
  readonly id: string;
  readonly chargeId: string | null;
  readonly body: string;
  readonly createdAt: Date;
};

export type ChargeTermCatalogEntry = { readonly name: string; readonly quantityCap: number | null };

export type ChargeTermItemsInput = {
  readonly lines: readonly ProcessCharge[];
  readonly comments: readonly ChargeTermComment[];
  readonly catalog: ReadonlyMap<string, ChargeTermCatalogEntry>;
  readonly dailyItemCap: number;
  // Identificadores do próprio processo, que a máscara de cartão da observação deixa como estão.
  readonly processIdentifiers?: readonly string[];
};

// R-T4 — o vocabulário do velho, letra por letra.
const BILLING_MODE_LABELS: Readonly<Record<string, string>> = {
  DAILY: "Diária",
  UNIT: "Unitária",
  DISTANCE: "Por KM Rodado",
  HOURLY: "Por Hora",
  AMOUNT: "Por Valor",
};

const DEFAULT_NAMES: Readonly<Record<Exclude<ChargeKind, "ADJUSTMENT">, string>> = {
  REMOVAL: "Remoção",
  DAILY: "Diária",
  ADDITIONAL: "Adicional",
};

// R-T7 — desempate por tipo.
const KIND_ORDER: Readonly<Record<Exclude<ChargeKind, "ADJUSTMENT">, number>> = { REMOVAL: 0, DAILY: 1, ADDITIONAL: 2 };

type Row = {
  readonly kind: Exclude<ChargeKind, "ADJUSTMENT">;
  readonly name: string;
  readonly billingModeLabel: string;
  readonly unitAmount: string;
  readonly maxHundredths: number | null;
  readonly memberIds: Set<string>;
  readonly refDates: string[];
  quantityHundredths: number;
  netCents: number;
  firstCreatedAt: Date;
  firstId: string;
};

function resolveName(line: ProcessCharge, kind: Exclude<ChargeKind, "ADJUSTMENT">, catalog: ReadonlyMap<string, ChargeTermCatalogEntry>): string {
  const fromCatalog = line.serviceCatalogId ? catalog.get(line.serviceCatalogId)?.name : undefined;
  if (fromCatalog && fromCatalog.trim() !== "") return fromCatalog;
  const description = line.description?.trim();
  if (description) return description;
  return DEFAULT_NAMES[kind];
}

function resolveLabel(line: ProcessCharge, kind: Exclude<ChargeKind, "ADJUSTMENT">): string {
  const label = line.billingMode ? BILLING_MODE_LABELS[line.billingMode] : undefined;
  if (label) return label;
  return kind === "DAILY" ? "Diária" : "Por Valor";
}

function isEarlier(createdAt: Date, id: string, row: Row): boolean {
  const time = createdAt.getTime();
  const rowTime = row.firstCreatedAt.getTime();
  return time < rowTime || (time === rowTime && id < row.firstId);
}

// "2026-01-02" → "02/01/2026".
function formatRefDate(refDate: string): string {
  const [year, month, day] = refDate.slice(0, 10).split("-");
  return `${day}/${month}/${year}`;
}

function compareRows(left: Row, right: Row): number {
  if (left.firstCreatedAt.getTime() !== right.firstCreatedAt.getTime()) {
    return left.firstCreatedAt.getTime() - right.firstCreatedAt.getTime();
  }
  const byKind = KIND_ORDER[left.kind] - KIND_ORDER[right.kind];
  if (byKind !== 0) return byKind;
  return left.firstId < right.firstId ? -1 : left.firstId > right.firstId ? 1 : 0;
}

function compareComments(left: ChargeTermComment, right: ChargeTermComment): number {
  const byTime = left.createdAt.getTime() - right.createdAt.getTime();
  if (byTime !== 0) return byTime;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function buildChargeTermItems(input: ChargeTermItemsInput): ChargeTermItems {
  const { lines, comments, catalog } = input;
  const dailyCapHundredths = Math.trunc(input.dailyItemCap) > 0 ? Math.trunc(input.dailyItemCap) * 100 : 0;

  // R-T1 — linhas que contam: tudo que não é ajuste; o ajuste dobra na linha que aponta; estorno total fica fora.
  const rows: Row[] = [];
  const dailyGroups = new Map<string, Row>();
  let unappliedDiscountCents = 0;
  for (const line of lines) {
    if (line.kind === "ADJUSTMENT") continue;
    const kind = line.kind;
    const adjustments = lines.filter((other) => other.kind === "ADJUSTMENT" && other.adjustmentOfChargeId === line.id);
    const exitAdjustments = adjustments.filter(isRemovalExitAdjustment);
    const ledgerNetCents = dailyNetCents(line.id, lines);
    // O termo novo limita o abatimento antes de agrupar diárias e conserva o valor dos pagamentos anteriores.
    const baseCents = line.settledAt === undefined && ledgerNetCents < 0
      ? chargePayableCents(line, lines) : ledgerNetCents;
    unappliedDiscountCents += baseCents - ledgerNetCents;
    const netCents = baseCents
      + (kind === "REMOVAL" ? exitAdjustments.reduce((sum, adjustment) => sum + moneyToCents(adjustment.totalAmount), 0) : 0);
    if (adjustments.length > 0 && netCents === 0) continue;
    const quantityHundredths = toHundredths(line.quantity);

    if (kind === "DAILY") {
      // R-T3 — diárias agrupadas por item do catálogo + unitário.
      const dailyKey = [line.serviceCatalogId ?? "", line.unitAmount].join(":");
      const group = dailyGroups.get(dailyKey);
      if (group) {
        group.quantityHundredths += quantityHundredths;
        group.netCents += netCents;
        group.memberIds.add(line.id);
        for (const adjustment of adjustments) group.memberIds.add(adjustment.id);
        if (line.refDate) group.refDates.push(line.refDate.slice(0, 10));
        if (isEarlier(line.createdAt, line.id, group)) {
          group.firstCreatedAt = line.createdAt;
          group.firstId = line.id;
        }
        continue;
      }
      const row: Row = {
        kind,
        name: resolveName(line, kind, catalog),
        billingModeLabel: resolveLabel(line, kind),
        unitAmount: formatHundredths(toHundredths(line.unitAmount)),
        // R-T5 — teto da diária do retrato (parte inteira), só se maior que zero.
        maxHundredths: dailyCapHundredths > 0 ? dailyCapHundredths : null,
        memberIds: new Set([line.id, ...adjustments.map((adjustment) => adjustment.id)]),
        refDates: line.refDate ? [line.refDate.slice(0, 10)] : [],
        quantityHundredths,
        netCents,
        firstCreatedAt: line.createdAt,
        firstId: line.id,
      };
      dailyGroups.set(dailyKey, row);
      rows.push(row);
      continue;
    }

    // R-T2 — uma linha da tabela por linha do livro.
    const capHundredths = line.serviceCatalogId ? termHundredths(catalog.get(line.serviceCatalogId)?.quantityCap) : 0;
    rows.push({
      kind,
      name: resolveName(line, kind, catalog),
      billingModeLabel: resolveLabel(line, kind),
      unitAmount: kind === "REMOVAL" && exitAdjustments.length > 0
        ? formatHundredths(netCents)
        : formatHundredths(toHundredths(line.unitAmount)),
      // R-T5 — teto do catálogo, só se maior que zero.
      maxHundredths: capHundredths > 0 ? capHundredths : null,
      memberIds: new Set([line.id, ...adjustments.map((adjustment) => adjustment.id)]),
      refDates: [],
      quantityHundredths,
      netCents,
      firstCreatedAt: line.createdAt,
      firstId: line.id,
    });
  }

  // R-T6 — a coluna do período só sai com mais de uma linha de diária (diária partida por troca de unitário).
  const dailyRows = rows.filter((row) => row.kind === "DAILY");
  const showPeriod = dailyRows.length > 1;

  // R-T5, P-F2c-3 = A — "Quant.Max." pela sequência executada pelo velho (services/listaItensDebitos.php:320-326):
  // a quantidade já reduzida pelo teto e SÓ DEPOIS a comparação teto < quantidade, nas partes inteiras. No ERP a
  // quantidade gravada no livro já é a reduzida (applyItemTerms); nada aqui recalcula cobrança.
  const showMaxQuantity = rows.some((row) => row.maxHundredths !== null && Math.trunc(row.maxHundredths / 100) < Math.trunc(row.quantityHundredths / 100));

  // R-T7 — ordem de lançamento; a ordem do repositório não é herdada.
  rows.sort(compareRows);

  // Observação — comentários ligados a um encargo da linha (a própria ou um ajuste que a aponta), na ordem das linhas.
  const observationParts: string[] = [];
  for (const row of rows) {
    const own = comments.filter((comment) => comment.chargeId !== null && row.memberIds.has(comment.chargeId)).sort(compareComments);
    for (const comment of own) {
      const text = comment.body.trim();
      if (text !== "") observationParts.push(text);
    }
  }
  // Comentário antigo pode ter número de cartão gravado (append-only, não é regravado): a leitura mascara.
  const observation = maskRawPanInFreeText(observationParts.join(" / "), input.processIdentifiers) ?? "";

  // R-T8 — cada ajuste precisa fechar com o livro. Só o excedente histórico identificado fica fora dos itens.
  const ledgerTotalCents = lines.reduce((acc, line) => acc + moneyToCents(line.totalAmount), 0);
  const rowsTotalCents = rows.reduce((acc, row) => acc + row.netCents, 0);
  if (rowsTotalCents !== ledgerTotalCents + unappliedDiscountCents) {
    throw new ChargeError(409, "CHARGE_CONFLICT", "term_items_unbalanced", "The charged items of the release term do not add up to the ledger total.");
  }

  const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
  const items: ChargeTermItem[] = rows.map((row) => {
    const sortedDates = [...row.refDates].sort();
    const periodText = row.kind === "DAILY" && sortedDates.length > 0
      ? `${formatRefDate(sortedDates[0]!)} a ${formatRefDate(sortedDates[sortedDates.length - 1]!)}`
      : "";
    return {
      name: row.name,
      billingModeLabel: row.billingModeLabel,
      quantity: formatHundredths(row.quantityHundredths),
      maxQuantity: row.maxHundredths === null ? null : formatHundredths(row.maxHundredths),
      unitAmount: row.unitAmount,
      total: formatHundredths(row.netCents),
      periodText,
    };
  });

  return { items, showMaxQuantity, showPeriod, total: formatHundredths(rowsTotalCents), currency, observation };
}

// ── O leitor ──────────────────────────────────────────────────────────────────────────────────────────────────
export type ChargeTermItemsReader = (tenantId: string, processId: string, now: Date, processIdentifiers?: readonly string[]) => Promise<ChargeTermItems | undefined>;

export type ChargeTermItemsPorts = {
  // O livro e o teto do item diária (ChargeService.getTermLedger); undefined = o processo não existe na organização.
  readonly termLedger: (tenantId: string, processId: string, now: Date) => Promise<{ readonly lines: readonly ProcessCharge[]; readonly dailyItemCap: number } | undefined>;
  // Nome e teto do item no catálogo (ServiceCatalogRepository.findById).
  readonly findCatalogItem: (tenantId: string, serviceId: string) => Promise<{ readonly name: string; readonly quantityCap?: number | null } | undefined>;
  // Os comentários de cobrança do processo (o list do repositório de comentários).
  readonly listComments: (tenantId: string, processId: string) => Promise<readonly ChargeTermComment[]>;
};

export function createChargeTermItemsReader(ports: ChargeTermItemsPorts): ChargeTermItemsReader {
  return async (tenantId, processId, now, processIdentifiers) => {
    // Uma fonte só para a organização e o processo: as três leituras usam o mesmo escopo.
    const scope = { tenantId, processId };
    const ledger = await ports.termLedger(scope.tenantId, scope.processId, now);
    if (!ledger) return undefined;
    const catalog = new Map<string, ChargeTermCatalogEntry>();
    const catalogIds = [...new Set(ledger.lines.flatMap((line) => (line.serviceCatalogId ? [line.serviceCatalogId] : [])))].sort();
    for (const serviceId of catalogIds) {
      const item = await ports.findCatalogItem(scope.tenantId, serviceId);
      if (item) catalog.set(serviceId, { name: item.name, quantityCap: item.quantityCap ?? null });
    }
    const comments = await ports.listComments(scope.tenantId, scope.processId);
    return buildChargeTermItems({ lines: ledger.lines, comments, catalog, dailyItemCap: ledger.dailyItemCap, processIdentifiers });
  };
}

export function createMemoryChargeTermItemsReader(): ChargeTermItemsReader {
  const charges = createMemoryChargeService();
  const catalog = getMemoryServiceCatalogRepositoryForTests();
  const listComments = getMemoryChargeCommentListForTerm();
  return createChargeTermItemsReader({
    termLedger: (tenantId, processId, now) => charges.getTermLedger(tenantId, processId, now),
    findCatalogItem: (tenantId, serviceId) => catalog.findById(tenantId, serviceId),
    listComments,
  });
}

// A tarifa não é lida pela tabela do termo (getTermLedger não a usa); o resolvedor só satisfaz o construtor.
const NO_TARIFF: TariffResolver = async () => undefined;

export function buildPrismaChargeTermItemsReader(client: PrismaClient): ChargeTermItemsReader {
  const charges = new ChargeService(new RlsPrismaChargeRepository(client), NO_TARIFF);
  const catalog = new RlsPrismaServiceCatalogRepository(client);
  const comments = new PrismaCommentRepository(client);
  return createChargeTermItemsReader({
    termLedger: (tenantId, processId, now) => charges.getTermLedger(tenantId, processId, now),
    findCatalogItem: (tenantId, serviceId) => catalog.findById(tenantId, serviceId),
    listComments: (tenantId, processId) => comments.list(tenantId, processId),
  });
}
