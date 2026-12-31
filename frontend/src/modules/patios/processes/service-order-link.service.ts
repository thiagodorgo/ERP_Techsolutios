import { STATE_PANEL_LABELS } from "../../../components/patterns/statePanelLabels";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptProcessCreateResponse } from "./processes.adapter";
import { buildProcessCreateBody } from "./processes.service";
import type { ImpoundStatus, ProcessCreatePayload, ProcessCreateResult, ProcessDetail, ProcessesApiContext } from "./processes.types";

// B-LEG-M10-03 (03c) — pré-entrada simples e vínculo posterior com a OS. As regras (recorte, OS concluída, perfil, uso
// único) são do servidor; aqui só se pede, se lê e se traduz a resposta.

export type ServiceOrderLinkOption = {
  readonly id: string;
  readonly code: string;
  readonly vehicleLabel: string | null;
  readonly completedAt: string | null;
};

export type ServiceOrderLinkOptionsPage = { readonly items: readonly ServiceOrderLinkOption[]; readonly total: number };

/** Etapas em que o servidor aceita ligar uma OS ao processo. */
const LINKABLE_STATUSES: readonly ImpoundStatus[] = ["IN_REMOVAL", "RECEPTION"];

/** O processo ainda pode receber uma OS (etapa aberta e nenhuma vinculada). */
export function awaitsServiceOrder(process: Pick<ProcessDetail, "status" | "serviceOrderId">): boolean {
  return !process.serviceOrderId && LINKABLE_STATUSES.includes(process.status);
}

/** O corpo da pré-entrada: o da entrada manual, sem cobrança nem as chaves que este modo não aceita. */
export function buildSimplePreentryBody(payload: ProcessCreatePayload): Record<string, unknown> {
  const { warn_open_process: _warn, confirm_open_process: _confirm, charge_items: _items, entered_at: _entered, ...body } = buildProcessCreateBody(payload);
  return { ...body, entry_mode: "simple_preentry", vehicle_unidentified: Boolean(payload.vehicleUnidentified) };
}

export async function createSimplePreentry(context: ProcessesApiContext, payload: ProcessCreatePayload): Promise<ProcessCreateResult> {
  return adaptProcessCreateResponse(await apiRequest<unknown>("/impound-processes", { ...context, method: "POST", body: buildSimplePreentryBody(payload) }));
}

function linkPath(processId: string): string {
  return `/impound-processes/${encodeURIComponent(processId)}/service-order-link`;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** Uma página das OS que o servidor aceitaria ligar. Falha sobe para a tela: nunca vira lista vazia. */
export async function listServiceOrderLinkOptions(
  context: ProcessesApiContext,
  processId: string,
  params: { readonly search: string; readonly limit: number; readonly offset: number },
): Promise<ServiceOrderLinkOptionsPage> {
  if (isMockMode()) return { items: [], total: 0 };
  const query = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
  const search = params.search.trim();
  if (search) query.set("search", search);
  const response = await apiRequest<{ data?: unknown; pagination?: { total?: unknown } }>(`${linkPath(processId)}/options?${query.toString()}`, context);
  if (!Array.isArray(response?.data) || typeof response.pagination?.total !== "number") throw new Error("Resposta inesperada do servidor.");
  const items = (response.data as Record<string, unknown>[]).flatMap((row) => {
    const id = text(row?.id);
    const code = text(row?.code);
    return id && code ? [{ id, code, vehicleLabel: text(row.vehicleLabel), completedAt: text(row.completedAt) }] : [];
  });
  return { items, total: response.pagination.total };
}

/** Liga a OS ao processo. Repetir a mesma ligação não grava de novo. */
export async function linkServiceOrder(context: ProcessesApiContext, processId: string, serviceOrderId: string): Promise<void> {
  await apiRequest<unknown>(linkPath(processId), { ...context, method: "PUT", body: { service_order_id: serviceOrderId } });
}

export type ServiceOrderLinkFailure = {
  /** `list`: reler a lista e escolher outra; `process`: o processo mudou; `denied`: sem acesso; `retry`: repetir o envio. */
  readonly kind: "list" | "process" | "denied" | "retry";
  readonly title: string;
  readonly detail: string;
};

const LIST_REFUSALS: Readonly<Record<string, string>> = {
  service_order_already_linked: "Outro processo já usou esta OS.",
  yard_mismatch: "Esta OS é de outro pátio.",
  work_order_not_completed: "Esta OS não está mais concluída.",
  work_order_not_removal: "Esta OS não é de remoção de veículo.",
  custody_profile_mismatch: "O perfil normativo desta OS é diferente do perfil do processo.",
};

const PROCESS_REFUSALS: Readonly<Record<string, string>> = {
  process_already_linked: "Outra pessoa já vinculou uma OS a este processo.",
  process_state_disallows_service_order_link: "O processo mudou de etapa e não aceita mais o vínculo com uma OS.",
};

export function describeServiceOrderLinkFailure(error: unknown): ServiceOrderLinkFailure {
  if (error instanceof ApiError) {
    const { status, reason } = error;
    if (reason && LIST_REFUSALS[reason]) {
      return { kind: "list", title: LIST_REFUSALS[reason], detail: "Nada foi gravado. Escolha outra OS na lista." };
    }
    if (reason && PROCESS_REFUSALS[reason]) return { kind: "process", title: PROCESS_REFUSALS[reason], detail: "Nada foi gravado agora. Feche esta janela para ver a ficha atualizada." };
    if (status === 403) return { kind: "denied", title: STATE_PANEL_LABELS.forbidden, detail: "O seu perfil não permite vincular uma OS a este processo." };
    if (status === 404) return { kind: "list", title: "Esta OS não está mais disponível para este processo.", detail: "Nada foi gravado. Escolha outra OS na lista." };
    if (status < 500) return { kind: "retry", title: "Não foi possível vincular a OS", detail: error.safeMessage };
  }
  return { kind: "retry", title: "Sem confirmação do servidor", detail: "Não deu para confirmar o vínculo. Tente de novo: repetir não vincula duas vezes." };
}
