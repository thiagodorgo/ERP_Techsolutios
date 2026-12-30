import { Archive, Check, ExternalLink } from "lucide-react";

import { DetailProp } from "../../../components/patterns";
import { getNotificationCategory, NOTIFICATION_CATEGORY_LABELS } from "../notification.adapter";
import type { NotificationItem } from "../notification.types";
import { NotificationSeverityBadge } from "./NotificationSeverityBadge";
import { NotificationStatusBadge } from "./NotificationStatusBadge";

export function NotificationCard({
  notification,
  onArchive,
  onMarkRead,
  onOpen,
}: {
  notification: NotificationItem;
  onArchive?: (notification: NotificationItem) => void;
  onMarkRead?: (notification: NotificationItem) => void;
  onOpen: (notification: NotificationItem) => void;
}) {
  const canOpen = isSafeInternalActionUrl(notification.actionUrl);

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <DetailProp label="Título">{notification.title}</DetailProp>
        <DetailProp label="Quando">{new Date(notification.createdAt).toLocaleString("pt-BR")}</DetailProp>
        <DetailProp label="Mensagem">{notification.message || "—"}</DetailProp>
        <DetailProp label="Origem">{notification.sourceType ? sourceLabel(notification.sourceType) : "—"}</DetailProp>
        <DetailProp label="Categoria">{NOTIFICATION_CATEGORY_LABELS[getNotificationCategory(notification.type, notification.sourceType)]}</DetailProp>
        <DetailProp label="Severidade"><NotificationSeverityBadge severity={notification.severity} /></DetailProp>
        <DetailProp label="Situação"><NotificationStatusBadge status={notification.status} /></DetailProp>
      </div>
      <div className="pat-ab-detail-actions">
        {canOpen ? (
          <button type="button" className="pat-btn" onClick={() => onOpen(notification)}>
            <ExternalLink size={14} aria-hidden /> Abrir
          </button>
        ) : null}
        {onMarkRead && notification.status === "unread" ? (
          <button type="button" className="pat-btn" onClick={() => onMarkRead(notification)}>
            <Check size={14} aria-hidden /> Marcar como lida
          </button>
        ) : null}
        {onArchive && notification.status !== "archived" ? (
          <button type="button" className="pat-btn" onClick={() => onArchive(notification)}>
            <Archive size={14} aria-hidden /> Arquivar
          </button>
        ) : null}
      </div>
    </div>
  );
}

function isSafeInternalActionUrl(actionUrl: string | undefined): boolean {
  return Boolean(actionUrl?.startsWith("/") && !actionUrl.startsWith("//"));
}

function sourceLabel(sourceType: string): string {
  if (sourceType === "work_order") return "Ordem de serviço";
  if (sourceType === "checklist_run") return "Checklist";
  if (sourceType === "audit_log") return "Auditoria";
  if (sourceType === "auth") return "Acesso";
  if (sourceType === "system") return "Sistema";
  if (sourceType === "maintenance_order" || sourceType === "maintenance_item") return "Manutenção";
  if (sourceType === "inventory_item") return "Estoque";
  if (sourceType === "insurance_policy") return "Seguro";
  if (sourceType === "fine") return "Multa";
  return "Outra origem";
}
