import { useMemo, useRef, useState } from "react";

import { Button, Modal } from "../../../components/ui";
import type { PlatformOrganization, PlatformStatusReason } from "../platform.types";
import type { PlatformTenantDetailData } from "../platform-tenant-detail.types";

export const PLATFORM_STATUS_REASONS: readonly PlatformStatusReason[] = ["nonpayment", "customer_request", "security", "other"];
const REASON_LABELS: Record<PlatformStatusReason, string> = { nonpayment: "Inadimplência", customer_request: "Pedido do cliente", security: "Segurança", other: "Outro" };

export function activeUsersInDetail(detail: PlatformTenantDetailData): number {
  return detail.detail?.users.filter((user) => user.status === "active").length ?? 0;
}

export function OrganizationStatusDialog({ organization, detail, onClose, onConfirm, onRefresh = async () => undefined }: { readonly organization: PlatformOrganization; readonly detail: PlatformTenantDetailData; readonly onClose: () => void; readonly onConfirm: (input: { status: "active" | "suspended"; reason: PlatformStatusReason }) => Promise<void>; readonly onRefresh?: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [reason, setReason] = useState<PlatformStatusReason | "">("");
  const [sending, setSending] = useState(false);
  const [mustRefresh, setMustRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const statusInFlight = useRef(false);
  const validRead = detail.source === "api" && !detail.forbidden && !detail.notFound && detail.detail !== null;
  const count = activeUsersInDetail(detail);
  const target = organization.status === "suspended" ? "active" : "suspended";
  const suspending = target === "suspended";
  const valid = validRead && !mustRefresh && name.trim() === organization.name && reason !== "" && !sending;
  const consultedAt = useMemo(() => new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date()), []);
  async function confirm() {
    if (statusInFlight.current) return;
    if (!valid) return;
    statusInFlight.current = true;
    setSending(true);
    setError(null);
    try { await onConfirm({ status: target, reason }); }
    catch { setError("A organização mudou ou a alteração foi recusada. Atualize os dados e confirme novamente."); setMustRefresh(true); statusInFlight.current = false; setSending(false); }
  }
  async function refresh() {
    await onRefresh();
    setName("");
    setReason("");
    setError(null);
    setMustRefresh(false);
  }
  return <Modal title={target === "suspended" ? "Suspender organização" : "Reativar organização"} open onClose={onClose}>
    {!validRead ? <div className="ui-alert ui-alert--warning">Não foi possível consultar os usuários. Atualize antes de confirmar.</div> : <p><strong>Usuários ativos no cadastro consultado: {count}</strong>, às {consultedAt}.</p>}
    <p>{suspending ? "A alteração impede o acesso e encerra sessões desta organização. A contagem representa cadastros ativos, não sessões online." : <>A filial volta a funcionar: a equipe pode entrar de novo. <strong>Ninguém volta conectado:</strong> cada pessoa entra de novo com a própria senha.</>}</p>
    <label className="ui-field"><span>Digite o nome atual</span><input className="ui-input" value={name} onChange={(event) => setName(event.currentTarget.value)} autoComplete="off" /></label>
    <label className="ui-field"><span>Motivo</span><select className="ui-input" value={reason} onChange={(event) => setReason(event.currentTarget.value as PlatformStatusReason | "")}><option value="">Selecione</option>{PLATFORM_STATUS_REASONS.map((value) => <option key={value} value={value}>{REASON_LABELS[value]}</option>)}</select></label>
    {error ? <div role="alert" className="form-error">{error}</div> : null}
    {mustRefresh ? <button type="button" className="pat-btn" onClick={() => void refresh()}>Atualizar os dados</button> : null}
    <div className="platform-organizations__dialog-actions"><button type="button" className="pat-btn" onClick={onClose}>Cancelar</button>{suspending ? <Button type="button" variant="danger" disabled={!valid} onClick={() => void confirm()}>{sending ? "Salvando…" : "Suspender"}</Button> : <button type="button" className="pat-btn pat-btn--primary" disabled={!valid} onClick={() => void confirm()}>{sending ? "Salvando…" : "Reativar"}</button>}</div>
  </Modal>;
}
