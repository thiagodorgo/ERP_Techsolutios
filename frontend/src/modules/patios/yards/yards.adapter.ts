import { normalizeDigits } from "../../../lib/mascaras-br";
import type {
  YardAreaItem,
  YardAreaKind,
  YardCreatePayload,
  YardField,
  YardFieldError,
  YardFormDraft,
  YardGroup,
  YardItem,
  YardOccupancy,
  YardPricingMode,
  YardPriceSheet,
  YardPriceSheetItem,
  YardPriceSheetWithItems,
  YardSpotItem,
  YardSpotStatus,
  YardsData,
  YardsFilters,
  YardsPagination,
  YardUpdatePayload,
  YardVehicleClass,
} from "./yards.types";
import { TERM_TEMPLATE_REFUSED_MESSAGE, readTermTemplate } from "../../registry/branches/branches.adapter";

const NAME_MAX = 160;
const ADDRESS_MAX = 240;
const TIMEZONE_MAX = 64;
const CODE_MAX = 40;

const KINDS: readonly YardAreaKind[] = ["BLOCK", "CORRIDOR", "ROW"];
const VEHICLE_CLASSES: readonly YardVehicleClass[] = ["ANY", "MOTORCYCLE", "CAR", "TRUCK"];
const SPOT_STATUSES: readonly YardSpotStatus[] = ["FREE", "OCCUPIED", "BLOCKED"];

// Rótulos PT-BR de fallback (o backend já devolve *Label; a UI reusa e só cai aqui se ausente). Neutralidade
// white-label: "Quadra/Corredor/Fileira", "Qualquer/Motocicleta/Automóvel/Caminhão-Pesado", "Livre/Ocupada/Bloqueada".
const KIND_LABELS: Record<YardAreaKind, string> = { BLOCK: "Quadra", CORRIDOR: "Corredor", ROW: "Fileira" };
const VEHICLE_CLASS_LABELS: Record<YardVehicleClass, string> = { ANY: "Qualquer veículo", MOTORCYCLE: "Motocicleta", CAR: "Automóvel", TRUCK: "Caminhão / Pesado" };
const SPOT_STATUS_LABELS: Record<YardSpotStatus, string> = { FREE: "Livre", OCCUPIED: "Ocupada", BLOCKED: "Bloqueada" };

export function getKindLabel(kind: YardAreaKind | string | null | undefined): string {
  return KIND_LABELS[(kind ?? "BLOCK") as YardAreaKind] ?? "Área";
}

export function getVehicleClassLabel(vehicleClass: YardVehicleClass | string | null | undefined): string {
  return VEHICLE_CLASS_LABELS[(vehicleClass ?? "ANY") as YardVehicleClass] ?? "Qualquer veículo";
}

export function getSpotStatusLabel(status: YardSpotStatus | string | null | undefined): string {
  return SPOT_STATUS_LABELS[(status ?? "FREE") as YardSpotStatus] ?? "Livre";
}

export function getSpotStatusTone(status: YardSpotStatus | string | null | undefined) {
  if (status === "OCCUPIED") return "warning" as const;
  if (status === "BLOCKED") return "danger" as const;
  return "success" as const;
}

export function getYardActiveLabel(active: boolean): string {
  return active ? "Ativo" : "Inativo";
}

export function getYardActiveTone(active: boolean) {
  return active ? ("success" as const) : ("default" as const);
}

export function adaptYardsResponse(response: unknown, source: YardsData["source"] = "api", fallbackReason?: string): YardsData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptYard(item)).filter((item): item is YardItem => Boolean(item));

  return { items, pagination: adaptPagination(payload, dataRecord, items.length), source, fallbackReason };
}

export function adaptYardResponse(response: unknown): YardItem | null {
  const payload = readRecord(response);
  return adaptYard(readRecord(payload?.data) ?? response);
}

// B-CADASTROS-COMPLETOS (F4) — grupos de pátios (GET /yard-groups lista; POST criou; PATCH renomeou/desativou).
export function adaptYardGroupsResponse(response: unknown): YardGroup[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const source = Array.isArray(response) ? response : readArray(payload?.data) ?? readArray(dataRecord?.items) ?? [];
  return source.map((item) => mapYardGroup(item)).filter((item): item is YardGroup => Boolean(item));
}

export function adaptYardGroupResponse(response: unknown): YardGroup | null {
  const payload = readRecord(response);
  return mapYardGroup(readRecord(payload?.data) ?? response);
}

export function adaptYardAreasResponse(response: unknown): YardAreaItem[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response) ? response : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  return itemsSource.map((item) => adaptArea(item)).filter((item): item is YardAreaItem => Boolean(item));
}

export function adaptYardAreaResponse(response: unknown): YardAreaItem | null {
  const payload = readRecord(response);
  return adaptArea(readRecord(payload?.data) ?? response);
}

export function adaptYardSpotsResponse(response: unknown): YardSpotItem[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response) ? response : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  return itemsSource.map((item) => adaptSpot(item)).filter((item): item is YardSpotItem => Boolean(item));
}

export function adaptYardSpotResponse(response: unknown): YardSpotItem | null {
  const payload = readRecord(response);
  return adaptSpot(readRecord(payload?.data) ?? response);
}

// Ω5P PR-08a — ocupação REAL: além do resumo, adapta os `items` (vagas com currentProcessId) para o mapa. O
// backend (GET /yards/:yardId/occupancy) já devolve items; o PR-04 os descartava.
export function adaptYardOccupancyResponse(response: unknown): YardOccupancy {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data) ?? payload;
  const summary = readRecord(dataRecord?.summary);
  const itemsSource = readArray(dataRecord?.items) ?? [];
  const items = itemsSource.map((item) => adaptSpot(item)).filter((item): item is YardSpotItem => Boolean(item));
  return {
    summary: {
      total: readNumber(summary, ["total"]) ?? items.length,
      free: readNumber(summary, ["free"]) ?? 0,
      occupied: readNumber(summary, ["occupied"]) ?? 0,
      blocked: readNumber(summary, ["blocked"]) ?? 0,
    },
    items,
  };
}

export function filterYards(items: readonly YardItem[], filters: { search: string; isActive: YardsFilters["isActive"] }): YardItem[] {
  const search = normalize(filters.search);
  return items.filter((item) => {
    if (filters.isActive === "active" && !item.active) return false;
    if (filters.isActive === "inactive" && item.active) return false;
    if (!search) return true;
    return [item.name, item.address, item.timezone].filter(Boolean).some((value) => normalize(String(value)).includes(search));
  });
}

export function validateYard(input: YardCreatePayload, options: { readonly legacyWithoutBranch?: boolean; readonly requireGroup?: boolean } = {}): YardFieldError[] {
  const errors: YardFieldError[] = [];

  // B-PATIO-FILIAL-OBRIGATORIA — todo pátio tem filial (o servidor decide; aqui é só a ajuda local).
  // Obrigatória na criação. Na edição de pátio legado sem filial (até a F2/F3), não bloqueia: o modal só avisa.
  if (!options.legacyWithoutBranch) {
    if (!(input.branchId ?? "").trim()) errors.push({ field: "branchId", message: "Informe a filial do pátio." });
  }

  // B-CADASTROS-COMPLETOS (F4) — todo pátio nasce num grupo ativo da organização (o servidor decide; aqui é a
  // ajuda local). A trava é desligável pela âncora `grupoObrigatorio` do formulário (mutação M-08).
  if (options.requireGroup !== false) {
    if (!(input.yardGroupId ?? "").trim()) errors.push({ field: "yardGroupId", message: "Informe o grupo do pátio." });
  }

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Nome é obrigatório." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `Nome deve ter no máximo ${NAME_MAX} caracteres.` });

  const address = (input.address ?? "").trim();
  if (!address) errors.push({ field: "address", message: "Endereço é obrigatório." });
  else if (address.length > ADDRESS_MAX) errors.push({ field: "address", message: `Endereço deve ter no máximo ${ADDRESS_MAX} caracteres.` });

  const timezone = (input.timezone ?? "").trim();
  if (timezone && timezone.length > TIMEZONE_MAX) errors.push({ field: "timezone", message: `Fuso horário deve ter no máximo ${TIMEZONE_MAX} caracteres.` });

  if (input.capacityHint !== undefined && input.capacityHint !== null) {
    if (!Number.isInteger(input.capacityHint) || input.capacityHint < 0) {
      errors.push({ field: "capacityHint", message: "Capacidade prevista deve ser um número inteiro não negativo." });
    }
  }

  const document = normalizeDigits(input.document);
  if (document) {
    if (document.length !== 11 && document.length !== 14) {
      errors.push({ field: "document", message: "Documento deve ter 11 (CPF) ou 14 (CNPJ) dígitos." });
    }
  }

  const zipCode = normalizeDigits(input.zipCode);
  if (zipCode && zipCode.length !== 8) {
    errors.push({ field: "zipCode", message: "CEP deve ter 8 dígitos." });
  }

  const phone = normalizeDigits(input.phone);
  if (phone && phone.length !== 10 && phone.length !== 11) {
    errors.push({ field: "phone", message: "Telefone deve ter 10 ou 11 dígitos (com DDD)." });
  }

  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    errors.push({ field: "email", message: "E-mail inválido." });
  }

  for (const [field, value, bound] of [
    ["latitude", input.latitude, 90],
    ["longitude", input.longitude, 180],
  ] as const) {
    if (value !== undefined && value !== null && (!Number.isFinite(value) || Math.abs(value) > bound)) {
      errors.push({ field, message: `${field === "latitude" ? "Latitude" : "Longitude"} fora do intervalo válido.` });
    }
  }

  return errors;
}

/**
 * B-LEG-M01-10 (A3) — KPIs derivados SÓ de dados reais. `missingFiscalTotal` vem do servidor
 * (GET /yards?missing_fiscal=true) e NUNCA do item da lista, que não carrega os campos fiscais.
 */
export function computeYardKpis(items: readonly YardItem[], missingFiscalTotal = 0) {
  const ativos = items.filter((yard) => yard.active);
  return {
    total: items.length,
    ativos: ativos.length,
    inativos: items.length - ativos.length,
    capacidadePrevista: ativos.reduce((sum, yard) => sum + (yard.capacityHint ?? 0), 0),
    semCapacidade: ativos.filter((yard) => yard.capacityHint === null).length,
    semDadoFiscal: missingFiscalTotal,
  };
}

/**
 * B-LEG-M01-10 (A2) — PATCH de edição com SÓ os campos alterados (undefined = mantém; null = limpa).
 * Corrige a perda de dado: a tela abria o formulário com o item da LISTA (sem fiscais/bancários) e
 * mandava `null` em tudo que não carregou, limpando CNPJ, IBGE, banco e coordenadas. Campo intocado
 * não entra no payload.
 */
export function buildYardUpdatePatch(initial: YardItem, draft: YardFormDraft): YardUpdatePayload {
  const patch: Record<string, unknown> = {};

  const writeText = (key: string, draftValue: string, initialValue: string | null | undefined) => {
    const trimmed = draftValue.trim();
    if (trimmed === (initialValue ?? "")) return;
    patch[key] = trimmed === "" ? null : trimmed;
  };
  const writeNumber = (key: string, draftValue: string, initialValue: number | null | undefined) => {
    const trimmed = draftValue.trim();
    if (trimmed === "") {
      if ((initialValue ?? null) !== null) patch[key] = null;
      return;
    }
    const parsed = Number(trimmed);
    if (parsed !== initialValue) patch[key] = parsed;
  };

  const name = draft.name.trim();
  if (name !== initial.name) patch.name = name;
  const address = draft.address.trim();
  if (address !== initial.address) patch.address = address;
  const timezone = draft.timezone.trim() || "America/Sao_Paulo";
  if (timezone !== initial.timezone) patch.timezone = timezone;

  writeText("document", draft.document, initial.document);
  writeText("legalName", draft.legalName, initial.legalName);
  writeText("tradeName", draft.tradeName, initial.tradeName);
  writeText("cityIbgeCode", draft.cityIbgeCode, initial.cityIbgeCode);
  writeText("street", draft.street, initial.street);
  writeText("addressNumber", draft.addressNumber, initial.addressNumber);
  writeText("addressComplement", draft.addressComplement, initial.addressComplement);
  writeText("addressNeighborhood", draft.addressNeighborhood, initial.addressNeighborhood);
  writeText("addressCity", draft.addressCity, initial.addressCity);
  writeText("addressState", draft.addressState, initial.addressState);
  writeText("zipCode", draft.zipCode, initial.zipCode);
  writeText("phone", draft.phone, initial.phone);
  writeText("email", draft.email, initial.email);
  writeText("managerName", draft.managerName, initial.managerName);
  writeText("managerDocument", draft.managerDocument, initial.managerDocument);
  writeText("bankCode", draft.bankCode, initial.bankCode);
  writeText("bankAgency", draft.bankAgency, initial.bankAgency);
  writeText("bankAgencyDigit", draft.bankAgencyDigit, initial.bankAgencyDigit);
  writeText("bankAccount", draft.bankAccount, initial.bankAccount);
  writeText("bankAccountDigit", draft.bankAccountDigit, initial.bankAccountDigit);
  writeText("bankAccountType", draft.bankAccountType, initial.bankAccountType);

  writeNumber("capacityHint", draft.capacityHint, initial.capacityHint);
  writeNumber("latitude", draft.latitude, initial.latitude);
  writeNumber("longitude", draft.longitude, initial.longitude);

  // Vínculos (delegacia e conta financeira): só entram quando o formulário os mostrou E mudaram.
  if (draft.policeStationId !== undefined) writeText("policeStationId", draft.policeStationId, initial.policeStationId);
  if (draft.financialAccountId !== undefined) writeText("financialAccountId", draft.financialAccountId, initial.financialAccountId);

  if (draft.active !== initial.active) patch.active = draft.active;

  // B-PATIO-FILIAL-OBRIGATORIA — a filial só vai quando mudou; nunca vazia nem `null` (a filial não sai, só troca).
  const branchId = (draft.branchId ?? "").trim();
  if (branchId && branchId !== (initial.branchId ?? "")) patch.branchId = branchId;

  // B-CADASTROS-COMPLETOS (F4) — o grupo só vai quando mudou; o grupo nunca sai (`null` é recusado no servidor).
  const yardGroupId = (draft.yardGroupId ?? "").trim();
  if (yardGroupId && yardGroupId !== (initial.yardGroupId ?? "")) patch.yardGroupId = yardGroupId;

  // Só para pátio sem filial (o formulário omite o campo quando há filial) e só quando mudou.
  if (draft.termTemplate && draft.termTemplate !== initial.termTemplate) patch.termTemplate = draft.termTemplate;

  return patch as YardUpdatePayload;
}

// B-CADSEM (F16) — o pátio nasce com conta financeira, município (IBGE), CEP e fuso.
const CITY_IBGE_INVALID = "O código IBGE do município tem 7 dígitos.";
const REGISTRATION_FIELDS = [
  ["financialAccountId", "Informe a conta financeira do pátio.", "A conta financeira não pode ficar em branco. Escolha outra conta."],
  ["cityIbgeCode", "Informe o código IBGE do município.", "O município não pode ficar em branco."],
  ["zipCode", "Informe o CEP do pátio.", "O CEP não pode ficar em branco."],
  ["timezone", "Informe o fuso horário.", "O fuso horário não pode ficar em branco."],
] as const;

export type YardRegistrationDraft = Readonly<Record<(typeof REGISTRATION_FIELDS)[number][0], string>>;

/**
 * Pátio novo (`current` nulo): os quatro dados são obrigatórios. Na edição, o que já está preenchido não pode ser
 * apagado; o que o cadastro antigo nunca teve não trava o salvar (ele aparece no filtro "Falta completar").
 */
export function validateYardRegistration(draft: YardRegistrationDraft, current: YardItem | null): YardFieldError[] {
  const errors: YardFieldError[] = [];
  for (const [field, missing, cleared] of REGISTRATION_FIELDS) {
    const value = draft[field].trim();
    const before = (current?.[field] ?? "").trim();
    if (!value) {
      if (!current) errors.push({ field, message: missing });
      else if (before) errors.push({ field, message: cleared });
    } else if (field === "cityIbgeCode" && value !== before && !/^\d{7}$/.test(value)) {
      errors.push({ field, message: CITY_IBGE_INVALID });
    }
  }
  return errors;
}

/** Campo do formulário a que a recusa do servidor pertence; `undefined` = não é de um campo só. */
export function yardRefusalField(reason: string | undefined, serverField?: string): YardField | undefined {
  if (isYardAccountRefusal(reason)) return "financialAccountId";
  if (reason === "invalid_city_ibge_code") return "cityIbgeCode";
  if (reason === "invalid_zip_code") return "zipCode";
  if (reason === "invalid_timezone") return "timezone";
  if (reason === "invalid_term_template") return "termTemplate";
  if (reason !== "yard_incomplete") return undefined;
  const fields: Readonly<Record<string, YardField>> = { financial_account_id: "financialAccountId", city_ibge_code: "cityIbgeCode", zip_code: "zipCode", timezone: "timezone" };
  return serverField ? fields[serverField] : undefined;
}

// B-GRV-PATIO-CONTA-ALHEIA — frases da conta do pátio.
const ACCOUNT_NOT_ALLOWED = "Você não pode usar esta conta. Peça a quem vê a empresa inteira para ligá-la ao pátio.";
const ACCOUNT_REMOVAL_FORBIDDEN = "Só quem vê a empresa inteira pode retirar a conta do pátio.";
const ACCOUNT_INACTIVE = "Esta conta está inativa.";
const ACCOUNT_IN_USE = "Esta conta está em uso por um caixa aberto, uma cobrança ou uma liquidação do pátio. Encerre o que está em aberto antes de trocar ou retirar a conta.";
const ACCOUNT_REASONS: ReadonlySet<string> = new Set([
  "yard_account_in_use",
  "invalid_financial_account_reference",
  "account_link_forbidden",
  "financial_account_inactive",
]);

/** A recusa é da conta escolhida: a frase também aparece no próprio campo. */
export function isYardAccountRefusal(reason: string | undefined): boolean {
  return reason !== undefined && ACCOUNT_REASONS.has(reason);
}

/** Pergunta da conta dividida. Sem a lista de pátios, o aviso é genérico; pátio fora do acesso nunca tem nome. */
export function sharedAccountQuestion(shared: { readonly yardNames: readonly string[]; readonly outOfReach: boolean } | undefined): string {
  const receives = shared
    ? `já recebe de: ${shared.yardNames.join(", ")}${shared.outOfReach ? " e de outro pátio fora do seu acesso" : ""}`
    : "já recebe de outro pátio";
  return `Esta conta ${receives}. O dinheiro dos pátios vai ficar junto. Confirmar?`;
}

/** Efeito no recebimento do balcão quando a conta que o pátio já tinha foi trocada ou retirada; `null` = sem mudança. */
export function accountChangeNotice(yard: YardItem | null, accountId: string): string | null {
  const previous = yard?.financialAccountId ?? "";
  if (!previous || previous === accountId) return null;
  if (!accountId) return "Sem conta, o balcão deste pátio não recebe.";
  return "O dinheiro do balcão passa a entrar na conta nova. Se houver caixa aberto na conta antiga, feche-o e abra outro na nova; até lá, o pátio não recebe em dinheiro.";
}

/**
 * B-PATIO-FILIAL-OBRIGATORIA — mensagem em português para a recusa do servidor ao salvar o pátio, pelo `reason`.
 * Nunca mostra termo técnico nem id; `undefined` = sem tradução específica (a tela usa a mensagem genérica).
 */
export function describeYardSaveError(status: number, reason: string | undefined): string | undefined {
  if (reason === "branch_required") return "Informe a filial do pátio.";
  if (reason === "invalid_branch_reference") return "Filial não encontrada.";
  if (reason === "branch_not_filial") return "Escolha uma filial (não setor nem UOP).";
  if (reason === "branch_inactive") return "Esta filial está inativa.";
  if (reason === "invalid_term_template") return TERM_TEMPLATE_REFUSED_MESSAGE;
  if (reason === "yard_group_required") return "Informe o grupo do pátio.";
  if (reason === "yard_group_not_available") return "Este grupo está indisponível. Escolha outro grupo ativo.";
  if (reason === "org_wide_required") return "Mover o pátio de grupo exige acesso à empresa inteira.";
  if (reason === "invalid_financial_account_reference") return ACCOUNT_NOT_ALLOWED;
  if (reason === "account_link_forbidden") return ACCOUNT_REMOVAL_FORBIDDEN;
  if (reason === "financial_account_inactive") return ACCOUNT_INACTIVE;
  if (reason === "yard_account_in_use") return ACCOUNT_IN_USE;
  if (reason === "invalid_city_ibge_code") return CITY_IBGE_INVALID;
  if (reason === "invalid_zip_code") return "CEP deve ter 8 dígitos.";
  if (reason === "invalid_timezone") return "Escolha um fuso horário da lista.";
  if (reason === "yard_incomplete") return "Falta preencher um dado obrigatório do pátio: conta financeira, município, CEP ou fuso horário.";
  if (reason === "shared_account_confirmation_required") return sharedAccountQuestion(undefined);
  if (reason === "yard_serves_authority_units") return "Este pátio atende unidades de órgãos com acesso ativo. Troque o pátio delas ou suspenda as credenciais em Credenciais da autoridade antes de desativar.";
  if (status === 404) return "Pátio não encontrado.";
  if (status === 409) return "Já existe um pátio com estes dados nesta organização.";
  return undefined;
}

// ------------------------------------------------------------------------------------------------
// B-LEG-M01-10 — valor da planilha de custos (achado 1, dinheiro). A tela usa o formato brasileiro
// ("120,50", "1.234,56"); o servidor recebe número. Sem vírgula, o ponto é decimal ("120.5"), exceto no
// formato de milhar ("1.234" = 1234). Mesmas regras do servidor: ≥ 0, até 2 casas, teto da coluna, e
// percentual até 100.
// ------------------------------------------------------------------------------------------------
export const SHEET_ITEM_VALUE_MAX = 9_999_999_999.99;

export function parseDecimalBr(text: string): number | null {
  const raw = text.trim().replace(/\s+/g, "");
  if (!raw) return null;
  let normalized: string;
  if (raw.includes(",")) {
    if (!/^\d{1,3}(\.\d{3})*(,\d*)?$|^\d+(,\d*)?$/.test(raw)) return null;
    normalized = raw.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
    normalized = raw.replace(/\./g, "");
  } else {
    if (!/^\d+(\.\d*)?$|^\.\d+$/.test(raw)) return null;
    normalized = raw;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Mensagem PT-BR do valor inválido, ou `null` quando o valor serve. */
export function validateSheetItemValue(text: string, mode: YardPricingMode): string | null {
  if (!text.trim()) return "Informe o valor.";
  if (/^\s*-/.test(text)) return "O valor não pode ser negativo.";
  const value = parseDecimalBr(text);
  if (value === null) return "Valor inválido. Use números, por exemplo 120,50.";
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return "Use no máximo 2 casas decimais.";
  if (value > SHEET_ITEM_VALUE_MAX) return "Valor acima do limite permitido.";
  if (mode === "PERCENT" && value > 100) return "O percentual vai de 0 a 100.";
  return null;
}

// ------------------------------------------------------------------------------------------------
// B-LEG-M01-10 (V3) — máscaras de exibição. O dado gravado é só dígitos; a tela mostra o formato de leitura.
// ------------------------------------------------------------------------------------------------
export { formatDocumentBr, formatPhoneBr } from "../../../lib/mascaras-br";

export function formatZipCodeBr(value: string | null | undefined): string {
  const digits = normalizeDigits(value);
  return digits.length === 8 ? digits.replace(/^(\d{5})(\d{3})$/, "$1-$2") : value ?? "";
}

export function validateSpotCode(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed) return "Código da vaga é obrigatório.";
  if (trimmed.length > CODE_MAX) return `Código deve ter no máximo ${CODE_MAX} caracteres.`;
  return null;
}

export function validateAreaName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Nome da área é obrigatório.";
  if (trimmed.length > NAME_MAX) return `Nome deve ter no máximo ${NAME_MAX} caracteres.`;
  return null;
}

export function formatYardDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

function adaptYard(input: unknown): YardItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  if (!id || !name) return null;

  return {
    id,
    name,
    address: readString(item, ["address"]) ?? "",
    capacityHint: readNumber(item, ["capacityHint", "capacity_hint"]) ?? null,
    timezone: readString(item, ["timezone"]) ?? "America/Sao_Paulo",
    active: readBoolean(item, ["active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    document: readString(item, ["document"]) ?? null,
    legalName: readString(item, ["legalName", "legal_name"]) ?? null,
    tradeName: readString(item, ["tradeName", "trade_name"]) ?? null,
    cityIbgeCode: readString(item, ["cityIbgeCode", "city_ibge_code"]) ?? null,
    street: readString(item, ["street"]) ?? null,
    addressNumber: readString(item, ["addressNumber", "address_number"]) ?? null,
    addressComplement: readString(item, ["addressComplement", "address_complement"]) ?? null,
    addressNeighborhood: readString(item, ["addressNeighborhood", "address_neighborhood"]) ?? null,
    addressCity: readString(item, ["addressCity", "address_city"]) ?? null,
    addressState: readString(item, ["addressState", "address_state"]) ?? null,
    zipCode: readString(item, ["zipCode", "zip_code"]) ?? null,
    phone: readString(item, ["phone"]) ?? null,
    email: readString(item, ["email"]) ?? null,
    managerName: readString(item, ["managerName", "manager_name"]) ?? null,
    managerDocument: readString(item, ["managerDocument", "manager_document"]) ?? null,
    policeStationId: readString(item, ["policeStationId", "police_station_id"]) ?? null,
    branchId: readString(item, ["branchId", "branch_id"]) ?? null,
    yardGroupId: readString(item, ["yardGroupId", "yard_group_id"]) ?? null,
    termTemplate: readTermTemplate(item),
    financialAccountId: readString(item, ["financialAccountId", "financial_account_id"]) ?? null,
    bankCode: readString(item, ["bankCode", "bank_code"]) ?? null,
    bankAgency: readString(item, ["bankAgency", "bank_agency"]) ?? null,
    bankAgencyDigit: readString(item, ["bankAgencyDigit", "bank_agency_digit"]) ?? null,
    bankAccount: readString(item, ["bankAccount", "bank_account"]) ?? null,
    bankAccountDigit: readString(item, ["bankAccountDigit", "bank_account_digit"]) ?? null,
    bankAccountType: readString(item, ["bankAccountType", "bank_account_type"]) ?? null,
    latitude: readNumber(item, ["latitude"]) ?? null,
    longitude: readNumber(item, ["longitude"]) ?? null,
  };
}

function mapYardGroup(input: unknown): YardGroup | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    active: readBoolean(item, ["active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? "",
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? "",
  };
}

function adaptArea(input: unknown): YardAreaItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  if (!id || !name) return null;

  const rawKind = readString(item, ["kind"]);
  const kind = (rawKind && KINDS.includes(rawKind as YardAreaKind) ? rawKind : "BLOCK") as YardAreaKind;
  const rawClass = readString(item, ["vehicleClass", "vehicle_class"]);
  const vehicleClass = (rawClass && VEHICLE_CLASSES.includes(rawClass as YardVehicleClass) ? rawClass : "ANY") as YardVehicleClass;

  return {
    id,
    yardId: readString(item, ["yardId", "yard_id"]) ?? "",
    parentId: readString(item, ["parentId", "parent_id"]) ?? null,
    kind,
    kindLabel: readString(item, ["kindLabel"]) ?? getKindLabel(kind),
    name,
    covered: readBoolean(item, ["covered"]) ?? false,
    vehicleClass,
    vehicleClassLabel: readString(item, ["vehicleClassLabel"]) ?? getVehicleClassLabel(vehicleClass),
    duplicateTopName: readBoolean(item, ["duplicateTopName"]) === true,
  };
}

function adaptSpot(input: unknown): YardSpotItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const code = readString(item, ["code"]);
  if (!id || !code) return null;

  const rawClass = readString(item, ["vehicleClass", "vehicle_class"]);
  const vehicleClass = (rawClass && VEHICLE_CLASSES.includes(rawClass as YardVehicleClass) ? rawClass : "ANY") as YardVehicleClass;
  const rawStatus = readString(item, ["status"]);
  const status = (rawStatus && SPOT_STATUSES.includes(rawStatus as YardSpotStatus) ? rawStatus : "FREE") as YardSpotStatus;

  return {
    id,
    areaId: readString(item, ["areaId", "area_id"]) ?? "",
    code,
    covered: readBoolean(item, ["covered"]) ?? false,
    vehicleClass,
    vehicleClassLabel: readString(item, ["vehicleClassLabel"]) ?? getVehicleClassLabel(vehicleClass),
    status,
    statusLabel: readString(item, ["statusLabel"]) ?? getSpotStatusLabel(status),
    currentProcessId: readString(item, ["currentProcessId", "current_process_id"]) ?? null,
  };
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): YardsPagination {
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

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown> | undefined, keys: readonly string[]): boolean | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

// B-LEG-M01-10 — adapters da planilha de custos do pátio. §allowlist: tenant_id NUNCA exposto.
export function adaptYardPriceSheets(response: unknown): YardPriceSheet[] {
  const payload = readRecord(response);
  const source = readArray(payload?.items) ?? readArray(readRecord(payload?.data)?.items) ?? [];
  return source.map((item) => mapYardPriceSheet(item)).filter((item): item is YardPriceSheet => Boolean(item));
}

export function adaptYardPriceSheet(response: unknown): YardPriceSheetWithItems | null {
  const payload = readRecord(response);
  return adaptYardPriceSheetWithItems(readRecord(payload?.data) ?? response);
}

export function adaptYardPriceSheetItems(response: unknown): YardPriceSheetItem[] {
  const payload = readRecord(response);
  const source = readArray(payload?.items) ?? readArray(readRecord(payload?.data)?.items) ?? [];
  return source.map((item) => mapYardPriceSheetItem(item)).filter((item): item is YardPriceSheetItem => Boolean(item));
}

export function adaptYardPriceSheetItem(response: unknown): YardPriceSheetItem | null {
  const payload = readRecord(response);
  return mapYardPriceSheetItem(readRecord(payload?.data) ?? response);
}

function mapYardPriceSheet(input: unknown): YardPriceSheet | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  return {
    id,
    yardId: readString(item, ["yardId", "yard_id"]) ?? "",
    vehicleCategory: readString(item, ["vehicleCategory", "vehicle_category"]) ?? "",
    createdAt: readString(item, ["createdAt", "created_at"]) ?? "",
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? "",
  };
}

function mapYardPriceSheetItem(input: unknown): YardPriceSheetItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const rawMode = readString(item, ["pricingMode", "pricing_mode"]);
  const pricingMode = (rawMode === "PERCENT" ? "PERCENT" : "VALUE") as YardPricingMode;
  return {
    id,
    yardPriceSheetId: readString(item, ["yardPriceSheetId", "yard_price_sheet_id"]) ?? "",
    name: readString(item, ["name"]) ?? "",
    pricingMode,
    pricingModeLabel: readString(item, ["pricingModeLabel"]) ?? (pricingMode === "PERCENT" ? "Percentual" : "Valor"),
    value: readNumber(item, ["value"]) ?? 0,
  };
}

function adaptYardPriceSheetWithItems(input: unknown): YardPriceSheetWithItems | null {
  const sheet = mapYardPriceSheet(input);
  if (!sheet) return null;
  const items = readArray(readRecord(input)?.items) ?? [];
  return { ...sheet, items: items.map((item) => mapYardPriceSheetItem(item)).filter((item): item is YardPriceSheetItem => Boolean(item)) };
}
