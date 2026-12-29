import { StatusPill } from "../../../components/patterns";
import type { NotificationSeverity } from "../notification.types";

const labels: Record<NotificationSeverity, string> = {
  info: "Informativa",
  success: "Sucesso",
  warning: "Atenção",
  critical: "Crítica",
};

const tones: Record<NotificationSeverity, readonly [string, string]> = {
  info: ["var(--tela-info-fundo)", "var(--tela-info)"],
  success: ["var(--tela-ok-fundo)", "var(--tela-ok)"],
  warning: ["var(--tela-aviso-fundo)", "var(--tela-aviso)"],
  critical: ["var(--tela-perigo-fundo)", "var(--tela-perigo)"],
};

export function NotificationSeverityBadge({ severity }: { severity: NotificationSeverity }) {
  const [bg, fg] = tones[severity];
  return <StatusPill sm label={labels[severity]} bg={bg} fg={fg} />;
}
