// Ω5P PR-18a — cliente do BFF público (authority-portal). Fluxo do LOGIN: /challenge → resolve o PoW no Web Worker
// → /login. A resposta de FALHA é UNIFORME (invalid) — não revela se o usuário existe, se a senha errou ou se está
// bloqueado. Só o sucesso traz { session, authorityName, locationNoticeRequired } (a sessão JWE vive só em memória
// durante a navegação). locationNoticeRequired sinaliza o portão de aviso de localização (B-GRAVE-LOC-GATE-AUTORIDADE).

// O endereço do serviço vem do build (VITE_AUTHORITY_API_BASE): vazio é o do próprio portal. Toda chamada passa por aqui, com o
// caminho fixo do portal da autoridade; a sessão vai só no cabeçalho, sem cookie.
const API_BASE = typeof __AUTHORITY_API_BASE__ === "string" ? __AUTHORITY_API_BASE__ : "";

function callPortal(path: `/portal/v1/authority/${string}`, init?: RequestInit): Promise<Response> {
  return fetch(`${API_BASE}${path}`, init);
}

type Challenge = { readonly challengeId: string; readonly salt: string; readonly difficulty: number; readonly expiresAt: string };

export type LoginOutcome =
  | { readonly kind: "authenticated"; readonly session: string; readonly authorityName: string; readonly locationNoticeRequired: boolean }
  | { readonly kind: "invalid" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

async function requestChallenge(): Promise<Challenge> {
  const response = await callPortal("/portal/v1/authority/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error("challenge_request_failed");
  return (await response.json()).data as Challenge;
}

function solvePow(challenge: Challenge): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./pow-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ ok: boolean; solution?: string }>) => {
      worker.terminate();
      if (event.data.ok && event.data.solution) resolve(event.data.solution);
      else reject(new Error("pow_failed"));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("pow_worker_error"));
    };
    worker.postMessage({ salt: challenge.salt, difficulty: challenge.difficulty });
  });
}

// Ω5P PR-18b — solicitar remoção. Consome a SESSÃO JWE do login (Bearer). A resposta é SEMPRE genérica
// (200 {received:true}) para {originada, duplicada} — o portal não confirma/nega origem
// (anti-oráculo). 422 = recusado, nada gravado. 401 = sessão expirada/revogada → volta ao login. NUNCA envia credentialId/órgão (vem da sessão).
export type RemovalInput = { readonly plate: string; readonly location?: string; readonly legalBasis?: string; readonly yardId?: string };

// O título "Pedido NÃO registrado" é da tela; aqui vai o porquê e o que fazer.
const NO_SERVICE = "Não foi possível abrir o atendimento. Ligue para a empresa responsável pelo guincho.";
const NO_YARD = "Sua unidade está sem pátio de atendimento. Ligue para a empresa responsável pelo guincho.";

export type RemovalOutcome =
  // O pedido foi recusado e nada ficou gravado: a tela nunca pode mostrar isto como registrado.
  | { readonly kind: "not_registered"; readonly message: string }
  /** `photoTargetRef` é para onde vão as fotos deste pedido; sem ela, a tela diz que as fotos não foram. */
  | { readonly kind: "received"; readonly joined: boolean; readonly photoTargetRef: string | null }
  | { readonly kind: "session_expired" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error" };

export async function requestRemoval(session: string, input: RemovalInput): Promise<RemovalOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/removals", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify({ plate: input.plate, location: input.location, legalBasis: input.legalBasis, yardId: input.yardId }),
    });
    if (response.status === 200) {
      const body = (await response.json().catch(() => null)) as { data?: { joined?: unknown; photoTargetRef?: unknown } } | null;
      const photoTargetRef = typeof body?.data?.photoTargetRef === "string" ? body.data.photoTargetRef : null;
      return { kind: "received", joined: body?.data?.joined === true, photoTargetRef };
    }
    if (response.status === 422) {
      const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
      return { kind: "not_registered", message: body?.error?.code === "YARD_UNAVAILABLE" ? NO_YARD : NO_SERVICE };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 400) return { kind: "invalid" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

// Busca de CEP do formulário de remoção. Falha nunca trava o pedido.
export type CepAddress = { readonly logradouro: string; readonly bairro: string; readonly cidade: string; readonly uf: string };
export type CepOutcome =
  | { readonly kind: "found"; readonly address: CepAddress }
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable" };

export async function lookupCep(session: string, cep: string): Promise<CepOutcome> {
  try {
    const response = await callPortal(`/portal/v1/authority/cep/${cep.replace(/\D/g, "")}`, { headers: { authorization: `Bearer ${session}` } });
    if (response.status === 404) return { kind: "not_found" };
    if (response.status !== 200) return { kind: "unavailable" };
    const body = (await response.json()) as { data: CepAddress };
    return { kind: "found", address: body.data };
  } catch {
    return { kind: "unavailable" };
  }
}

// Ω5P PR-19 — fila de aprovações pendentes + decisão (APPROVE|REJECT), só nos processos que a PRÓPRIA credencial
// originou. Resposta MINIMIZADA (§2.8): SEM releaseId (id interno de custódia).
export type PendingApprovalItem = {
  readonly processId: string;
  readonly kind: string;
  readonly vehiclePlate?: string;
  readonly requestedAt: string;
  readonly pendingRequirements: readonly string[];
};

export type ListApprovalsOutcome =
  | { readonly kind: "ok"; readonly items: readonly PendingApprovalItem[] }
  | { readonly kind: "session_expired" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

export async function listApprovals(session: string): Promise<ListApprovalsOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/approvals", {
      headers: { authorization: `Bearer ${session}` },
    });
    if (response.status === 200) {
      const data = (await response.json()).data as PendingApprovalItem[];
      return { kind: "ok", items: data };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 429) return { kind: "rate_limited" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export type DecideInput = { readonly decision: "APPROVE" | "REJECT"; readonly reference?: string; readonly note?: string };

export type DecideOutcome =
  | { readonly kind: "decided"; readonly decision: "APPROVED" | "REJECTED" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict" }
  | { readonly kind: "session_expired" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error" };

export async function decideApproval(session: string, processId: string, input: DecideInput): Promise<DecideOutcome> {
  try {
    const response = await callPortal(`/portal/v1/authority/approvals/${processId}/decide`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify({ decision: input.decision, reference: input.reference, note: input.note }),
    });
    if (response.status === 200) {
      const data = (await response.json()).data as { decision: "APPROVED" | "REJECTED" };
      return { kind: "decided", decision: data.decision };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "not_found" };
    if (response.status === 409) return { kind: "conflict" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 400) return { kind: "invalid" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export async function login(username: string, password: string): Promise<LoginOutcome> {
  try {
    const challenge = await requestChallenge();
    const solution = await solvePow(challenge);
    const response = await callPortal("/portal/v1/authority/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password, challengeId: challenge.challengeId, solution }),
    });
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 401) return { kind: "invalid" };
    if (response.status === 400) return { kind: "invalid" }; // formato/PoW — mensagem genérica ao usuário
    if (!response.ok) return { kind: "error" };
    const data = (await response.json()).data as { session: string; authorityName: string; locationNoticeRequired: boolean };
    if (data.session && data.authorityName) {
      return {
        kind: "authenticated",
        session: data.session,
        authorityName: data.authorityName,
        locationNoticeRequired: data.locationNoticeRequired === true,
      };
    }
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

// B-CRED-AUTORIDADE-LINK — troca o link recebido por e-mail pela senha que o agente escolheu. O código do link vai SÓ no
// corpo. Link vencido, usado, anulado ou desconhecido dá a mesma resposta: a tela não sabe qual foi, e não supõe.
export type CreatePasswordOutcome = { readonly kind: "created" | "invalid_link" | "invalid_password" | "rate_limited" | "error" };

export async function redeemAccessLink(token: string, password: string): Promise<CreatePasswordOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/access-link/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, password }),
    });
    if (response.status === 204) return { kind: "created" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status !== 400) return { kind: "error" };
    const body = (await response.json().catch(() => null)) as { error?: { reason?: string } } | null;
    const reason = body?.error?.reason;
    return { kind: reason === "invalid_or_expired_link" ? "invalid_link" : reason === "invalid_password" ? "invalid_password" : "error" };
  } catch {
    return { kind: "error" };
  }
}

// B-GRAVE-LOC-GATE-AUTORIDADE — aviso de localização. GET /location-notice traz versão + texto + se já aceito +
// se ainda é exigido; POST /location-notice/accept grava o aceite da versão vigente (204, idempotente). A sessão JWE
// autoriza (Bearer). Estes dois caminhos não levam coordenada. A posição só sai do aparelho em lookupAddress, abaixo, depois
// do aviso aceito, para virar endereço.
export type LocationNoticeState = {
  readonly version: string;
  readonly notice: string;
  readonly accepted: boolean;
  readonly locationNoticeRequired: boolean;
};

export type LocationNoticeOutcome =
  | { readonly kind: "ok"; readonly value: LocationNoticeState }
  | { readonly kind: "session_expired" }
  | { readonly kind: "error" };

export async function getLocationNotice(session: string): Promise<LocationNoticeOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/location-notice", {
      headers: { authorization: `Bearer ${session}` },
    });
    if (response.status === 200) {
      const data = (await response.json()).data as Record<string, unknown>;
      const version = typeof data.version === "string" ? data.version : "";
      const notice = typeof data.notice === "string" ? data.notice : "";
      if (!version || !notice) return { kind: "error" };
      return {
        kind: "ok",
        value: {
          version,
          notice,
          accepted: data.accepted === true,
          locationNoticeRequired: data.locationNoticeRequired === true,
        },
      };
    }
    if (response.status === 401) return { kind: "session_expired" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export type AcceptLocationNoticeOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "version_mismatch" }
  | { readonly kind: "session_expired" }
  | { readonly kind: "invalid" }
  | { readonly kind: "error" };

export async function acceptLocationNotice(session: string, version: string): Promise<AcceptLocationNoticeOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/location-notice/accept", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify({ version }),
    });
    if (response.status === 204) return { kind: "accepted" };
    if (response.status === 409) return { kind: "version_mismatch" };
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 400) return { kind: "invalid" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

// B-LEG-M09-02 (fatia 3) — leituras das filas do órgão: GET /queues (descoberta), /impound-queue · /released ·
// /other-destinations · /official-justice (lista paginada), /presentations e /dashboard. Sessão JWE em Bearer; o
// escopo (órgão + unidades filhas) e a organização vêm SEMPRE da sessão no servidor — o portal nunca envia
// credentialId, organização nem unidade. 401 = sessão expirada/revogada → volta ao login; 429 → aguarde.
// O portal DESCOBRE as filas em /queues (nunca lista fixa); cada endpoint devolvido só é chamado se for uma leitura
// do próprio BFF (/portal/v1/authority/<id>) — a sessão nunca vai para outro destino. A resposta é lida por
// ALLOWLIST: só os campos abaixo passam para a tela; campo extra do servidor é descartado.
export type PortalQueueMeta = { readonly id: string; readonly label: string; readonly endpoint: string };

export type PortalQueueItem = {
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly enteredAt: string | null;
  readonly yardName: string | null;
  readonly status: string;
};

export type PortalPresentationItem = {
  readonly presentationId: string;
  /** Sem o processo não há como abrir as fotos do reparo: a linha fica só de consulta. */
  readonly processId?: string;
  readonly vehiclePlate: string | null;
  readonly dueAt: string;
  readonly state: "OPEN" | "OVERDUE";
};

export type PortalPage<T> = { readonly items: readonly T[]; readonly total: number; readonly limit: number; readonly offset: number };

export type PortalDashboardEntry = PortalQueueMeta & { readonly count: number };

export type PageRequest = { readonly limit: number; readonly offset: number };

export type ReadOutcome<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "session_expired" }
  | { readonly kind: "notice_required" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

const READ_TIMEOUT_MS = 15_000;
const PORTAL_READ_ENDPOINT = /^\/portal\/v1\/authority\/[a-z][a-z-]{0,62}$/;

type PortalEndpoint = `/portal/v1/authority/${string}`;

export function isPortalReadEndpoint(endpoint: string): endpoint is PortalEndpoint {
  return PORTAL_READ_ENDPOINT.test(endpoint);
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function strOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function parseMeta(raw: unknown): PortalQueueMeta | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const label = str(raw.label);
  const endpoint = str(raw.endpoint);
  if (!id || !label || !endpoint || !isPortalReadEndpoint(endpoint)) return null;
  return { id, label, endpoint };
}

// Lista inteira ou nada: um item fora do contrato invalida a resposta (fail-closed — a tela mostra erro, nunca
// meia lista). Exceção: entrada de fila com endpoint fora do BFF é DESCARTADA (não vira aba nem recebe a sessão).
function parseList<T>(raw: unknown, parseItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const parsed = parseItem(item);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function parseQueues(raw: unknown): readonly PortalQueueMeta[] | null {
  if (!isObject(raw) || !Array.isArray(raw.queues)) return null;
  return raw.queues.map(parseMeta).filter((meta): meta is PortalQueueMeta => meta !== null);
}

function parseDashboard(raw: unknown): readonly PortalDashboardEntry[] | null {
  if (!isObject(raw) || !Array.isArray(raw.queues)) return null;
  const entries: PortalDashboardEntry[] = [];
  for (const item of raw.queues) {
    const meta = parseMeta(item);
    const total = isObject(item) ? count(item.count) : undefined;
    if (meta && total !== undefined) entries.push({ ...meta, count: total });
  }
  return entries;
}

function parsePage<T>(raw: unknown, parseItem: (item: unknown) => T | null): PortalPage<T> | null {
  if (!isObject(raw)) return null;
  const items = parseList(raw.items, parseItem);
  const total = count(raw.total);
  const limit = count(raw.limit);
  const offset = count(raw.offset);
  if (items === null || total === undefined || limit === undefined || offset === undefined) return null;
  return { items, total, limit, offset };
}

function parseQueueItem(raw: unknown): PortalQueueItem | null {
  if (!isObject(raw)) return null;
  const processId = str(raw.processId);
  const status = str(raw.status);
  const vehiclePlate = strOrNull(raw.vehiclePlate);
  const vehicleBrand = strOrNull(raw.vehicleBrand);
  const vehicleModel = strOrNull(raw.vehicleModel);
  const enteredAt = strOrNull(raw.enteredAt);
  const yardName = strOrNull(raw.yardName);
  if (
    !processId || !status || vehiclePlate === undefined || vehicleBrand === undefined ||
    vehicleModel === undefined || enteredAt === undefined || yardName === undefined
  ) {
    return null;
  }
  return { processId, vehiclePlate, vehicleBrand, vehicleModel, enteredAt, yardName, status };
}

function parsePresentationItem(raw: unknown): PortalPresentationItem | null {
  if (!isObject(raw)) return null;
  const presentationId = str(raw.presentationId);
  const processId = str(raw.processId);
  const vehiclePlate = strOrNull(raw.vehiclePlate);
  const dueAt = str(raw.dueAt);
  const state = raw.state === "OPEN" || raw.state === "OVERDUE" ? raw.state : undefined;
  if (!presentationId || vehiclePlate === undefined || !dueAt || !state) return null;
  return { presentationId, ...(processId ? { processId } : {}), vehiclePlate, dueAt, state };
}

async function readPortal<T>(
  session: string,
  endpoint: string,
  query: PageRequest | null,
  parse: (data: unknown) => T | null,
  filters: Readonly<Record<string, string>> = {},
): Promise<ReadOutcome<T>> {
  if (!isPortalReadEndpoint(endpoint)) return { kind: "error" };
  const url: PortalEndpoint = query ? `${endpoint}?${new URLSearchParams({ limit: String(query.limit), offset: String(query.offset), ...filters }).toString()}` : endpoint;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await callPortal(url, { headers: { authorization: `Bearer ${session}` }, signal: controller.signal });
    if (response.status === 200) {
      const body: unknown = await response.json();
      const value = parse(isObject(body) ? body.data : undefined);
      return value === null ? { kind: "error" } : { kind: "ok", value };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 403) {
      // O aviso de localização mudou com a sessão aberta: a tela volta ao aviso. Qualquer outra recusa é erro genérico.
      const body: unknown = await response.json();
      if (isObject(body) && isObject(body.error) && body.error.code === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    }
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
  }
}

// Sem unidade vinculada o servidor devolve { queues: [] } (falha fechada): a tela mostra "nenhuma fila".
export function listQueues(session: string): Promise<ReadOutcome<readonly PortalQueueMeta[]>> {
  return readPortal(session, "/portal/v1/authority/queues", null, parseQueues);
}

export function listQueue(session: string, endpoint: string, page: PageRequest): Promise<ReadOutcome<PortalPage<PortalQueueItem>>> {
  return readPortal(session, endpoint, page, (data) => parsePage(data, parseQueueItem));
}

/** `canUploadPhotos` só é verdadeiro quando o servidor afirma: sem a resposta, a tela não oferece fotos. */
export type PortalPresentationPage = PortalPage<PortalPresentationItem> & { readonly canUploadPhotos: boolean };

export function listPresentations(session: string, endpoint: string, page: PageRequest): Promise<ReadOutcome<PortalPresentationPage>> {
  return readPortal(session, endpoint, page, (data) => {
    const parsed = parsePage(data, parsePresentationItem);
    return parsed && { ...parsed, canUploadPhotos: isObject(data) && data.canUploadRepairPhotos === true };
  });
}

export function getDashboard(session: string, endpoint: string): Promise<ReadOutcome<readonly PortalDashboardEntry[]>> {
  return readPortal(session, endpoint, null, parseDashboard);
}

// B-LEG-M10-02b — chamados do órgão: GET /removals (lista com filtro por situação) e POST /removals/:callId/arrival-confirmation.
// A situação, a previsão e quem pode confirmar vêm prontos do servidor. Item fora do contrato derruba a lista; campo extra
// do servidor é descartado.
export const PORTAL_CALL_SITUATIONS = ["waiting", "on_the_way", "arrived", "closed"] as const;
export type PortalCallSituation = (typeof PORTAL_CALL_SITUATIONS)[number];

export type PortalCall = {
  readonly callId: string;
  readonly plate: string | null;
  readonly requestedAt: string;
  readonly cancelled: boolean;
  readonly situation: PortalCallSituation;
  readonly etaMinutes: number | null;
  readonly estimatedArrivalAt: string | null;
  readonly driverArrivedAt: string | null;
  readonly completedAt: string | null;
  readonly timeline: readonly { readonly status: string; readonly occurredAt: string }[];
  readonly confirmedAt: string | null;
  readonly canConfirm: boolean;
};

export type PortalCallsPage = PortalPage<PortalCall> & { readonly summary: Readonly<Record<PortalCallSituation, number>> };

function parseCallEvent(raw: unknown): { status: string; occurredAt: string } | null {
  if (!isObject(raw)) return null;
  const status = str(raw.status);
  const occurredAt = str(raw.occurredAt);
  return status && occurredAt ? { status, occurredAt } : null;
}

function parseCall(raw: unknown): PortalCall | null {
  if (!isObject(raw) || !isObject(raw.authorityArrival)) return null;
  const { dispatch, authorityArrival: arrival } = raw;
  if (dispatch !== null && !isObject(dispatch)) return null;
  const truck: Json = dispatch ?? { etaMinutes: null, estimatedArrivalAt: null, arrivedAt: null, completedAt: null };
  const callId = str(raw.callId);
  const plate = strOrNull(raw.plate);
  const requestedAt = str(raw.requestedAt);
  const callStatus = str(raw.callStatus);
  const situation = PORTAL_CALL_SITUATIONS.find((known) => known === raw.situation);
  const etaMinutes = truck.etaMinutes === null ? null : count(truck.etaMinutes);
  const estimatedArrivalAt = strOrNull(truck.estimatedArrivalAt);
  const driverArrivedAt = strOrNull(truck.arrivedAt);
  const completedAt = strOrNull(truck.completedAt);
  const timeline = parseList(raw.timeline, parseCallEvent);
  const confirmedAt = strOrNull(arrival.confirmedAt);
  if (
    !callId || plate === undefined || !requestedAt || !callStatus || !situation || etaMinutes === undefined ||
    estimatedArrivalAt === undefined || driverArrivedAt === undefined || completedAt === undefined || timeline === null ||
    confirmedAt === undefined || typeof arrival.canConfirm !== "boolean"
  ) {
    return null;
  }
  return {
    callId, plate, requestedAt, cancelled: callStatus === "CANCELLED", situation, etaMinutes, estimatedArrivalAt,
    driverArrivedAt, completedAt, timeline, confirmedAt, canConfirm: arrival.canConfirm,
  };
}

function parseCallsPage(raw: unknown): PortalCallsPage | null {
  const page = parsePage(raw, parseCall);
  if (page === null || !isObject(raw) || !isObject(raw.summary)) return null;
  const [waiting, on_the_way, arrived, closed] = PORTAL_CALL_SITUATIONS.map((situation) => count((raw.summary as Json)[situation]));
  if (waiting === undefined || on_the_way === undefined || arrived === undefined || closed === undefined) return null;
  return { ...page, summary: { waiting, on_the_way, arrived, closed } };
}

export function listRemovalCalls(session: string, page: PageRequest, situation: PortalCallSituation | null): Promise<ReadOutcome<PortalCallsPage>> {
  return readPortal(session, "/portal/v1/authority/removals", page, parseCallsPage, situation ? { situation } : {});
}

export type ConfirmArrivalOutcome =
  | { readonly kind: "confirmed"; readonly alreadyConfirmed: boolean; readonly confirmedAt: string }
  | { readonly kind: "refused"; readonly reason: "closed" | "no_truck" | "unavailable" }
  | { readonly kind: "session_expired" }
  | { readonly kind: "notice_required" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "error" };

// Sem corpo: quem confirma e a hora são do servidor. Só o 200 com a hora gravada é sucesso.
export async function confirmRemovalArrival(session: string, callId: string): Promise<ConfirmArrivalOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await callPortal(`/portal/v1/authority/removals/${encodeURIComponent(callId)}/arrival-confirmation`, {
      method: "POST",
      headers: { authorization: `Bearer ${session}` },
      signal: controller.signal,
    });
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "refused", reason: "unavailable" };
    if (response.status === 429) return { kind: "rate_limited" };
    const body: unknown = await response.json();
    if (!isObject(body)) return { kind: "error" };
    const error = isObject(body.error) ? body.error : {};
    if (response.status === 403 && error.code === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    if (response.status === 409 && error.reason === "call_cancelled") return { kind: "refused", reason: "closed" };
    if (response.status === 409 && error.reason === "call_not_dispatched") return { kind: "refused", reason: "no_truck" };
    if (response.status !== 200 || "error" in body || !isObject(body.data)) return { kind: "error" };
    const { callId: responseCallId, alreadyConfirmed, authorityArrival } = body.data;
    if (
      responseCallId !== callId.toLowerCase() || typeof alreadyConfirmed !== "boolean" ||
      !isObject(authorityArrival) || authorityArrival.confirmed !== true || authorityArrival.canConfirm !== false
    ) return { kind: "error" };
    const confirmedAt = str(authorityArrival.confirmedAt);
    if (!confirmedAt) return { kind: "error" };
    const instant = new Date(confirmedAt);
    if (!Number.isFinite(instant.getTime()) || instant.toISOString() !== confirmedAt) return { kind: "error" };
    return { kind: "confirmed", alreadyConfirmed, confirmedAt };
  } catch {
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
  }
}

// B-LEG-M13-05 — prestação mensal do órgão: o recorte, os quatro totais e a grade vêm do servidor; a tela só mostra.
export type MonthlyMode = "entry" | "exit" | "both";
export type MonthlyQuery = { readonly month: string; readonly dateMode: MonthlyMode; readonly previousAgreement?: boolean };
export type MonthlyRow = Readonly<Record<string, string | null>>;
export type MonthlyPage = {
  readonly items: readonly MonthlyRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly totals: { readonly collected: number; readonly released: number; readonly inYard: number; readonly receivedAmount: string };
  readonly partial: boolean;
};

const MONTHLY_PATH = "/portal/v1/authority/reports/monthly-information";

function monthlyParams(query: MonthlyQuery): URLSearchParams {
  const params = new URLSearchParams({ month: query.month, dateMode: query.dateMode });
  if (query.previousAgreement !== undefined) params.set("transferredFromPreviousAgreement", String(query.previousAgreement));
  return params;
}

function parseMonthly(raw: unknown): MonthlyPage | null {
  if (!isObject(raw) || !Array.isArray(raw.items) || !isObject(raw.totals)) return null;
  const items = parseList<MonthlyRow>(raw.items, (item) => isObject(item)
    ? Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeof value === "string" && value !== "" ? value : null]))
    : null);
  const total = count(raw.total);
  const limit = count(raw.limit);
  const offset = count(raw.offset);
  const collected = count(raw.totals.collected);
  const released = count(raw.totals.released);
  const inYard = count(raw.totals.inYard);
  const receivedAmount = str(raw.totals.receivedAmount);
  if (items === null || total === undefined || limit === undefined || offset === undefined) return null;
  if (collected === undefined || released === undefined || inYard === undefined || receivedAmount === undefined) return null;
  const coverage = isObject(raw.coverage) ? raw.coverage : {};
  return {
    items, total, limit, offset, totals: { collected, released, inYard, receivedAmount },
    partial: coverage.custodyPartial === true || coverage.receiptsPartial === true,
  };
}

export async function getMonthly(session: string, query: MonthlyQuery, page: PageRequest): Promise<ReadOutcome<MonthlyPage>> {
  const params = monthlyParams(query);
  params.set("limit", String(page.limit));
  params.set("offset", String(page.offset));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await callPortal(`${MONTHLY_PATH}?${params.toString()}`, { headers: { authorization: `Bearer ${session}` }, signal: controller.signal });
    if (response.status === 200) {
      const body: unknown = await response.json();
      const value = parseMonthly(isObject(body) ? body.data : undefined);
      return value === null ? { kind: "error" } : { kind: "ok", value };
    }
    return await monthlyRefusal(response);
  } catch {
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
  }
}
// B-J5 F3 — acompanhamento do PRÓPRIO pedido: GET /removals/:id/tracking. Sem contrato o servidor manda só a situação; com
// contrato, motorista, guincho, pátio, distância em linha reta e minutos estimados. A coordenada NÃO é lida: esta tela não
// tem mapa, então nada dela fica em memória. 404 = pedido de outra credencial (ou inexistente): sem acompanhamento.
export type TrackingView =
  | { readonly kind: "status_only"; readonly status: string; readonly terminal: boolean }
  | {
      readonly kind: "full";
      readonly status: string;
      readonly terminal: boolean;
      readonly driverLabel: string | null;
      readonly towVehicleLabel: string | null;
      readonly yardLabel: string | null;
      readonly hasPosition: boolean;
      readonly capturedAt: string | null;
      readonly isStale: boolean;
      readonly distanceLabel: string | null;
      readonly durationLabel: string | null;
    };

export type TrackingOutcome = ReadOutcome<TrackingView> | { readonly kind: "unavailable" };

function parseTracking(raw: unknown): TrackingView | null {
  if (!isObject(raw)) return null;
  const status = str(raw.status);
  if (!status || typeof raw.terminal !== "boolean") return null;
  if (!("position" in raw)) return { kind: "status_only", status, terminal: raw.terminal };
  const driverLabel = strOrNull(raw.driverLabel);
  const towVehicleLabel = strOrNull(raw.towVehicleLabel);
  const yardLabel = strOrNull(raw.yardLabel);
  const capturedAt = strOrNull(raw.capturedAt);
  if (driverLabel === undefined || towVehicleLabel === undefined || yardLabel === undefined || capturedAt === undefined || typeof raw.isStale !== "boolean") return null;
  const travel = isObject(raw.travel) ? raw.travel : null;
  return {
    kind: "full", status, terminal: raw.terminal, driverLabel, towVehicleLabel, yardLabel, capturedAt, isStale: raw.isStale,
    hasPosition: isObject(raw.position),
    distanceLabel: str(travel?.distanceLabel) ?? null,
    durationLabel: str(travel?.durationLabel) ?? null,
  };
}

export async function getRemovalTracking(session: string, callId: string): Promise<TrackingOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  try {
    const response = await callPortal(`/portal/v1/authority/removals/${encodeURIComponent(callId)}/tracking`, {
      headers: { authorization: `Bearer ${session}` },
      signal: controller.signal,
    });
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "unavailable" };
    if (response.status === 429) return { kind: "rate_limited" };
    const body: unknown = await response.json();
    if (response.status === 403 && isObject(body) && isObject(body.error) && body.error.code === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    const value = response.status === 200 && isObject(body) ? parseTracking(body.data) : null;
    return value === null ? { kind: "error" } : { kind: "ok", value };
  } catch {
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
  }
}

async function monthlyRefusal<T>(response: Response): Promise<ReadOutcome<T>> {
  if (response.status === 401) return { kind: "session_expired" };
  if (response.status === 429) return { kind: "rate_limited" };
  if (response.status === 403) {
    const body: unknown = await response.json().catch(() => null);
    if (isObject(body) && isObject(body.error) && body.error.code === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
  }
  return { kind: "error" };
}

const EXPORT_WAIT_MS = 3000;
const EXPORT_ATTEMPTS = 20;

/** 200 traz a planilha; 202 põe na fila e a tela consulta a cada 3 s, no máximo 20 vezes. */
export async function downloadMonthly(
  session: string,
  query: MonthlyQuery,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<ReadOutcome<Blob>> {
  const headers = { authorization: `Bearer ${session}` };
  try {
    let response = await callPortal(`${MONTHLY_PATH}/export?${monthlyParams(query).toString()}`, { headers });
    for (let attempt = 0; attempt <= EXPORT_ATTEMPTS; attempt += 1) {
      if (response.status === 200) return { kind: "ok", value: await response.blob() };
      if (response.status !== 202) return await monthlyRefusal(response);
      const body: unknown = await response.json();
      const jobId = isObject(body) && isObject(body.data) ? str(body.data.export_job_id) : undefined;
      if (!jobId || attempt === EXPORT_ATTEMPTS) break;
      await wait(EXPORT_WAIT_MS);
      response = await callPortal(`${MONTHLY_PATH}/exports/${encodeURIComponent(jobId)}`, { headers });
    }
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

// B-LEG-M09-04b (3B) — os pátios que a unidade desta credencial pode escolher. O servidor responde 401 tanto para a
// sessão que terminou quanto para a unidade sem pátio liberado; por isso esta leitura nunca derruba a sessão: a tela
// diz que não há lista e o envio do pedido (que também exige a sessão) decide.
export type PortalYard = { readonly id: string; readonly name: string };
export type PortalYards = {
  readonly items: readonly PortalYard[];
  readonly defaultYardId: string | null;
  /** Só é verdadeiro quando o servidor afirma: sem a resposta, a tela não oferece fotos. */
  readonly canUploadPhotos: boolean;
};

function parseYard(raw: unknown): PortalYard | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const name = str(raw.name);
  return id && name ? { id, name } : null;
}

function parseYards(raw: unknown): PortalYards | null {
  if (!isObject(raw)) return null;
  const items = parseList(raw.items, parseYard);
  const defaultYardId = strOrNull(raw.defaultYardId);
  if (items === null || defaultYardId === undefined) return null;
  return {
    items,
    defaultYardId: items.some((yard) => yard.id === defaultYardId) ? defaultYardId : null,
    canUploadPhotos: raw.canUploadPhotos === true,
  };
}

export function listRemovalYards(session: string): Promise<ReadOutcome<PortalYards>> {
  return readPortal(session, "/portal/v1/authority/yards", null, parseYards);
}

// O endereço de onde o aparelho está. A posição vai no corpo, só nesta chamada, e o servidor não a guarda. Sem endereço
// (desligado, teto do dia, provedor fora) a tela deixa digitar.
export type DevicePosition = { readonly latitude: number; readonly longitude: number };
export type AddressOutcome =
  | { readonly kind: "ok"; readonly address: string }
  | { readonly kind: "unavailable" | "session_expired" | "notice_required" };

export async function lookupAddress(session: string, position: DevicePosition): Promise<AddressOutcome> {
  try {
    const response = await callPortal("/portal/v1/authority/location/address", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session}` },
      body: JSON.stringify({ latitude: position.latitude, longitude: position.longitude }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 403 && (await errorCode(response)) === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    if (response.status !== 200) return { kind: "unavailable" };
    const body: unknown = await response.json();
    const address = isObject(body) && isObject(body.data) ? str(body.data.address) : undefined;
    return address ? { kind: "ok", address } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

// As fotos do pedido, uma por chamada, depois do pedido registrado. O reenvio usa o mesmo identificador e não duplica.
export type RemovalPhotoOutcome = { readonly kind: "stored" } | { readonly kind: "refused"; readonly message: string; readonly retry: boolean };

const PHOTO_TIMEOUT_MS = 60_000;

function photoRefusal(status: number, code: string): { readonly message: string; readonly retry: boolean } {
  if (status === 401) return { message: "Sua sessão expirou.", retry: false };
  if (status === 403 && code === "LOCATION_NOTICE_REQUIRED") return { message: "O aviso de localização mudou. Entre de novo.", retry: false };
  if (status === 403) return { message: "Sua credencial não permite enviar fotos.", retry: false };
  if (status === 404) return { message: "O pedido não aceita mais fotos.", retry: false };
  if (status === 413) return { message: "Foto grande demais.", retry: false };
  if (status === 415) return { message: "Formato não aceito. Use JPG ou PNG.", retry: false };
  if (code === "photo_limit_reached") return { message: "O pedido já tem quatro fotos.", retry: false };
  if (status === 422) return { message: "Foto recusada na checagem de segurança.", retry: false };
  return { message: "Não foi possível enviar.", retry: true };
}

export async function uploadRemovalPhoto(
  session: string, photoTargetRef: string, input: { readonly clientActionId: string; readonly file: File },
): Promise<RemovalPhotoOutcome> {
  try {
    const form = new FormData();
    form.append("photo_client_action_id", input.clientActionId);
    form.append("file", input.file);
    const response = await callPortal(`/portal/v1/authority/removals/${encodeURIComponent(photoTargetRef)}/photos`, {
      method: "POST",
      headers: { authorization: `Bearer ${session}` },
      body: form,
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
    });
    if (response.status === 200) return { kind: "stored" };
    return { kind: "refused", ...photoRefusal(response.status, await errorCode(response)) };
  } catch {
    return { kind: "refused", ...photoRefusal(0, "") };
  }
}

// B-RAP-REPARO-REAPRESENTACAO — fotos do reparo de uma reapresentação: listar, ver e enviar. Não há como apagar.
export type RepairPhoto = { readonly opaqueRef: string; readonly position: string; readonly capturedAt: string; readonly status: string; readonly rejectionReason: string | null };

export type RepairTarget = { readonly processId: string; readonly presentationId: string };

export type RepairListOutcome =
  | { readonly kind: "ok"; readonly photos: readonly RepairPhoto[]; readonly uploadAvailability: "allowed" | "forbidden" | "closed" }
  | { readonly kind: "session_expired" | "notice_required" | "rate_limited" | "not_found" | "error" };

export type RepairUploadOutcome =
  | { readonly kind: "created"; readonly photo: RepairPhoto }
  | { readonly kind: "session_expired" | "notice_required" | "forbidden" | "closed" | "not_found" }
  | { readonly kind: "refused"; readonly message: string };

function repairBase(target: RepairTarget): PortalEndpoint {
  return `/portal/v1/authority/presentations/${encodeURIComponent(target.processId)}/${encodeURIComponent(target.presentationId)}/repair-photos`;
}

function parseRepairPhoto(raw: unknown): RepairPhoto | null {
  if (!isObject(raw)) return null;
  const opaqueRef = str(raw.opaqueRef);
  const position = str(raw.position);
  const capturedAt = str(raw.capturedAt);
  const status = str(raw.status) || "stored";
  const rejectionReason = raw.rejectionReason == null ? null : (str(raw.rejectionReason) ?? null);
  return opaqueRef && position && capturedAt ? { opaqueRef, position, capturedAt, status, rejectionReason } : null;
}

async function errorCode(response: { json(): Promise<unknown> }): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  return isObject(body) && isObject(body.error) ? (str(body.error.code) ?? "") : "";
}

export async function listRepairPhotos(session: string, target: RepairTarget): Promise<RepairListOutcome> {
  try {
    const response = await callPortal(repairBase(target), {
      headers: { authorization: `Bearer ${session}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 200) {
      const body: unknown = await response.json();
      if (!isObject(body)) return { kind: "error" };
      const photos = parseList(body.data, parseRepairPhoto);
      if (photos === null) return { kind: "error" };
      const flag = body.uploadAvailability;
      return { kind: "ok", photos, uploadAvailability: flag === "allowed" || flag === "closed" ? flag : "forbidden" };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "not_found" };
    if (response.status === 429) return { kind: "rate_limited" };
    if (response.status === 403 && (await errorCode(response)) === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export async function downloadRepairPhoto(session: string, target: RepairTarget, opaqueRef: string): Promise<Blob | null> {
  try {
    const response = await callPortal(`${repairBase(target)}/${encodeURIComponent(opaqueRef)}`, {
      headers: { authorization: `Bearer ${session}` },
      signal: AbortSignal.timeout(30_000),
    });
    return response.status === 200 ? await response.blob() : null;
  } catch {
    return null;
  }
}

// Formato e tamanho quem decide é o servidor; aqui só se traduz a recusa para o que a pessoa pode fazer.
function refusal(status: number, code: string): string {
  if (status === 413) return "A foto é grande demais. Tire uma foto menor e envie de novo.";
  if (status === 415) return "Formato não aceito. Envie uma foto JPG, PNG ou WEBP.";
  if (status === 422) return "A foto foi recusada na checagem de segurança. Tire outra foto.";
  if (status === 429) return "Muitas tentativas em pouco tempo. Aguarde alguns minutos e envie de novo.";
  if (status === 503) return "A checagem de segurança está indisponível agora. Tente de novo em alguns minutos.";
  if (code === "IMPOUND_INSPECTION_REQUIRED") return "Este veículo ainda não tem a vistoria de entrada. Fale com a empresa do pátio.";
  if (status === 400) return "A foto não foi aceita. Escolha o arquivo de novo e envie.";
  return "Não foi possível enviar a foto. Confira a conexão e tente de novo.";
}

export async function uploadRepairPhoto(
  session: string,
  target: RepairTarget,
  input: { readonly position: string; readonly clientActionId: string; readonly file: File },
): Promise<RepairUploadOutcome> {
  try {
    const form = new FormData();
    form.append("position", input.position);
    form.append("clientActionId", input.clientActionId);
    form.append("file", input.file);
    const response = await callPortal(repairBase(target), {
      method: "POST",
      headers: { authorization: `Bearer ${session}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 201) {
      const body: unknown = await response.json();
      const photo = parseRepairPhoto(isObject(body) ? body.data : undefined);
      return photo ? { kind: "created", photo } : { kind: "refused", message: refusal(0, "") };
    }
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "not_found" };
    const code = await errorCode(response);
    if (response.status === 403) return { kind: code === "LOCATION_NOTICE_REQUIRED" ? "notice_required" : "forbidden" };
    if (code === "PRESENTATION_CLOSED" || code === "IMPOUND_REPAIR_PRESENTATION_CLOSED") return { kind: "closed" };
    return { kind: "refused", message: refusal(response.status, code) };
  } catch {
    return { kind: "refused", message: refusal(0, "") };
  }
}

// ── DOCUMENTOS DA CUSTÓDIA (B-LEG-M02-07A) ────────────────────────────────────────────────────────────────────────
// Enviar, listar e baixar os documentos do veículo em custódia. Quem decide o acesso é o servidor (só quem pediu a
// remoção vê); o portal manda só a sessão, o processo da linha, o tipo, a descrição e o arquivo. A lista é lida por
// ALLOWLIST e o endereço do download é montado aqui, dentro do próprio BFF (a sessão não vai para endereço devolvido).
export type CustodyDocument = {
  readonly id: string;
  readonly name: string;
  readonly documentType: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly status: string;
  readonly uploadedAt: string;
};

export type CustodyFailure = { readonly kind: "session_expired" | "notice_required" | "rate_limited" | "not_found" | "error" };
export type CustodyListOutcome = { readonly kind: "ok"; readonly value: readonly CustodyDocument[] } | CustodyFailure;
export type CustodyDownloadOutcome = { readonly kind: "ok"; readonly value: Blob } | CustodyFailure;
export type CustodyUploadOutcome =
  | { readonly kind: "created" | "already_uploaded" }
  | { readonly kind: "session_expired" | "notice_required" | "not_found" }
  | { readonly kind: "refused"; readonly message: string };

function custodyBase(processId: string): PortalEndpoint {
  return `/portal/v1/authority/custodies/${encodeURIComponent(processId)}/documents`;
}

function parseCustodyDocument(raw: unknown): CustodyDocument | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const fileName = str(raw.fileName);
  const documentType = str(raw.documentType);
  const status = str(raw.status);
  const uploadedAt = str(raw.uploadedAt);
  const sizeBytes = count(raw.sizeBytes);
  if (!id || !fileName || !documentType || !status || !uploadedAt || sizeBytes === undefined) return null;
  return { id, name: str(raw.name) || fileName, documentType, fileName, sizeBytes, status, uploadedAt };
}

async function custodyFailure(response: Response): Promise<CustodyFailure> {
  if (response.status === 401) return { kind: "session_expired" };
  if (response.status === 404) return { kind: "not_found" };
  if (response.status === 429) return { kind: "rate_limited" };
  if (response.status === 403 && (await errorCode(response)) === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
  return { kind: "error" };
}

export async function listCustodyDocuments(session: string, processId: string): Promise<CustodyListOutcome> {
  try {
    const response = await callPortal(custodyBase(processId), { headers: { authorization: `Bearer ${session}` } });
    if (response.status !== 200) return await custodyFailure(response);
    const body: unknown = await response.json();
    const value = parseList(isObject(body) ? body.data : undefined, parseCustodyDocument);
    return value === null ? { kind: "error" } : { kind: "ok", value };
  } catch {
    return { kind: "error" };
  }
}

export async function downloadCustodyDocument(session: string, processId: string, id: string): Promise<CustodyDownloadOutcome> {
  try {
    const response = await callPortal(`${custodyBase(processId)}/${encodeURIComponent(id)}/download`, { headers: { authorization: `Bearer ${session}` } });
    if (response.status !== 200) return await custodyFailure(response);
    return { kind: "ok", value: await response.blob() };
  } catch {
    return { kind: "error" };
  }
}

function custodyRefusal(status: number): string {
  if (status === 413) return "O arquivo é grande demais. Envie um arquivo menor.";
  if (status === 415) return "Formato não aceito. Envie um arquivo PDF, JPG, PNG ou WEBP.";
  if (status === 422) return "O documento foi recusado na checagem de segurança. Envie outro arquivo.";
  if (status === 429) return "Muitas tentativas em pouco tempo. Aguarde alguns minutos e envie de novo.";
  if (status === 503) return "A checagem de segurança está indisponível agora. Tente de novo em alguns minutos.";
  if (status === 400) return "O arquivo não foi aceito. Escolha o arquivo de novo e envie.";
  return "Não foi possível enviar o documento. Confira a conexão e tente de novo.";
}

export async function uploadCustodyDocument(
  session: string,
  processId: string,
  input: { readonly documentType: string; readonly description: string; readonly clientActionId: string; readonly file: File },
): Promise<CustodyUploadOutcome> {
  try {
    const form = new FormData();
    form.append("documentType", input.documentType);
    if (input.description) form.append("description", input.description);
    form.append("clientActionId", input.clientActionId);
    form.append("file", input.file);
    const response = await callPortal(custodyBase(processId), { method: "POST", headers: { authorization: `Bearer ${session}` }, body: form });
    if (response.status === 201) return { kind: "created" };
    // O mesmo envio já tinha chegado (a resposta se perdeu): o documento está lá, não entra duas vezes.
    if (response.status === 409) return { kind: "already_uploaded" };
    if (response.status === 401) return { kind: "session_expired" };
    if (response.status === 404) return { kind: "not_found" };
    if (response.status === 403 && (await errorCode(response)) === "LOCATION_NOTICE_REQUIRED") return { kind: "notice_required" };
    return { kind: "refused", message: custodyRefusal(response.status) };
  } catch {
    return { kind: "refused", message: custodyRefusal(0) };
  }
}
