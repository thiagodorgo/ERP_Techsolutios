import { isMockMode, readFrontendEnv } from "../../config/env";
import { clearStoredAuthSession, getPreviousRefreshOwner, getStoredAuthSession, personalDataRestrictedEvent } from "../../modules/auth/auth.storage";
import { SessionRenewalUnavailableError } from "../../modules/auth/auth.adapter";
import { refreshSession } from "../../modules/auth/auth.service";
import { screenOrganization } from "./screen-organization";
import { currentPage, reportScreenRefusal } from "./screen-refusal";

// B-GRV-PATIO-CONTA-ALHEIA — pátios que já recebem na conta escolhida (aviso 409 da conta dividida). Só nomes que a
// pessoa alcança; `outOfReach` diz que há mais algum, sem nome nem quantidade.
export type ApiErrorSharedAccount = { readonly yardNames: readonly string[]; readonly outOfReach: boolean };

/**
 * Erro de API com mensagem segura para a UI (não vaza corpo cru). `code`/`reason` são o discriminador
 * ESTÁVEL do backend ({ error: { code, reason, message } } — core-saas/routes/http.ts sendRouteError),
 * extraídos de forma ADITIVA: opcionais, a `safeMessage` genérica permanece para todos os callers.
 */
// B-GRV-PROCESSO-ENTRADA-REENVIO — processo de custódia que um 409 da abertura aponta. Só identificador, situação e data.
export type ApiErrorProcess = { readonly id: string; readonly status?: string; readonly openedAt?: string };

// D-DONO-2312-CHAMADO-SERVICO-RECIBO — 409 da segunda ligação "abre custódia"; só o NOME do serviço que já detém
// a ligação (cadastro da própria organização), nunca outro texto livre.
export type ApiErrorCustodyLink = { readonly linkedServiceName: string };

// B-LIBERACAO-VERSAO — 409 da liberação que mudou depois de lida: a versão de agora e os NOMES dos campos, nunca o valor.
export type ApiErrorReleaseConflict = { readonly currentVersion: string; readonly changedFields: readonly string[] };

// P-CONFPLIB-NOME-DIFERENTE — 422 da conferência: cobranças digitadas ao lado de serviços do catálogo, a confirmar.
export type ApiErrorCatalogService = { readonly id: string; readonly name: string };
export type ApiErrorMixedCharge = { readonly catalogServices: readonly ApiErrorCatalogService[] };

export type ApiErrorAuctionRejection = { readonly processId: string; readonly reasons: readonly string[] };
export type ApiErrorChecklistAnswer = {
  readonly componentId: string;
  readonly current: { readonly value: unknown; readonly version: string } | null;
};

export type ApiErrorYardTransferArrival = {
  readonly vehiclePlate: string | null;
  readonly toSpotId: string;
  readonly toSpotCode: string | null;
  readonly available: boolean;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly safeMessage: string,
    readonly code?: string,
    readonly reason?: string,
    // B-LEG-M12-12b — campo que o servidor apontou na recusa (ex.: "vehicleModel"); só identificador, nunca texto livre.
    readonly field?: string,
    readonly details?: { readonly itemIndex: number; readonly serviceCatalogId?: string },
    readonly sharedAccount?: ApiErrorSharedAccount,
    readonly processes?: readonly ApiErrorProcess[],
    readonly custodyLink?: ApiErrorCustodyLink,
    readonly releaseConflict?: ApiErrorReleaseConflict,
    readonly mixedCharge?: ApiErrorMixedCharge,
    /** F19 — só no 422 "falta o serviço fiscal": se quem pediu pode configurar o pátio da cobrança (resposta do servidor). */
    readonly canManageSelectedYard?: boolean,
    readonly auctionRejections?: readonly ApiErrorAuctionRejection[],
    readonly checklistAnswer?: ApiErrorChecklistAnswer,
    readonly yardTransferArrival?: ApiErrorYardTransferArrival,
  ) {
    super(safeMessage);
    this.name = "ApiError";
  }
}

const SCREEN_REFUSED = "screen_permission_required";
const OTHER_ORGANIZATION = "screen_organization_mismatch";

const USED_AS_DAILY = "service_used_as_daily";
const USED_AS_DAILY_SHOWN = 5;

function safeMessageFor(status: number, reason?: string, custodyLink?: ApiErrorCustodyLink, dailyProfiles: readonly string[] = [], otherDailyProfiles = false): string {
  if (status === 409 && reason === "vehicle_choice_required") return "Este chamado tem uma viatura escolhida. Confirme a viatura atual, escolha o fixo do novo técnico ou selecione sem viatura e envie novamente.";
  if (status === 409 && reason === "vehicle_managed_by_dispatch") return "Troque o carro no chamado.";
  if (status === 422 && reason === "tow_vehicle_unavailable") return "Este veículo não está disponível.";
  if (status === 403 && reason === SCREEN_REFUSED) return "O seu acesso não inclui esta parte do sistema. Peça ao administrador.";
  if (status === 401 || status === 403) return "Sessão expirada ou sem permissão.";
  if (status === 404) return "Recurso não encontrado.";
  // Recarregar não basta: o navegador pode ter guardado uma organização com a sessão de outra. Entrar de novo refaz as duas.
  if (status === 409 && reason === OTHER_ORGANIZATION) return "Esta tela é de outra organização. Nada foi gravado. Saia do sistema e entre de novo.";
  if (status === 409 && reason === "custody_profile_already_linked" && custodyLink) {
    return `Já existe outro serviço ativo que abre custódia nesta organização: ${custodyLink.linkedServiceName}. Desative-o ou defina "Não abre custódia" nele antes de gravar este.`;
  }
  if (status === 409 && reason === USED_AS_DAILY) {
    const more = dailyProfiles.length - USED_AS_DAILY_SHOWN;
    const names = dailyProfiles.slice(0, USED_AS_DAILY_SHOWN).join(", ") + (more > 0 ? ` e mais ${more}` : "");
    const visible = `Este serviço cobra a diária ${names ? `destes perfis: ${names}` : "de um ou mais perfis"}. Troque antes o serviço de diária em cada perfil, inclusive nos inativos. Depois desative.`;
    const hidden = "Há perfil fora do seu alcance que usa este serviço. Peça a quem cuida dos cadastros da organização.";
    return otherDailyProfiles ? (names ? `${visible} ${hidden}` : hidden) : visible;
  }
  if (status === 409) return "Conflito de dados. Recarregue e tente novamente.";
  if (status >= 500) return "Falha no servidor. Tente novamente em instantes.";
  return "Não foi possível concluir a operação.";
}

/**
 * Monta o ApiError lendo o corpo de erro do backend para carregar `code`/`reason` (discriminadores estáveis)
 * SEM vazar corpo cru: a `safeMessage` exibível continua genérica por status. Corpo não-JSON/ausente → sem
 * code/reason (comportamento idêntico ao anterior). Consome o body só no caminho de erro (já vamos lançar).
 */
async function buildApiError(response: Response, call: { readonly method: string; readonly path: string; readonly page: string; readonly suppressScreenRefusal?: boolean }, signal?: AbortSignal): Promise<ApiError> {
  const { code, reason, field, details, sharedAccount, processes, custodyLink, releaseConflict, mixedCharge, canManageSelectedYard, dailyProfiles, otherDailyProfiles, auctionRejections, checklistAnswer, yardTransferArrival, discountLimitMessage } = await readErrorEnvelope(response);
  signal?.throwIfAborted();
  if (response.status === 403 && reason === SCREEN_REFUSED && !call.suppressScreenRefusal) {
    reportScreenRefusal(call);
  }
  if (response.status === 403 && code === "personal_data_restricted") {
    window.dispatchEvent(new Event(personalDataRestrictedEvent));
  }
  return new ApiError(response.status, discountLimitMessage ?? safeMessageFor(response.status, reason, custodyLink, dailyProfiles, otherDailyProfiles), code, reason, field, details, sharedAccount, processes, custodyLink, releaseConflict, mixedCharge, canManageSelectedYard, auctionRejections, checklistAnswer, yardTransferArrival);
}

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readChecklistAnswerConflict(status: number, error: object): ApiErrorChecklistAnswer | undefined {
  const { reason, componentId, current } = error as Record<string, unknown>;
  if (status !== 409 || reason !== "checklist_answer_conflict" || typeof componentId !== "string" || !UUID.test(componentId)) return;
  if (current === null) return { componentId, current };
  if (current && typeof current === "object" && "value" in current && "version" in current && typeof current.version === "string") {
    return { componentId, current: { value: current.value, version: current.version } };
  }
}

function readEntryItemDetails(value: unknown): { itemIndex: number; serviceCatalogId?: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => key !== "itemIndex" && key !== "serviceCatalogId")) return undefined;
  if (typeof record.itemIndex !== "number" || !Number.isInteger(record.itemIndex) || record.itemIndex < 0) return undefined;
  if (record.serviceCatalogId !== undefined && (typeof record.serviceCatalogId !== "string" || !UUID.test(record.serviceCatalogId))) return undefined;
  return record.serviceCatalogId === undefined
    ? { itemIndex: record.itemIndex }
    : { itemIndex: record.itemIndex, serviceCatalogId: record.serviceCatalogId as string };
}

// As situações que o servidor conhece (IMPOUND_STATUSES). Fora da lista, o processo citado cai fora.
const PROCESS_STATUSES = new Set([
  "IN_REMOVAL", "RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", "RELEASED", "AUCTION_ELIGIBLE",
  "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "JUDICIAL_HOLD", "TRANSFERRED_OUT",
  "RELEASED_BY_COURT", "CLOSED", "CANCELLED",
]);
const ERROR_PROCESSES_MAX = 5;

// Só os dois 409 da abertura do processo; cada item é remontado campo a campo, então nada além do previsto passa.
function readErrorProcesses(status: number, reason: unknown, details: unknown): readonly ApiErrorProcess[] | undefined {
  if (status !== 409 || !details || typeof details !== "object") return undefined;
  const { processId, processes } = details as { processId?: unknown; processes?: unknown };
  if (reason === "client_action_conflict") {
    return typeof processId === "string" && UUID.test(processId) ? [{ id: processId }] : undefined;
  }
  if (reason !== "open_process_same_plate" || !Array.isArray(processes)) return undefined;
  const items = processes.flatMap((item: unknown): ApiErrorProcess[] => {
    const { id, status: situation, openedAt } = (item ?? {}) as { id?: unknown; status?: unknown; openedAt?: unknown };
    if (typeof id !== "string" || !UUID.test(id) || typeof situation !== "string" || !PROCESS_STATUSES.has(situation)) return [];
    const opened = typeof openedAt === "string" ? new Date(openedAt) : undefined;
    if (!opened || Number.isNaN(opened.getTime())) return [];
    return [{ id, status: situation, openedAt: opened.toISOString() }];
  });
  return items.length > 0 ? items.slice(0, ERROR_PROCESSES_MAX) : undefined;
}

const SHARED_YARD_NAMES_MAX = 20;
const SHARED_YARD_NAME_LENGTH_MAX = 200;

// Leitura fechada: só o 409 da conta dividida, só textos, no máximo 20, cada um cortado em 200 caracteres. Qualquer outra
// forma (inclusive lista maior, que sairia incompleta) não passa, e a tela mostra o aviso genérico.
function readSharedAccount(status: number, code: unknown, details: unknown): ApiErrorSharedAccount | undefined {
  if (status !== 409 || code !== "YARD_ACCOUNT_SHARED" || !details || typeof details !== "object") return undefined;
  const { yardNames, hasYardsOutOfReach } = details as { yardNames?: unknown; hasYardsOutOfReach?: unknown };
  if (!Array.isArray(yardNames) || yardNames.length === 0 || yardNames.length > SHARED_YARD_NAMES_MAX) return undefined;
  if (!yardNames.every((name): name is string => typeof name === "string" && name.trim() !== "")) return undefined;
  return { yardNames: yardNames.map((name) => name.trim().slice(0, SHARED_YARD_NAME_LENGTH_MAX)), outOfReach: hasYardsOutOfReach === true };
}

const CUSTODY_LINKED_SERVICE_NAME_MAX = 200;

// Leitura fechada: só o 409 "custody_profile_already_linked", só o NOME do serviço que já detém a ligação,
// cortado. Qualquer outra forma cai fora e a tela mostra o erro de conflito genérico.
function readCustodyLinkConflict(reason: unknown, details: unknown): ApiErrorCustodyLink | undefined {
  if (reason !== "custody_profile_already_linked" || !details || typeof details !== "object") return undefined;
  const linkedServiceName = (details as { existingServiceName?: unknown }).existingServiceName;
  if (typeof linkedServiceName !== "string" || !linkedServiceName.trim()) return undefined;
  return { linkedServiceName: linkedServiceName.trim().slice(0, CUSTODY_LINKED_SERVICE_NAME_MAX) };
}

// Leitura fechada: só o 409 do serviço em uso na diária, só o NOME de cada perfil (cadastro da própria organização) e se está
// inativo. Item sem nome cai fora.
function readDailyProfiles(status: number, reason: unknown, details: unknown): readonly string[] | undefined {
  if (status !== 409 || reason !== USED_AS_DAILY || !details || typeof details !== "object") return undefined;
  const { profiles } = details as { profiles?: unknown };
  if (!Array.isArray(profiles)) return undefined;
  return profiles.flatMap((entry: unknown): string[] => {
    const { name, active } = (typeof entry === "string" ? { name: entry } : entry ?? {}) as { name?: unknown; active?: unknown };
    return typeof name === "string" && name.trim() ? [`${name.trim().slice(0, 160)}${active === false ? " (inativo)" : ""}`] : [];
  });
}

// Os campos que o servidor versiona na liberação. Nome fora da lista cai fora.
const RELEASE_CONTENT_FIELDS = new Set([
  "recipientPartyId", "recipientName", "recipientDocument", "recipientRelationship", "invoiceRecipientRole", "releaseDateInformed",
  "recipientPhone", "recipientPostalCode", "recipientStreet", "recipientNumber", "recipientComplement", "recipientNeighborhood",
  "recipientCity", "recipientState", "transportMode", "carrierPlate",
]);
const RELEASE_VERSION = /^[A-Za-z0-9-]{1,64}:\d{1,10}$/;

// Leitura fechada: só o 409 "release_version_stale", só a versão e nomes conhecidos.
function readReleaseConflict(status: number, reason: unknown, details: unknown): ApiErrorReleaseConflict | undefined {
  if (status !== 409 || reason !== "release_version_stale" || !details || typeof details !== "object") return undefined;
  const { currentVersion, changedFields } = details as { currentVersion?: unknown; changedFields?: unknown };
  if (typeof currentVersion !== "string" || !RELEASE_VERSION.test(currentVersion) || !Array.isArray(changedFields)) return undefined;
  return { currentVersion, changedFields: changedFields.filter((name): name is string => typeof name === "string" && RELEASE_CONTENT_FIELDS.has(name)) };
}

// Leitura fechada: o 422 do pátio incompleto diz o campo só no texto; dele sai só o nome, de uma lista fixa.
function readYardIncompleteField(reason: unknown, message: unknown): string | undefined {
  if (reason !== "yard_incomplete" || typeof message !== "string") return undefined;
  return /^(financial_account_id|city_ibge_code|zip_code|timezone) is required\.$/.exec(message)?.[1];
}

// Leitura fechada: só o 422 desta recusa, com a lista inteira válida. Os nomes voltam ao servidor como vieram.
function readMixedCharge(status: number, reason: unknown, services: unknown): ApiErrorMixedCharge | undefined {
  if (status !== 422 || reason !== "legacy_mixed_charge_needs_confirmation" || !Array.isArray(services) || services.length === 0) return undefined;
  const catalogServices: ApiErrorCatalogService[] = [];
  for (const entry of services) {
    const { id, name } = (entry ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id !== "string" || typeof name !== "string" || !id || !name) return undefined;
    catalogServices.push({ id, name });
  }
  return { catalogServices };
}

// Leitura fechada: só o 422 da cobrança sem serviço fiscal, e só o sim ou não. Ausente ou de outra forma: não pode.
function readCanManageSelectedYard(status: number, reason: unknown, data: unknown): boolean | undefined {
  if (status !== 422 || reason !== "fiscal_charge_service_required") return undefined;
  return (data as { canManageSelectedYard?: unknown } | null | undefined)?.canManageSelectedYard === true;
}

function readAuctionRejections(status: number, reason: unknown, items: unknown): readonly ApiErrorAuctionRejection[] | undefined {
  const eligibilityRefusal = status === 422 && reason === "process_not_eligible";
  const lotConflict = status === 409 && (reason === "process_already_lotted" || reason === "lot_already_closed_in_event");
  if ((!eligibilityRefusal && !lotConflict) || !Array.isArray(items)) return undefined;
  return items.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { process_id, reasons } = item as { process_id?: unknown; reasons?: unknown };
    if (typeof process_id !== "string" || !UUID.test(process_id) || !Array.isArray(reasons)) return [];
    const codes = reasons.filter((code): code is string => typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code));
    return codes.length === 0 ? [] : [{ processId: process_id, reasons: codes }];
  });
}

function readYardTransferArrival(status: number, reason: unknown, details: unknown): ApiErrorYardTransferArrival | undefined {
  if (status !== 409 || reason !== "yard_transfer_arrival_changed" || !details || typeof details !== "object") return;
  const { current } = details as { current?: unknown };
  if (!current || typeof current !== "object") return;
  const { vehiclePlate, toSpotId, toSpotCode, available } = current as Record<string, unknown>;
  if (vehiclePlate !== null && (typeof vehiclePlate !== "string" || vehiclePlate.length > 16)) return;
  if (typeof toSpotId !== "string" || !UUID.test(toSpotId)) return;
  if (toSpotCode !== null && (typeof toSpotCode !== "string" || toSpotCode.length > 120)) return;
  if (typeof available !== "boolean" || (available && !toSpotCode)) return;
  return { vehiclePlate, toSpotId, toSpotCode, available };
}

function readDiscountLimitMessage(status: number, reason: unknown, message: unknown): string | undefined {
  if (status !== 422 || reason !== "charge_discount_exceeds_net" || typeof message !== "string") return;
  const pattern = /^(?:Há um desconto anterior acima do limite\. )?O desconto máximo para este encargo é (?:R\$|[A-Z]{3}) \d{1,3}(?:\.\d{3}){0,3},\d{2}\.$/u;
  return pattern.test(message) ? message : undefined;
}

async function readErrorEnvelope(response: Response): Promise<{
  code?: string;
  reason?: string;
  field?: string;
  details?: { readonly itemIndex: number; readonly serviceCatalogId?: string };
  sharedAccount?: ApiErrorSharedAccount;
  processes?: readonly ApiErrorProcess[];
  custodyLink?: ApiErrorCustodyLink;
  releaseConflict?: ApiErrorReleaseConflict;
  mixedCharge?: ApiErrorMixedCharge;
  canManageSelectedYard?: boolean;
  dailyProfiles?: readonly string[];
  otherDailyProfiles?: boolean;
  auctionRejections?: readonly ApiErrorAuctionRejection[];
  checklistAnswer?: ApiErrorChecklistAnswer;
  yardTransferArrival?: ApiErrorYardTransferArrival;
  discountLimitMessage?: string;
}> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error" in body) {
      const error = (body as { error?: unknown }).error;
      // Rotas que respondem `{ error: "codigo" }` (integrações de pagamento e de nota): o código é o motivo estável.
      if (typeof error === "string" && /^[a-z0-9_]{1,60}$/.test(error)) return { reason: error };
      if (error && typeof error === "object") {
        const code = (error as { code?: unknown }).code;
        const reason = (error as { reason?: unknown }).reason;
        const field = (error as { field?: unknown }).field;
        const details = (error as { details?: unknown }).details;
        const safeCode = typeof code === "string" ? code : undefined;
        const envelope = { details: response.status === 422 && safeCode === "CHARGE_INVALID" ? details : undefined };
        return {
          code: safeCode,
          discountLimitMessage: readDiscountLimitMessage(response.status, reason, (error as { message?: unknown }).message),
          reason: typeof reason === "string" ? reason : undefined,
          field: typeof field === "string" && FIELD_NAME.test(field) ? field : readYardIncompleteField(reason, (error as { message?: unknown }).message),
          details: readEntryItemDetails(envelope.details),
          sharedAccount: readSharedAccount(response.status, code, details),
          processes: readErrorProcesses(response.status, reason, details),
          custodyLink: readCustodyLinkConflict(reason, details),
          dailyProfiles: readDailyProfiles(response.status, reason, details),
          otherDailyProfiles: response.status === 409 && reason === USED_AS_DAILY &&
            (details as { otherProfiles?: unknown } | null | undefined)?.otherProfiles === true,
          releaseConflict: readReleaseConflict(response.status, reason, details),
          yardTransferArrival: readYardTransferArrival(response.status, reason, details),
          auctionRejections: readAuctionRejections(response.status, reason, (error as { items?: unknown }).items),
          checklistAnswer: readChecklistAnswerConflict(response.status, error),
          mixedCharge: readMixedCharge(response.status, reason, (error as { catalog_services?: unknown }).catalog_services),
          canManageSelectedYard: readCanManageSelectedYard(response.status, reason, (body as { data?: unknown }).data),
        };
      }
    }
  } catch {
    // corpo não-JSON, vazio ou já consumido — mantém o erro genérico (backward-compatible).
  }
  return {};
}

export type FinanceScreenPath = "/finance?aba=rec" | "/finance?aba=pag";

export type ApiReadOptions = {
  /** Cancela a leitura em voo (atualização periódica que perdeu a vez ou troca de organização). */
  signal?: AbortSignal;
  /** Única resposta aceita; qualquer outra vira erro (confirma a disponibilidade de uma parte da tela ou a gravação). */
  expectedStatus?: number;
  /** A tela trata a recusa dessa leitura localmente. */
  suppressScreenRefusal?: boolean;
};

type RequestOptions = ApiReadOptions & {
  readonly screenPath?: FinanceScreenPath;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  token?: string;
  tenantId?: string;
  branchId?: string;
  role?: string;
  permissions?: string[];
  /** `false`: o 401 é a resposta da própria ação (senha ou código errados), sem renovar a sessão nem repetir o pedido. */
  retryOnUnauthorized?: boolean;
  /** Notifica o chamador do 403 antes que o serviço possa convertê-lo em fallback. */
  onForbidden?: () => void;
  /** Hora do servidor na resposta aceita (cabeçalho `Date`); nulo quando ela não chega ao navegador. */
  onServerTime?: (serverNow: string | null) => void;
  /** Inspeciona uma cópia da recusa; a chamada continua lançando o erro HTTP normalmente. */
  onErrorResponse?: (response: Response) => Promise<void>;
  /** Objeto compartilhado pelos pedidos da mesma gravação. */
  authScope?: object;
};

const authScopeOwners = new WeakMap<object, {
  userId: string;
  tenantId: string | undefined;
  sessionId: string | undefined;
  screenOrganization: string | null;
}>();

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const call = { method, path, page: currentPage(), suppressScreenRefusal: method === "GET" && options.suppressScreenRefusal };
  const response = await fetchWithAuthRetry(path, options, (token) => ({
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(options, token),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  }));

  if (!response.ok) {
    try { await options.onErrorResponse?.(response.clone()); } catch { options.signal?.throwIfAborted(); }
    throw await buildApiError(response, call, options.signal);
  }

  if (options.expectedStatus !== undefined && response.status !== options.expectedStatus) throw new ApiError(502, "Resposta inesperada do servidor.", undefined, "unexpected_status");
  options.onServerTime?.(readServerTime(response));
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function readServerTime(response: Response): string | null {
  const time = Date.parse(response.headers.get("date") ?? "");
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** Como apiRequest, mas desembrulha o envelope `{ data }` do backend. */
export async function apiData<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const payload = await apiRequest<{ data: T }>(path, options);
  return payload.data;
}

export async function apiFormDataRequest<T>(path: string, options: Omit<RequestOptions, "body"> & { body: FormData }): Promise<T> {
  const call = { method: options.method ?? "POST", path, page: currentPage() };
  const response = await fetchWithAuthRetry(path, options, (token) => ({
    method: options.method ?? "POST",
    headers: buildAuthHeaders(options, token),
    body: options.body,
  }));

  if (!response.ok) throw await buildApiError(response, call);

  return response.json() as Promise<T>;
}

export async function apiBlobRequest(path: string, options: RequestOptions & { signal?: AbortSignal } = {}): Promise<{ blob: Blob; fileName?: string; contentType?: string }> {
  const call = { method: options.method ?? "GET", path, page: currentPage() };
  const response = await fetchWithAuthRetry(path, options, (token) => ({
    method: options.method ?? "GET",
    headers: buildAuthHeaders(options, token),
    signal: options.signal,
  }));

  if (!response.ok) throw await buildApiError(response, call);

  return {
    blob: await response.blob(),
    fileName: readContentDispositionFileName(response.headers.get("content-disposition")),
    contentType: response.headers.get("content-type") ?? undefined,
  };
}

async function fetchWithAuthRetry(
  path: string,
  options: RequestOptions,
  buildInit: (token: string | undefined) => RequestInit,
): Promise<Response> {
  // A repetição só pode usar credenciais da pessoa e da organização que iniciaram o pedido.
  const initialSession = typeof window === "undefined" ? null : getStoredAuthSession();
  const initialScreenOrganization = screenOrganization();
  const organization = isMockMode() ? null : (options.tenantId ?? initialScreenOrganization);
  const owner = options.token === undefined || options.token === initialSession?.accessToken
    ? initialSession
    : getPreviousRefreshOwner(options.token);
  const scope = options.authScope;
  let scopedOwner = scope && authScopeOwners.get(scope);
  const matchesOwner = (session: ReturnType<typeof getStoredAuthSession>) => {
    if (!session) return false;
    if (scopedOwner) {
      return session.user.id === scopedOwner.userId &&
        session.tenant?.id === scopedOwner.tenantId &&
        (scopedOwner.sessionId === undefined || session.sessionId === scopedOwner.sessionId) &&
        screenOrganization() === scopedOwner.screenOrganization;
    }
    return Boolean(owner?.user?.id &&
      session.user?.id === owner.user.id &&
      session.tenant?.id === owner.tenant?.id &&
      screenOrganization() === initialScreenOrganization);
  };
  const sessionChanged = () => new ApiError(
    409,
    "A sessão mudou. Nada foi gravado. Saia do sistema e entre de novo.",
    "ORGANIZATION_CHANGED",
    OTHER_ORGANIZATION,
  );
  if (scopedOwner && !matchesOwner(initialSession)) throw sessionChanged();
  if (scope && !scopedOwner && initialSession && matchesOwner(initialSession)) {
    scopedOwner = {
      userId: initialSession.user.id,
      tenantId: initialSession.tenant?.id,
      sessionId: initialSession.sessionId,
      screenOrganization: initialScreenOrganization,
    };
    authScopeOwners.set(scope, scopedOwner);
  }

  const send = async (token: string | undefined) => {
    const init = buildInit(token);
    if (organization) init.headers = { ...(init.headers as Record<string, string>), "X-Screen-Organization": organization };
    const response = await fetch(`${apiBaseUrl()}${path}`, init);
    if (response.status === 403) options.onForbidden?.();
    return response;
  };
  const sentToken = matchesOwner(initialSession)
    ? initialSession?.accessToken
    : options.token ?? initialSession?.accessToken;
  const response = await send(sentToken);
  options.signal?.throwIfAborted();

  if (response.status !== 401 || options.retryOnUnauthorized === false) return response;
  const { reason } = await readErrorEnvelope(response.clone());
  options.signal?.throwIfAborted();
  if (reason === "session_inactive" || reason === "session_expired" || reason === "role_required") return response;

  if (!shouldAttemptRefresh(path, options)) {
    handleUnauthorized(response, path);
    return response;
  }

  if (!scopedOwner && !owner?.user?.id) return response;
  const currentSession = getStoredAuthSession();
  if (!currentSession || !matchesOwner(currentSession)) throw sessionChanged();

  // Se outro pedido já renovou a sessão desta pessoa, aproveita a credencial atual.
  if (currentSession.accessToken === sentToken) {
    try {
      await refreshSession();
    } catch (error) {
      options.signal?.throwIfAborted();
      // A renovação pode limpar a sessão original ao falhar ou preservar uma que entrou no meio.
      const storedSession = getStoredAuthSession();
      if (storedSession && !matchesOwner(storedSession)) throw sessionChanged();
      // Servidor ocupado, rede ou prazo: a sessão continua valendo, então a tela não pode receber o 401 deste pedido.
      if (error instanceof SessionRenewalUnavailableError && storedSession?.accessToken === sentToken) {
        throw new ApiError(503, error.message, "SERVICE_UNAVAILABLE", "session_renewal_unavailable");
      }
      if (!scopedOwner || !storedSession || storedSession.accessToken === sentToken) return response;
    }
  }

  options.signal?.throwIfAborted();
  const renewedSession = getStoredAuthSession();
  if (!renewedSession || !matchesOwner(renewedSession)) throw sessionChanged();
  const retryResponse = await send(renewedSession.accessToken);
  options.signal?.throwIfAborted();
  handleUnauthorized(retryResponse, path);

  return retryResponse;
}

function buildAuthHeaders(options: RequestOptions, token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};

  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.screenPath) {
    headers["X-Screen-Path"] = options.screenPath;
  } else if (typeof window !== "undefined" && window.location?.pathname !== "/finance" && window.location?.pathname) {
    headers["X-Screen-Path"] = window.location.pathname;
  }

  if (isMockMode()) {
    if (options.tenantId) headers["X-Tenant-Id"] = options.tenantId;
    if (options.branchId) headers["X-Branch-Id"] = options.branchId;
    if (options.role) headers["X-Role"] = options.role;
    if (options.permissions?.length) headers["X-Permissions"] = options.permissions.join(",");
  }

  return headers;
}

function apiBaseUrl(): string {
  return readFrontendEnv("VITE_API_BASE_URL", "/api/v1");
}

function shouldAttemptRefresh(path: string, options: RequestOptions): boolean {
  if (isMockMode()) return false;
  if (options.method === "DELETE") return false;

  return !path.startsWith("/auth/login") && !path.startsWith("/auth/refresh") && !path.startsWith("/auth/logout");
}

function handleUnauthorized(response: Response, path: string): void {
  if (response.status === 401 && !path.startsWith("/auth/")) {
    clearStoredAuthSession();
  }
}

function readContentDispositionFileName(value: string | null): string | undefined {
  if (!value) return undefined;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (utf8Match?.[1]) return decodeURIComponent(utf8Match[1]);

  const quotedMatch = /filename="([^"]+)"/i.exec(value);
  if (quotedMatch?.[1]) return quotedMatch[1];

  const plainMatch = /filename=([^;]+)/i.exec(value);
  return plainMatch?.[1]?.trim();
}
