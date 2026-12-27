import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import {
  adaptAddressCorrection,
  adaptDispatch,
  adaptDispatchesResponse,
  adaptNotificationLetter,
  adaptProcessNotificationsResponse,
  adaptReceivedDocument,
  adaptReceivedDocumentsResponse,
  adaptRecipientOptions,
  adaptToNotifyResponse,
  adaptTrailResponse,
} from "./notifications.adapter";
import type {
  DispatchResult,
  NotificationChannel,
  NotificationDispatch,
  NotificationLetter,
  NotificationsApiContext,
  PartyAddressCorrection,
  ProcessNotificationItem,
  ReceivedDocument,
  RecipientOption,
  ToNotifyResult,
  TrailResult,
} from "./notifications.types";

// B-LEG-M01-08 — chamadas do console. O backend é a autoridade de permissão e de organização (o tenant sai da sessão,
// nunca do corpo). Erro sobe como ApiError: a tela distingue "sem permissão" (403) de falha.

export async function fetchToNotify(context: NotificationsApiContext, query: string): Promise<ToNotifyResult> {
  return adaptToNotifyResponse(await apiRequest<unknown>(`/impound-notifications/to-notify?${query}`, context));
}

export async function fetchTrail(context: NotificationsApiContext, query: string): Promise<TrailResult> {
  return adaptTrailResponse(await apiRequest<unknown>(`/impound-notifications?${query}`, context));
}

// B-LEG-M08-05b — o que um envio leva (§4.1/§4.2 do plano): destinatário escolhido entre as pessoas do processo
// (`recipient_role_id`) OU um rótulo curto (`recipient_label`), o número do AR e a chave de idempotência do clique.
export type DispatchInput = {
  readonly channel: NotificationChannel;
  readonly recipientRoleId?: string;
  readonly recipientLabel?: string;
  readonly arNumber?: string;
  readonly clientActionId?: string;
};

/** O corpo contratado de um envio, montado num lugar só (emissão com o envio nº 1 e novo envio). */
export function dispatchBody(input: DispatchInput) {
  return {
    channel: input.channel,
    recipient_role_id: input.recipientRoleId || undefined,
    recipient_label: input.recipientRoleId ? undefined : input.recipientLabel?.trim() || undefined,
    ar_number: input.arNumber,
    client_action_id: input.clientActionId,
  };
}

/** "Registrar envio": emite a notificação DEVIDA e grava o envio nº 1 na mesma transação do servidor. */
export async function issueNotification(
  context: NotificationsApiContext,
  processId: string,
  notificationId: string,
  input: Partial<DispatchInput> & { readonly channel: NotificationChannel; readonly issuedAt?: string; readonly note?: string; readonly reason?: string; readonly proofId?: string },
): Promise<void> {
  const body = {
    ...dispatchBody({ ...input, arNumber: input.arNumber?.trim() || undefined }),
    // O rótulo digitado também fica na emissão (o campo de antes), como sempre ficou.
    recipientRef: input.recipientRoleId ? undefined : input.recipientLabel?.trim() || undefined,
    issuedAt: input.issuedAt,
    note: input.note?.trim() || undefined,
    reason: input.reason?.trim() || undefined,
    proofId: input.proofId,
  };
  await apiRequest<unknown>(`/impound-processes/${processId}/notifications/${notificationId}/issue`, { ...context, method: "POST", body });
}

export async function notifyPresentation(
  context: NotificationsApiContext, processId: string, presentationId: string,
  input: { readonly notificationId: string; readonly occurredAt: string; readonly channel: NotificationChannel; readonly reason: string; readonly proofId: string },
): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/presentations/${presentationId}/notify`, {
    ...context, method: "POST", body: input,
  });
}

export async function registerPerformedNotification(
  context: NotificationsApiContext,
  processId: string,
  input: { readonly channel: NotificationChannel; readonly issuedAt: string; readonly arNumber?: string; readonly fileUrl?: string; readonly recipientRef?: string; readonly note?: string },
): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/notifications/register-performed`, {
    ...context,
    method: "POST",
    body: {
      channel: input.channel,
      issued_at: input.issuedAt,
      ar_number: input.arNumber?.trim() || undefined,
      file_url: input.fileUrl?.trim() || undefined,
      proof_type: input.fileUrl ? input.channel : undefined,
      recipient_ref: input.recipientRef?.trim() || undefined,
      note: input.note?.trim() || undefined,
    },
  });
}

const notificationPath = (processId: string, notificationId: string) => `/impound-processes/${processId}/notifications/${notificationId}`;

export async function fetchDispatches(context: NotificationsApiContext, processId: string, notificationId: string): Promise<NotificationDispatch[]> {
  return adaptDispatchesResponse(await apiRequest<unknown>(`${notificationPath(processId, notificationId)}/dispatches`, context));
}

export async function createDispatch(
  context: NotificationsApiContext,
  processId: string,
  notificationId: string,
  input: DispatchInput & { readonly sentAt?: string },
): Promise<NotificationDispatch | null> {
  const body = { ...dispatchBody({ ...input, arNumber: input.arNumber?.trim() || undefined }), sent_at: input.sentAt };
  return adaptDispatch(await apiRequest<unknown>(`${notificationPath(processId, notificationId)}/dispatches`, { ...context, method: "POST", body }));
}

export async function returnDispatch(
  context: NotificationsApiContext,
  processId: string,
  notificationId: string,
  dispatchId: string,
  input: { readonly returnedAt: string; readonly result: DispatchResult; readonly note?: string },
): Promise<void> {
  await apiRequest<unknown>(`${notificationPath(processId, notificationId)}/dispatches/${dispatchId}/return`, {
    ...context,
    method: "POST",
    body: { returned_at: input.returnedAt, result: input.result, note: input.note?.trim() || undefined },
  });
}

export async function voidDispatch(context: NotificationsApiContext, processId: string, notificationId: string, dispatchId: string, reason: string): Promise<void> {
  await apiRequest<unknown>(`${notificationPath(processId, notificationId)}/dispatches/${dispatchId}/void`, { ...context, method: "POST", body: { reason: reason.trim() } });
}

/** A carta de UM envio: o servidor devolve o endereço usado NAQUELE envio e registra quem abriu (POST, sem cache). */
export async function fetchLetterSealImage(
  context: NotificationsApiContext, processId: string, notificationId: string, attachmentId: string, roleTitle?: string,
): Promise<string> {
  const query = new URLSearchParams({ seal_attachment_id: attachmentId });
  if (roleTitle) query.set("seal_role_title", roleTitle);
  const { blob } = await apiBlobRequest(`${notificationPath(processId, notificationId)}/letter?${query}`, {
    ...context, method: "POST",
  });
  return URL.createObjectURL(blob);
}

export async function fetchDispatchLetter(context: NotificationsApiContext, processId: string, notificationId: string, dispatchId: string, sealRoleTitle?: string): Promise<NotificationLetter | null> {
  return adaptNotificationLetter(await apiRequest<unknown>(`${notificationPath(processId, notificationId)}/letter`, { ...context, method: "POST", body: { dispatch_id: dispatchId, seal_role_title: sealRoleTitle } }));
}

export async function fetchProcessNotifications(context: NotificationsApiContext, processId: string): Promise<ProcessNotificationItem[]> {
  return adaptProcessNotificationsResponse(await apiRequest<unknown>(`/impound-processes/${processId}/notifications`, context));
}

export async function fetchRecipientOptions(context: NotificationsApiContext, processId: string): Promise<RecipientOption[]> {
  return adaptRecipientOptions(await apiRequest<unknown>(`/impound-processes/${processId}/parties`, context));
}

/** Correção ESTREITA de endereço (PR 743): grava um contato novo e guarda o anterior com a data; nunca o PATCH amplo. */
export async function correctPartyAddress(
  context: NotificationsApiContext,
  partyId: string,
  address: {
    readonly street: string;
    readonly number?: string;
    readonly complement?: string;
    readonly neighborhood?: string;
    readonly city: string;
    readonly state: string;
    readonly postalCode?: string;
    readonly ibgeCode?: string;
    /** Origem gravada no contato novo; quem corrige pela notificação diz de onde veio. */
    readonly source: string;
  },
): Promise<PartyAddressCorrection> {
  const body = {
    street: address.street,
    number: address.number || undefined,
    complement: address.complement || undefined,
    neighborhood: address.neighborhood || undefined,
    city: address.city,
    state: address.state,
    postal_code: address.postalCode || undefined,
    ibge_code: address.ibgeCode || undefined,
    source: address.source,
  };
  return adaptAddressCorrection(await apiRequest<unknown>(`/parties/${partyId}/address`, { ...context, method: "PATCH", body }));
}

export async function waiveNotification(context: NotificationsApiContext, processId: string, notificationId: string, reason: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/notifications/${notificationId}/waive`, { ...context, method: "POST", body: { reason } });
}

export async function fetchReceivedDocuments(context: NotificationsApiContext, processId: string, includeVoided: boolean): Promise<ReceivedDocument[]> {
  const suffix = includeVoided ? "?includeVoided=true" : "";
  return adaptReceivedDocumentsResponse(await apiRequest<unknown>(`/impound-processes/${processId}/received-documents${suffix}`, context));
}

export async function createReceivedDocument(
  context: NotificationsApiContext,
  processId: string,
  body: { readonly receivedOn: string; readonly description: string; readonly sender?: string; readonly responseDueOn?: string },
): Promise<ReceivedDocument | null> {
  const response = await apiRequest<{ data?: unknown }>(`/impound-processes/${processId}/received-documents`, { ...context, method: "POST", body });
  return adaptReceivedDocument(response?.data);
}

export async function voidReceivedDocument(context: NotificationsApiContext, processId: string, documentId: string, reason: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/received-documents/${documentId}/void`, { ...context, method: "POST", body: { reason } });
}
