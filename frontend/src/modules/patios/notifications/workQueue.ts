import { daysSince, formatInstantDate, queueSituationLabel, returnedLetterPresentation, vehicleLabel } from "./notifications.adapter";
import type { NotificationsTarget, ToNotifyItem, TrailItem } from "./notifications.types";

// B-NOTIF-OPCAO-C — a "Fila de trabalho" da opção C: uma lista só, agrupada pelo próximo passo, que junta os prazos a
// notificar com as cartas que esperam retorno e as que voltaram. Só reúne e classifica o que as duas leituras do servidor
// já entregam; nenhuma contagem nasce aqui.

export type WorkGroupKey = "agora" | "atrasado" | "devolvida" | "semana" | "aguardando" | "depois";

export type WorkRow =
  | { readonly source: "prazo"; readonly key: string; readonly group: WorkGroupKey; readonly item: ToNotifyItem }
  | { readonly source: "carta"; readonly key: string; readonly group: WorkGroupKey; readonly item: TrailItem };

export type WorkTrail = {
  readonly awaiting: readonly TrailItem[];
  readonly returned: readonly TrailItem[];
  /** Reapresentações após reparo ainda devidas (a fila de prazos do servidor não as traz). */
  readonly repairs?: readonly TrailItem[];
  readonly repairsTotal?: number;
};

/** Na ordem da tela: o que exige ação primeiro. */
export const WORK_GROUPS: readonly { readonly key: WorkGroupKey; readonly label: string }[] = [
  { key: "agora", label: "Notificar agora · prazo vencido" },
  { key: "atrasado", label: "AR sem retorno há mais de 20 dias" },
  { key: "devolvida", label: "Carta devolvida · corrigir endereço, reenviar ou edital" },
  { key: "semana", label: "Vencem em 7 dias" },
  { key: "aguardando", label: "Aguardando retorno" },
  { key: "depois", label: "Mais adiante" },
];

const LATE_RETURN_DAYS = 20;

export const queueRowKey = (item: ToNotifyItem) => `${item.processId}:${item.kind}`;

function queueGroup(item: ToNotifyItem): WorkGroupKey {
  if (returnedLetterPresentation(item)) return "devolvida";
  if (item.overdue) return "agora";
  return item.daysToDue <= 7 ? "semana" : "depois";
}

function awaitingGroup(item: TrailItem, now: Date): WorkGroupKey {
  const days = daysSince(item.delivery.lastSentAt, now);
  return days !== null && days > LATE_RETURN_DAYS ? "atrasado" : "aguardando";
}

/** A mesma carta pode esperar um retorno e ter outro devolvido: entra uma vez, onde falta registrar o retorno. */
export function buildWorkRows(queue: readonly ToNotifyItem[], trail: WorkTrail, now: Date): readonly WorkRow[] {
  const awaitingIds = new Set(trail.awaiting.map((item) => item.id));
  return [
    ...queue.map((item): WorkRow => ({ source: "prazo", key: queueRowKey(item), group: queueGroup(item), item })),
    ...(trail.repairs ?? []).map((item): WorkRow => ({ source: "carta", key: item.id, group: "agora", item })),
    ...trail.awaiting.map((item): WorkRow => ({ source: "carta", key: item.id, group: awaitingGroup(item, now), item })),
    ...trail.returned.filter((item) => !awaitingIds.has(item.id)).map((item): WorkRow => ({ source: "carta", key: item.id, group: "devolvida", item })),
  ];
}

export function groupWorkRows(rows: readonly WorkRow[]) {
  return WORK_GROUPS.map((group) => ({ ...group, rows: rows.filter((row) => row.group === group.key) })).filter((group) => group.rows.length > 0);
}

/** As linhas da Fila de trabalho para o filtro ativo, a partir do que a leitura trouxe. */
export function workRowsFor(target: NotificationsTarget | null, queue: readonly ToNotifyItem[], trail: readonly TrailItem[], work: WorkTrail, now: Date): readonly WorkRow[] {
  if (target === null) return buildWorkRows(queue, work, now);
  if (target === "aguardando-retorno") return buildWorkRows([], { awaiting: trail, returned: [] }, now);
  if (target === "cartas-devolvidas") return buildWorkRows([], { awaiting: [], returned: trail }, now);
  return buildWorkRows(queue, { awaiting: [], returned: [], repairs: target === "vencidas" ? work.repairs : [] }, now);
}

export const WORK_CSV_HEADER = ["Próximo passo", "Placa", "Veículo", "Notificação", "Prazo", "Emissão", "Canal", "Envios", "Último envio", "Último retorno", "Situação"] as const;

export function workRowToCsv(row: WorkRow): string[] {
  const step = WORK_GROUPS.find((group) => group.key === row.group)?.label ?? "";
  if (row.source === "prazo") {
    const { item } = row;
    return [step, item.plate ?? "sem placa", vehicleLabel(item), item.kindLabel, formatInstantDate(item.dueAt), "—", "—", "0", "—", "ainda não enviada", queueSituationLabel(item)];
  }
  const { item } = row;
  return [
    step,
    item.vehicle.plate ?? "sem placa",
    vehicleLabel(item.vehicle),
    item.kindLabel,
    formatInstantDate(item.dueAt),
    formatInstantDate(item.issuedAt),
    item.channelLabel ?? "—",
    String(item.delivery.dispatchCount),
    formatInstantDate(item.delivery.lastSentAt),
    item.delivery.openDispatches > 0 ? "Aguardando retorno" : (item.delivery.lastResultLabel ?? "—"),
    item.statusLabel,
  ];
}
