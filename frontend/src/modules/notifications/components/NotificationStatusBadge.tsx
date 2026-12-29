import { StatusPill } from "../../../components/patterns";
import type { NotificationStatus } from "../notification.types";

const labels: Record<NotificationStatus, string> = {
  unread: "Não lida",
  read: "Lida",
  archived: "Arquivada",
};

const tones: Record<NotificationStatus, readonly [string, string]> = {
  unread: ["var(--tela-info-fundo)", "var(--tela-info)"],
  read: ["var(--tela-ok-fundo)", "var(--tela-ok)"],
  archived: ["var(--tela-neutro-fundo)", "var(--ps-texto-mudo)"],
};

export function NotificationStatusBadge({ status }: { status: NotificationStatus }) {
  const [bg, fg] = tones[status];
  return <StatusPill sm label={labels[status]} bg={bg} fg={fg} />;
}
