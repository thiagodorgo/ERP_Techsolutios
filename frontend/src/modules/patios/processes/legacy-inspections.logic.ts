// B-LEG-M02-15 15c-b — vistorias antigas do processo: só o que a tela mostra, com os códigos do servidor em português.
// O servidor não diz quem fez a vistoria nem a qual vistoria pertence cada arquivo: nada disso é deduzido aqui.

import type { LegacyMediaStage } from "./legacy-media.logic";

export type LegacyInspectionAnswer = { readonly label: string; readonly value: string };

export type LegacyInspection = {
  readonly id: string;
  /** A execução de checklist que guarda esta vistoria: é prova do sistema antigo e não reabre. */
  readonly runId: string | null;
  /** Instante de conclusão; `null` quando o sistema antigo não informou. */
  readonly completedAt: string | null;
  readonly dateLabel: string;
  readonly typeLabel: string;
  /** Etapa dos arquivos que correspondem a esta vistoria; `null` quando o sentido não é conhecido. */
  readonly stage: LegacyMediaStage | null;
  readonly stageLabel: string;
  readonly statusLabel: string;
  readonly answers: readonly LegacyInspectionAnswer[];
};

const TYPE_LABELS: Readonly<Record<string, string>> = { CAR: "Automóvel", MOTORCYCLE: "Motocicleta", TRUCK: "Caminhão", TRAILER: "Reboque" };
const ANSWER_LABELS: Readonly<Record<string, string>> = { S: "Sim", N: "Não", A: "Avariado" };

export function adaptLegacyInspections(response: unknown): LegacyInspection[] {
  const data = response && typeof response === "object" && "data" in response ? (response as { data?: unknown }).data : response;
  const list = (data as { inspections?: unknown } | null | undefined)?.inspections;
  if (!Array.isArray(list)) throw new Error("Resposta inesperada das vistorias antigas.");
  return list.flatMap((item): LegacyInspection[] => {
    const row = (item ?? {}) as Record<string, unknown>;
    if (typeof row.id !== "string") return [];
    const instant = typeof row.completed_at === "string" && !Number.isNaN(Date.parse(row.completed_at)) ? row.completed_at : null;
    const entry = row.role === "custody_yard" || (row.role == null && row.direction === "E");
    const exit = row.role === "custody_exit" || (row.role == null && row.direction === "S");
    const answers = (Array.isArray(row.items) ? row.items : []).flatMap((answer): LegacyInspectionAnswer[] => {
      const { label, value } = (answer ?? {}) as { label?: unknown; value?: unknown };
      if (typeof label !== "string") return [];
      return [{ label, value: typeof value === "string" && value !== "" ? (ANSWER_LABELS[value] ?? value) : "—" }];
    });
    return [{
      id: row.id,
      runId: typeof row.run_id === "string" ? row.run_id : null,
      completedAt: instant,
      dateLabel: instant ? new Date(instant).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "Sem data",
      typeLabel: (typeof row.vehicle_kind === "string" ? TYPE_LABELS[row.vehicle_kind] : undefined) ?? "Outro veículo",
      stage: entry ? "ENTRY" : exit ? "EXIT" : null,
      stageLabel: entry ? "Entrada" : exit ? "Saída" : "Sem etapa",
      statusLabel: instant ? "Concluída" : "Sem data de conclusão",
      answers,
    }];
  });
}
