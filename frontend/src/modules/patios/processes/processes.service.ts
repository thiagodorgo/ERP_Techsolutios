import { isMockMode } from "../../../config/env";
import { ApiError, apiBlobRequest, apiFormDataRequest, apiRequest } from "../../../services/api/client";
import {
  adaptLatestVehicleLookupSummary,
  adaptBranchOptionsResponse,
  adaptChecklistRunsResponse,
  adaptYardChecklistComparison,
  ChecklistRunContractError,
  selectCurrentYardExitRun,
  adaptCustodyHistoryResponse,
  adaptEntryChargePreviewResponse,
  adaptEventsResponse,
  adaptExitAggregatesResponse,
  adaptProcessExitActResponse,
  adaptInspectionCorrectionResponse,
  adaptInspectionDraftResponse,
  adaptInspectionResponse,
  adaptInspectionVersionsResponse,
  adaptInspectionPhotoHistoryResponse,
  adaptInspectionPhotoResponse,
  adaptProcessCreateResponse,
  adaptProcessDetailResponse,
  adaptProcessesResponse,
  adaptReceptionDocumentsResponse,
  adaptRepairPresentationPage,
  adaptVerifyResponse,
  adaptVehicleLookupPage,
  adaptOwnerLookupPage,
  adaptOwnerLookupResult,
  adaptVehicleLookupQuota,
  adaptVehicleLookupResult,
} from "./processes.adapter";
import type {
  EntrySuggestion,
  ChecklistRunSummaryItem,
  YardChecklistComparison,
  YardExitChecklistRun,
  HoldProcessInput,
  ReenterProcessInput,
  ReleaseProcessHoldInput,
  VoidProcessInput,
  CustodyEventItem,
  CustodyHistoryItem,
  EntryChargePreview,
  EntryChargePreviewParams,
  ExitAggregates,
  ExitQueue,
  CustodyDocumentOption,
  JudicialExitInput,
  OtherDestinationExitInput,
  ProcessExitAct,
  InspectionCorrectionField,
  InspectionCorrectionInput,
  InspectionCorrectionResult,
  InspectionVersionsData,
  InspectionDraftResult,
  InspectionView,
  InspectionPhotoHistoryItem,
  InspectionPhotoItem,
  InspectionPhotoStage,
  ProcessBranchOptions,
  ProcessCreatePayload,
  ProcessCreateResult,
  ProcessDetail,
  ProcessPartyDto,
  ProcessPartyInsight,
  PartyRegistrySearchResult,
  PersonGap,
  ProcessFiltersPreference,
  ReceptionDocuments,
  ReceptionDocumentType,
  RegisterProcessPartyBody,
  ProcessUpdatePayload,
  ProcessesApiContext,
  ProcessesData,
  ProcessesFilters,
  VerifyResult,
  OwnerLookupCall,
  OwnerLookupResult,
  VehicleLookupItem,
  VehicleLookupQuota,
} from "./processes.types";
import { adaptLegacyInspections, type LegacyInspection } from "./legacy-inspections.logic";
import { adaptLegacyMedia, type LegacyMedia } from "./legacy-media.logic";
import { adaptLegacyPhotos, type LegacyPhoto } from "./legacy-photos.logic";
import { YARD_TRANSFER_IN_TRANSIT_MESSAGE } from "./yard-transfer.messages";
import type { IssuingLetterhead } from "../../registry/branches/branches.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;
const PROCESS_PAGE_LIMIT = 100;
const PROCESS_MAX_PAGES = 50;

function dataArray<T>(response: unknown): T[] {
  if (typeof response !== "object" || response === null || !("data" in response)) return [];
  return Array.isArray(response.data) ? response.data as T[] : [];
}

export async function listProcessParties(context: ProcessesApiContext, processId: string): Promise<ProcessPartyDto[]> {
  if (isMockMode()) return [];
  return dataArray<ProcessPartyDto>(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/parties`, context));
}

export async function listProcessPartyInsights(context: ProcessesApiContext, processId: string): Promise<ProcessPartyInsight[]> {
  if (isMockMode()) return [];
  return dataArray<ProcessPartyInsight>(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/parties/insights`, context));
}

export async function registerProcessParty(context: ProcessesApiContext, processId: string, body: RegisterProcessPartyBody): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/parties`, { ...context, method: "POST", body });
}

export async function endProcessPartyRole(context: ProcessesApiContext, processId: string, roleId: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/parties/${encodeURIComponent(roleId)}/end`, { ...context, method: "POST" });
}

export async function correctProcessPartyAddress(context: ProcessesApiContext, partyId: string, address: { street: string; number: string; complement: string; neighborhood: string; city: string; state: string; postalCode: string; ibgeCode: string }): Promise<void> {
  await apiRequest<unknown>(`/parties/${encodeURIComponent(partyId)}/address`, {
    ...context, method: "PATCH", body: { street: address.street, number: address.number, complement: address.complement, neighborhood: address.neighborhood, city: address.city, state: address.state, postal_code: address.postalCode, ibge_code: address.ibgeCode, source: "operator" },
  });
}

export async function searchPartyRegistry(context: ProcessesApiContext, search: string): Promise<PartyRegistrySearchResult> {
  const response = await apiRequest<{ data?: PartyRegistrySearchResult }>("/parties/registry/search", {
    ...context,
    method: "POST",
    body: { search: search.trim(), page: 1, page_size: 25 },
  });
  return response.data ?? { rows: [], total: 0, page: 1, pageSize: 25 };
}

export async function getProcessFiltersPreference(context: ProcessesApiContext): Promise<ProcessFiltersPreference> {
  if (isMockMode()) return {};
  const response = await apiRequest<{ data?: ProcessFiltersPreference }>("/parties/process-filters/preferences", context);
  return response.data ?? {};
}

export async function saveProcessFiltersPreference(context: ProcessesApiContext, personGap: PersonGap | null): Promise<void> {
  await apiRequest<unknown>("/parties/process-filters/preferences", { ...context, method: "PUT", body: { person_gap: personGap } });
}

export async function downloadInspectionPhoto(context: ProcessesApiContext, downloadPath: string, signal: AbortSignal): Promise<Blob> {
  if (!/^\/api\/v1\/(impound-processes\/[^/?#]+\/(inspection\/photos\/[^/?#]+\/download|legacy-photos\/[^/?#]+\/file)|legacy-archive\/processes\/[^/?#]+\/media\/[^/?#]+\/file)$/.test(downloadPath)) {
    throw new Error("Foto de vistoria indisponível.");
  }
  const result = await apiBlobRequest(downloadPath.slice("/api/v1".length), { ...context, signal });
  return result.blob;
}

// B-LEILAO-ENVIO-E-RETORNO FA2 — fotos do sistema antigo presas ao processo. Mock → [] (nunca fabrica foto).
export async function listLegacyPhotos(context: ProcessesApiContext, processId: string): Promise<LegacyPhoto[]> {
  if (isMockMode()) return [];
  return adaptLegacyPhotos(await apiRequest<unknown>(`/impound-processes/${processId}/legacy-photos`, context));
}

// B-LEG-M02-15 15c — fotos e documentos da vistoria antiga do processo. Mock → vazio.
export async function listLegacyMedia(context: ProcessesApiContext, processId: string): Promise<LegacyMedia> {
  if (isMockMode()) return { pieces: [], counters: [] };
  return adaptLegacyMedia(await apiRequest<unknown>(`/legacy-archive/processes/${processId}/media`, context));
}

// B-LEG-M02-15 15c-b — vistorias antigas ligadas ao processo. Mock → vazio.
export async function listLegacyInspections(context: ProcessesApiContext, processId: string): Promise<LegacyInspection[]> {
  if (isMockMode()) return [];
  return adaptLegacyInspections(await apiRequest<unknown>(`/legacy-archive/processes/${processId}/inspections`, context));
}

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listProcessesFromApi(context: ProcessesApiContext, params: Partial<ProcessesFilters> = {}): Promise<ProcessesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/impound-processes${buildQuery(params)}`, context);
    return adaptProcessesResponse(response, "api");
  } catch (error) {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os processos de custódia.",
      ...(error instanceof ApiError ? { fallbackStatus: error.status } : {}),
    };
  }
}

// B-LEG-M01-04 (04b, E-M.3) — contagem de UMA consulta: a mesma lista com `limit=1`, lida pelo `pagination.total` do
// servidor. Nenhuma soma nem combinação de consultas na tela. Mock, erro ou negado → null (a tela mostra "—", nunca 0).
export async function countProcesses(context: ProcessesApiContext, params: Partial<ProcessesFilters>): Promise<number | null> {
  if (isMockMode()) return null;
  try {
    const response = await apiRequest<unknown>(`/impound-processes${buildQuery({ ...params, limit: 1, offset: 0, sortBy: undefined })}`, context);
    return serverTotal(response);
  } catch {
    return null;
  }
}

// Só o total que o servidor DEVOLVEU (`pagination.total`, na raiz ou em `data`); sem ele, null (nunca o tamanho da página).
function serverTotal(response: unknown): number | null {
  const root = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
  const data = typeof root.data === "object" && root.data !== null && !Array.isArray(root.data) ? (root.data as Record<string, unknown>) : {};
  const pagination = (root.pagination ?? data.pagination) as Record<string, unknown> | undefined;
  const total = typeof pagination === "object" && pagination !== null ? pagination.total : undefined;
  return typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : null;
}

// Processos de um pátio — usado no JOIN client-side do mapa (placa/status por currentProcessId). Mock → vazio.
export async function listProcessesByYard(context: ProcessesApiContext, yardId: string): Promise<ProcessesData["items"]> {
  if (isMockMode() || !yardId) return [];
  try {
    // O backend aceita limit de 1 a 100 (src/modules/impound/impound.validators.ts, parseLimit); acima disso é 400.
    // Pagina por offset até cobrir o total, com teto de páginas para nunca entrar em laço.
    const items: ProcessesData["items"] = [];
    for (let pageIndex = 0; pageIndex < PROCESS_MAX_PAGES; pageIndex += 1) {
      const query = new URLSearchParams({
        yard_id: yardId,
        limit: String(PROCESS_PAGE_LIMIT),
        offset: String(pageIndex * PROCESS_PAGE_LIMIT),
      });
      const response = await apiRequest<unknown>(`/impound-processes?${query.toString()}`, context);
      const page = adaptProcessesResponse(response, "api");
      items.push(...page.items);
      if (page.items.length < PROCESS_PAGE_LIMIT || items.length >= page.pagination.total) break;
    }
    return items;
  } catch {
    return [];
  }
}

export async function getProcess(context: ProcessesApiContext, processId: string): Promise<ProcessDetail | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}`, context);
  return adaptProcessDetailResponse(response);
}

export async function getIssuingLetterhead(context: ProcessesApiContext, processId: string): Promise<IssuingLetterhead> {
  const response = await apiRequest<{ readonly data: IssuingLetterhead }>(
    `/impound-processes/${encodeURIComponent(processId)}/issuing-letterhead`,
    context,
  );
  return response.data;
}

// B-LEG-M12-12b — a criação devolve o processo e os avisos da entrada (ex.: sem tarifa vigente).
export async function createProcess(context: ProcessesApiContext, payload: ProcessCreatePayload): Promise<ProcessCreateResult> {
  const response = await apiRequest<unknown>("/impound-processes", { ...context, method: "POST", body: buildProcessCreateBody(payload) });
  return adaptProcessCreateResponse(response);
}

// B-LEG-M12-12C — prévia dos itens de cobrança da entrada (o servidor resolve a tarifa; a tela só mostra e devolve o
// que mostrou). Mock → sem itens e sem diária (D-007: nada de valor inventado). Erro sobe para a tela decidir o estado.
export async function listEntryChargePreview(context: ProcessesApiContext, params: EntryChargePreviewParams): Promise<EntryChargePreview> {
  if (isMockMode()) return { currency: "BRL", items: [], daily: null, warnings: [] };
  const query = new URLSearchParams({ profile_id: params.profileId, yard_id: params.yardId });
  if (params.branchId) query.set("branch_id", params.branchId);
  if (params.vehicleTypeId) query.set("vehicle_type_id", params.vehicleTypeId);
  if (params.enteredAt) query.set("entered_at", params.enteredAt);
  const response = await apiRequest<unknown>(`/impound-processes/entry-charge-preview?${query.toString()}`, context);
  return adaptEntryChargePreviewResponse(response);
}

// B-LEG-M12-12b — setores e UOPs do recorte do usuário (modal de entrada e filtro da lista). Com pátio, vêm também
// as UOPs dele. Mock → listas vazias (D-007); erro sobe para a tela decidir o estado.
export async function listProcessBranchOptions(context: ProcessesApiContext, yardId?: string): Promise<ProcessBranchOptions> {
  if (isMockMode()) return { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null };
  const query = yardId ? `?${new URLSearchParams({ yard_id: yardId }).toString()}` : "";
  const response = await apiRequest<unknown>(`/impound-processes/branch-options${query}`, context);
  return adaptBranchOptionsResponse(response);
}

export async function updateProcess(context: ProcessesApiContext, processId: string, patch: ProcessUpdatePayload): Promise<ProcessDetail | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}`, {
    ...context,
    method: "PATCH",
    body: toProcessBody(patch),
  });
  return adaptProcessDetailResponse(response);
}

// Timeline de eventos (I2). Mock → vazio (D-007).
export async function listEvents(context: ProcessesApiContext, processId: string): Promise<CustodyEventItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/events`, context);
  return adaptEventsResponse(response);
}

// Verificação da cadeia (I2). Mock → null (sem selo fabricado).
export async function verifyChain(context: ProcessesApiContext, processId: string): Promise<VerifyResult | null> {
  if (isMockMode()) return null;
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/verify`, context);
  return adaptVerifyResponse(response);
}

// Vistoria de recepção (leitura). Mock → null; 404 IMPOUND_INSPECTION_NOT_FOUND → null (EmptyState honesto).
export async function getInspection(context: ProcessesApiContext, processId: string): Promise<InspectionView> {
  if (isMockMode()) return null;
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${processId}/inspection`, context);
    return adaptInspectionResponse(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// FP-6 — conferência dos documentos de entrada. Mock → null; o servidor decide quem confirma e a versão.
export async function getReceptionDocuments(context: ProcessesApiContext, processId: string): Promise<ReceptionDocuments | null> {
  if (isMockMode()) return null;
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/reception-documents`, context);
  return adaptReceptionDocumentsResponse(response);
}

export async function confirmReceptionDocuments(
  context: ProcessesApiContext,
  processId: string,
  input: { readonly version: number; readonly paper: readonly ReceptionDocumentType[] },
): Promise<ReceptionDocuments> {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/reception-documents/confirm`, { ...context, method: "POST", body: input });
  const result = adaptReceptionDocumentsResponse(response);
  if (!result) throw new Error("Resposta da conferência sem dados.");
  return result;
}

/** FP-7: recusa ou pendência do recebimento, só com o motivo. O estado do processo não muda. */
export async function recordReceptionPending(context: ProcessesApiContext, processId: string, reason: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/reception-pending`, { ...context, method: "POST", body: { reason } });
}

// F2 — o que o guincheiro respondeu no app. Só leitura: `suggestion: null` = não há vistoria concluída no app. Erros
// sobem como ApiError, para a tela separar "sem acesso" de falha.
export async function getEntrySuggestion(context: ProcessesApiContext, processId: string): Promise<EntrySuggestion | null> {
  const response = await apiRequest<{ readonly data?: { readonly suggestion?: EntrySuggestion | null } }>(
    `/impound-processes/${encodeURIComponent(processId)}/inspection/suggestion`,
    context,
  );
  return response?.data?.suggestion ?? null;
}

// B-FECHA-RECEPCAO-TELA (F1b) — rascunho e conclusão da vistoria de recepção (`impound:inspect`; o servidor confere de
// novo). O corpo leva só os campos que mudaram e a revisão que a tela leu. Erros sobem como ApiError.
export async function saveInspection(
  context: ProcessesApiContext,
  processId: string,
  changes: Readonly<Record<string, string>>,
  expectedDraftRevision?: string,
): Promise<InspectionDraftResult> {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/inspection`, {
    ...context,
    method: "PUT",
    body: { ...changes, ...(expectedDraftRevision ? { expected_draft_revision: expectedDraftRevision } : {}) },
  });
  return requireInspectionDraft(response);
}

export async function completeInspection(context: ProcessesApiContext, processId: string): Promise<InspectionDraftResult> {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/inspection/complete`, { ...context, method: "POST" });
  return requireInspectionDraft(response);
}

function requireInspectionDraft(response: unknown): InspectionDraftResult {
  const result = adaptInspectionDraftResponse(response);
  if (!result) throw new Error("Resposta da vistoria sem dados.");
  return result;
}

export async function uploadInspectionPhoto(
  context: ProcessesApiContext,
  processId: string,
  stage: InspectionPhotoStage,
  position: string,
  file: File,
  presentationId?: string,
  // B-FECHA-RECEPCAO-TELA — chave de reenvio: a mesma foto mandada de novo depois de uma resposta perdida não entra duas vezes.
  clientActionId?: string,
): Promise<InspectionPhotoItem | null> {
  const body = new FormData();
  body.append("stage", stage);
  body.append("position", position);
  if (presentationId) body.append("presentation_id", presentationId);
  if (clientActionId) body.append("client_action_id", clientActionId);
  body.append("file", file);
  const response = await apiFormDataRequest<unknown>(`/impound-processes/${processId}/inspection/photos`, {
    ...context,
    method: "POST",
    body,
  });
  return adaptInspectionPhotoResponse(response);
}

// B-LEG-M02-08 (#722, na main): foto de Reparos só entra numa obrigação de reapresentação ABERTA. A leitura
// disponível é a lista do tenant (sem filtro por processo), paginada no mesmo padrão de listProcessesByYard.
// "Aberta" espelha o serviço: nem presentedAt nem voidedAt — o prazo vencido (OVERDUE) continua aberto.
export async function findOpenRepairPresentationId(context: ProcessesApiContext, processId: string): Promise<string | null> {
  if (isMockMode() || !processId) return null;
  let seen = 0;
  for (let pageIndex = 0; pageIndex < PROCESS_MAX_PAGES; pageIndex += 1) {
    const query = new URLSearchParams({
      page: String(pageIndex + 1),
      page_size: String(PROCESS_PAGE_LIMIT),
    });
    const response = await apiRequest<unknown>(`/impound-presentations?${query.toString()}`, context);
    const page = adaptRepairPresentationPage(response);
    const match = page.items.find((item) => item.processId === processId && item.open);
    if (match) return match.id;
    seen += page.items.length;
    if (page.items.length < PROCESS_PAGE_LIMIT || seen >= page.total) break;
  }
  return null;
}

export async function invalidateInspectionPhoto(
  context: ProcessesApiContext,
  processId: string,
  photoId: string,
  reason: string,
): Promise<InspectionPhotoHistoryItem | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/inspection/photos/${photoId}/invalidate`, {
    ...context,
    method: "POST",
    body: { reason },
  });
  return adaptInspectionPhotoHistoryResponse([readDataEnvelope(response)])[0] ?? null;
}

export async function listInspectionPhotoHistory(
  context: ProcessesApiContext,
  processId: string,
): Promise<InspectionPhotoHistoryItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/inspection/photos/history`, context);
  return adaptInspectionPhotoHistoryResponse(response);
}

function readDataEnvelope(response: unknown): unknown {
  if (!response || typeof response !== "object" || Array.isArray(response)) return response;
  return "data" in response ? (response as { data?: unknown }).data : response;
}

// Ω-VID PR-08 — Checklist do Guincho vinculado ao processo (aba do dossiê). GET /impound-processes/:id/checklist-runs
// sob guarda DUPLA no backend (impound:read + checklist_runs:read); o endpoint devolve o resumo ESTREITO {items}.
// Mock → []; erros (403 denied / outros) sobem para o hook decidir o estado. Consome o AUTO-link criado no PR-05.
export async function listProcessChecklistRuns(context: ProcessesApiContext, processId: string): Promise<ChecklistRunSummaryItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/checklist-runs`, context);
  return adaptChecklistRunsResponse(response);
}

export async function getYardChecklistComparison(
  context: ProcessesApiContext,
  processId: string,
): Promise<YardChecklistComparison> {
  if (isMockMode()) throw new ChecklistRunContractError("comparação das vistorias indisponível");
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/yard-checklist-comparison`, context);
  return adaptYardChecklistComparison(response);
}

/** Reutiliza a saída vigente. O POST exclusivo de saída barra uma nova criação se já houver vistoria vinculada. */
export async function createYardExitChecklistRun(
  context: ProcessesApiContext,
  processId: string,
): Promise<YardExitChecklistRun> {
  if (isMockMode()) throw new ChecklistRunContractError("vistoria de saída indisponível");
  const path = `/impound-processes/${encodeURIComponent(processId)}/checklist-runs`;
  const options = { ...context, authScope: {} };
  const readCurrent = async () => selectCurrentYardExitRun(await apiRequest<unknown>(path, options), processId);
  const current = await readCurrent();
  if (current) return { kind: "existing", runId: current.id, status: current.status };

  try {
    const data = await apiRequest<{ data?: {
      id?: unknown;
      phase?: unknown;
      status?: unknown;
      relatedEntityId?: unknown;
      relatedEntityType?: unknown;
    } }>(`/impound-processes/${encodeURIComponent(processId)}/yard-exit-checklist`, { ...options, method: "POST", expectedStatus: 201, retryOnUnauthorized: false });
    const run = data?.data;
    if (typeof run?.id !== "string" || !run.id.trim() || run.phase !== "exit" || run.status !== "in_progress" ||
        run.relatedEntityType !== "impound_process" ||
        typeof run.relatedEntityId !== "string" || run.relatedEntityId.toLowerCase() !== processId.toLowerCase()) {
      throw new ChecklistRunContractError("resposta da criação da vistoria de saída inválida");
    }
    return { kind: "created", runId: run.id, status: run.status };
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409 && error.reason === "yard_checklist_already_active")) throw error;

    const latest = await readCurrent();
    if (!latest) throw error;
    return { kind: "existing", runId: latest.id, status: latest.status };
  }
}

// B-LEG-M02-10 fatia 10d — versões da vistoria de recepção (contrato §3.6.4, `impound:read`). Mock → sem versão (D-007,
// nada fabricado); 404 `inspection_not_found` (processo sem vistoria) → lista vazia honesta; o resto sobe para o hook.
export async function listInspectionVersions(context: ProcessesApiContext, processId: string): Promise<InspectionVersionsData> {
  if (isMockMode()) return { currentVersion: 1, items: [] };
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${processId}/inspection/versions`, context);
    return adaptInspectionVersionsResponse(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { currentVersion: 1, items: [] };
    throw error;
  }
}

// O corpo do POST em snake_case, só com os campos que mudaram (ausente mantém; `null` limpa) — o servidor recusa corpo
// sem campo do laudo (`inspection_correction_empty`) e nunca recebe placa, lacre, organização ou autor daqui.
const CORRECTION_BODY_KEYS: Readonly<Record<InspectionCorrectionField, string>> = {
  agentName: "agent_name",
  odometerKm: "odometer_km",
  tiresState: "tires_state",
  bodyworkState: "bodywork_state",
  paintState: "paint_state",
  internalObjects: "internal_objects",
  missingEquipment: "missing_equipment",
  observations: "observations",
};

export function buildInspectionCorrectionBody(input: InspectionCorrectionInput): Record<string, unknown> {
  const body: Record<string, unknown> = { reason: input.reason.trim(), expected_version: input.expectedVersion };
  for (const [field, key] of Object.entries(CORRECTION_BODY_KEYS) as [InspectionCorrectionField, string][]) {
    if (!(field in input.changes)) continue;
    const value = input.changes[field];
    body[key] = value === null || value === undefined || value.trim() === "" ? null : value.trim();
  }
  return body;
}

// B-LEG-M02-10 fatia 10d — correção da vistoria concluída (`impound:inspect`, gestão e admins; o backend confere de novo).
// Erros sobem como ApiError (o `reason` estável decide a mensagem na tela: 409 `inspection_version_stale` preserva o
// formulário). No mock não há vistoria para corrigir: recusa honesta, nada inventado.
export async function correctInspection(context: ProcessesApiContext, processId: string, input: InspectionCorrectionInput): Promise<InspectionCorrectionResult> {
  if (isMockMode()) throw new ApiError(404, "Recurso não encontrado.", "IMPOUND_NOT_FOUND", "inspection_not_found");
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/inspection/versions`, {
    ...context,
    method: "POST",
    body: buildInspectionCorrectionBody(input),
  });
  return adaptInspectionCorrectionResponse(response);
}

function serializeEvaluationChanges(changes: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(changes).map(([field, value]): [string, string | number | boolean | null] => {
    if (value === "") return [field, null];
    if (field === "door_count" || field === "manufacture_year") return [field, Number(value)];
    if (field === "has_key") return [field, value === "true"];
    return [field, value];
  }));
}

// B-LEG-M02-13b — Ficha de Avaliação de uma vistoria CONCLUÍDA: correção por versão nova, só com os campos mexidos.
export async function correctEvaluationSheet(
  context: ProcessesApiContext,
  processId: string,
  input: { readonly reason: string; readonly expectedVersion: number; readonly changes: Readonly<Record<string, string>> },
): Promise<void> {
  if (isMockMode()) throw new ApiError(404, "Recurso não encontrado.", "IMPOUND_NOT_FOUND", "inspection_not_found");
  await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/inspection/versions`, {
    ...context,
    method: "POST",
    body: { ...serializeEvaluationChanges(input.changes), reason: input.reason, expected_version: input.expectedVersion },
  });
}

// Ω-VID PR-09 — Histórico de Custódias: os outros processos do MESMO veículo (identidade). GET /impound-processes/
// :id/custody-history sob impound:read (mesma do dossiê). Mock → []; erros sobem para o hook decidir o estado.
export async function listCustodyHistory(context: ProcessesApiContext, processId: string): Promise<CustodyHistoryItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/custody-history`, context);
  return adaptCustodyHistoryResponse(response);
}

// Movimentação de vaga (I1 atômico no backend). allocate/vacate/move → impound:allocate; a UI delega ao 409/422.
export async function allocateSpot(context: ProcessesApiContext, processId: string, spotId: string): Promise<ProcessDetail | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/spot`, { ...context, method: "POST", body: { spot_id: spotId } });
  return adaptProcessDetailResponse(response);
}

export async function vacateSpot(context: ProcessesApiContext, processId: string, spotId: string): Promise<ProcessDetail | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/spot`, { ...context, method: "DELETE", body: { spot_id: spotId } });
  return adaptProcessDetailResponse(response);
}

// move cobre intra-pátio (SPOT_MOVED) e cross-pátio (YARD_TRANSFER) — o backend classifica pelo destino.
export async function moveSpot(context: ProcessesApiContext, processId: string, fromSpotId: string, toSpotId: string): Promise<ProcessDetail | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${processId}/spot/move`, {
    ...context,
    method: "POST",
    body: { from_spot_id: fromSpotId, to_spot_id: toSpotId },
  });
  return adaptProcessDetailResponse(response);
}

// Corpo em snake_case (contrato REST do backend — impound.service.ts create). Só campos preenchidos. Exportada para o
// teste de contrato da tela (B-LEG-M12-12b).
export function buildProcessCreateBody(payload: ProcessCreatePayload): Record<string, unknown> {
  const body: Record<string, unknown> = {
    profile_id: payload.profileId,
    origin_authority: payload.originAuthority.trim(),
  };
  // B-GRV-PROCESSO-ENTRADA-REENVIO — com a chave, o reenvio devolve o mesmo processo; e a tela pede o aviso de placa aberta.
  if (payload.actionId) Object.assign(body, { client_action_id: payload.actionId, warn_open_process: true });
  if (payload.confirmOpenProcess) body.confirm_open_process = true;
  if (payload.yardId) body.yard_id = payload.yardId;
  if (payload.branchId) body.branch_id = payload.branchId;
  if (payload.uopId) body.uop_id = payload.uopId;
  if (payload.supplierId) body.supplier_id = payload.supplierId;
  if (payload.towDriverId) body.tow_driver_id = payload.towDriverId;
  if (payload.authorityCredentialId) body.authority_credential_id = payload.authorityCredentialId;
  const removal = {
    sealNumber: "seal_number",
    engineNumber: "engine_number",
    removalCalledTime: "removal_called_time",
    removalArrivalTime: "removal_arrival_time",
    removalOriginCity: "removal_origin_city",
    removalDestinationCity: "removal_destination_city",
  } as const;
  for (const [key, alias] of Object.entries(removal) as Array<[keyof typeof removal, string]>) {
    const value = payload[key]?.trim();
    if (value) body[alias] = value;
  }
  const distance = payload.removalDistanceKm?.trim().replace(",", ".");
  if (distance) body.removal_distance_km = distance;
  if (payload.vehicleUnidentified) {
    body.vehicle_unidentified = true;
    if (payload.unidentifiedReason?.trim()) body.unidentified_reason = payload.unidentifiedReason.trim();
  }
  // A placa vai sempre (no bem não identificado, a do registro).
  if (payload.vehiclePlate?.trim()) body.vehicle_plate = payload.vehiclePlate.trim();
  if (!payload.vehicleUnidentified) {
    if (payload.vehicleChassis?.trim()) body.vehicle_chassis = payload.vehicleChassis.trim();
    if (payload.vehicleRenavam?.trim()) body.vehicle_renavam = payload.vehicleRenavam.trim();
  }
  if (payload.vehicleBrand?.trim()) body.vehicle_brand = payload.vehicleBrand.trim();
  if (payload.vehicleModel?.trim()) body.vehicle_model = payload.vehicleModel.trim();
  if (payload.vehicleColor?.trim()) body.vehicle_color = payload.vehicleColor.trim();
  if (typeof payload.vehicleYear === "number" && Number.isFinite(payload.vehicleYear)) body.vehicle_year = payload.vehicleYear;
  if (payload.vehicleTypeId) body.vehicle_type_id = payload.vehicleTypeId;
  if (payload.removalDocumentNumber?.trim()) body.removal_document_number = payload.removalDocumentNumber.trim();
  if (payload.driverName?.trim()) body.driver_name = payload.driverName.trim();
  if (payload.ownerName?.trim()) body.owner_name = payload.ownerName.trim();
  if (payload.ownerAddress) {
    const aliases = { postalCode: "owner_postal_code", street: "owner_street", number: "owner_number", complement: "owner_complement", neighborhood: "owner_neighborhood", city: "owner_city", state: "owner_state", ibge: "owner_ibge" } as const;
    for (const [key, alias] of Object.entries(aliases) as Array<[keyof typeof aliases, string]>) {
      const value = payload.ownerAddress[key];
      if (value === undefined) continue;
      body[alias] = typeof value === "string" && value.trim() ? value.trim() : value;
    }
  }
  if (payload.originAgentName?.trim()) body.origin_agent_name = payload.originAgentName.trim();
  if (payload.authorityCaseNumber?.trim()) body.authority_case_number = payload.authorityCaseNumber.trim();
  if (payload.incidentReportNumber?.trim()) body.incident_report_number = payload.incidentReportNumber.trim();
  if (payload.legalBasis?.trim()) body.legal_basis = payload.legalBasis.trim();
  // B-LEG-M12-12C — data de entrada informada, motivo (outro dia) e os itens confirmados, com a tarifa e o valor da prévia.
  if (payload.enteredAt?.trim()) body.entered_at = payload.enteredAt.trim();
  if (payload.entryDateReason?.trim()) body.entry_date_reason = payload.entryDateReason.trim();
  if (payload.chargeItems && payload.chargeItems.length > 0) {
    body.charge_items = payload.chargeItems.map((item) => ({
      source: item.source,
      kind: item.kind,
      tariff_id: item.tariffId,
      service_catalog_id: item.serviceCatalogId,
      quantity: item.quantity,
      unit_amount: item.unitAmount,
      currency: item.currency,
    }));
  }
  return body;
}

export function toProcessBody(payload: ProcessUpdatePayload): Record<string, unknown> {
  const aliases: ReadonlyArray<readonly [keyof ProcessUpdatePayload, string]> = [
    ["vehiclePlate", "vehicle_plate"], ["vehicleChassis", "vehicle_chassis"],
    ["vehicleRenavam", "vehicle_renavam"], ["vehicleBrand", "vehicle_brand"],
    ["vehicleModel", "vehicle_model"], ["vehicleColor", "vehicle_color"],
    ["vehicleYear", "vehicle_year"], ["vehicleTypeId", "vehicle_type_id"],
    ["removalDocumentNumber", "removal_document_number"], ["driverName", "driver_name"],
    ["ownerName", "owner_name"], ["enteredAt", "entered_at"], ["entryDateReason", "entry_date_reason"],
    ["originAgentName", "origin_agent_name"], ["authorityCaseNumber", "authority_case_number"],
    ["incidentReportNumber", "incident_report_number"], ["legalBasis", "legal_basis"],
    ["financialInstitutionId", "financial_institution_id"],
    ["supplierId", "supplier_id"], ["towDriverId", "tow_driver_id"], ["authorityCredentialId", "authority_credential_id"],
  ];
  const body = Object.fromEntries(aliases.filter(([key]) => payload[key] !== undefined).map(([key, alias]) => [alias, payload[key]]));
  if (payload.ownerAddress) {
    const addressAliases = { postalCode: "owner_postal_code", street: "owner_street", number: "owner_number", complement: "owner_complement", neighborhood: "owner_neighborhood", city: "owner_city", state: "owner_state", ibge: "owner_ibge" } as const;
    for (const [key, alias] of Object.entries(addressAliases) as Array<[keyof typeof addressAliases, string]>) {
      const value = payload.ownerAddress[key];
      if (value === undefined) continue;
      body[alias] = typeof value === "string" && value.trim() ? value.trim() : value;
    }
  }
  return body;
}

// Exportada para o teste de contrato da tela (a página 2 tem de chegar ao servidor como offset; a ordenação também).
export function buildQuery(params: Partial<ProcessesFilters>): string {
  const query = new URLSearchParams();
  if (params.personGap) query.set("person_gap", params.personGap);
  if (params.status && params.status !== "all") query.set("status", params.status);
  if (params.queue && params.queue !== "all") query.set("queue", params.queue);
  if (params.yardId?.trim()) query.set("yard_id", params.yardId.trim());
  if (params.branchId?.trim()) query.set("branch_id", params.branchId.trim());
  if (params.uopId?.trim()) query.set("uop_id", params.uopId.trim());
  if (params.supplierId) query.set("supplier_id", params.supplierId);
  if (params.towDriverId) query.set("tow_driver_id", params.towDriverId);
  if (params.vehicleTypeId?.trim()) query.set("vehicle_type_id", params.vehicleTypeId.trim());
  if (params.financialInstitutionId?.trim()) query.set("financial_institution_id", params.financialInstitutionId.trim());
  if (params.financed !== undefined) query.set("financed", String(params.financed));
  const plate = params.plate?.trim();
  if (plate) query.set("plate", plate);
  const search = params.search?.trim();
  if (search) query.set("search", search);
  const authority = params.authority?.trim();
  if (authority) query.set("authority", authority);
  if (params.periodStart?.trim()) query.set("period_start", params.periodStart.trim());
  if (params.periodEnd?.trim()) query.set("period_end", params.periodEnd.trim());
  // B-LEG-M01-04 (04b) — campo de data do período (entrada/saída) e filtro de restrição ativa (um tipo ou ANY).
  if (params.nfseSituation) query.set("nfse_situation", params.nfseSituation);
  if (params.periodField) query.set("period_field", params.periodField);
  if (params.restrictionType) query.set("restriction_type", params.restrictionType);
  if (params.missingRequiredEntryPhotos === true) query.set("missing_required_entry_photos", "true");
  // B-LEG-M01-01 (fatia 01c) — filtros das filas de saída (o servidor recusa sem fila R/O).
  if (params.exitKind) query.set("kind", params.exitKind);
  if (params.destinationType) query.set("destination_type", params.destinationType);
  if (typeof params.yardDaysMin === "number" && Number.isFinite(params.yardDaysMin)) query.set("yard_days_min", String(params.yardDaysMin));
  if (params.termPending) query.set("term_pending", "true");
  if (typeof params.yardDaysMax === "number" && Number.isFinite(params.yardDaysMax)) query.set("yard_days_max", String(params.yardDaysMax));
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (Number.isFinite(params.offset) && (params.offset ?? 0) > 0) query.set("offset", String(params.offset));
  if (params.sortBy) {
    query.set("sort_by", params.sortBy);
    query.set("sort_dir", params.sortDir === "desc" ? "desc" : "asc");
  }
  return query.size ? `?${query.toString()}` : "";
}

// B-LEG-M01-13 (fatia 13b) — consulta externa do veículo (rotas da 13a1, `parties:external_lookup`). Leitura do saldo do
// ator, do histórico do processo e a consulta paga. Mock → nada inventado (D-007): saldo nulo e histórico vazio; o
// POST nunca é dublado. Erros sobem como `ApiError` (status + reason) para o painel dizer o que aconteceu.
const VEHICLE_LOOKUP_PAGE_LIMIT = 100;

export async function getExternalLookupQuota(context: ProcessesApiContext): Promise<VehicleLookupQuota | null> {
  if (isMockMode()) return null;
  return adaptVehicleLookupQuota(await apiRequest<unknown>("/parties/external-lookups/me", context));
}

export async function listVehicleLookups(context: ProcessesApiContext, processId: string): Promise<VehicleLookupItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/external-vehicle-lookups?limit=${VEHICLE_LOOKUP_PAGE_LIMIT}`, context);
  return adaptVehicleLookupPage(response).items;
}

export async function getLatestVehicleLookupSummary(context: ProcessesApiContext, processId: string, signal: AbortSignal) {
  if (isMockMode()) return null;
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/external-vehicle-lookups?limit=1`, { ...context, signal });
  return adaptLatestVehicleLookupSummary(response);
}

export async function runVehicleLookup(context: ProcessesApiContext, processId: string, clientActionId: string): Promise<VehicleLookupItem | null> {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/external-vehicle-lookup`, {
    ...context,
    method: "POST",
    body: { client_action_id: clientActionId },
  });
  return adaptVehicleLookupResult(response);
}

// B-LEG-M08-10b (10b2) — proprietário pela placa do processo. Mock → histórico vazio e nada de POST dublado. A consulta é
// paga: o POST não tem repetição automática (quem chama pede a confirmação da pessoa).
export async function listExternalOwnerLookups(context: ProcessesApiContext, processId: string): Promise<{ readonly items: OwnerLookupCall[]; readonly nextCursor: string | null }> {
  if (isMockMode()) return { items: [], nextCursor: null };
  return adaptOwnerLookupPage(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/external-owner-lookups?limit=${VEHICLE_LOOKUP_PAGE_LIMIT}`, context));
}

export async function lookupExternalOwner(context: ProcessesApiContext, processId: string): Promise<OwnerLookupResult | null> {
  return adaptOwnerLookupResult(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/external-owner-lookup`, { ...context, method: "POST" }));
}

// ─────────────── B-LEG-M01-01 (fatia 01c) — filas de saída e registro do ato de saída ───────────────

/** Erro do registro de saída: guarda o status e o `reason` do servidor; a tela traduz, nunca mostra o corpo cru. */
export class ProcessExitError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(processExitErrorMessage(reason, status));
    this.name = "ProcessExitError";
  }
}

const EXIT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  charges_missing: "As diárias ainda não foram calculadas. Calcule o débito na ficha e tente de novo.",
  no_charges_posted: "O processo ainda não tem cobrança lançada. Calcule o débito na ficha e tente de novo.",
  exit_blocked_by_renajud: "Veículo com Renajud ativo não pode sair do pátio. Encerre a restrição em Restrições legais, na ficha do veículo, ou registre a saída por ordem judicial.",
  debt_not_calculated: "O débito ainda não foi calculado. A ordem judicial dispensa o pagamento, não o cálculo.",
  exit_authorization_required: "Só quem autoriza saídas pode registrar esta saída. Peça ao Supervisor ou ao Gestor de unidade.",
  repair_uses_release_flow: "Para reparo, use a saída para reparo da liberação, com autorização e data de volta.",
  yard_transfer_unavailable: "O veículo continua neste pátio. Para mudar de pátio, use Registrar saída, Outro pátio da empresa.",
  yard_transfer_in_transit: YARD_TRANSFER_IN_TRANSIT_MESSAGE,
  yard_transfer_lot_active: "O veículo está num lote de leilão. Retire o lote antes de trocar de pátio.",
  yard_transfer_closed: "Esta troca já foi encerrada.",
  yard_transfer_forbidden: "Você não trabalha no pátio desta troca. Peça a quem trabalha nele.",
  plate_confirmation_required: "Confira a placa antes de confirmar a chegada.",
  arrival_confirmation_required: "Confira a placa e a vaga indicadas antes de confirmar a chegada.",
  yard_transfer_arrival_changed: "Os dados da chegada mudaram. Confira a placa e a vaga atualizadas.",
  cancel_reason_required: "Escreva o motivo do cancelamento, com pelo menos 5 letras.",
  spot_not_free: "Esta vaga acabou de ser ocupada. Escolha outra.",
  destination_yard_not_found: "O pátio de destino não está disponível. Escolha outro.",
  destination_yard_invalid: "Escolha um pátio diferente do atual.",
  destination_spot_not_found: "A vaga de destino não foi encontrada. Escolha outra.",
  destination_spot_yard_mismatch: "A vaga escolhida não é do pátio de destino. Escolha outra.",
  concurrent_custody_append: "Outra pessoa mexeu neste veículo agora. Nada foi gravado; tente de novo.",
  release_document_required: "Anexe ao veículo o ofício ou o mandado que autoriza a saída.",
  judicial_order_document_required: "Anexe o mandado da ordem judicial deste veículo, guardado e não apagado.",
  authority_reference_required: "Informe o número do documento que autoriza a saída.",
  exit_document_kind_mismatch: "O documento não combina com o destino: furto exige boletim, e boletim só vale para furto.",
  order_issuer_required: "Informe quem mandou liberar e o órgão.",
  police_report_station_required: "Informe a delegacia do boletim.",
  police_report_is_seizure_number: "Este número é o da apreensão do veículo. Informe o número do boletim do furto.",
  release_second_person_required: "Quem conferiu o sistema antigo precisa de outra pessoa para autorizar, ou de um motivo escrito.",
  exit_debts_unsettled: "Há valor a pagar. Confira o extrato do veículo; receba no caixa e repita a saída.",
  exit_no_charges_posted: "O veículo ainda não tem nenhuma cobrança lançada. Lance a cobrança e repita a saída.",
  confirmed_debt_amount_invalid: "O valor do débito conferido não é válido. Recarregue a tela e confirme de novo.",
  exit_debt_changed: "O valor do débito mudou depois da sua conferência. Confira o valor novo e confirme outra vez.",
};

export function processExitErrorMessage(reason: string | null, status: number): string {
  if (reason && EXIT_ERROR_MESSAGES[reason]) return EXIT_ERROR_MESSAGES[reason]!;
  if (status === 403) return "O seu perfil não permite registrar esta saída.";
  if (status === 409) return "A situação do processo mudou e a saída não pode ser registrada agora. Recarregue a ficha.";
  if (status === 400 || status === 422) return "Confira os dados da saída: algum campo não foi aceito.";
  return "Não foi possível registrar a saída.";
}

export function toProcessExitError(error: unknown): ProcessExitError {
  if (error instanceof ProcessExitError) return error;
  if (error instanceof ApiError) return new ProcessExitError(error.status, error.reason ?? null);
  return new ProcessExitError(0, "network");
}

/**
 * GET /impound-processes/exit-aggregates?queue=… — os números das análises (B) e da fila (C), contados no servidor com o
 * mesmo recorte de pátio e organização da lista. Mock → null (a tela mostra "sem dado do servidor", nunca inventa);
 * erro → ProcessExitError com o status (403 vira "acesso não permitido").
 */
export async function getExitAggregates(
  context: ProcessesApiContext,
  queue: ExitQueue,
  params: { readonly yardId?: string; readonly periodStart?: string; readonly periodEnd?: string } = {},
): Promise<ExitAggregates | null> {
  if (isMockMode()) return null;
  const query = new URLSearchParams({ queue });
  if (params.yardId?.trim()) query.set("yard_id", params.yardId.trim());
  if (params.periodStart?.trim()) query.set("period_start", params.periodStart.trim());
  if (params.periodEnd?.trim()) query.set("period_end", params.periodEnd.trim());
  try {
    const response = await apiRequest<unknown>(`/impound-processes/exit-aggregates?${query.toString()}`, context);
    const aggregates = adaptExitAggregatesResponse(response);
    if (!aggregates) throw new ProcessExitError(502, "aggregates_contract_invalid");
    return aggregates;
  } catch (error) {
    throw toProcessExitError(error);
  }
}

/** POST /impound-processes/:id/exits (impound:transition + release:approve). Uma transação no servidor; erro = nada muda. */
export async function registerOtherDestinationExit(
  context: ProcessesApiContext,
  processId: string,
  input: OtherDestinationExitInput,
): Promise<ProcessExitAct> {
  if (isMockMode()) throw new ProcessExitError(503, "mock_mode");
  const body = otherDestinationExitBody(input);
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/exits`, { ...context, method: "POST", body });
    const act = adaptProcessExitActResponse(response);
    if (!act) throw new ProcessExitError(502, "exit_contract_invalid");
    return act;
  } catch (error) {
    throw toProcessExitError(error);
  }
}

/** O corpo da rota de saída, o mesmo para outro destino e para outro pátio da empresa. */
export function otherDestinationExitBody(input: OtherDestinationExitInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    destination_type: input.destinationType,
    exit_at: input.exitAt,
    reason: input.reason,
    document_id: input.documentId,
    document_kind: input.documentKind,
    authority_reference: input.authorityReference.trim(),
  };
  if (input.destinationRef?.trim()) body.destination_ref = input.destinationRef.trim();
  if (input.destinationYardId) body.destination_yard_id = input.destinationYardId;
  if (input.destinationSpotId) body.destination_spot_id = input.destinationSpotId;
  if (input.issuerName?.trim()) body.issuer_name = input.issuerName.trim();
  if (input.issuerBody?.trim()) body.issuer_body = input.issuerBody.trim();
  if (input.samePersonReason?.trim()) body.same_person_reason = input.samePersonReason.trim();
  if (input.confirmedDebtAmount) body.confirmed_debt_amount = input.confirmedDebtAmount;
  return body;
}

/**
 * Documentos desta passagem para escolher na saída: vêm da leitura da própria ficha (mesma permissão e mesmo recorte de
 * pátio). `null` = quem está na tela não tem acesso — nunca é o mesmo que "nenhum documento".
 */
export async function listCustodyDocuments(context: ProcessesApiContext, processId: string): Promise<readonly CustodyDocumentOption[] | null> {
  if (isMockMode() || !processId) return [];
  const detail = await getProcess(context, processId);
  return detail?.exitDocuments ?? null;
}

function readAttachmentsList(response: unknown): ReadonlyArray<Record<string, unknown>> {
  if (Array.isArray(response)) return response as Array<Record<string, unknown>>;
  if (response && typeof response === "object") {
    const record = response as Record<string, unknown>;
    if (Array.isArray(record.items)) return record.items as Array<Record<string, unknown>>;
    const data = record.data;
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>;
    if (data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).items)) {
      return (data as Record<string, unknown>).items as Array<Record<string, unknown>>;
    }
  }
  return [];
}

function readCustodyDocumentType(row: Record<string, unknown>): CustodyDocumentOption["documentType"] {
  const value = row.documentType ?? row.document_type;
  return value === "oficio" || value === "mandado" ? value : null;
}

/** POST /impound-processes/:id/judicial-exit (impound:transition + release:process). O débito fica em aberto. */
export async function registerJudicialExit(context: ProcessesApiContext, processId: string, input: JudicialExitInput): Promise<ProcessExitAct> {
  if (isMockMode()) throw new ProcessExitError(503, "mock_mode");
  const body = {
    court_case_number: input.courtCaseNumber.trim(),
    court_name: input.courtName.trim(),
    officer_name: input.officerName.trim(),
    officer_functional_id: input.officerFunctionalId.trim(),
    order_reference: input.orderReference.trim(),
    document_id: input.documentId.trim(),
    exit_at: input.exitAt,
    ...(input.confirmedDebtAmount ? { confirmed_debt_amount: input.confirmedDebtAmount } : {}),
  };
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/judicial-exit`, { ...context, method: "POST", body });
    const act = adaptProcessExitActResponse(response);
    if (!act) throw new ProcessExitError(502, "exit_contract_invalid");
    return act;
  } catch (error) {
    throw toProcessExitError(error);
  }
}

// ─────────────── B-LEG-M01-05 (fatia 05c) — atos do processo: bloquear, levantar, anular e reentrar ───────────────
// As 4 rotas já existem no servidor (05a/05b), que é a autoridade: permissão própria, recorte de pátio e organização
// (404 uniforme), estado e efeitos. A tela só molda, esconde e traduz a recusa (D7), nunca mostra o código interno.

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — o que impede anular um repetido, pelo código que o servidor manda junto do motivo.
const DUPLICATE_VOID_MESSAGES: Readonly<Record<string, string>> = {
  VOID_EFFECT_STAGE: "Só dá para anular como repetido o processo que ainda está em remoção ou recepção.",
  VOID_EFFECT_PAYMENT: "Não é possível anular: o processo já tem pagamento registrado ou cobrança on-line em aberto.",
  VOID_EFFECT_FISCAL_DOCUMENT: "Não é possível anular: o processo já tem nota fiscal emitida ou em emissão.",
  VOID_EFFECT_NOTIFICATION: "Não é possível anular: o processo já tem notificação emitida.",
  VOID_EFFECT_EXIT: "Não é possível anular: o processo já tem saída registrada.",
  VOID_EFFECT_RELEASE: "Não é possível anular: o processo já tem liberação iniciada ou pedida.",
  VOID_EFFECT_HOLD: "Não é possível anular: o processo está bloqueado.",
  VOID_EFFECT_RESTRICTION: "Este processo tem restrição ativa. Registre a restrição no processo que fica e encerre a deste antes de anular.",
  VOID_EFFECT_AUCTION: "Não é possível anular: o processo já está em leilão.",
  VOID_EFFECT_EVIDENCE: "Não é possível anular: o processo já tem vistoria concluída, foto, pertence ou documento registrado, e isso é prova.",
  VOID_EFFECT_ADJUSTMENT: "Este processo tem ajuste maior que a cobrança. Confira os lançamentos antes de anular.",
};

/** D7 — recusa do servidor em frase de negócio. */
export function impoundActionErrorMessage(reason: string | null, status: number, code: string | null = null): string {
  switch (reason) {
    case "yard_transfer_in_transit":
      return YARD_TRANSFER_IN_TRANSIT_MESSAGE;
    case "void_effect_exists":
      return DUPLICATE_VOID_MESSAGES[code ?? ""] ?? "Não é possível anular: o processo já tem cobrança emitida, notificação enviada, saída registrada ou bloqueio ativo.";
    case "void_blocked_by_renajud":
      return "Cadastro com Renajud ativo não pode ser anulado. Antes, encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.";
    case "restriction_closed":
      return "Esta restrição já foi encerrada. Recarregue a ficha.";
    case "restriction_not_found":
      return "Restrição não encontrada. Recarregue a ficha.";
    case "invalid_validity":
      return "A data do encerramento não pode ser anterior ao início da restrição.";
    case "void_charge_permission_required":
      return "Este processo tem cobrança. Para anulá-lo, é preciso também a permissão de lançar ajuste de cobrança.";
    case "duplicate_not_same_fact":
      return "Os dois processos não são a mesma entrada. Confira o pátio, a placa, o chassi e o horário das aberturas; se for o caso, ajuste as cobranças à mão.";
    case "survivor_not_arrived":
      return "O processo que fica ainda não tem a chegada registrada. Registre a chegada nele e tente de novo.";
    case "void_retry":
      return "A vaga mudou enquanto o processo era anulado. Nada foi gravado; tente de novo.";
    case "hold_already_active":
      return "O processo já está bloqueado.";
    case "hold_not_active":
      return "Este processo está sem bloqueio ativo para levantar.";
    case "impound_exit_held":
      return "A saída está bloqueada por ordem ativa.";
    case "reentry_origin_already_reentered":
      return "Este processo já tem reentrada registrada.";
    case "reentry_origin_not_exited":
    case "reentry_origin_exit_missing":
      return "A reentrada exige um processo com saída registrada.";
    case "void_client_action_payload_mismatch":
    case "reentry_client_action_payload_mismatch":
      return "Este envio já foi registrado com outros dados. Recarregue o dossiê.";
    default:
      if (status === 403) return "Você não tem permissão para este ato.";
      if (status === 404) return "Processo não encontrado.";
      return "Não foi possível concluir o ato.";
  }
}

/** Erro tipado dos atos do processo: guarda o status e o `reason` do servidor; a mensagem já vem traduzida. */
export class ImpoundActionError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    code: string | null = null,
  ) {
    super(impoundActionErrorMessage(reason, status, code));
    this.name = "ImpoundActionError";
  }
}

function impoundActionError(error: unknown): ImpoundActionError {
  if (error instanceof ImpoundActionError) return error;
  if (error instanceof ApiError) return new ImpoundActionError(error.status, error.reason ?? null, error.code ?? null);
  return new ImpoundActionError(0, "network");
}

/** Id da ação para a idempotência do servidor: só UUID (o servidor recusa outro formato), sem recurso alternativo. */
export function newImpoundActionId(): string {
  return globalThis.crypto.randomUUID();
}

function actPath(processId: string, suffix: string): string {
  return `/impound-processes/${encodeURIComponent(processId)}/${suffix}`;
}

/** PATCH /impound-processes/:id/legal-restrictions/:restrictionId (impound:update) — encerra com data e motivo. */
export async function closeLegalRestriction(context: ProcessesApiContext, processId: string, restrictionId: string, input: { readonly validTo: string; readonly closureReason: string }): Promise<void> {
  if (isMockMode()) throw new ImpoundActionError(503, "mock_mode");
  const closureBody = { valid_to: input.validTo, closure_reason: input.closureReason.trim() };
  try {
    await apiRequest<unknown>(actPath(processId, `legal-restrictions/${encodeURIComponent(restrictionId)}`), { ...context, method: "PATCH", body: closureBody });
  } catch (error) {
    throw impoundActionError(error);
  }
}

/** POST /impound-processes/:id/hold (impound:hold). */
export async function holdProcess(context: ProcessesApiContext, processId: string, input: HoldProcessInput): Promise<void> {
  if (isMockMode()) throw new ImpoundActionError(503, "mock_mode");
  const holdBody = { foundation: input.foundation.trim() };
  try {
    await apiRequest<unknown>(actPath(processId, "hold"), { ...context, method: "POST", body: holdBody });
  } catch (error) {
    throw impoundActionError(error);
  }
}

/** POST /impound-processes/:id/hold/release (impound:hold). */
export async function releaseProcessHold(context: ProcessesApiContext, processId: string, input: ReleaseProcessHoldInput): Promise<void> {
  if (isMockMode()) throw new ImpoundActionError(503, "mock_mode");
  const holdReleaseBody = { reason: input.reason.trim(), document_reference: input.documentReference.trim() };
  try {
    await apiRequest<unknown>(actPath(processId, "hold/release"), { ...context, method: "POST", body: holdReleaseBody });
  } catch (error) {
    throw impoundActionError(error);
  }
}

/** POST /impound-processes/:id/void (impound:void), idempotente por `client_action_id`. */
export async function voidProcess(context: ProcessesApiContext, processId: string, input: VoidProcessInput): Promise<void> {
  if (isMockMode()) throw new ImpoundActionError(503, "mock_mode");
  const voidBody = {
    reason: input.reason.trim(),
    client_action_id: input.clientActionId,
    ...(input.duplicateOfProcessId ? { duplicate_of_process_id: input.duplicateOfProcessId } : {}),
  };
  try {
    await apiRequest<unknown>(actPath(processId, "void"), { ...context, method: "POST", body: voidBody });
  } catch (error) {
    throw impoundActionError(error);
  }
}

/** POST /impound-processes/:id/reentry (impound:create + impound:transition). Devolve o processo novo, ligado a este. */
export async function reenterProcess(context: ProcessesApiContext, processId: string, input: ReenterProcessInput): Promise<{ readonly newProcessId: string }> {
  if (isMockMode()) throw new ImpoundActionError(503, "mock_mode");
  const reentryBody = { reason: input.reason, client_action_id: input.clientActionId };
  let response: unknown;
  try {
    response = await apiRequest<unknown>(actPath(processId, "reentry"), { ...context, method: "POST", body: reentryBody });
  } catch (error) {
    throw impoundActionError(error);
  }
  const envelope = response && typeof response === "object" ? (response as Record<string, unknown>) : null;
  const data = envelope?.data && typeof envelope.data === "object" ? (envelope.data as Record<string, unknown>) : envelope;
  const reentry = data?.reentry && typeof data.reentry === "object" ? (data.reentry as Record<string, unknown>) : null;
  const newProcessId = typeof reentry?.newProcessId === "string" ? reentry.newProcessId : null;
  if (!newProcessId) throw new ImpoundActionError(502, "reentry_contract_invalid");
  return { newProcessId };
}
