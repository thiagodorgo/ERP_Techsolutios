import type { CSSProperties } from "react";

import { Alert, Button, EmptyState } from "../../../../components/ui";
import { describeApprovalUndo, describeEventPayload, formatDateTime, truncateHash } from "../processes.adapter";
import type { CustodyEventItem } from "../processes.types";

// Timeline vertical densa (§11) da cadeia de custódia (I2). Ordenada por seq (garantido no adapter). Cada evento
// mostra o rótulo PT-BR (typeLabel do backend), a data/hora, o payload amigável e os hashes como PROVA (truncados,
// §2.8). Append-only na origem — a UI só lê.
const listStyle: CSSProperties = { listStyle: "none", margin: 0, padding: 0, position: "relative" };
const itemStyle: CSSProperties = { position: "relative", paddingLeft: 26, paddingBottom: 18, borderLeft: "2px solid var(--tela-fio)", marginLeft: 6 };
const dotStyle: CSSProperties = { position: "absolute", left: -7, top: 2, width: 12, height: 12, borderRadius: "50%", background: "var(--tela-info)", border: "2px solid var(--surface-panel)" };
const seqStyle: CSSProperties = { display: "inline-flex", minWidth: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: 6, background: "var(--tela-info-fundo)", color: "var(--tela-info-forte)", fontSize: 11, fontWeight: 800, marginRight: 8, fontVariantNumeric: "tabular-nums" };
const titleRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
const dateStyle: CSSProperties = { fontSize: 12, color: "var(--text-secondary)" };
const payloadRow: CSSProperties = { fontSize: 13, color: "var(--tela-texto)", marginTop: 4 };
const hashStyle: CSSProperties = { fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: 11, color: "var(--tela-texto-4)", marginTop: 3 };

export function ProcessTimeline({ events, unread = false, onRetry }: {
  readonly events: readonly CustodyEventItem[];
  /** A última leitura falhou: o que se vê é o que já se tinha lido. Falha nunca aparece como histórico vazio. */
  readonly unread?: boolean;
  readonly onRetry?: () => void;
}) {
  if (unread) {
    return (
      <>
        <Alert title={events.length > 0 ? "Não foi possível atualizar o histórico" : "Não foi possível carregar o histórico"} tone="warning">
          {events.length > 0 ? "Os eventos abaixo são os da última leitura; pode haver outros mais novos." : "A leitura dos eventos falhou. Isto não quer dizer que não haja eventos."}
        </Alert>
        {onRetry ? <div style={{ margin: "8px 0 14px" }}><Button type="button" size="sm" variant="secondary" onClick={onRetry}>Ler o histórico de novo</Button></div> : null}
        {events.length > 0 ? <ProcessTimeline events={events} /> : null}
      </>
    );
  }
  if (events.length === 0) {
    return (
      <EmptyState
        title="Nenhum evento de custódia registrado"
        detail="A linha do tempo é preenchida automaticamente conforme o processo avança (recepção, vaga, vistoria, mudanças de estado)."
      />
    );
  }

  // Ordem determinística por seq (append-only na origem) — garantida no componente (defense-in-depth).
  const ordered = [...events].sort((a, b) => a.seq - b.seq);

  return (
    <ol style={listStyle}>
      {ordered.map((event) => {
        const entries = event.approvalUndo ? describeApprovalUndo(event.approvalUndo) : describeEventPayload(event.payload);
        return (
          <li key={event.id} style={itemStyle}>
            <span style={dotStyle} aria-hidden />
            <div style={titleRow}>
              <span style={seqStyle} aria-label={`Evento número ${event.seq}`}>
                {event.seq}
              </span>
              <strong>{event.typeLabel}</strong>
              <span style={dateStyle}>· {formatDateTime(event.occurredAt)}</span>
            </div>
            {entries.length > 0 ? (
              <div style={payloadRow}>
                {entries.map((entry) => (
                  <span key={entry.label} style={{ marginRight: 12 }}>
                    <span style={{ color: "var(--tela-texto-3)" }}>{entry.label}:</span> {entry.value}
                  </span>
                ))}
              </div>
            ) : null}
            <div style={hashStyle} title="Código que denuncia qualquer alteração neste registro ou no anterior">
              Prova de integridade {truncateHash(event.hash)} · do registro anterior {truncateHash(event.prevHash)}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default ProcessTimeline;
