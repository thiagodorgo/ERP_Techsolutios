import { ArrowLeft } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { DetailProp, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getOperationalApproval } from "../approval.service";
import { entityTypeLabel } from "../approval.types";
import type { ApprovalApiContext, OperationalApproval } from "../approval.types";
import { useApprovalContext } from "../useApprovalsQueue";
import { ApprovalDecisionPanel, useApprovalDecision } from "./ApprovalDecisionPanel";
import { AGE_COLOR, APPROVAL_STATUS_PILL, formatApprovalDate, formatPendingAge } from "./ApprovalsPage";

// "Aprovação · detalhe" (sc_approvalDetail) — Onda 1. Lê o :approvalId REAL da rota (useParams) e consome
// GET /api/v1/approvals/:approvalId. D-007: SÓ os campos reais do DTO — REMOVIDOS itens do pedido, centro
// de custo, alçada/threshold, trilha de 3 passos e "Solicitar revisão" (todos fabricados).
// Nomes e número do registro aparecem quando a leitura os fornece.
// B-PADRAO-ONDAS-WEB 3C — o endereço de um registro só: não há lista nem soma, então não há cartão nem gráfico.

const columnsStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const stackStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-12)" };

function Shell({ subtitle, children }: { readonly subtitle?: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Operação"
        title="Detalhe da aprovação"
        subtitle={subtitle}
        actions={
          <Link className="pat-btn" to="/approvals" style={{ textDecoration: "none" }}>
            <ArrowLeft size={15} aria-hidden /> Voltar à fila
          </Link>
        }
      />
      {children}
    </section>
  );
}

export function ApprovalDetailView({
  approval: loaded,
  context,
  canDecide,
  onChanged,
  now,
}: {
  approval: OperationalApproval;
  context: ApprovalApiContext;
  canDecide: boolean;
  onChanged?: () => void;
  now?: Date;
}) {
  const [decided, setDecided] = useState<OperationalApproval | null>(null);
  const decision = useApprovalDecision(
    context,
    useCallback(
      (updated: OperationalApproval) => {
        setDecided(updated);
        onChanged?.();
      },
      [onChanged],
    ),
  );
  // Uma leitura pedida antes da decisão pode chegar depois dela: o registro decidido não volta a pendente.
  const approval = decided && loaded.status === "pending_approval" ? decided : loaded;
  const status = APPROVAL_STATUS_PILL[approval.status];
  const age = formatPendingAge(approval.requestedAt, now);

  return (
    <div style={columnsStyle}>
      <div style={{ flex: "2 1 420px", minWidth: 0 }}>
        <Card title="Aprovação operacional" action={<StatusPill sm label={status.label} bg={status.bg} fg={status.fg} />}>
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-col">
              <DetailProp label="Tipo">{entityTypeLabel(approval.entityType)}</DetailProp>
              {approval.recordNumber ? <DetailProp label="Número do registro">{approval.recordNumber}</DetailProp> : null}
              {approval.requestedByName ? <DetailProp label="Solicitado por">{approval.requestedByName}</DetailProp> : null}
              <DetailProp label="Pendência">{approval.pendingReason}</DetailProp>
              <DetailProp label="Solicitado em">{formatApprovalDate(approval.requestedAt)}</DetailProp>
              {approval.status === "pending_approval" ? (
                <DetailProp label="Espera">
                  <StatusPill sm label={age.label} bg={AGE_COLOR[age.tone].bg} fg={AGE_COLOR[age.tone].fg} />
                </DetailProp>
              ) : null}
            </div>
            {approval.workOrderId ? (
              <div className="pat-ab-detail-actions">
                <Link className="pat-btn" to={`/work-orders/${approval.workOrderId}`}>
                  Abrir ordem de serviço
                </Link>
              </div>
            ) : null}
          </div>
        </Card>
      </div>
      <div style={{ flex: "1 1 280px", minWidth: 0 }}>
        <Card title="Decisão">
          <div style={stackStyle} aria-live="polite">
            {approval.status === "pending_approval" ? (
              <ApprovalDecisionPanel approval={approval} canDecide={canDecide} decision={decision} />
            ) : (
              <div className="pat-ab-detail-col">
                <p style={{ margin: 0 }}>{approval.status === "approved" ? "Aprovação registrada." : "Reprovação registrada."}</p>
                <DetailProp label="Decidido por">{approval.decidedByName ?? "Não informado"}</DetailProp>
                <DetailProp label="Decidido em">{approval.decidedAt ? formatApprovalDate(approval.decidedAt) : "Não informado"}</DetailProp>
                <DetailProp label="Motivo">{approval.reason ?? approval.note ?? "Não informado"}</DetailProp>
                {approval.reason && approval.note ? <DetailProp label="Observação">{approval.note}</DetailProp> : null}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

export function ApprovalDetailPage() {
  const { approvalId } = useParams<{ approvalId: string }>();
  const { activeContext } = useTenantContext();
  // Outra aprovação ou outra organização recomeça a tela: nada da anterior fica à vista.
  return <ApprovalDetailForContext key={`${activeContext?.tenantId ?? ""}|${approvalId ?? ""}`} approvalId={approvalId} />;
}

type DetailStatus = "loading" | "ready" | "forbidden" | "not_found" | "error";

function ApprovalDetailForContext({ approvalId }: { readonly approvalId: string | undefined }) {
  const navigate = useNavigate();
  const context = useApprovalContext();
  const { permissions } = usePermissions();
  // Paridade EXATA com a fila: decidir = work_orders:cancel OU :approve.
  const canDecide = permissions.includes("work_orders:cancel") || permissions.includes("work_orders:approve");

  const [approval, setApproval] = useState<OperationalApproval | null>(null);
  const [status, setStatus] = useState<DetailStatus>("loading");
  const lastGoodAt = useRef<string | null>(null);

  const load = useCallback(
    async (background = false) => {
      if (!approvalId) {
        setStatus("not_found");
        return;
      }
      if (!background) setStatus("loading");
      try {
        const loaded = await getOperationalApproval(context, approvalId);
        lastGoodAt.current = new Date().toISOString();
        setApproval(loaded);
        setStatus("ready");
      } catch (err) {
        const code = err instanceof ApiError ? err.status : null;
        // Recusa ou registro inexistente tiram os dados da tela; queda de rede ou do servidor mantém o que já veio.
        if (code === 401 || code === 403) {
          setApproval(null);
          setStatus("forbidden");
        } else if (code === 404) {
          setApproval(null);
          setStatus("not_found");
        } else setStatus("error");
      }
    },
    [approvalId, context],
  );

  useEffect(() => {
    void load();
  }, [load]);
  // Sem re-polling depois da recusa ou de "não encontrada".
  useAutoRefresh(load, { enabled: status !== "forbidden" && status !== "not_found" });

  const onChanged = useCallback(() => {
    // O badge de pendências no shell escuta este evento para recontar.
    window.dispatchEvent(new Event("approvals:changed"));
  }, []);

  if (approval) {
    return (
      <Shell subtitle={approval.pendingReason}>
        {status === "error" ? <StaleDataBanner lastUpdatedAt={lastGoodAt.current} onRetry={() => void load()} /> : null}
        <ApprovalDetailView approval={approval} context={context} canDecide={canDecide} onChanged={onChanged} />
      </Shell>
    );
  }

  return (
    <Shell>
      {status === "forbidden" ? (
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para consultar esta aprovação. Fale com um administrador se precisar deste acesso."
        />
      ) : status === "not_found" ? (
        <StatePanel
          tone="not-found"
          title="Aprovação não encontrada"
          detail="Ela pode já ter sido decidida ou não pertence a esta organização."
          actions={<StatePanelAction label="Voltar à fila" onClick={() => navigate("/approvals")} />}
        />
      ) : status === "error" ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar a aprovação"
          detail="Houve uma falha ao buscar os dados desta aprovação."
          actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />}
        />
      ) : (
        <Card>
          <Skeleton lines={6} />
        </Card>
      )}
    </Shell>
  );
}

export default ApprovalDetailPage;
