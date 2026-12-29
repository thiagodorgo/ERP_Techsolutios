// B-LEG-M13-05 fatia e — projeção batelada de pessoas, pares (L1–L7), observações e documento fiscal
// da prestação mensal ao órgão. Recebe as chaves autorizadas pela composição de f e o contexto de
// leitura; consome o contrato de células de a (monthly-authority.types.ts). Sem hardcode de empresa/item:
// a classificação dos pares L3–L7 e dos itens arquivados é DADO validado por organização (PARADA §7 da
// emenda E-M13-05b-planilha-2712 — sem mapa publicado, os slots ficam nulos).
import type { Prisma } from "@prisma/client";

import { maskRawPanInFreeText } from "../charging/card-number-mask.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM, payloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import {
  hasLegacyFiscalProcessLink,
  legacyFiscalTypeCode,
  mapLegacyFiscalStatus,
} from "../legacy-import/importers/fiscal-documents.js";
import { parseM01LegacyDate } from "../legacy-import/contracts/m01-load-contract.js";
import { LEGACY_HISTORICAL_RECORD_TARGET_MODEL } from "../legacy-import/legacy-import.types.js";
import { decimalToCents } from "../legacy-import/legacy-row.transformer.js";
import { maskName } from "../parties/party.dto.js";
import { parseCents } from "./billing/billing.money.js";
import type { MonthlyAuthorityHistoricalIdentity } from "./monthly-authority.history.js";
import {
  monthlyAuthorityGroups,
  type MonthlyAuthorityGroup,
  type MonthlyAuthorityGroupLabels,
  type MonthlyAuthorityRowSource,
} from "./monthly-authority.types.js";

export type MonthlyProjectionSurface = "console" | "portal";

export type MonthlyProjectionGates = {
  /** console: autorização persistente parties:read_personal; portal: sempre false (PARADA §7). */
  readonly personal: boolean;
  /** console: fiscal_documents:read; portal: false (metadados autorizados pelo plano, §3). */
  readonly fiscal: boolean;
};

/** Entrada de classificação validada por organização. itemKey: service_catalog_id (vivo) ou "<empresa>|<item>" (acervo). */
export type MonthlyPairClassificationEntry = {
  readonly itemKey: string;
  readonly group: MonthlyAuthorityGroup;
};

export type MonthlyPairClassification = {
  readonly organizationId: string;
  readonly liveCatalog?: readonly MonthlyPairClassificationEntry[];
  readonly archiveItems?: readonly MonthlyPairClassificationEntry[];
  readonly labels?: MonthlyAuthorityGroupLabels;
};

export type MonthlyProjectionProcessFacts = {
  readonly ownerName: string | null;
  readonly driverName: string | null;
  /** Identificadores do próprio processo lidos no servidor (nunca do pedido) — política de texto livre. */
  readonly identifiers: readonly string[];
};

export type MonthlyProjectionRoleRow = {
  readonly processId: string;
  readonly id: string;
  readonly partyId: string;
  readonly role: string;
  readonly displayName: string | null;
  readonly documentType: string | null;
  readonly documentKey: string | null;
  readonly documents: readonly { readonly type: string; readonly value: string }[];
  readonly effectiveAt: Date;
  readonly endedAt: Date | null;
};

export type MonthlyProjectionChargeRow = {
  readonly processId: string;
  readonly id: string;
  readonly kind: string;
  /** Quantidade congelada no encargo (decimal exato, texto). */
  readonly quantity: string;
  /** Valor congelado no encargo (texto com 2 casas). */
  readonly totalAmount: string;
  readonly serviceCatalogId: string | null;
  readonly adjustmentOfChargeId: string | null;
};

export type MonthlyProjectionCommentRow = {
  readonly processId: string;
  readonly id: string;
  readonly chargeId: string | null;
  readonly body: string;
};

export type MonthlyProjectionFiscalRow = {
  readonly processId: string;
  readonly yardId: string;
  readonly documentType: string;
  readonly status: string;
  readonly number: string | null;
  readonly accessKey: string | null;
  readonly issuedAt: Date | null;
  readonly cancelled: boolean;
};

export type MonthlyProjectionManualRow = {
  readonly processId: string;
  readonly yardId: string;
  readonly documentType: string;
  readonly status: string;
  readonly documentNumber: string;
  readonly accessKey: string | null;
  /** Data civil YYYY-MM-DD (issue_date @db.Date). */
  readonly issueDate: string;
  readonly documentUrl: string | null;
  readonly notes: string | null;
  readonly voided: boolean;
};

export type MonthlyProjectionArchiveFacts = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly sourceKey: string;
  /** ve_confirmado = 'S' — confirmação registrada da ficha. */
  readonly confirmed: boolean;
  readonly ownerName: string | null;
  readonly driverName: string | null;
  readonly companyKey: string | null;
  readonly yardKey: string | null;
  readonly fiscalKey: string | null;
  readonly fiscalNumber: string | null;
  /** Data civil já validada (parseM01LegacyDate) ou null. */
  readonly fiscalIssueDate: string | null;
  readonly fiscalNotes: string | null;
  /** Slots históricos exatos ve_link_dfe..ve_link4_dfe (texto cru; autorização verificada na projeção). */
  readonly links: readonly (string | null)[];
};

export type MonthlyProjectionArchiveItemRow = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly cardKey: string;
  readonly id: string;
  readonly companyKey: string | null;
  readonly itemCode: string | null;
  readonly quantity: string | null;
  /** Unidade comprovada pelo produtor do retrato de veiculos_itens. */
  readonly amountOrigin: "archive" | "m03" | null;
  readonly amount: string | number | null;
  readonly notes: string | null;
  readonly deleted: boolean;
};

export type MonthlyProjectionArchiveCteRow = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly cardKey: string;
  readonly id: string;
  readonly number: string | null;
  readonly companyKey: string | null;
  readonly yardKey: string | null;
  readonly typeCode: string;
  readonly confirmed: boolean;
  readonly deleted: boolean;
};

export type MonthlyProjectionFacts = {
  readonly processFacts: ReadonlyMap<string, MonthlyProjectionProcessFacts>;
  readonly roles: readonly MonthlyProjectionRoleRow[];
  readonly charges: readonly MonthlyProjectionChargeRow[];
  readonly comments: readonly MonthlyProjectionCommentRow[];
  readonly fiscalDocuments: readonly MonthlyProjectionFiscalRow[];
  readonly manualDocuments: readonly MonthlyProjectionManualRow[];
  readonly archive: ReadonlyMap<string, MonthlyProjectionArchiveFacts>;
  readonly archiveItems: readonly MonthlyProjectionArchiveItemRow[];
  readonly archiveCte: readonly MonthlyProjectionArchiveCteRow[];
};

/** Chave autorizada por linha da custódia: rowId = processId vivo ou recordId arquivado (compose de b2/c). */
export type MonthlyProjectionCardKey = {
  readonly rowId: string;
  readonly processId?: string;
  readonly archiveRecordId?: string;
  readonly archiveSourceKey?: string;
  readonly archiveSourceSystem?: string;
};

export type MonthlyProjectionContext = {
  readonly tenantId: string;
  readonly surface: MonthlyProjectionSurface;
  readonly gates: MonthlyProjectionGates;
  readonly allowedYardIds: readonly string[];
  readonly classification?: MonthlyPairClassification;
  readonly purpose?: string;
};

export type MonthlyProjectionCells = Pick<MonthlyAuthorityRowSource,
  | "ownerName" | "ownerDocument" | "driverName" | "driverDocument"
  | "l1Quantity" | "l1Amount" | "l2Quantity" | "l2Amount"
  | "l3Quantity" | "l3Amount" | "l4Quantity" | "l4Amount"
  | "l5Quantity" | "l5Amount" | "l6Quantity" | "l6Amount"
  | "l7Quantity" | "l7Amount"
  | "notes"
  | "fiscalKey" | "fiscalNumber" | "fiscalIssueDate" | "fiscalNotes"
  | "transportDocumentNumber"
  | "fiscalLink1" | "fiscalLink2" | "fiscalLink3" | "fiscalLink4">;

export type MonthlyProjectionOutcome = {
  readonly cells: MonthlyProjectionCells;
  /** Grupos omitidos por dados incompletos ou classificação ambígua nesta ficha. */
  readonly partialPairGroups: readonly MonthlyAuthorityGroup[];
  /** Candidato do acervo omitido porque a identidade da ficha não foi comprovada. */
  readonly archiveCoveragePartial: boolean;
  /** Trilha de leitura de dado pessoal (finalidade, sem conteúdo): party ids projetados sob gate. */
  readonly personalAccessPartyIds: readonly string[];
};

export const MONTHLY_PROJECTION_PERSONAL_PURPOSE = "monthly_authority_information";

// ─────────────────────────────────────────────────────────────────────────────
// Texto, quantidade e valor exatos
// ─────────────────────────────────────────────────────────────────────────────

function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

const QUANTITY_SCALE = 1000000n;
const QUANTITY_TEXT = /^(-?)(\d+)(?:[.,](\d{1,6}))?$/;

/** Decimal exato (ponto ou vírgula, sem milhar) em escala 10^6; null quando a fonte não é válida. */
function parseQuantity(text: string | null | undefined): bigint | null {
  const value = nonBlank(text);
  if (value === null) return null;
  const match = QUANTITY_TEXT.exec(value);
  if (match === null) return null;
  const scaled = BigInt(match[2]!) * QUANTITY_SCALE + BigInt((match[3] ?? "").padEnd(6, "0"));
  return match[1] === "-" ? -scaled : scaled;
}

function formatQuantity(scaled: bigint): string {
  const sign = scaled < 0n ? "-" : "";
  const absolute = scaled < 0n ? -scaled : scaled;
  const whole = absolute / QUANTITY_SCALE;
  const fraction = (absolute % QUANTITY_SCALE).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? `${sign}${whole}` : `${sign}${whole}.${fraction}`;
}

const LIVE_AMOUNT_TEXT = /^-?(?:0|[1-9]\d*)\.\d{2}$/;

/** Valor congelado do encargo vivo (numeric(12,2) em texto) → centavos; null se a fonte não é válida. */
function parseLiveAmountCents(text: string | null | undefined): bigint | null {
  const value = nonBlank(text);
  if (value === null || !LIVE_AMOUNT_TEXT.test(value)) return null;
  return parseCents(value);
}

/** Campo de origem do valor arquivado, para a mensagem do conversor do carregador. */
const ARCHIVE_AMOUNT_SOURCE_FIELD = "veiculos_itens.vei_valtotal";

function parseArchiveAmountCents(row: MonthlyProjectionArchiveItemRow): bigint | null {
  const { amount, amountOrigin } = row;
  if (amountOrigin === "m03") {
    return typeof amount === "string" && /^-?\d+$/.test(amount) ? BigInt(amount) : null;
  }
  if (amountOrigin !== "archive" || amount === null) return null;
  // O acervo direto pode preservar agrupamento brasileiro. Só retire pontos de milhares válidos.
  const text = typeof amount === "string" ? amount.trim() : amount;
  const decimal = typeof text === "string" && /^-?\d{1,3}(?:\.\d{3})+,\d{2}$/.test(text)
    ? text.replaceAll(".", "")
    : text;
  try {
    const cents = decimalToCents(decimal, ARCHIVE_AMOUNT_SOURCE_FIELD);
    return cents === null ? null : BigInt(cents);
  } catch {
    return null;
  }
}

/** Texto livre elegível: política de dado livre + mascaramento de cartão da rodada financeira. */
function freeText(value: string | null | undefined, identifiers: readonly string[]): string | null {
  const text = nonBlank(value);
  if (text === null) return null;
  return nonBlank(maskRawPanInFreeText(text, identifiers));
}

// ─────────────────────────────────────────────────────────────────────────────
// Classificação dos sete pares (dado validado por organização; nunca número antigo em código)
// ─────────────────────────────────────────────────────────────────────────────

type ClaimSet = ReadonlySet<MonthlyAuthorityGroup>;
const EMPTY_CLAIMS: ClaimSet = new Set();
const NATIVE_L1: ClaimSet = new Set<MonthlyAuthorityGroup>(["L1"]);
const NATIVE_L2: ClaimSet = new Set<MonthlyAuthorityGroup>(["L2"]);

type ClassificationIndex = {
  readonly live: ReadonlyMap<string, ClaimSet>;
  readonly archive: ReadonlyMap<string, ClaimSet>;
};

function claimIndex(entries: readonly MonthlyPairClassificationEntry[] | undefined): ReadonlyMap<string, ClaimSet> {
  const index = new Map<string, Set<MonthlyAuthorityGroup>>();
  for (const entry of entries ?? []) {
    const claims = index.get(entry.itemKey);
    if (claims === undefined) index.set(entry.itemKey, new Set([entry.group]));
    else claims.add(entry.group);
  }
  return index;
}

function classificationIndex(context: MonthlyProjectionContext): ClassificationIndex {
  const classification = context.classification;
  // Sem mapa publicado (ou de outra organização), nenhum item além dos nativos se classifica.
  if (classification === undefined || classification.organizationId !== context.tenantId) {
    return { live: new Map(), archive: new Map() };
  }
  return { live: claimIndex(classification.liveCatalog), archive: claimIndex(classification.archiveItems) };
}

function followAdjustment(
  row: MonthlyProjectionChargeRow,
  chargesById: ReadonlyMap<string, MonthlyProjectionChargeRow>,
): MonthlyProjectionChargeRow | null {
  const visited = new Set<string>([row.id]);
  let target = row.adjustmentOfChargeId === null ? null : chargesById.get(row.adjustmentOfChargeId) ?? null;
  while (target !== null && target.kind === "ADJUSTMENT") {
    if (visited.has(target.id) || target.adjustmentOfChargeId === null) return null;
    visited.add(target.id);
    target = chargesById.get(target.adjustmentOfChargeId) ?? null;
  }
  return target;
}

function classifyCharge(
  row: MonthlyProjectionChargeRow,
  chargesById: ReadonlyMap<string, MonthlyProjectionChargeRow>,
  index: ClassificationIndex,
): ClaimSet {
  if (row.kind === "REMOVAL") return NATIVE_L1;
  if (row.kind === "DAILY") return NATIVE_L2;
  if (row.kind === "ADJUSTMENT") {
    const original = followAdjustment(row, chargesById);
    return original === null ? EMPTY_CLAIMS : classifyCharge(original, chargesById, index);
  }
  if (row.serviceCatalogId === null) return EMPTY_CLAIMS;
  return index.live.get(row.serviceCatalogId) ?? EMPTY_CLAIMS;
}

type PairAccumulator = { amount: bigint; quantity: bigint; hasQuantity: boolean; incomplete: boolean };

/** Cada fonte acumula seus próprios lançamentos. Uma classificação disputada invalida o grupo dessa fonte. */
function accumulateClassification(
  claims: ClaimSet,
  source: Map<MonthlyAuthorityGroup, PairAccumulator>,
  accumulate: (group: MonthlyAuthorityGroup, pair: PairAccumulator) => void,
): void {
  for (const group of claims) {
    const pair = source.get(group) ?? { amount: 0n, quantity: 0n, hasQuantity: false, incomplete: false };
    source.set(group, pair);
    if (claims.size > 1) pair.incomplete = true;
    else accumulate(group, pair);
  }
}

/** Linha e totalização usam o mesmo par por ficha. Só a ausência do vivo permite recorrer ao acervo. */
export function resolveMonthlyAuthorityPair(live: Readonly<PairAccumulator> | undefined, historical: Readonly<PairAccumulator> | undefined) {
  const selected = live ?? historical;
  const partial = selected !== undefined && (selected.incomplete || !selected.hasQuantity);
  if (partial || selected === undefined) return { quantity: null, amount: null, partial };
  return { quantity: formatQuantity(selected.quantity), amount: selected.amount, partial };
}

type PairProjection = {
  readonly cells: Record<string, string | bigint | null>;
  readonly partialPairGroups: readonly MonthlyAuthorityGroup[];
  readonly groupChargeIds: ReadonlyMap<MonthlyAuthorityGroup, ReadonlySet<string>>;
  readonly groupItems: ReadonlyMap<MonthlyAuthorityGroup, readonly MonthlyProjectionArchiveItemRow[]>;
};

function selectArchiveChildren(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  tenantId: string,
) {
  const sourceKey = card.archiveSourceKey;
  if (sourceKey === undefined) return { items: [], cte: [], partial: false };
  const parent = card.archiveRecordId === undefined ? undefined : facts.archive.get(card.archiveRecordId);
  let partial = false;
  const belongsToCard = (child: MonthlyProjectionArchiveItemRow | MonthlyProjectionArchiveCteRow) => {
    if (child.cardKey !== sourceKey || child.sourceSystem !== card.archiveSourceSystem || child.deleted) return false;
    const matches = parent !== undefined && parent.tenantId === tenantId && child.tenantId === tenantId
      && parent.sourceKey === sourceKey && parent.sourceSystem === card.archiveSourceSystem
      && parent.companyKey !== null && child.companyKey === parent.companyKey;
    if (!matches) partial = true;
    return matches;
  };
  const items = facts.archiveItems.filter(belongsToCard);
  const cte = facts.archiveCte.filter((row) => row.confirmed && row.typeCode === "CT-e" && belongsToCard(row));
  return { items, cte, partial };
}

function projectPairs(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
  archiveItems: readonly MonthlyProjectionArchiveItemRow[],
): PairProjection {
  const index = classificationIndex(context);
  const live = new Map<MonthlyAuthorityGroup, PairAccumulator>();
  const historical = new Map<MonthlyAuthorityGroup, PairAccumulator>();
  const groupChargeIds = new Map<MonthlyAuthorityGroup, Set<string>>();
  const groupItems = new Map<MonthlyAuthorityGroup, MonthlyProjectionArchiveItemRow[]>();

  if (card.processId !== undefined) {
    const processId = card.processId;
    const cardCharges = facts.charges.filter((row) => row.processId === processId);
    const chargesById = new Map(cardCharges.map((row) => [row.id, row]));
    for (const row of cardCharges) {
      accumulateClassification(classifyCharge(row, chargesById, index), live, (group, pair) => {
        const cents = parseLiveAmountCents(row.totalAmount);
        const quantity = row.kind === "ADJUSTMENT" ? null : parseQuantity(row.quantity);
        if (cents === null || (quantity === null && row.kind !== "ADJUSTMENT")) {
          pair.incomplete = true;
          return;
        }
        pair.amount += cents;
        // Ajuste sem quantidade própria altera apenas o valor do encargo original.
        if (quantity !== null) {
          pair.quantity += quantity;
          pair.hasQuantity = true;
        }
        const ids = groupChargeIds.get(group) ?? new Set<string>();
        ids.add(row.id);
        groupChargeIds.set(group, ids);
      });
    }
  }

  for (const row of archiveItems) {
    const claims = index.archive.get(`${row.companyKey ?? ""}|${row.itemCode ?? ""}`) ?? EMPTY_CLAIMS;
    accumulateClassification(claims, historical, (group, pair) => {
      const cents = parseArchiveAmountCents(row);
      const quantity = parseQuantity(row.quantity);
      if (cents === null || quantity === null) {
        pair.incomplete = true;
        return;
      }
      pair.amount += cents;
      pair.quantity += quantity;
      pair.hasQuantity = true;
      const items = groupItems.get(group) ?? [];
      groupItems.set(group, [...items, row]);
    });
  }

  const cells: Record<string, string | bigint | null> = {};
  const partialPairGroups: MonthlyAuthorityGroup[] = [];
  for (const { key } of monthlyAuthorityGroups) {
    const { quantity, amount, partial } = resolveMonthlyAuthorityPair(live.get(key), historical.get(key));
    if (partial) partialPairGroups.push(key);
    const lower = key.toLowerCase();
    cells[`${lower}Quantity`] = quantity;
    cells[`${lower}Amount`] = amount;
  }
  return { cells, partialPairGroups, groupChargeIds, groupItems };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pessoas (OWNER/DRIVER) — gate persistente, máscara canônica e trilha com finalidade
// ─────────────────────────────────────────────────────────────────────────────

function selectRole(
  processId: string | undefined,
  kind: string,
  roles: readonly MonthlyProjectionRoleRow[],
): MonthlyProjectionRoleRow | undefined {
  if (processId === undefined) return undefined;
  const candidates = roles.filter((row) => row.processId === processId && row.role === kind);
  if (candidates.length === 0) return undefined;
  // Um representante por ficha: vigente primeiro, efetivação mais recente, chave como desempate estável.
  return [...candidates].sort((left, right) =>
    Number(right.endedAt === null) - Number(left.endedAt === null)
    || right.effectiveAt.getTime() - left.effectiveAt.getTime()
    || left.id.localeCompare(right.id))[0];
}

/** Documento pessoal: apenas CPF/CNPJ registrado no papel pertinente. */
function partyDocument(row: MonthlyProjectionRoleRow): string | null {
  if (row.documentType === "CPF" || row.documentType === "CNPJ") {
    const key = nonBlank(row.documentKey);
    if (key !== null) return key;
  }
  for (const entry of row.documents) {
    if (entry.type === "CPF" || entry.type === "CNPJ") {
      const value = nonBlank(entry.value);
      if (value !== null) return value;
    }
  }
  return null;
}

type PeopleCells = {
  ownerName: string | null; ownerDocument: string | null; driverName: string | null; driverDocument: string | null;
};

function projectPeople(card: MonthlyProjectionCardKey, facts: MonthlyProjectionFacts, context: MonthlyProjectionContext) {
  const cells: PeopleCells = { ownerName: null, ownerDocument: null, driverName: null, driverDocument: null };
  // PARADA §7: o portal conserva os quatro títulos de pessoas com células vazias, inclusive por jobs.
  if (context.surface === "portal") return { cells, partyIds: [] as string[] };
  const personalOpen = context.gates.personal;
  const archiveFacts = card.archiveRecordId === undefined ? undefined : facts.archive.get(card.archiveRecordId);
  const processFacts = card.processId === undefined ? undefined : facts.processFacts.get(card.processId);
  const partyIds: string[] = [];
  for (const kind of ["OWNER", "DRIVER"] as const) {
    const chosen = selectRole(card.processId, kind, facts.roles);
    // "IP:5770/5771 se falta snapshot" e, por último, o nome da ficha arquivada.
    const fallbackName = kind === "OWNER" ? processFacts?.ownerName ?? null : processFacts?.driverName ?? null;
    const archiveName = kind === "OWNER" ? archiveFacts?.ownerName ?? null : archiveFacts?.driverName ?? null;
    const rawName = nonBlank(chosen?.displayName) ?? nonBlank(fallbackName) ?? nonBlank(archiveName);
    const name = rawName === null ? null : personalOpen ? rawName : maskName(rawName);
    // Sem gate o documento fica vazio; com gate, só CPF/CNPJ do papel pertinente. Ficha puramente
    // arquivada não tem papel nem trilha correspondente → documento vazio ("sem vínculo ou trilha, vazio").
    const document = personalOpen && chosen !== undefined ? partyDocument(chosen) : null;
    if (kind === "OWNER") { cells.ownerName = name; cells.ownerDocument = document; }
    else { cells.driverName = name; cells.driverDocument = document; }
    // Trilha do acesso existente: só com gate, só de quem teve dado pessoal projetado, sem conteúdo.
    if (personalOpen && chosen !== undefined && (name !== null || document !== null) && !partyIds.includes(chosen.partyId)) {
      partyIds.push(chosen.partyId);
    }
  }
  return { cells, partyIds };
}

// ─────────────────────────────────────────────────────────────────────────────
// Documento fiscal — vínculo forte (processo+pátio+organização), estados e unicidade
// ─────────────────────────────────────────────────────────────────────────────

// Espelho de leitura do endereço fiscal autorizado na escrita (fiscal-manual-document.validators.ts:65–74).
const FISCAL_URL_CONTROL = /\p{Cc}|\p{Cf}/u;
const FISCAL_CREDENTIAL_QUERY = /^(token|key|senha|secret|api_key|authorization|credential)$/i;
const FISCAL_ACCESS_KEY = /^\d{44}$/;

function authorizedFiscalAddress(value: string): boolean {
  if (value.length === 0 || value.length > 2048 || value.includes("\\")) return false;
  if (FISCAL_URL_CONTROL.test(value)) return false;
  const authority = /^https:\/\/([^/?#]+)/.exec(value)?.[1];
  if (authority === undefined || authority.includes("@")) return false;
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (!url.hostname.endsWith(".gov.br")) return false;
  return ![...url.searchParams.keys()].some((key) => FISCAL_CREDENTIAL_QUERY.test(key));
}

/** Coluna 39 é "Link DF-e / Chave" (chave autorizada vale); 40–42 são "Link DF-e" (só endereço autorizado). */
function authorizedSlot(value: string | null | undefined, allowKey: boolean): string | null {
  const text = nonBlank(value);
  if (text === null) return null;
  if (authorizedFiscalAddress(text)) return text;
  return allowKey && FISCAL_ACCESS_KEY.test(text) ? text : null;
}

function civilIssueDate(value: string | null): string | null {
  const text = nonBlank(value);
  return text !== null && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

type DfeCandidate = {
  readonly key: string | null;
  readonly number: string | null;
  readonly issued: Date | string | null;
  readonly notes: string | null;
  readonly link: string | null;
  readonly manual: boolean;
};

function dfeCandidates(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
): DfeCandidate[] {
  const processId = card.processId;
  if (processId === undefined) return [];
  const allowed = new Set(context.allowedYardIds);
  const candidates: DfeCandidate[] = [];
  // Automático vigente: CONFIRMED, não cancelado; rejeição não tem equivalência com Obs.
  for (const row of facts.fiscalDocuments) {
    if (row.processId !== processId || !allowed.has(row.yardId)) continue;
    if (row.documentType === "CTE" || row.status !== "CONFIRMED" || row.cancelled) continue;
    const key = nonBlank(row.accessKey);
    const number = nonBlank(row.number);
    if (key === null && number === null) continue;
    candidates.push({ key, number, issued: row.issuedAt, notes: null, link: null, manual: false });
  }
  // Manual vigente: REGISTERED, não anulado; fornece no máximo o primeiro link.
  for (const row of facts.manualDocuments) {
    if (row.processId !== processId || !allowed.has(row.yardId)) continue;
    if (row.documentType === "CTE" || row.status !== "REGISTERED" || row.voided) continue;
    const key = nonBlank(row.accessKey);
    const number = nonBlank(row.documentNumber);
    if (key === null && number === null) continue;
    const url = nonBlank(row.documentUrl);
    candidates.push({
      key, number, issued: civilIssueDate(row.issueDate),
      notes: row.notes, link: url !== null && authorizedFiscalAddress(url) ? url : null, manual: true,
    });
  }
  // Deduplicar evidências do mesmo documento por identidade fiscal comprovada (automático primeiro).
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (candidate.key === null) return true;
    if (seen.has(candidate.key)) return false;
    seen.add(candidate.key);
    return true;
  });
}

function projectCte(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
  archiveFacts: MonthlyProjectionArchiveFacts | undefined,
  archiveCte: readonly MonthlyProjectionArchiveCteRow[],
): string | null {
  const allowed = new Set(context.allowedYardIds);
  const processId = card.processId;
  const candidates = new Map<string, string | null>();
  let withoutKey = 0;
  const add = (identity: string | null, number: string) => {
    const key = identity ?? `sem-chave:${++withoutKey}`;
    const previous = candidates.get(key);
    candidates.set(key, previous === undefined || previous === number ? number : null);
  };
  if (processId !== undefined) {
    for (const row of facts.fiscalDocuments) {
      const cteBoundToProcess = row.processId === processId && allowed.has(row.yardId);
      if (!cteBoundToProcess) continue;
      if (row.documentType !== "CTE" || row.status !== "CONFIRMED" || row.cancelled) continue;
      const number = nonBlank(row.number);
      if (number !== null) add(nonBlank(row.accessKey), number);
    }
    for (const row of facts.manualDocuments) {
      const cteManualBoundToProcess = row.processId === processId && allowed.has(row.yardId);
      if (!cteManualBoundToProcess) continue;
      // Documento manual CTE registrado é fonte de registro manual, sem promoção para confirmação.
      if (row.documentType !== "CTE" || row.status !== "REGISTERED" || row.voided) continue;
      const number = nonBlank(row.documentNumber);
      if (number !== null) add(nonBlank(row.accessKey), number);
    }
  }
  // A identidade dos CT-e do acervo já foi validada. Preserve também o vínculo de pátio.
  if (candidates.size === 0 && archiveFacts !== undefined) {
    for (const row of archiveCte) {
      const number = nonBlank(row.number);
      if (number === null) continue;
      if (row.sourceSystem !== archiveFacts.sourceSystem || row.yardKey === null || row.yardKey !== archiveFacts.yardKey) continue;
      add(`acervo:${row.id}`, number);
    }
  }
  // Candidatos distintos sem indicação inequívoca do principal → célula vazia.
  return candidates.size === 1 ? candidates.values().next().value ?? null : null;
}

type FiscalCells = {
  fiscalKey: string | null; fiscalNumber: string | null; fiscalIssueDate: Date | string | null; fiscalNotes: string | null;
  transportDocumentNumber: string | null; fiscalLink1: string | null; fiscalLink2: string | null; fiscalLink3: string | null; fiscalLink4: string | null;
};

function projectFiscal(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
  identifiers: readonly string[],
  archiveCte: readonly MonthlyProjectionArchiveCteRow[],
): FiscalCells {
  const portal = context.surface === "portal";
  const cells: FiscalCells = {
    fiscalKey: null, fiscalNumber: null, fiscalIssueDate: null, fiscalNotes: null,
    transportDocumentNumber: null, fiscalLink1: null, fiscalLink2: null, fiscalLink3: null, fiscalLink4: null,
  };
  // Console exige fiscal_documents:read; o portal recebe só os metadados autorizados pelo plano (§3).
  if (!portal && !context.gates.fiscal) return cells;
  const archiveFacts = card.archiveRecordId === undefined ? undefined : facts.archive.get(card.archiveRecordId);

  const candidates = dfeCandidates(card, facts, context);
  if (candidates.length === 1) {
    // Chave/número/emissão/observação como conjunto da mesma fonte.
    const chosen = candidates[0]!;
    cells.fiscalKey = chosen.key;
    cells.fiscalNumber = chosen.number;
    cells.fiscalIssueDate = chosen.issued;
    cells.fiscalNotes = portal ? null : freeText(chosen.notes, identifiers);
    if (chosen.manual && context.gates.fiscal) cells.fiscalLink1 = chosen.link ?? chosen.key;
  } else if (candidates.length === 0 && archiveFacts !== undefined && archiveFacts.confirmed) {
    // Ausente no vivo → a ficha confirmada completa (histórico por chave da ficha e confirmação registrada).
    cells.fiscalKey = archiveFacts.fiscalKey;
    cells.fiscalNumber = archiveFacts.fiscalNumber;
    cells.fiscalIssueDate = archiveFacts.fiscalIssueDate;
    cells.fiscalNotes = portal ? null : freeText(archiveFacts.fiscalNotes, identifiers);
  }

  cells.transportDocumentNumber = projectCte(card, facts, context, archiveFacts, archiveCte);

  if (!portal) {
    // Colunas 40–42 seguem os slots históricos exatos; caminho/anexo, link privado ou URL sem
    // autorização ficam vazios; não se monta URL a partir da chave.
    const slots = archiveFacts?.links ?? [];
    if (cells.fiscalLink1 === null) cells.fiscalLink1 = authorizedSlot(slots[0], true);
    cells.fiscalLink2 = authorizedSlot(slots[1], false);
    cells.fiscalLink3 = authorizedSlot(slots[2], false);
    cells.fiscalLink4 = authorizedSlot(slots[3], false);
  }
  return cells;
}

// ─────────────────────────────────────────────────────────────────────────────
// Observações — um trecho por grupo na ordem 1–7, escolha determinística pela chave
// ─────────────────────────────────────────────────────────────────────────────

function projectNotes(
  card: MonthlyProjectionCardKey,
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
  pairs: PairProjection,
  identifiers: readonly string[],
): string | null {
  // No portal, notas livres ficam vazias (sem projeção segura autorizada).
  if (context.surface === "portal") return null;
  const byKey = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  const excerpts: string[] = [];
  for (const { key } of monthlyAuthorityGroups) {
    if (pairs.partialPairGroups.includes(key)) continue;
    let excerpt: string | null = null;
    const chargeIds = pairs.groupChargeIds.get(key);
    if (chargeIds !== undefined && card.processId !== undefined) {
      const processId = card.processId;
      const candidates = facts.comments
        .filter((row) => row.processId === processId && row.chargeId !== null && chargeIds.has(row.chargeId))
        .sort((left, right) => byKey(left.id, right.id));
      for (const candidate of candidates) {
        excerpt = freeText(candidate.body, identifiers);
        if (excerpt !== null) break;
      }
    }
    if (excerpt === null) {
      const items = pairs.groupItems.get(key);
      if (items !== undefined) {
        for (const candidate of [...items].sort((left, right) => byKey(left.id, right.id))) {
          excerpt = freeText(candidate.notes, identifiers);
          if (excerpt !== null) break;
        }
      }
    }
    if (excerpt !== null) excerpts.push(excerpt);
  }
  return excerpts.length === 0 ? null : excerpts.join(" / ");
}

// ─────────────────────────────────────────────────────────────────────────────
// Projeção batelada (pura) — vínculos e gates decididos aqui, não na leitura
// ─────────────────────────────────────────────────────────────────────────────

/** Células de responsabilidade desta fatia, sempre presentes (posições preservadas no contrato de a). */
type MutableProjectionCells = { -readonly [K in keyof MonthlyProjectionCells]-?: NonNullable<MonthlyProjectionCells[K]> | null };

export function projectMonthlyAuthorityBatch(
  cards: readonly MonthlyProjectionCardKey[],
  facts: MonthlyProjectionFacts,
  context: MonthlyProjectionContext,
): Map<string, MonthlyProjectionOutcome> {
  const outcomes = new Map<string, MonthlyProjectionOutcome>();
  for (const card of cards) {
    const archiveChildren = selectArchiveChildren(card, facts, context.tenantId);
    const pairs = projectPairs(card, facts, context, archiveChildren.items);
    const identifiers = card.processId === undefined ? [] : facts.processFacts.get(card.processId)?.identifiers ?? [];
    const people = projectPeople(card, facts, context);
    const fiscal = projectFiscal(card, facts, context, identifiers, archiveChildren.cte);
    const notes = projectNotes(card, facts, context, pairs, identifiers);
    const cells: MonthlyProjectionCells = Object.assign(
      {} as MutableProjectionCells, people.cells, pairs.cells, { notes }, fiscal,
    );
    outcomes.set(card.rowId, {
      cells, partialPairGroups: pairs.partialPairGroups,
      archiveCoveragePartial: archiveChildren.partial || archiveChildren.items.some(({ amountOrigin }) => amountOrigin === null),
      personalAccessPartyIds: people.partyIds,
    });
  }
  return outcomes;
}

/** Rótulos lidos pela classificação validada; defaults do contrato de a; L7 vazio quando a configuração determinar. */
export function resolveMonthlyAuthorityGroupLabels(
  context: Pick<MonthlyProjectionContext, "tenantId" | "classification">,
): MonthlyAuthorityGroupLabels {
  const labels: Record<string, string> = {};
  for (const group of monthlyAuthorityGroups) labels[group.key] = group.label;
  const classification = context.classification;
  if (classification !== undefined && classification.organizationId === context.tenantId && classification.labels !== undefined) {
    for (const group of monthlyAuthorityGroups) {
      const override = classification.labels[group.key];
      if (typeof override === "string") labels[group.key] = override;
    }
  }
  return labels;
}

// ─────────────────────────────────────────────────────────────────────────────
// Leitor batelado — consultas fixas por página (não cresce com linhas), tenant-first,
// na transação/snapshot da composição de f.
// ─────────────────────────────────────────────────────────────────────────────

export type MonthlyProjectionReadRequest = {
  readonly tenantId: string;
  readonly surface: MonthlyProjectionSurface;
  readonly actorUserId: string | null;
  readonly gates: MonthlyProjectionGates;
  readonly allowedYardIds: readonly string[];
  readonly classification?: MonthlyPairClassification;
  readonly purpose?: string;
};

export type MonthlyProjectionKey = {
  readonly rowId: string;
  readonly processId?: string;
  readonly archive?: Pick<MonthlyAuthorityHistoricalIdentity, "recordId" | "sourceKey" | "sourceSystem">;
};

type ProcessRow = {
  id: string;
  owner_name: string | null;
  driver_name: string | null;
  vehicle_plate: string | null;
  vehicle_chassis: string | null;
  vehicle_renavam: string | null;
  engine_number: string | null;
  authority_case_number: string | null;
};

type RoleRow = {
  process_id: string;
  id: string;
  party_id: string;
  role: string;
  snapshot: Prisma.JsonValue;
  effective_at: Date;
  ended_at: Date | null;
};

type ChargeSqlRow = {
  process_id: string;
  id: string;
  kind: string;
  quantity: string;
  total_amount: string;
  service_catalog_id: string | null;
  adjustment_of_charge_id: string | null;
};

type CommentSqlRow = { process_id: string; id: string; charge_id: string | null; body: string };

type FiscalSqlRow = {
  process_id: string;
  yard_id: string;
  document_type: string;
  status: string;
  number: string | null;
  access_key: string | null;
  issued_at: Date | null;
  cancelled: boolean;
};

type ManualSqlRow = {
  process_id: string;
  yard_id: string;
  document_type: string;
  status: string;
  document_number: string;
  access_key: string | null;
  issue_date: string;
  document_url: string | null;
  notes: string | null;
  voided: boolean;
};

type ArchiveSqlRow = { record_id: string; tenant_id: string; source_key: string; source_system: string; fields: Prisma.JsonValue };
type ChildSqlRow = {
  record_id: string;
  tenant_id: string;
  source_table: string;
  source_system: string;
  payload_schema_version: string;
  import_batch_id: string | null;
  m03_item: boolean;
  payload: Prisma.JsonValue;
};

function archiveAmountOrigin(row: ChildSqlRow): MonthlyProjectionArchiveItemRow["amountOrigin"] {
  if (row.payload_schema_version !== payloadSchemaVersion("veiculos_itens")) return null;
  if (row.m03_item) return "m03";
  if (row.import_batch_id === null && row.source_system === LEGACY_ARCHIVE_SOURCE_SYSTEM) return "archive";
  return null;
}

function jsonField(payload: Prisma.JsonValue, field: string): unknown {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  return (payload as Record<string, unknown>)[field];
}

/** Projeção explícita de texto do payload: string crua ou número finito; o resto (objeto/anexo) não é texto. */
function payloadText(payload: Prisma.JsonValue, field: string): string | null {
  const value = jsonField(payload, field);
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== undefined))];
}

export async function readMonthlyAuthorityProjection(
  tx: Prisma.TransactionClient,
  request: MonthlyProjectionReadRequest,
  keys: readonly MonthlyProjectionKey[],
): Promise<Map<string, MonthlyProjectionOutcome>> {
  if (keys.length === 0) return new Map();
  const tenantId = request.tenantId;
  const processIds = unique(keys.map((key) => key.processId));
  const archiveRecordIds = unique(keys.map((key) => key.archive?.recordId));
  const archiveSourceKeys = unique(keys.map((key) => key.archive?.sourceKey));
  const actorUserId = nonBlank(request.actorUserId);
  const personalSurface = request.surface === "console";
  const allowedYardIds = [...request.allowedYardIds];

  // Pares e observações valem nas duas superfícies (o portal só não projeta pessoas nem texto livre).
  const [chargeRows, commentRows] = processIds.length > 0 ? await Promise.all([
    tx.$queryRaw<ChargeSqlRow[]>`
      SELECT process_id::text AS process_id, id::text AS id, kind, quantity::text AS quantity,
        total_amount::text AS total_amount, service_catalog_id::text AS service_catalog_id,
        adjustment_of_charge_id::text AS adjustment_of_charge_id
      FROM process_charges
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])`,
    tx.$queryRaw<CommentSqlRow[]>`
      SELECT process_id::text AS process_id, id::text AS id, charge_id::text AS charge_id, body
      FROM process_charge_comments
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])
        AND charge_id IS NOT NULL`,
  ]) : [[], []] as [ChargeSqlRow[], CommentSqlRow[]];

  // Portal não projeta pessoas: as leituras de nome nem acontecem (minimização).
  const [processRows, roleRows] = personalSurface && processIds.length > 0 ? await Promise.all([
    tx.$queryRaw<ProcessRow[]>`
      SELECT id::text AS id, owner_name, driver_name, vehicle_plate, vehicle_chassis, vehicle_renavam,
        engine_number, authority_case_number
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${processIds}::uuid[])`,
    tx.$queryRaw<RoleRow[]>`
      SELECT process_id::text AS process_id, id::text AS id, party_id::text AS party_id, role, snapshot,
        effective_at, ended_at
      FROM process_party_roles
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])
        AND role IN ('OWNER', 'DRIVER')`,
  ]) : [[], []] as [ProcessRow[], RoleRow[]];

  const [fiscalRows, manualRows] = processIds.length > 0 ? await Promise.all([
    tx.$queryRaw<FiscalSqlRow[]>`
      SELECT process_id::text AS process_id, yard_id::text AS yard_id, document_type, status, number,
        access_key, issued_at, (cancelled_at IS NOT NULL) AS cancelled
      FROM fiscal_documents
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])
        AND yard_id = ANY(${allowedYardIds}::uuid[])`,
    tx.$queryRaw<ManualSqlRow[]>`
      SELECT process_id::text AS process_id, yard_id::text AS yard_id, document_type, status, document_number,
        access_key, issue_date::text AS issue_date, document_url, notes, (voided_at IS NOT NULL) AS voided
      FROM fiscal_manual_documents
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])
        AND yard_id = ANY(${allowedYardIds}::uuid[])`,
  ]) : [[], []] as [FiscalSqlRow[], ManualSqlRow[]];

  const archiveRows = archiveRecordIds.length > 0 ? await tx.$queryRaw<ArchiveSqlRow[]>`
    SELECT id::text AS record_id, tenant_id::text AS tenant_id, source_key, source_system,
      jsonb_build_object(
        'confirmed', payload->>'ve_confirmado',
        'ownerName', payload->'ve_prop_nome',
        'driverName', payload->'ve_condutor_nome',
        'companyKey', payload->'ve_empresa',
        'yardKey', payload->'ve_patio',
        'fiscalKey', payload->'ve_chave_dfe',
        'fiscalNumber', payload->'ve_num_dfe',
        'fiscalIssueDate', payload->>'ve_data_dfe',
        'fiscalNotes', payload->'ve_obs_dfe',
        'link1', payload->'ve_link_dfe',
        'link2', payload->'ve_link2_dfe',
        'link3', payload->'ve_link3_dfe',
        'link4', payload->'ve_link4_dfe'
      ) AS fields
    FROM historical_records
    WHERE tenant_id = ${tenantId}::uuid AND source_table = 'veiculos'
      AND id = ANY(${archiveRecordIds}::uuid[])` : [];

  const childRows = archiveSourceKeys.length > 0 ? await tx.$queryRaw<ChildSqlRow[]>`
    SELECT hr.id::text AS record_id, hr.tenant_id::text AS tenant_id, hr.source_table, hr.payload,
      hr.source_system, hr.payload_schema_version, hr.import_batch_id::text AS import_batch_id,
      (hr.source_table = 'veiculos_itens' AND EXISTS (
        SELECT 1
        FROM legacy_record_maps m
        JOIN legacy_import_batches b ON b.tenant_id = m.tenant_id AND b.id = m.import_batch_id
        WHERE m.tenant_id = hr.tenant_id AND m.source_system = hr.source_system
          AND m.source_table = hr.source_table AND m.source_key = hr.payload->>'vei_id'
          AND m.target_model = ${LEGACY_HISTORICAL_RECORD_TARGET_MODEL}
          AND m.target_id = hr.id AND m.relation_type = '1:1'
          AND jsonb_typeof(b.checkpoint #> '{m03,byTable,veiculos_itens}') = 'object'
          AND NULLIF(b.checkpoint #>> '{m03,identity}', '') IS NOT NULL
      )) AS m03_item
    FROM historical_records hr
    WHERE hr.tenant_id = ${tenantId}::uuid AND hr.record_class IN ('work', 'historical', 'both')
      AND ((hr.source_table = 'veiculos_itens' AND hr.payload->>'vei_id_veic' = ANY(${archiveSourceKeys}::text[]))
        OR (hr.source_table = 'documentos_fiscais' AND hr.payload->>'df_id_veic' = ANY(${archiveSourceKeys}::text[])))` : [];

  const processFacts = new Map<string, MonthlyProjectionProcessFacts>(processRows.map((row) => [row.id, {
    ownerName: nonBlank(row.owner_name),
    driverName: nonBlank(row.driver_name),
    identifiers: [row.id, row.vehicle_plate, row.vehicle_chassis, row.vehicle_renavam, row.engine_number, row.authority_case_number]
      .filter((value): value is string => typeof value === "string" && value.trim() !== ""),
  }]));

  const roles: MonthlyProjectionRoleRow[] = roleRows.map((row) => ({
    processId: row.process_id,
    id: row.id,
    partyId: row.party_id,
    role: row.role,
    displayName: payloadText(row.snapshot, "displayName"),
    documentType: payloadText(row.snapshot, "documentType"),
    documentKey: payloadText(row.snapshot, "documentKey"),
    documents: snapshotDocuments(row.snapshot),
    effectiveAt: row.effective_at,
    endedAt: row.ended_at,
  }));

  const archive = new Map<string, MonthlyProjectionArchiveFacts>(archiveRows.map((row) => {
    const issueDate = parseM01LegacyDate(payloadText(row.fields, "fiscalIssueDate"), "9999-12-31");
    return [row.record_id, {
      tenantId: row.tenant_id,
      sourceKey: row.source_key,
      sourceSystem: row.source_system,
      confirmed: nonBlank(payloadText(row.fields, "confirmed")) === "S",
      ownerName: nonBlank(payloadText(row.fields, "ownerName")),
      driverName: nonBlank(payloadText(row.fields, "driverName")),
      companyKey: nonBlank(payloadText(row.fields, "companyKey")),
      yardKey: nonBlank(payloadText(row.fields, "yardKey")),
      fiscalKey: nonBlank(payloadText(row.fields, "fiscalKey")),
      fiscalNumber: nonBlank(payloadText(row.fields, "fiscalNumber")),
      fiscalIssueDate: issueDate.kind === "valid" ? issueDate.civilDate : null,
      fiscalNotes: nonBlank(payloadText(row.fields, "fiscalNotes")),
      links: [payloadText(row.fields, "link1"), payloadText(row.fields, "link2"),
        payloadText(row.fields, "link3"), payloadText(row.fields, "link4")],
    }];
  }));

  const archiveItems: MonthlyProjectionArchiveItemRow[] = [];
  const archiveCte: MonthlyProjectionArchiveCteRow[] = [];
  for (const row of childRows) {
    if (row.source_table === "veiculos_itens") {
      const cardKey = nonBlank(payloadText(row.payload, "vei_id_veic"));
      if (cardKey === null) continue;
      const amount = jsonField(row.payload, "vei_valtotal");
      archiveItems.push({
        tenantId: row.tenant_id,
        sourceSystem: row.source_system,
        cardKey,
        id: nonBlank(payloadText(row.payload, "vei_id")) ?? row.record_id,
        companyKey: nonBlank(payloadText(row.payload, "vei_empresa")),
        itemCode: nonBlank(payloadText(row.payload, "vei_item")),
        quantity: nonBlank(payloadText(row.payload, "vei_quant_cobrada")),
        amountOrigin: archiveAmountOrigin(row),
        amount: typeof amount === "string" || typeof amount === "number" ? amount : null,
        notes: payloadText(row.payload, "vei_obs"),
        deleted: nonBlank(payloadText(row.payload, "vei_apagado")) === "S",
      });
      continue;
    }
    const cardKey = payloadText(row.payload, "df_id_veic");
    archiveCte.push({
      tenantId: row.tenant_id,
      sourceSystem: row.source_system,
      cardKey: nonBlank(cardKey) ?? "",
      id: row.record_id,
      number: nonBlank(payloadText(row.payload, "df_numero")),
      companyKey: nonBlank(payloadText(row.payload, "df_empresa")),
      yardKey: nonBlank(payloadText(row.payload, "df_patio")),
      typeCode: legacyFiscalTypeCode(jsonField(row.payload, "df_tipo") ?? null),
      confirmed: mapLegacyFiscalStatus(jsonField(row.payload, "df_status") ?? null) === "CONFIRMED",
      deleted: nonBlank(payloadText(row.payload, "df_apagado")) === "S" || !hasLegacyFiscalProcessLink(jsonField(row.payload, "df_id_veic")),
    });
  }

  const context: MonthlyProjectionContext = {
    tenantId,
    surface: request.surface,
    gates: { ...request.gates, personal: request.gates.personal && actorUserId !== null },
    allowedYardIds: request.allowedYardIds,
    ...(request.classification === undefined ? {} : { classification: request.classification }),
  };
  const cards: MonthlyProjectionCardKey[] = keys.map((key) => ({
    rowId: key.rowId,
    ...(key.processId === undefined ? {} : { processId: key.processId }),
    ...(key.archive === undefined ? {} : {
      archiveRecordId: key.archive.recordId,
      archiveSourceKey: key.archive.sourceKey,
      archiveSourceSystem: key.archive.sourceSystem,
    }),
  }));
  const outcomes = projectMonthlyAuthorityBatch(cards, {
    processFacts,
    roles,
    charges: chargeRows.map((row) => ({
      processId: row.process_id, id: row.id, kind: row.kind, quantity: row.quantity,
      totalAmount: row.total_amount, serviceCatalogId: row.service_catalog_id, adjustmentOfChargeId: row.adjustment_of_charge_id,
    })),
    comments: commentRows.map((row) => ({ processId: row.process_id, id: row.id, chargeId: row.charge_id, body: row.body })),
    fiscalDocuments: fiscalRows.map((row) => ({
      processId: row.process_id, yardId: row.yard_id, documentType: row.document_type, status: row.status,
      number: row.number, accessKey: row.access_key, issuedAt: row.issued_at, cancelled: row.cancelled,
    })),
    manualDocuments: manualRows.map((row) => ({
      processId: row.process_id, yardId: row.yard_id, documentType: row.document_type, status: row.status,
      documentNumber: row.document_number, accessKey: row.access_key, issueDate: row.issue_date,
      documentUrl: row.document_url, notes: row.notes, voided: row.voided,
    })),
    archive,
    archiveItems,
    archiveCte,
  }, context);

  // Trilha de leitura com a finalidade, sem conteúdo pessoal (uma escrita por página, parties distintas).

  if (personalSurface && context.gates.personal && actorUserId !== null) {
    const partyIds = unique([...outcomes.values()].flatMap((outcome) => [...outcome.personalAccessPartyIds]));
    if (partyIds.length > 0) {
      await tx.partyDataAccessLog.createMany({
        data: partyIds.map((partyId) => ({
          tenant_id: tenantId,
          party_id: partyId,
          actor_id: actorUserId,
          field_class: "PERSONAL_DATA",
          purpose: request.purpose ?? MONTHLY_PROJECTION_PERSONAL_PURPOSE,
        })),
      });
    }
  }
  return outcomes;
}

function snapshotDocuments(snapshot: Prisma.JsonValue): { type: string; value: string }[] {
  const raw = jsonField(snapshot, "documents");
  if (!Array.isArray(raw)) return [];
  const documents: { type: string; value: string }[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const type = (entry as Record<string, unknown>).type;
    const value = (entry as Record<string, unknown>).value;
    if (typeof type === "string" && typeof value === "string") documents.push({ type, value });
  }
  return documents;
}
