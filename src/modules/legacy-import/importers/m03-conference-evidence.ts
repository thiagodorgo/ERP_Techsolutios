/** Resumo de evidências do legado. Ausência de prova de carga nunca significa ausência de recebimento. */
export type ConferenceSourceName = "veiculos_itens" | "contas" | "conta_corrente" | "documentos_fiscais";
type Row = Readonly<Record<string, unknown>>;
export type SourceCompleteness = {
  readonly source: string;
  readonly packageSha256: string;
  readonly fileSha256: string;
  readonly declaredRows: number;
};
export type ConferenceSource = {
  readonly source: ConferenceSourceName;
  readonly rows: readonly Row[];
  readonly completeness?: SourceCompleteness;
};
export type ConferencePriceSource = {
  readonly source: "itens_planilha_setor" | "itens_planilha";
  readonly rows: readonly Row[];
  readonly completeness?: SourceCompleteness;
};
export type ConferenceEvidenceSources = {
  readonly vehicles: readonly Row[];
  readonly sources: readonly ConferenceSource[];
  readonly priceSources?: readonly ConferencePriceSource[];
};
export type ConferenceEvidence = {
  readonly sourceKey: string;
  readonly signals: readonly ("paid_date" | "title_settled" | "gateway_paid" | "invoice")[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
  readonly items: readonly { readonly kind: null; readonly kindReason: "source_unspecified"; readonly description: string; readonly quantity: string | null; readonly unitAmount: string | null; readonly amount: string | null }[];
};
const SOURCE_NAMES: readonly ConferenceSourceName[] = ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"];
const sha = /^[a-f0-9]{64}$/i;
const REQUIRED_COLUMNS: Readonly<Record<ConferenceSourceName, readonly string[]>> = {
  veiculos_itens: ["vei_id_veic", "vei_empresa", "vei_apagado", "vei_selecionado", "vei_travado"],
  contas: ["ct_docto", "ct_empresa", "ct_receber_pagar", "ct_canc", "ct_apagado", "ct_quitado"],
  conta_corrente: ["cc_docto", "cc_empresa", "cc_pago", "cc_status_nome"],
  documentos_fiscais: ["df_id_veic", "df_empresa", "df_apagado", "df_status"],
};
const hasColumns = (row: Row, columns: readonly string[]): boolean =>
  row !== null && typeof row === "object" && !Array.isArray(row) && columns.every((column) => Object.hasOwn(row, column) && row[column] !== undefined);

/** Motivo seguro para ocorrência, sem incluir dados do cliente ou da fonte. */
export function conferenceCompletenessError(sources: readonly ConferenceSource[]): string | null {
  if (sources.length !== SOURCE_NAMES.length) return "fontes_ausentes_ou_duplicadas";
  let packageSha: string | undefined;
  for (const source of SOURCE_NAMES) {
    const matches = sources.filter((entry) => entry.source === source);
    if (matches.length !== 1) return `fonte_ausente_ou_duplicada:${source}`;
    const entry = matches[0]!;
    const proof = entry.completeness;
    if (!proof || proof.source !== source || !sha.test(proof.fileSha256) || !sha.test(proof.packageSha256)
      || !Number.isSafeInteger(proof.declaredRows) || proof.declaredRows < 0) return `prova_ausente_ou_invalida:${source}`;
    if (proof.declaredRows !== entry.rows.length) return `contagem_divergente:${source}`;
    if (entry.rows.some((row) => !hasColumns(row, REQUIRED_COLUMNS[source]))) return `coluna_ausente:${source}`;
    if (packageSha !== undefined && packageSha !== proof.packageSha256) return `pacote_divergente:${source}`;
    packageSha = proof.packageSha256;
  }
  return null;
}
export function conferenceEvidenceError(input: ConferenceEvidenceSources): string | null {
  const issue = conferenceCompletenessError(input.sources);
  if (issue !== null) return issue;
  if (input.vehicles.some((row) => !hasColumns(row, ["ve_id", "ve_empresa", "ve_apagado", "ve_data_saida", "ve_data_pagto"]))) return "coluna_ausente:veiculos";
  return null;
}
const text = (value: unknown): string | null => value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim();
const datePresent = (value: unknown): boolean => { const v = text(value); return v !== null && !v.startsWith("0000-00-00"); };

type PriceIndex = { readonly sector: Map<string, Row[]>; readonly catalog: Map<string, Row[]> };
function priceIndex(input: ConferenceEvidenceSources): PriceIndex | null {
  const prices = input.priceSources;
  const packageSha = input.sources[0]?.completeness?.packageSha256;
  if (!prices || prices.length !== 2 || !packageSha) return null;
  const result: PriceIndex = { sector: new Map(), catalog: new Map() };
  for (const name of ["itens_planilha_setor", "itens_planilha"] as const) {
    const found = prices.filter((p) => p.source === name);
    const entry = found[0];
    const proof = entry?.completeness;
    if (found.length !== 1 || !entry || !proof || proof.source !== name || proof.packageSha256 !== packageSha
      || !sha.test(proof.fileSha256) || !Number.isSafeInteger(proof.declaredRows) || proof.declaredRows !== entry.rows.length) return null;
    const index = name === "itens_planilha_setor" ? result.sector : result.catalog;
    for (const row of entry.rows) {
      const id = text(row[name === "itens_planilha_setor" ? "its_id" : "it_id"]);
      const company = text(row[name === "itens_planilha_setor" ? "its_empresa" : "it_empresa"]);
      if (id === null || company === null) continue;
      const key = `${company}\0${id}`;
      const list = index.get(key) ?? []; list.push(row); index.set(key, list);
    }
  }
  return result;
}
function cents(value: unknown): bigint | null {
  const raw = text(value);
  const match = raw === null ? null : /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(raw);
  return match ? BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0")) : null;
}
function decimal(value: bigint): string { return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`; }
function valueBasedItem(row: Row, index: PriceIndex | null): ConferenceEvidence["items"][number] {
  const description = text(row.vei_descricao) ?? "Item do legado";
  const raw = text(row.vei_valunit);
  const unknown = { kind: null, kindReason: "source_unspecified" as const, description, quantity: text(row.vei_quant), unitAmount: null, amount: null };
  if (row.vei_travado !== "N") return unknown;
  if (row.vei_tipo_cobranca === "Por Valor") {
    const price = cents(raw);
    if (price === null) return { ...unknown, quantity: "1" };
    const amount = decimal(price);
    return { ...unknown, quantity: "1", unitAmount: amount, amount };
  }
  if (!index || !["Unitária", "Por KM Rodado", "Por Hora"].includes(String(row.vei_tipo_cobranca))) return unknown;
  const company = text(row.vei_empresa), sectorId = text(row.vei_id_planilha_setor), itemId = text(row.vei_item);
  if (company === null || sectorId === null || itemId === null) return unknown;
  const sectors = index.sector.get(`${company}\0${sectorId}`) ?? [];
  const catalogs = index.catalog.get(`${company}\0${itemId}`) ?? [];
  if (sectors.length !== 1 || catalogs.length !== 1 || sectors[0]!.its_apagado !== "N" || catalogs[0]!.it_apagado !== "N" || text(sectors[0]!.its_item) !== itemId) return unknown;
  if (!hasColumns(catalogs[0]!, ["it_franquia", "it_cobranca_max"])) return unknown;
  const price = cents(sectors[0]!.its_valor);
  const free = text(catalogs[0]!.it_franquia) ?? "0";
  const cap = text(catalogs[0]!.it_cobranca_max) ?? "0";
  const quantity = row.vei_tipo_cobranca === "Unitária" ? "1" : text(row.vei_quant);
  if (price === null || quantity === null || !/^\d{1,12}$/.test(quantity) || !/^\d{1,12}$/.test(free) || !/^0+$/.test(cap)) return unknown;
  const rawQuantity = BigInt(quantity);
  const deductible = row.vei_tipo_cobranca === "Unitária" ? 0n : BigInt(free);
  const charged = rawQuantity > deductible ? rawQuantity - deductible : 0n;
  return { ...unknown, quantity: String(charged), unitAmount: decimal(price), amount: decimal(price * charged) };
}

export function buildConferenceEvidence(input: ConferenceEvidenceSources): ConferenceEvidence[] {
  if (conferenceEvidenceError(input)) return []; // EVIDENCE_COMPLETE
  const byName = new Map(input.sources.map((source) => [source.source, source.rows]));
  const byVehicle = (name: ConferenceSourceName, column: string): Map<string, Row[]> => {
    const result = new Map<string, Row[]>();
    for (const row of byName.get(name) ?? []) {
      const key = text(row[column]);
      if (!key) continue;
      const values = result.get(key) ?? []; values.push(row); result.set(key, values);
    }
    return result;
  };
  const items = byVehicle("veiculos_itens", "vei_id_veic");
  const titles = byVehicle("contas", "ct_docto");
  const payments = byVehicle("conta_corrente", "cc_docto");
  const invoices = byVehicle("documentos_fiscais", "df_id_veic");
  const prices = priceIndex(input);
  const result: ConferenceEvidence[] = [];
  for (const vehicle of input.vehicles) {
    const sourceKey = text(vehicle.ve_id);
    if (!sourceKey || vehicle.ve_apagado !== "N" || datePresent(vehicle.ve_data_saida)) continue;
    const company = text(vehicle.ve_empresa);
    if (!company) continue;
    const candidateItems = (items.get(sourceKey) ?? []).filter((row) => (text(row.vei_empresa) === null || text(row.vei_empresa) === company) && row.vei_apagado !== "S" && row.vei_selecionado !== "N");
    const ambiguousItems = candidateItems.some((row) => text(row.vei_empresa) === null || row.vei_apagado !== "N" || row.vei_selecionado !== "S" || (row.vei_travado !== "N" && row.vei_travado !== "S"));
    const ownItems = candidateItems.filter((row) => text(row.vei_empresa) === company && row.vei_apagado === "N" && row.vei_selecionado === "S");
    const candidateTitles = (titles.get(sourceKey) ?? []).filter((row) => (text(row.ct_empresa) === null || text(row.ct_empresa) === company) && row.ct_receber_pagar !== "P" && row.ct_canc !== "S" && row.ct_apagado !== "S");
    const ambiguousTitles = candidateTitles.some((row) => text(row.ct_empresa) === null || row.ct_receber_pagar !== "R" || (row.ct_apagado !== "N" && row.ct_apagado !== null));
    const ownTitles = candidateTitles.filter((row) => text(row.ct_empresa) === company && row.ct_receber_pagar === "R");
    // cc_docto e df_id_veic referem ve_id global; quando houver empresa explícita, ela também deve coincidir.
    const ownPayments = (payments.get(sourceKey) ?? []).filter((row) => text(row.cc_empresa) === null || text(row.cc_empresa) === company);
    const ownInvoices = (invoices.get(sourceKey) ?? []).filter((row) => (text(row.df_empresa) === null || text(row.df_empresa) === company) && row.df_apagado !== "S");
    const signals: ConferenceEvidence["signals"][number][] = [];
    if (datePresent(vehicle.ve_data_pagto)) signals.push("paid_date");
    if (ownTitles.some((row) => row.ct_quitado === "S")) signals.push("title_settled");
    if (ownPayments.some((row) => row.cc_pago === "S" || row.cc_status_nome === "Autorizado" || row.cc_status_nome === "Pagamento Autorizado")) signals.push("gateway_paid");
    if (ownInvoices.some((row) => row.df_status === "Confirmada")) signals.push("invoice");
    const openCharge = ambiguousItems || ambiguousTitles || ownTitles.some((row) => row.ct_quitado !== "S") || ownPayments.some((row) => row.cc_pago !== "S" && (row.cc_status_nome === "Pendente" || row.cc_status_nome === "Pagamento Pendente"));
    result.push({ sourceKey, signals, openCharge, frozenUnpaid: ownItems.some((row) => row.vei_travado === "S") && signals.length === 0,
      // Sem a tabela de preços e a franquia comprovadas, nunca inventar valor nem transformar ausência em zero.
      items: ownItems.map((row) => valueBasedItem(row, prices)) });
  }
  return result;
}
