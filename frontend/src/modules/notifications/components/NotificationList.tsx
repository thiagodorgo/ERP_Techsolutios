import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { StatePanel } from "../../../components/patterns";
import { getNotificationCategory, NOTIFICATION_CATEGORY_LABELS } from "../notification.adapter";
import { formatNotifyAt } from "../scheduled-notification.adapter";
import type { NotificationItem } from "../notification.types";
import { NotificationCard } from "./NotificationCard";
import { NotificationSeverityBadge } from "./NotificationSeverityBadge";
import { NotificationStatusBadge } from "./NotificationStatusBadge";

const NOOP_SORT = () => {};

// Só a data na linha ("dd/mm/aa"); a hora está no detalhe e no passar do mouse.
const shortDate = (value: string) => formatNotifyAt(value).replace(/^(\d{2}\/\d{2}\/)\d{2}(\d{2}).*$/, "$1$2");

const COLUMNS: DenseColumn<NotificationItem>[] = [
  {
    key: "title",
    header: "Título",
    width: "28%",
    render: (item) => (item.status === "unread" ? <strong>{item.title}</strong> : <span>{item.title}</span>),
  },
  {
    key: "category",
    header: "Categoria",
    width: "17%",
    render: (item) => NOTIFICATION_CATEGORY_LABELS[getNotificationCategory(item.type, item.sourceType)],
  },
  { key: "severity", header: "Severidade", width: "20%", render: (item) => <NotificationSeverityBadge severity={item.severity} /> },
  { key: "status", header: "Situação", width: "19%", render: (item) => <NotificationStatusBadge status={item.status} /> },
  { key: "createdAt", header: "Quando", width: "14%", tabular: true, render: (item) => shortDate(item.createdAt) },
];

export function NotificationList({
  notifications,
  onArchive,
  onMarkRead,
  onOpen,
  expandedId = null,
  onToggle,
  emptyDetail,
}: {
  notifications: NotificationItem[];
  onArchive: (notification: NotificationItem) => void;
  onMarkRead: (notification: NotificationItem) => void;
  onOpen: (notification: NotificationItem) => void;
  expandedId?: string | null;
  onToggle?: (notification: NotificationItem) => void;
  emptyDetail?: string;
}) {
  if (notifications.length === 0) {
    return (
      <StatePanel
        tone="empty"
        embedded
        title="Nenhuma notificação encontrada"
        detail={emptyDetail ?? "A central exibirá eventos relevantes da sua organização aqui."}
      />
    );
  }

  return (
    <DenseTable
      rows={notifications}
      keyForRow={(item) => item.id}
      columns={COLUMNS}
      cellTitle={(item, key) => (key === "title" ? `${item.title} — ${item.message}` : key === "createdAt" ? formatNotifyAt(item.createdAt) : undefined)}
      sort={null}
      onSort={NOOP_SORT}
      onRowClick={(item) => onToggle?.(item)}
      expandedKey={expandedId}
      renderDetail={(item) => <NotificationCard notification={item} onArchive={onArchive} onMarkRead={onMarkRead} onOpen={onOpen} />}
    />
  );
}
