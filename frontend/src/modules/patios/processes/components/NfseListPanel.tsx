import { AlertTriangle, CheckCircle2, Clock, FileText, HelpCircle, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { KpiStatCard, StaleDataBanner } from "../../../../components/patterns";
import { Card } from "../../../../components/ui";
import { isMockMode } from "../../../../config/env";
import { MANUAL_NOTE_TYPE_LABEL } from "../../../finance/fiscal-documents/manual-notes.labels";
import { ApiError, apiRequest } from "../../../../services/api/client";
import { formatMoney } from "../../charges/charges.adapter";
import { formatCount } from "../processes.adapter";
import {
  NFSE_FILTER_LABELS,
  NFSE_LINE_LABELS,
  NFSE_LIST_FILTERS,
  adaptManualNotes,
  adaptNfseSummary,
  type ManualNote,
  type NfseListFilter,
  type NfseSummaryCounts,
  type ProcessNfseLine,
} from "../nfse-list";
import type { ProcessesApiContext } from "../processes.types";

// B-LEG-M07-05 (05c) — indicadores de nota na lista de processos e as notas lançadas à mão no detalhe da linha.
// Os indicadores seguem o cartão "Pessoas na lista" (blocos clicáveis que filtram a lista); ficam FORA da régua do topo.

type Load<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T; readonly stale: boolean; readonly at: string }
  | { readonly status: "forbidden" }
  | { readonly status: "error" }
  | { readonly status: "offline" };

/** Uma leitura por chave (organização, pessoa e recorte). Resposta de chave antiga é descartada. */
function useKeyedLoad<T>(key: string, read: () => Promise<T>, revision: number): { readonly load: Load<T>; readonly retry: () => void } {
  const [state, setState] = useState<{ readonly key: string; readonly load: Load<T> }>({ key: "", load: { status: "loading" } });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    const mine = ++latest.current;
    void reader.current().then(
      (data) => {
        if (mine === latest.current) setState({ key, load: { status: "ready", data, stale: false, at: new Date().toISOString() } });
      },
      (error: unknown) => {
        if (mine !== latest.current) return;
        const forbidden = error instanceof ApiError && error.status === 403;
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        setState((current) =>
          // Falha ao reler o MESMO recorte mantém o número e avisa; acesso retirado apaga na hora.
          !forbidden && current.key === key && current.load.status === "ready"
            ? { key, load: { ...current.load, stale: true } }
            : { key, load: { status: forbidden ? "forbidden" : offline ? "offline" : "error" } });
      },
    );
    return () => {
      latest.current += 1;
    };
  }, [key, revision, attempt]);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load: state.key === key ? state.load : { status: "loading" }, retry };
}

const identity = (context: ProcessesApiContext) => `${context.tenantId ?? ""}|${context.token ?? ""}`;

function Failure({ load, what, onRetry }: { readonly load: Load<unknown>; readonly what: string; readonly onRetry: () => void }) {
  if (load.status === "forbidden") return <p className="pat-ab-detail-note" role="note">Acesso não permitido: o seu perfil não consulta {what}.</p>;
  return (
    <p className="pat-ab-detail-note" role="alert">
      {load.status === "offline" ? `Sem conexão: não foi possível ler ${what}.` : `Não foi possível carregar ${what}.`}{" "}
      <button type="button" className="pat-link" onClick={onRetry}>Tentar novamente</button>
    </p>
  );
}

const CARD_LOOK: Readonly<Record<NfseListFilter, { readonly icon: typeof Clock; readonly color: string }>> = {
  to_issue: { icon: FileText, color: "var(--color-status-info)" },
  processing: { icon: Clock, color: "var(--color-status-info)" },
  stuck: { icon: AlertTriangle, color: "var(--color-status-warning)" },
  rejected: { icon: XCircle, color: "var(--color-status-danger)" },
  unknown: { icon: HelpCircle, color: "var(--color-status-warning)" },
  confirmed_this_month: { icon: CheckCircle2, color: "var(--color-status-success)" },
};

export function NfseSummaryCards({ context, yardId, revision, active, onToggle }: {
  readonly context: ProcessesApiContext;
  readonly yardId: string;
  readonly revision: number;
  readonly active: string | null;
  readonly onToggle: (filter: NfseListFilter) => void;
}) {
  const { load, retry } = useKeyedLoad<NfseSummaryCounts | null>(
    `${identity(context)}|${yardId}`,
    async () => isMockMode() ? null : adaptNfseSummary(await apiRequest<unknown>(`/impound-nfse/summary${yardId ? `?yard_id=${encodeURIComponent(yardId)}` : ""}`, context)),
    revision,
  );
  return (
    <Card title="Notas fiscais dos liberados">
      <div data-notas-da-lista="">
        {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando as notas…</p> : null}
        {load.status === "forbidden" || load.status === "error" || load.status === "offline" ? <Failure load={load} what="o resumo das notas" onRetry={retry} /> : null}
        {load.status === "ready" && !load.data ? <p className="pat-ab-detail-note">Sem dados de notas neste ambiente.</p> : null}
        {load.status === "ready" && load.data ? (
          <>
            {load.stale ? <StaleDataBanner lastUpdatedAt={load.at} onRetry={retry} /> : null}
            <div className="pat-kpi-row" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
              {NFSE_LIST_FILTERS.map((filter) => {
                const { icon, color } = CARD_LOOK[filter];
                const pressed = active === filter;
                return (
                  <KpiStatCard
                    key={filter}
                    icon={icon}
                    iconBg="var(--surface-panel-muted)"
                    iconColor={color}
                    value={formatCount(load.data!.counts[filter])}
                    label={NFSE_FILTER_LABELS[filter]}
                    hint={pressed ? "clique para tirar o filtro" : "clique para filtrar"}
                    pressed={pressed}
                    onClick={() => onToggle(filter)}
                  />
                );
              })}
            </div>
            {load.data.lockedYards > 0 ? <p className="pat-ab-detail-note" role="note">Há pátio com o cálculo bloqueado por nota parada.</p> : null}
          </>
        ) : null}
      </div>
    </Card>
  );
}

/** "Notas deste processo": uma por serviço da guia, como o servidor classificou; a tela não classifica nem soma. */
export function NfseLinesDetail({ lines }: { readonly lines: readonly ProcessNfseLine[] }) {
  if (lines.length === 0) return null;
  return (
    <section aria-label="Notas deste processo" data-notas-do-processo="" style={{ margin: "10px 0 12px" }}>
      <strong>Notas deste processo</strong>
      {lines.map((line) => (
        <p key={line.chargeId} className="pat-ab-detail-note">
          {line.description ?? "Serviço"} · {formatMoney(line.amount, "BRL")} · {NFSE_LINE_LABELS[line.situation]}
          {line.number ? ` · nº ${line.number}` : ""}
          {(line.situation === "processing" || line.situation === "stuck") && line.daysInProcessing !== null ? ` · há ${line.daysInProcessing} ${line.daysInProcessing === 1 ? "dia" : "dias"}` : ""}
        </p>
      ))}
    </section>
  );
}

const day = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10).split("-").reverse().join("/") : "data não informada");

/** Notas lançadas à mão, só no detalhe (uma linha aberta por vez); as anuladas aparecem marcadas. */
export function ManualNotesDetail({ context, processId }: { readonly context: ProcessesApiContext; readonly processId: string }) {
  const { load, retry } = useKeyedLoad<readonly ManualNote[]>(
    `${identity(context)}|${processId}`,
    async () => {
      if (isMockMode()) return [];
      try {
        return adaptManualNotes(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/manual-fiscal-documents`, context));
      } catch (error) {
        // Veículo ainda em remoção: lista vazia, não é falha.
        if ((error as { reason?: unknown } | null)?.reason === "process_not_eligible") return [];
        throw error;
      }
    },
    0,
  );
  return (
    <section aria-label="Notas lançadas à mão" data-notas-a-mao="" style={{ margin: "10px 0 12px" }}>
      <strong>Notas lançadas à mão</strong>
      {load.status === "loading" ? <p className="pat-ab-detail-note" role="status">Carregando as notas lançadas à mão…</p>
        : load.status !== "ready" ? <Failure load={load} what="as notas lançadas à mão" onRetry={retry} />
          : load.data.length === 0 ? <p className="pat-ab-detail-note">Nenhuma nota lançada à mão.</p>
            : load.data.map((note) => (
              <p key={note.id} className="pat-ab-detail-note">
                {(MANUAL_NOTE_TYPE_LABEL as Readonly<Record<string, string>>)[note.documentType] ?? "Nota"} nº {note.documentNumber} · {day(note.issueDate)} · {note.voided ? "Anulada" : "Ativa"} · lançada à mão{note.justification ? ` · Justificativa: ${note.justification}` : ""}
              </p>
            ))}
    </section>
  );
}
