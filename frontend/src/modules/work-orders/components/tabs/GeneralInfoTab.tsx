import { CheckCircle2, MapPin, XCircle } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Chip } from "../../../../components/ui";
import { approveOperationalApproval, listPendingApprovals, rejectOperationalApproval } from "../../approval.service";
import { entityTypeLabel } from "../../approval.types";
import type { OperationalApproval } from "../../approval.types";
import { getWorkOrderChecklistLinkKey, getWorkOrderChecklistRoleLabel, getWorkOrderChecklistSourceLabel, workOrderYardLabel } from "../../work-orders.adapter";
import { WorkOrderYardAction } from "../ChangeWorkOrderYardModal";
import { WorkOrderChecklistsPanel, useWorkOrderChecklistsAppearance } from "../WorkOrderChecklistsPanel";
import { WorkOrderFleetCost } from "../WorkOrderFleetCost";
import { WorkOrderRegistryLinksCard } from "../WorkOrderRegistryLinksCard";
import type { WorkOrderDetail, WorkOrderEvent, WorkOrderPriority, WorkOrderStatus, WorkOrdersApiContext } from "../../work-orders.types";

// Ω3F-1 — aba "Informações gerais" do Hub da OS. Migra INTEGRAL o corpo da página de detalhe viva
// (status/cliente-endereço/cadastros vinculados/histórico/aprovação operacional) — não os componentes
// órfãos que o plano citou (fid-analista D-A). Comportamento 1:1 com o detalhe anterior (anti-regressão).

const card: CSSProperties = { background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 14 };
const cellLabel: CSSProperties = { fontSize: 11.5, color: "var(--tela-texto-4)", fontWeight: 600, marginBottom: 4 };
// Densidade da célula (§11): mesmo corpo do InfoCell — o conjunto de vistorias não abre um bloco novo,
// ocupa a célula que já existia com o mesmo peso/tamanho de texto.
const cellValue: CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--text-strong)" };
const cellHint: CSSProperties = { fontSize: 11.5, color: "var(--tela-texto-4)", marginTop: 3, fontWeight: 600 };

const STATUS_META: Record<WorkOrderStatus, { label: string; bg: string; color: string }> = {
  open: { label: "Aberta", bg: "var(--tela-neutro-fundo)", color: "var(--tela-texto-2)" },
  assigned: { label: "Atribuída", bg: "var(--tela-info-fundo)", color: "var(--tela-info)" },
  accepted: { label: "Aceita", bg: "var(--tela-info-fundo)", color: "var(--tela-info)" },
  on_route: { label: "Em rota", bg: "var(--tela-info-fundo)", color: "var(--tela-info)" },
  on_site: { label: "No local", bg: "var(--tela-sucesso-fundo)", color: "var(--tela-ok-marca)" },
  in_progress: { label: "Em atendimento", bg: "var(--tela-aviso-fundo)", color: "var(--tela-aviso-marca)" },
  paused: { label: "Pausada", bg: "var(--tela-aviso-fundo)", color: "var(--tela-aviso-marca)" },
  completed: { label: "Concluída", bg: "var(--tela-sucesso-fundo)", color: "var(--tela-ok-marca)" },
  cancelled: { label: "Cancelada", bg: "var(--tela-perigo-fundo)", color: "var(--tela-perigo-marca)" },
  rejected: { label: "Recusada", bg: "var(--tela-perigo-fundo)", color: "var(--tela-perigo-marca)" },
};
const PRIORITY_LABEL: Record<WorkOrderPriority, string> = { low: "Baixa", medium: "Média", high: "Alta", urgent: "Urgente" };
const PRIORITY_COLOR: Record<WorkOrderPriority, string> = { low: "var(--tela-ok-marca)", medium: "var(--tela-info)", high: "var(--tela-aviso-marca)", urgent: "var(--tela-perigo-marca)" };

export function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => n.toString().padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function InfoCell({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <div style={{ padding: 16 }}>
      <div style={cellLabel}>{label}</div>
      <div style={{ ...cellValue, color: valueColor ?? cellValue.color }}>{value}</div>
    </div>
  );
}

/**
 * CHECKLIST P1 PR-04c-A — a célula de checklist para de mentir sobre o conjunto.
 *
 * Antes: `workOrder.checklistId ? "Vinculado" : "—"` — singular e binário. Com a junção viva, uma ordem com
 * DUAS vistorias dizia "Vinculado": meia-verdade num campo que alimenta prova jurídica (o dossiê de custódia
 * vincula as vistorias da ordem). A célula passa a mostrar o CONJUNTO, uma linha por vistoria, com a etapa e
 * a origem de cada uma.
 *
 * PRECEDÊNCIA — PARECIDA com a do backend, mas NÃO a mesma, e a diferença é o que este comentário existe para
 * não deixar passar:
 *  · backend (`effectiveChecklistSet`): junção viva → VISÃO SINTÉTICA da ordem legada (uma linha derivada do
 *    campo antigo, com `role: "generic"`) → vazio;
 *  · tela: conjunto recebido no payload → campo legado `checklistId` → vazio.
 * O segundo termo difere. E o `GET /work-orders/:id` real SEMPRE manda a chave `checklists`: o detalhe passa
 * por `checklistSetOf`, e a visão sintética existe justamente para o consumidor nunca ver a chave ausente.
 * Logo o fallback abaixo NÃO é o caminho da "ordem legada" — ela chega aqui já como uma linha do conjunto. Ele
 * é o degrade para PAYLOAD QUE NÃO INFORMA o conjunto: servidor anterior ao 04c, DTO de lista, sync.
 *
 * D-007 (degrade honesto) nos três casos:
 *  (a) nenhuma vistoria → "—", como sempre foi;
 *  (b) payload sem o conjunto, só com o campo legado → continua dizendo "Vinculado" (o que se sabe) e declara
 *      "Etapa não informada" (o que NÃO se sabe). Nunca uma etapa chutada;
 *  (c) 2+ vistorias → todas aparecem, cada uma com etapa e origem.
 * O DTO não manda o nome do modelo, então nenhum nome é escrito aqui — o rótulo vem da etapa, que o DTO manda.
 */
function ChecklistSetCell({ workOrder }: { workOrder: WorkOrderDetail }) {
  const links = workOrder.checklists ?? [];

  return (
    <div style={{ padding: 16 }}>
      <div style={cellLabel}>Checklists</div>
      {links.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {links.map((link, index) => {
            const origem = getWorkOrderChecklistSourceLabel(link.source);
            return (
              <div key={getWorkOrderChecklistLinkKey(link, index)} style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                <span style={cellValue}>{getWorkOrderChecklistRoleLabel(link.role)}</span>
                {origem ? <Chip tone={link.source === "resolved" ? "info" : "default"}>{origem}</Chip> : null}
                {link.role ? null : <span style={{ ...cellHint, marginTop: 0 }}>Etapa não informada</span>}
              </div>
            );
          })}
        </div>
      ) : workOrder.checklistId ? (
        <>
          <div style={cellValue}>Vinculado</div>
          <div style={cellHint}>Etapa não informada</div>
        </>
      ) : (
        <div style={cellValue}>—</div>
      )}
    </div>
  );
}

export function GeneralInfoTab({
  workOrder,
  timeline,
  timelineUnavailable = false,
  context,
  canDecide,
  permissions,
  lastUpdatedAt = null,
  onChecklistsChanged,
}: {
  workOrder: WorkOrderDetail;
  timeline: WorkOrderEvent[];
  // B-SAN3-01 — a OS carregou, mas o histórico não: distinto de "sem eventos registrados" (nunca 3 eventos inventados).
  timelineUnavailable?: boolean;
  context: Parameters<typeof listPendingApprovals>[0];
  canDecide: boolean;
  /**
   * B-GUI-02 — as permissões do ator. Com elas, na aparência A ("Na ficha da OS") o painel "Vistorias desta OS" entra no
   * lugar da célula "Checklists" (maquete aprovada, `screen-refs/os-vistorias-3opcoes.reference.html`). Sem elas (o corpo
   * renderizado sozinho), a célula de leitura continua como era.
   */
  permissions?: readonly string[];
  lastUpdatedAt?: string | null;
  onChecklistsChanged?: () => void;
}) {
  const navigate = useNavigate();
  const appearance = useWorkOrderChecklistsAppearance();
  const showChecklistsPanel = permissions !== undefined && appearance === "A";
  const sm = STATUS_META[workOrder.status];
  const initials = (workOrder.customerName ?? "OS").slice(0, 2).toUpperCase();

  const infoCard = (
        <div style={{ ...card, overflow: "hidden" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <div style={{ borderRight: "1px solid var(--tela-neutro-fundo)", borderBottom: "1px solid var(--tela-neutro-fundo)" }}>
              <div style={{ padding: 16 }}>
                <div style={cellLabel}>Status</div>
                <span style={{ fontSize: 12, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: sm.bg, color: sm.color }}>{sm.label}</span>
              </div>
            </div>
            <div style={{ borderBottom: "1px solid var(--tela-neutro-fundo)" }}><InfoCell label="Prioridade" value={PRIORITY_LABEL[workOrder.priority]} valueColor={PRIORITY_COLOR[workOrder.priority]} /></div>
            <div style={{ borderRight: "1px solid var(--tela-neutro-fundo)", borderBottom: "1px solid var(--tela-neutro-fundo)" }}><InfoCell label="Técnico" value={workOrder.assignedOperatorId ? "Atribuída" : "A atribuir"} /></div>
            <div style={{ borderBottom: "1px solid var(--tela-neutro-fundo)" }}><InfoCell label="Agenda" value={fmtDate(workOrder.scheduledFor)} /></div>
            <div style={{ borderRight: "1px solid var(--tela-neutro-fundo)" }}><InfoCell label="Criada em" value={fmtDate(workOrder.createdAt)} /></div>
            <div>
              <InfoCell label="Pátio" value={workOrderYardLabel(workOrder) ?? "Não informado"} />
              {context && permissions ? (
                <WorkOrderYardAction workOrder={workOrder} context={context} permissions={permissions} onChanged={() => onChecklistsChanged?.()} />
              ) : null}
            </div>
            {showChecklistsPanel ? null : <div style={{ gridColumn: "1 / -1", borderTop: "1px solid var(--border-subtle)" }}><ChecklistSetCell workOrder={workOrder} /></div>}
          </div>
        </div>
  );

  const overview = (
      <div className="work-order-cost-overview" style={{ gridColumn: "1 / -1" }}>

        <div style={{ ...card, padding: 20 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Cliente e endereço</div>
            {workOrder.serviceLatitude != null && workOrder.serviceLongitude != null ? (
              <span onClick={() => navigate(`/operations/map?workOrderId=${workOrder.id}`)} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12.5, fontWeight: 700, color: "var(--tela-info)", cursor: "pointer" }}><MapPin size={14} />Abrir no mapa</span>
            ) : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: "var(--tela-info-fundo)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 800, color: "var(--tela-info)", flexShrink: 0 }}>{initials}</div>
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 700 }}>{workOrder.customerName ?? "Cliente não informado"}</div>
              {workOrder.customerPhone ? <div style={{ fontSize: 12, color: "var(--tela-texto-3)", fontFamily: "'JetBrains Mono', monospace" }}>{workOrder.customerPhone}</div> : null}
            </div>
          </div>
          <div style={{ fontSize: 13, color: "var(--tela-texto-2)", lineHeight: 1.6 }}>{[workOrder.serviceAddress, workOrder.serviceCity, workOrder.serviceState, workOrder.serviceZipCode].filter(Boolean).join(" · ") || "Endereço não informado"}</div>
        </div>

        {/* C2: cadastros vinculados (cliente/viatura/equipe/serviço) */}
        <WorkOrderRegistryLinksCard workOrder={workOrder} />
        {permissions?.includes("work_orders:read") ? (
          <WorkOrderFleetCost workOrderId={workOrder.id} context={context}
            permissions={permissions} />
        ) : null}

        {/* timeline */}
        <div className="work-order-cost-overview__history" style={{ ...card, padding: 20 }}>
          <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 14 }}>Histórico</div>
          {timelineUnavailable ? (
            <div data-state="error" style={{ fontSize: 12.5, color: "var(--tela-aviso)" }}>Histórico indisponível no momento.</div>
          ) : timeline.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--tela-texto-4)" }}>Sem eventos registrados.</div>
          ) : (
            timeline.map((ev, i) => (
              <div key={ev.id} style={{ display: "flex", gap: 12, paddingBottom: i < timeline.length - 1 ? 14 : 0 }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <div style={{ width: 9, height: 9, borderRadius: "50%", background: "var(--tela-info)", marginTop: 4 }} />
                  {i < timeline.length - 1 ? <div style={{ width: 2, flex: 1, background: "var(--tela-fio)", marginTop: 2 }} /> : null}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-strong)" }}>{ev.message}</div>
                  <div style={{ fontSize: 11.5, color: "var(--tela-texto-4)", marginTop: 1 }}>{fmtDate(ev.createdAt)}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
  );

  const approvalPanel = <ApprovalPanel workOrderId={workOrder.id} workOrderCode={workOrder.code} context={context} canDecide={canDecide} />;

  if (showChecklistsPanel) {
    // B-GUI-02, aparência A — a ordem da referência: a ficha da OS, o painel das vistorias em largura cheia, e o resto.
    return (
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>{infoCard}</div>
        {approvalPanel}
        <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
          <WorkOrderChecklistsPanel
            workOrder={workOrder}
            timeline={timeline}
            context={context as WorkOrdersApiContext}
            permissions={permissions ?? []}
            appearance="A"
            lastUpdatedAt={lastUpdatedAt}
            onChanged={onChecklistsChanged}
          />
        </div>
        {overview}
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16 }}>
      {/* left */}
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {infoCard}
      </div>

      {/* right — aprovação operacional (real) */}
      {approvalPanel}
      {overview}
    </div>
  );
}

function ApprovalPanel({
  workOrderId,
  workOrderCode,
  context,
  canDecide,
}: {
  workOrderId: string;
  workOrderCode: string;
  context: Parameters<typeof listPendingApprovals>[0];
  canDecide: boolean;
}) {
  const [approval, setApproval] = useState<OperationalApproval | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listPendingApprovals(context, workOrderId);
      setApproval(list[0] ?? null);
    } catch {
      setApproval(null);
    }
    setLoading(false);
  }, [context, workOrderId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve() {
    if (!approval) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await approveOperationalApproval(context, approval.id);
      setApproval(updated);
      setMessage(updated.safeMessage);
    } catch {
      setError("Não foi possível registrar a aprovação.");
    }
    setSubmitting(false);
  }

  async function reject() {
    if (!approval) return;
    if (!reason.trim()) {
      setError("Informe o motivo da reprovação.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const updated = await rejectOperationalApproval(context, approval.id, reason);
      setApproval(updated);
      setMessage(updated.safeMessage);
      setRejecting(false);
    } catch {
      setError("Não foi possível registrar a reprovação.");
    }
    setSubmitting(false);
  }

  const statusChip = (() => {
    if (!approval || approval.status === "pending_approval") return { text: "Aguardando decisão", bg: "var(--tela-aviso-fundo)", color: "var(--tela-aviso-marca)" };
    if (approval.status === "approved") return { text: "Aprovada", bg: "var(--tela-sucesso-fundo)", color: "var(--tela-ok-marca)" };
    return { text: "Reprovada", bg: "var(--tela-perigo-fundo)", color: "var(--tela-perigo-marca)" };
  })();

  return (
    <div style={{ ...card, padding: 20, alignSelf: "flex-start" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
        <div style={{ fontSize: 15, fontWeight: 800 }}>Aprovação operacional</div>
        <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: statusChip.bg, color: statusChip.color }}>{statusChip.text}</span>
      </div>
      <div style={{ fontSize: 12.5, color: "var(--tela-texto-3)", marginBottom: 16, lineHeight: 1.45 }}>Decisão sobre a execução desta OS antes de liberar o faturamento.</div>

      {loading ? (
        <div style={{ fontSize: 12.5, color: "var(--tela-texto-4)" }}>Carregando aprovação…</div>
      ) : !approval ? (
        <div style={{ fontSize: 13, color: "var(--tela-texto-2)" }}>Nenhuma aprovação pendente para esta OS.</div>
      ) : (
        <>
          <div style={{ border: "1px solid var(--tela-fio)", borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
            {[
              { k: "Entidade", v: `${entityTypeLabel(approval.entityType)} · ${workOrderCode}` },
              { k: "Pendência", v: approval.pendingReason },
              { k: "Solicitado por", v: `${approval.requestedBy} · ${fmtDate(approval.requestedAt)}` },
              ...(approval.decidedBy ? [{ k: "Decidido por", v: `${approval.decidedBy} · ${fmtDate(approval.decidedAt)}` }] : []),
              ...(approval.reason ? [{ k: "Motivo", v: approval.reason }] : []),
            ].map((r, i, arr) => (
              <div key={r.k} style={{ display: "flex", gap: 10, padding: "11px 14px", borderBottom: i < arr.length - 1 ? "1px solid var(--tela-neutro-fundo)" : "none" }}>
                <span style={{ fontSize: 12, color: "var(--tela-texto-4)", width: 100, flexShrink: 0 }}>{r.k}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-strong)" }}>{r.v}</span>
              </div>
            ))}
          </div>

          {message ? <div style={{ fontSize: 12.5, color: "var(--tela-ok-marca)", fontWeight: 600, marginBottom: 12 }}>{message}</div> : null}
          {error ? <div style={{ fontSize: 12.5, color: "var(--tela-perigo-marca)", fontWeight: 600, marginBottom: 12 }}>{error}</div> : null}

          {approval.status === "pending_approval" && canDecide ? (
            rejecting ? (
              <div>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo da reprovação (obrigatório)" rows={3} style={{ width: "100%", boxSizing: "border-box", border: "1px solid var(--tela-fio)", borderRadius: 10, padding: 10, fontSize: 13, fontFamily: "inherit", resize: "vertical", marginBottom: 10 }} />
                <div style={{ display: "flex", gap: 10 }}>
                  <button onClick={() => void reject()} disabled={submitting} style={{ flex: 1, padding: "11px", background: "var(--color-status-danger)", border: "none", borderRadius: 10, fontSize: 13.5, fontWeight: 700, color: "var(--tela-sobre-cor)", cursor: submitting ? "default" : "pointer", fontFamily: "inherit", opacity: submitting ? 0.6 : 1 }}>Confirmar reprovação</button>
                  <button onClick={() => { setRejecting(false); setError(null); }} disabled={submitting} style={{ padding: "11px 16px", background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 10, fontSize: 13.5, fontWeight: 700, color: "var(--tela-texto)", cursor: "pointer", fontFamily: "inherit" }}>Cancelar</button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => void approve()} disabled={submitting} style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 7, padding: "11px", background: "var(--tela-sucesso-solido)", border: "none", borderRadius: 10, fontSize: 13.5, fontWeight: 700, color: "var(--tela-sobre-cor)", cursor: submitting ? "default" : "pointer", fontFamily: "inherit", opacity: submitting ? 0.6 : 1 }}><CheckCircle2 size={16} />Aprovar</button>
                <button onClick={() => { setRejecting(true); setError(null); }} disabled={submitting} style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 7, padding: "11px", background: "var(--surface-panel)", border: "1px solid var(--tela-perigo-borda)", borderRadius: 10, fontSize: 13.5, fontWeight: 700, color: "var(--tela-perigo-marca)", cursor: "pointer", fontFamily: "inherit" }}><XCircle size={16} />Reprovar</button>
              </div>
            )
          ) : approval.status === "pending_approval" && !canDecide ? (
            <div style={{ fontSize: 12, color: "var(--tela-texto-4)", textAlign: "center" }}>Você não tem permissão para decidir esta aprovação.</div>
          ) : null}
        </>
      )}
    </div>
  );
}

export default GeneralInfoTab;
