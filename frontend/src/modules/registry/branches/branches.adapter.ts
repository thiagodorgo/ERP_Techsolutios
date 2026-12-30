import type {
  BranchCreatePayload,
  BranchFieldError,
  BranchItem,
  BranchKind,
  BranchReceitaLookup,
  BranchStatus,
  BranchesData,
  BranchesFilters,
  BranchesPagination,
  TermTemplate,
} from "./branches.types";

/** Mensagem do campo "Filial" do setor — vale para a checagem da tela e para o 422 do servidor. */
export const SECTOR_PARENT_MESSAGE = "Escolha a filial do setor.";

const NAME_MAX = 160;
const CODE_MAX = 40;

export function adaptBranchesResponse(response: unknown, source: BranchesData["source"] = "api", fallbackReason?: string): BranchesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptBranch(item)).filter((item): item is BranchItem => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function readBranchKind(value: unknown): BranchKind {
  return value === "SETOR" || value === "UOP" ? value : "FILIAL";
}

/** Nome do tipo no singular/plural para a tela (nunca o valor técnico cru). */
export function getBranchKindLabel(kind: BranchKind, plural = false): string {
  if (kind === "SETOR") return plural ? "Setores" : "Setor";
  if (kind === "UOP") return plural ? "UOPs" : "UOP";
  return plural ? "Filiais" : "Filial";
}

export function adaptBranchResponse(response: unknown): BranchItem | null {
  const payload = readRecord(response);
  return adaptBranch(readRecord(payload?.data) ?? response);
}

export function filterBranches(items: readonly BranchItem[], filters: { search: string; isActive: BranchesFilters["isActive"] }): BranchItem[] {
  const search = normalize(filters.search);

  return items.filter((item) => {
    if (filters.isActive === "active" && item.status !== "active") return false;
    if (filters.isActive === "inactive" && item.status !== "inactive") return false;
    if (!search) return true;

    if ([item.name, item.code].filter(Boolean).some((value) => normalize(String(value)).includes(search))) return true;
    // B-LEG-M12-11b — "Buscar por nome, código ou CNPJ": compara só dígitos (aceita busca mascarada),
    // mínimo de 2 dígitos para não casar tudo. Espelha o `search` do servidor.
    const digits = search.replace(/\D/g, "");
    return digits.length >= 2 && (item.cnpj ?? "").includes(digits);
  });
}

// Critérios da filial (espelho do servidor): CNPJ e endereço com CEP, rua, cidade e UF.
export const BRANCH_ADDRESS_MESSAGE = "Informe o endereço com CEP, rua, cidade e UF.";

export function branchMissingFields(item: Pick<BranchItem, "cnpj" | "postalCode" | "street" | "city" | "state">): string[] {
  const missing: string[] = [];
  if (!item.cnpj) missing.push("CNPJ");
  if (!item.postalCode || !item.street || !item.city || !item.state) missing.push("endereço");
  return missing;
}

/** `requireAddress`/`requireCnpj: false` só na edição de filial antiga que nunca teve o dado. */
export function validateBranch(input: BranchCreatePayload, kind: BranchKind = "FILIAL", requireAddress = true, requireCnpj = true): BranchFieldError[] {
  const errors: BranchFieldError[] = [];

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Nome é obrigatório." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `Nome deve ter no máximo ${NAME_MAX} caracteres.` });

  const code = (input.code ?? "").trim();
  if (!code) errors.push({ field: "code", message: "Código é obrigatório." });
  else if (code.length > CODE_MAX) errors.push({ field: "code", message: `Código deve ter no máximo ${CODE_MAX} caracteres.` });

  // F3 — o setor não é empresa: não tem CNPJ nem e-mail, mas exige a filial-mãe (o servidor responde
  // 422 `sector_parent_required` sem ela).
  if (kind === "SETOR") {
    if (!input.parentBranchId) errors.push({ field: "parentBranchId", message: SECTOR_PARENT_MESSAGE });
    return errors;
  }

  // B-LEG-M12-11b — CNPJ obrigatório no formulário (tela 3 da maquete, item t3-01) com dígito
  // verificador conferido já na UI; o servidor revalida e é a autoridade final.
  const cnpj = (input.cnpj ?? "").trim();
  if (!cnpj) {
    if (requireCnpj) errors.push({ field: "cnpj", message: "CNPJ é obrigatório." });
  } else if (!isValidCnpj(cnpj)) errors.push({ field: "cnpj", message: "CNPJ inválido — confira os dígitos." });

  if (requireAddress && [input.postalCode, input.street, input.city, input.state].some((value) => !(value ?? "").trim())) {
    errors.push({ field: "postalCode", message: BRANCH_ADDRESS_MESSAGE });
  }

  const companyEmail = (input.companyEmail ?? "").trim();
  if (companyEmail && !EMAIL_PATTERN.test(companyEmail)) {
    errors.push({ field: "companyEmail", message: "E-mail da empresa inválido." });
  }

  return errors;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ------------------------------------------------------------------ B-LEG-M12-11b (CNPJ, logo, KPIs)

/** Espelho client-side do validador do servidor (mod-11, IN RFB 1.863/2018). O servidor revalida. */
export function isValidCnpj(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false;
  const digit = (length: 12 | 13): number => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((total, weight, index) => total + weight * Number(digits[index]), 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return Number(digits[12]) === digit(12) && Number(digits[13]) === digit(13);
}

/** Máscara progressiva para o input: "12345678000195" → "12.345.678/0001-95" (máximo 14 dígitos). */
export function maskCnpjInput(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 14);
  let masked = digits.slice(0, 2);
  if (digits.length > 2) masked += `.${digits.slice(2, 5)}`;
  if (digits.length > 5) masked += `.${digits.slice(5, 8)}`;
  if (digits.length > 8) masked += `/${digits.slice(8, 12)}`;
  if (digits.length > 12) masked += `-${digits.slice(12, 14)}`;
  return masked;
}

/** Exibição na lista/detalhe: 14 dígitos → mascarado; qualquer outra coisa → o texto como veio. */
export function formatCnpj(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  if (digits.length !== 14) return value?.trim() ? value.trim() : null;
  return maskCnpjInput(digits);
}

/** "Cadastro incompleto" da tela 3 (t3-09): falta CNPJ, inscrição estadual ou contador. */
export function isBranchProfileIncomplete(item: BranchItem): boolean {
  return !item.cnpj || !item.stateRegistration || !item.accountantName;
}

export function hasBranchLogo(item: BranchItem): boolean {
  return Boolean(item.logoAttachmentId);
}

/** Endereço de uma linha para o detalhe (nunca inventa parte ausente — D-007). */
export type BranchAddressFields = Pick<BranchItem, "street" | "number" | "district" | "city" | "state" | "postalCode">;

export function formatBranchAddress(item: BranchAddressFields): string | null {
  const street = [item.street, item.number].filter(Boolean).join(", ");
  const parts = [street, item.district, [item.city, item.state].filter(Boolean).join("/")].filter(Boolean);
  const cep = item.postalCode ? `CEP ${maskCep(item.postalCode)}` : null;
  const line = [...parts, cep].filter(Boolean).join(" · ");
  return line || null;
}

function maskCep(digits: string): string {
  const value = digits.replace(/\D/g, "");
  return value.length === 8 ? `${value.slice(0, 5)}-${value.slice(5)}` : digits;
}

/** Contagens dos blocos clicáveis (t3-09) — sempre sobre a janela carregada, sem número fabricado. */
export function countBranchKpis(items: readonly BranchItem[]) {
  const active = items.filter((item) => item.status === "active");
  return {
    total: items.length,
    active: active.length,
    incomplete: active.filter(isBranchProfileIncomplete).length,
    withoutLogo: active.filter((item) => !hasBranchLogo(item)).length,
    withoutAccountant: active.filter((item) => !item.accountantName).length,
  };
}

/** "Filiais por estado" (t3-11): filiais sem UF ficam de fora do gráfico (nada inventado). */
export function countBranchesByUf(items: readonly BranchItem[]): { readonly uf: string; readonly count: number }[] {
  const byUf = new Map<string, number>();
  for (const item of items) {
    if (!item.state) continue;
    byUf.set(item.state, (byUf.get(item.state) ?? 0) + 1);
  }
  return [...byUf.entries()].map(([uf, count]) => ({ uf, count })).sort((a, b) => b.count - a.count || a.uf.localeCompare(b.uf));
}

// Situação (enum `status`) — filial é FEMININO ("Ativa"/"Inativa"). Token técnico nunca sai cru.
export function getBranchStatusLabel(status: BranchStatus | string | null | undefined): string {
  return status === "inactive" ? "Inativa" : "Ativa";
}

export function getBranchStatusTone(status: BranchStatus | string | null | undefined) {
  return status === "inactive" ? ("default" as const) : ("success" as const);
}

export function isBranchActive(status: BranchStatus | string | null | undefined): boolean {
  return status !== "inactive";
}

export function formatBranchDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/** As opções do cadastro da filial e do pátio, com o rótulo que a pessoa lê. */
export const TERM_TEMPLATE_OPTIONS = [
  { value: "DEFAULT", label: "Termo comum" },
  { value: "PRF", label: "Termo da Polícia Rodoviária Federal" },
] as const;
export const TERM_TEMPLATE_REFUSED_MESSAGE = "Escolha um modelo do termo de liberação da lista.";

/** Modelo do termo lido do servidor; valor desconhecido fica ausente, nunca vira o termo comum. */
export function readTermTemplate(item: Record<string, unknown>): TermTemplate | undefined {
  const value = readString(item, ["termTemplate", "term_template"]);
  return value === "DEFAULT" || value === "PRF" ? value : undefined;
}

function adaptBranch(input: unknown): BranchItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  if (!id || !name) return null;

  const rawStatus = readString(item, ["status"]);
  // Enum fechado — qualquer valor fora de 'inactive' cai em 'active' (default honesto do backend).
  const status: BranchStatus = rawStatus === "inactive" ? "inactive" : "active";

  return {
    id,
    name,
    code: readString(item, ["code"]) ?? "",
    kind: readBranchKind(item.kind),
    parentBranchId: readNullableString(item, ["parentBranchId", "parent_branch_id"]),
    status,
    cnpj: readNullableString(item, ["cnpj"]),
    receitaStatus: readNullableString(item, ["receitaStatus"]),
    receitaStatusDate: readNullableString(item, ["receitaStatusDate"]),
    receitaCheckedAt: readNullableString(item, ["receitaCheckedAt"]),
    tradeName: readNullableString(item, ["tradeName", "trade_name"]),
    stateRegistration: readNullableString(item, ["stateRegistration", "state_registration"]),
    phone: readNullableString(item, ["phone"]),
    companyEmail: readNullableString(item, ["companyEmail", "company_email"]),
    postalCode: readNullableString(item, ["postalCode", "postal_code"]),
    street: readNullableString(item, ["street"]),
    number: readNullableString(item, ["number"]),
    complement: readNullableString(item, ["complement"]),
    district: readNullableString(item, ["district"]),
    city: readNullableString(item, ["city"]),
    cityIbge: readNullableString(item, ["cityIbge", "city_ibge"]),
    state: readNullableString(item, ["state"]),
    contactName: readNullableString(item, ["contactName", "contact_name"]),
    contactEmail: readNullableString(item, ["contactEmail", "contact_email"]),
    contactPhone: readNullableString(item, ["contactPhone", "contact_phone"]),
    accountantName: readNullableString(item, ["accountantName", "accountant_name"]),
    accountantEmail: readNullableString(item, ["accountantEmail", "accountant_email"]),
    accountantPhone: readNullableString(item, ["accountantPhone", "accountant_phone"]),
    logoAttachmentId: readNullableString(item, ["logoAttachmentId", "logo_attachment_id"]),
    termTemplate: readTermTemplate(item),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

export function adaptBranchReceita(response: unknown, expectedCnpj: string): BranchReceitaLookup | null {
  const data = readRecord(readRecord(response)?.data);
  const result = readRecord(data?.result);
  const situation = readRecord(result?.situation);
  const lookupId = readString(data, ["lookupId"]);
  const checkedAt = readString(data, ["checkedAt"]);
  const status = readString(situation, ["status"]);
  const statusDate = readString(situation, ["statusDate"]);
  if (data?.status !== "FOUND" || data.cnpj !== expectedCnpj || !lookupId || !checkedAt ||
      !Number.isFinite(Date.parse(checkedAt)) || !status || !statusDate) return null;

  const address = readRecord(result?.address);
  const cnae = readRecord(result?.primaryCnae);
  return {
    lookupId,
    cnpj: expectedCnpj,
    checkedAt,
    nearLimit: readRecord(data.usage)?.nearLimit === true,
    fields: {
      name: readNullableString(result, ["legalName"]),
      tradeName: readNullableString(result, ["tradeName"]),
      street: readNullableString(address, ["street"]),
      number: readNullableString(address, ["number"]),
      complement: readNullableString(address, ["complement"]),
      district: readNullableString(address, ["district"]),
      city: readNullableString(address, ["city"]),
      state: readNullableString(address, ["state"]),
      postalCode: readNullableString(address, ["postalCode"]),
      cityIbge: readNullableString(address, ["ibgeCode"]),
    },
    primaryCnae: { code: readNullableString(cnae, ["code"]), description: readNullableString(cnae, ["description"]) },
    situation: { status, statusDate },
  };
}

export function receitaStatusLabel(status: string): string {
  return status.charAt(0).toLocaleUpperCase("pt-BR") + status.slice(1).toLocaleLowerCase("pt-BR");
}

export function formatReceitaDate(value: string): string {
  // A data da situação vem sem horário. UTC impede que ela volte um dia no navegador.
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "data não informada";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: value.length === 10 ? "UTC" : "America/Sao_Paulo" }).format(date);
}

export function branchReceitaSummary(branch: BranchItem | null): string {
  const { receitaStatus, receitaCheckedAt } = branch ?? {};
  if (!receitaStatus || !receitaCheckedAt || !Number.isFinite(Date.parse(receitaCheckedAt))) return "Sem consulta à Receita";
  return `${receitaStatusLabel(receitaStatus)} · consulta de ${formatReceitaDate(receitaCheckedAt)}`;
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): BranchesPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNullableString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | null {
  if (!input) return null;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (value === null) return null;
  }
  return null;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
