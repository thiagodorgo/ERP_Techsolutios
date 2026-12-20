import type { ReactNode } from "react";
import { BellRing, Building2, Clock3, Truck } from "lucide-react";

import { formatClockTime, StaleDataBanner } from "../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../components/patterns/StatePanel";
import type { Appearance } from "../appearance/appearance.storage";
import type { ConsoleBlockState } from "./dispatch-console.logic";
import type { AuthorityRemovalCall } from "./dispatch-console.service";

export type RemovalCallsPanelProps = {
  readonly appearance: Appearance;
  readonly canRead: boolean;
  readonly canReceive: boolean;
  readonly block: ConsoleBlockState<readonly AuthorityRemovalCall[]>;
  readonly expandedCallId: string | null;
  readonly receivingCallId: string | null;
  readonly message: { readonly tone: "info" | "error"; readonly text: string } | null;
  readonly onExpand: (callId: string) => void;
  readonly onReceive: (callId: string) => void;
  readonly onRetry: () => void;
};

const panelStyle = { background: "var(--ps-surface)", border: "1px solid var(--ps-border)", borderRadius: 14, overflow: "hidden", marginBottom: 14 } as const;
const rowStyle = { width: "100%", minHeight: 44, maxHeight: 44, display: "grid", gridTemplateColumns: "minmax(110px,.8fr) minmax(150px,1.2fr) minmax(130px,1fr) minmax(110px,.8fr)", gap: 12, alignItems: "center", padding: "0 16px", border: 0, borderBottom: "1px solid var(--ps-border-soft)", background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer" } as const;
const ellipsis = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;

function PanelShell({ appearance, children }: { readonly appearance: Appearance; readonly children: ReactNode }) {
  if (appearance === "B") {
    return (
      <section data-aparencia="B" aria-label="Chamados novos" style={{ ...panelStyle, borderLeft: "4px solid var(--ps-info)" }}>
        {children}
      </section>
    );
  }
  if (appearance === "C") {
    return (
      <section data-aparencia="C" aria-label="Chamados novos" style={{ ...panelStyle, boxShadow: "var(--ps-shadow-sm)" }}>
        {children}
      </section>
    );
  }
  return (
    <section data-aparencia="A" aria-label="Chamados novos" style={panelStyle}>
      {children}
    </section>
  );
}

function CallsMessage({ message }: { readonly message: RemovalCallsPanelProps["message"] }) {
  if (!message) return null;
  return (
    <div role={message.tone === "error" ? "alert" : "status"} style={{ margin: "10px 16px", padding: "8px 10px", borderRadius: 8, background: message.tone === "error" ? "var(--ps-danger-soft)" : "var(--ps-info-soft)", color: message.tone === "error" ? "var(--ps-danger-strong)" : "var(--ps-info-strong)", fontSize: 12 }}>
      {message.text}
    </div>
  );
}

/** Só há número quando há leitura boa na tela (pronto ou desatualizado); carregando, erro e sem acesso não afirmam zero. */
function countOf(block: RemovalCallsPanelProps["block"]): number | null {
  return block.status === "ready" || block.status === "empty" ? (block.data?.length ?? 0) : null;
}

function PanelHeader({ count, appearance }: { readonly count: number | null; readonly appearance: Appearance }) {
  const subtitle = appearance === "B" ? "visão analítica da fila de entrada" : appearance === "C" ? "quadro da recepção por etapa" : "fila da autoridade aguardando recepção";
  return (
    <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 16px", borderBottom: "1px solid var(--ps-border-soft)" }}>
      <div>
        <h2 style={{ display: "flex", alignItems: "center", gap: 8, margin: 0, fontSize: 14, fontWeight: 800 }}>
          <BellRing size={16} aria-hidden="true" /> Chamados novos
        </h2>
        <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--ps-text-muted)" }}>{subtitle}</div>
      </div>
      {count === null ? null : (
        <span aria-label={`${count} chamados novos`} style={{ padding: "5px 10px", borderRadius: 999, background: "var(--ps-info-soft)", color: "var(--ps-info-strong)", fontSize: 12, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>
          {count} novos
        </span>
      )}
    </header>
  );
}

function CallDetail({ call, canReceive, receiving, onReceive }: { readonly call: AuthorityRemovalCall; readonly canReceive: boolean; readonly receiving: boolean; readonly onReceive: () => void }) {
  return (
    <div data-detail="removal-call" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, padding: "12px 16px 14px", background: "var(--ps-surface-subtle)", borderBottom: "1px solid var(--ps-border-soft)" }}>
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap", minWidth: 0, fontSize: 12, color: "var(--ps-text-muted)" }}>
        <span><Building2 size={13} aria-hidden="true" /> {call.origin}</span>
        <span><Truck size={13} aria-hidden="true" /> {call.vehiclePlate ?? "Placa não informada"}</span>
        <span><Clock3 size={13} aria-hidden="true" /> Solicitado às {formatClockTime(call.requestedAt) ?? "horário não informado"}</span>
      </div>
      {canReceive ? (
        <button type="button" className="pat-btn pat-btn--primary" style={{ minHeight: 44, flexShrink: 0 }} disabled={receiving} onClick={onReceive}>
          {receiving ? "Recebendo…" : "Receber"}
        </button>
      ) : null}
    </div>
  );
}

function CallsContent(props: RemovalCallsPanelProps) {
  const { block, expandedCallId, canReceive, receivingCallId, onExpand, onReceive, onRetry } = props;
  if (block.status === "loading") return <div data-state="loading" className="pat-skel" style={{ height: 88, margin: 16 }} aria-label="Carregando chamados" />;
  if (block.status === "error") return <div data-state="error"><StatePanel embedded tone="error" title="Não foi possível carregar os chamados" detail={block.error ?? "Tente novamente em instantes."} actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />} /></div>;
  if (block.status === "forbidden") return <div data-state="forbidden"><StatePanel embedded tone="forbidden" title="Sem acesso aos chamados" detail="Seu perfil não inclui a leitura desta fila." /></div>;
  if (!block.data?.length) return <div data-state="empty"><StatePanel embedded tone="empty" title="Nenhum chamado novo" detail="Os chamados abertos da sua organização e do seu alcance aparecem aqui." /></div>;
  return (
    <div data-state={block.stale ? "stale" : "ready"}>
      {block.stale ? <div style={{ padding: "12px 16px 0" }}><StaleDataBanner lastUpdatedAt={block.lastUpdatedAt} onRetry={onRetry} /></div> : null}
      {block.data.map((call) => (
        <div key={call.id}>
          <button type="button" data-row="removal-call" aria-expanded={expandedCallId === call.id} onClick={() => onExpand(call.id)} style={rowStyle}>
            <strong style={ellipsis} title={call.identifier}>{call.identifier}</strong>
            <span style={ellipsis} title={call.origin}>{call.origin}</span>
            <span style={ellipsis} title={call.yardName}>{call.yardName}</span>
            <span style={{ ...ellipsis, fontVariantNumeric: "tabular-nums" }}>{formatClockTime(call.requestedAt) ?? "—"}</span>
          </button>
          {expandedCallId === call.id ? <CallDetail call={call} canReceive={canReceive} receiving={receivingCallId === call.id} onReceive={() => onReceive(call.id)} /> : null}
        </div>
      ))}
    </div>
  );
}

export function RemovalCallsPanel(props: RemovalCallsPanelProps) {
  if (!props.canRead) return null;
  return (
    <PanelShell appearance={props.appearance}>
      <PanelHeader appearance={props.appearance} count={countOf(props.block)} />
      <CallsMessage message={props.message} />
      <CallsContent {...props} />
    </PanelShell>
  );
}
