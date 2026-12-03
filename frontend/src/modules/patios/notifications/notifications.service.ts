import { apiRequest } from "../../../services/api/client";
import {
  adaptReceivedDocument,
  adaptReceivedDocumentsResponse,
  adaptToNotifyResponse,
  adaptTrailResponse,
} from "./notifications.adapter";
import type { NotificationChannel, NotificationsApiContext, ReceivedDocument, ToNotifyResult, TrailResult } from "./notifications.types";

// B-LEG-M01-08 — chamadas do console. O backend é a autoridade de permissão e de organização (o tenant sai da sessão,
// nunca do corpo). Erro sobe como ApiError: a tela distingue "sem permissão" (403) de falha.

export async function fetchToNotify(context: NotificationsApiContext, query: string): Promise<ToNotifyResult> {
  return adaptToNotifyResponse(await apiRequest<unknown>(`/impound-notifications/to-notify?${query}`, context));
}

export async function fetchTrail(context: NotificationsApiContext, query: string): Promise<TrailResult> {
  return adaptTrailResponse(await apiRequest<unknown>(`/impound-notifications?${query}`, context));
}

export async function issueNotification(
  context: NotificationsApiContext,
  processId: string,
  notificationId: string,
  body: { readonly channel: NotificationChannel; readonly recipientRef?: string; readonly issuedAt?: string },
): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/notifications/${notificationId}/issue`, { ...context, method: "POST", body });
}

export async function issueNotificationEarly(
  context: NotificationsApiContext,
  processId: string,
  body: { readonly kind: string; readonly channel: NotificationChannel; readonly recipientRef?: string; readonly issuedAt?: string },
): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/notifications/issue-early`, { ...context, method: "POST", body });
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
