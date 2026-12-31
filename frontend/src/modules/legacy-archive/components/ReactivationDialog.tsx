import { Fragment, useEffect, useState, type FormEvent } from "react";
import { DetailProp, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Button, Checkbox, Input, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { readUserScreenAccess } from "../../users/users.service";
import type { LegacyArchiveApiContext } from "../legacy-archive.types";
import { formatErpInstant } from "../legacy-archive.labels";
import {
  approveReactivation, decisionLabel, invitationText, listReactivations, readReactivation, reactivationIssueLabel,
  reactivationReasonLabel, reactivationRefusal, resendReactivationInvitation, roleNames, withheldLabel,
  type InvitationStatus, type ReactivationQueueItem, type ReactivationSheet,
} from "../reactivations";

type Load<T> = { readonly status: "loading" } | { readonly status: "ready"; readonly data: T } | { readonly status: "denied" | "error" };
const failure = (error: unknown): { readonly status: "denied" | "error" } => ({ status: error instanceof ApiError && error.status === 403 ? "denied" : "error" });
const when = (value: string | null) => (value ? formatErpInstant(value) : "Sem registro");

/** M11-09b — fila e ficha da conta antiga. A aprovação é individual; o servidor decide quem pode. */
export function ReactivationDialog({ context, actorId, canApprove, onClose }: {
  readonly context: LegacyArchiveApiContext;
  /** Usado só para ler o nome das telas no catálogo do servidor. */
  readonly actorId: string;
  readonly canApprove: boolean;
  readonly onClose: () => void;
}) {
  const [queue, setQueue] = useState<Load<{ items: ReactivationQueueItem[]; next: string | null }>>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ readonly id: string; readonly status: InvitationStatus; readonly name: string } | null>(null);
  const [resendError, setResendError] = useState("");
  const [screenNames, setScreenNames] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    let active = true;
    listReactivations(context).then((data) => { if (active) setQueue({ status: "ready", data }); })
      .catch((error: unknown) => { if (active) setQueue(failure(error)); });
    return () => { active = false; };
  }, [context, revision]);

  useEffect(() => {
    let active = true;
    // Sem os nomes a ficha continua: a ação de tela aparece como "sem nome cadastrado".
    readUserScreenAccess({ ...context }, actorId).then((access) => {
      if (active) setScreenNames(new Map(access.screens.map((screen) => [`screen:${screen.screenId}`, screen.label])));
    }).catch(() => {});
    return () => { active = false; };
  }, [context, actorId]);

  async function more() {
    if (queue.status !== "ready" || !queue.data.next) return;
    try {
      const page = await listReactivations(context, queue.data.next);
      setQueue({ status: "ready", data: { items: [...queue.data.items, ...page.items], next: page.next } });
    } catch (error) {
      setQueue(failure(error));
    }
  }

  async function resend() {
    if (!notice) return;
    setResendError("");
    try {
      const status = await resendReactivationInvitation(context, notice.id);
      setNotice({ ...notice, status });
    } catch (error) {
      setResendError(reactivationRefusal(error));
    }
  }

  return (
    <Modal title="Contas antigas para reativar" size="lg" open onClose={onClose}>
      <div className="contas-antigas">
        {notice ? (
          <div className="contas-antigas__aviso" role="status">
            <span>{notice.name}: {invitationText(notice.status)}</span>
            {canApprove && ["failed", "rate_limited", "pending"].includes(notice.status) ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => void resend()}>Reenviar convite</Button>
            ) : null}
            {resendError ? <span role="alert">{resendError}</span> : null}
          </div>
        ) : null}
        {queue.status === "loading" ? <p role="status">Carregando a fila…</p> : null}
        {queue.status === "denied" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Só o administrador da empresa consulta e aprova contas antigas." /> : null}
        {queue.status === "error" ? (
          <StatePanel tone="error" title="Não foi possível carregar a fila" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={() => { setQueue({ status: "loading" }); setRevision((value) => value + 1); }} />} />
        ) : null}
        {queue.status === "ready" && queue.data.items.length === 0 ? <p className="contas-antigas__vazio">Nenhuma conta antiga espera decisão.</p> : null}
        {queue.status === "ready" && queue.data.items.length > 0 ? (
          <div className="contas-antigas__lista">
            <table className="pat-ab-table">
              <thead><tr><th>Conta antiga</th><th>Última atividade</th><th>Por que espera</th></tr></thead>
              <tbody>
                {queue.data.items.map((item, index) => {
                  const expanded = openId === item.id;
                  const name = `Conta ${index + 1}`;
                  const toggle = () => setOpenId(expanded ? null : item.id);
                  return (
                    <Fragment key={item.id}>
                      <tr className="pat-ab-row" tabIndex={0} aria-expanded={expanded} aria-label={`${name} · ${reactivationReasonLabel(item.reason)}`}
                        onClick={toggle} onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
                          else if (event.key === "Escape") setOpenId(null);
                        }}>
                        <td>{name}</td>
                        <td>{when(item.lastActivityAt)}</td>
                        <td>{reactivationReasonLabel(item.reason)}</td>
                      </tr>
                      {expanded ? (
                        <tr className="pat-ab-detail-row"><td colSpan={3} className="pat-ab-detail-cell">
                          <Sheet context={context} id={item.id} screenNames={screenNames} canApprove={canApprove}
                            onApproved={(status, sheetName) => {
                              setNotice({ id: item.id, status, name: sheetName });
                              setOpenId(null);
                              setRevision((value) => value + 1);
                            }} />
                        </td></tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {queue.data.next ? <Button type="button" variant="ghost" onClick={() => void more()}>Carregar mais</Button> : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function Sheet({ context, id, screenNames, canApprove, onApproved }: {
  readonly context: LegacyArchiveApiContext;
  readonly id: string;
  readonly screenNames: ReadonlyMap<string, string>;
  readonly canApprove: boolean;
  readonly onApproved: (status: InvitationStatus, name: string) => void;
}) {
  const [sheet, setSheet] = useState<Load<ReactivationSheet>>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [decisions, setDecisions] = useState<Readonly<Record<string, "approved" | "denied">>>({});
  const [yards, setYards] = useState<readonly string[]>([]);
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setSheet({ status: "loading" });
    setDecisions({});
    setYards([]);
    setConfirming(false);
    readReactivation(context, id).then((data) => { if (active) setSheet({ status: "ready", data }); })
      .catch((reasonError: unknown) => { if (active) setSheet(failure(reasonError)); });
    return () => { active = false; };
  }, [context, id, revision]);

  if (sheet.status === "loading") return <p role="status" className="pat-ab-detail-note">Carregando a ficha…</p>;
  if (sheet.status !== "ready") {
    return (
      <div className="pat-ab-detail-content">
        <span className="pat-ab-detail-note">{sheet.status === "denied" ? "Acesso não permitido." : "Não foi possível carregar a ficha."}</span>
        {sheet.status === "error" ? <Button type="button" variant="ghost" onClick={() => setRevision((value) => value + 1)}>Tentar de novo</Button> : null}
      </div>
    );
  }
  const data = sheet.data;
  const approved = data.permissions.filter((key) => decisions[key] === "approved").length;
  const pending = data.permissions.filter((key) => !decisions[key]).length;
  const open = canApprove && data.canApprove && !data.approvedAt;
  const decideAll = (decision: "approved" | "denied") => setDecisions(Object.fromEntries(data.permissions.map((key) => [key, decision])));

  function review(event: FormEvent) {
    event.preventDefault();
    if (pending > 0) return setError(`Decida todas as permissões: faltam ${pending}.`);
    if (approved === 0) return setError("Aprove pelo menos uma permissão.");
    if (yards.length === 0) return setError("Marque ao menos um pátio.");
    if (!reason.trim()) return setError("Informe o motivo.");
    setError("");
    setConfirming(true);
  }

  async function confirm() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const status = await approveReactivation(context, id, {
        version: data.version, reason: reason.trim(), yardIds: yards,
        permissions: data.permissions.map((key) => ({ key, decision: decisions[key] })),
      });
      onApproved(status, data.name);
    } catch (failureReason) {
      setError(reactivationRefusal(failureReason));
      setConfirming(false);
      if (failureReason instanceof ApiError && failureReason.reason === "legacy_user_sheet_changed") setRevision((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">{data.name}</DetailProp>
          <DetailProp label="Última atividade">{when(data.lastActivityAt)}</DetailProp>
          <DetailProp label="Perfis sugeridos">{roleNames(data.suggestedRoleKeys)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Retenções">{data.withheldCapabilities.length ? data.withheldCapabilities.map(withheldLabel).join("; ") : "Nenhuma"}</DetailProp>
          <DetailProp label="Perfil antigo">{reactivationIssueLabel(data.mappingIssue)}</DetailProp>
          <DetailProp label="Aprovação">{data.approvedAt ? `Aprovada em ${when(data.approvedAt)}` : "Ainda não aprovada"}</DetailProp>
        </div>
      </div>
      {!data.canApprove && !data.approvedAt ? <p className="pat-ab-detail-note">Esta conta ainda não pode ser aprovada: falta completar o perfil, o e-mail ou o pátio.</p> : null}
      {canApprove ? null : <p className="pat-ab-detail-note">Seu perfil só consulta a ficha.</p>}
      {open ? (
        <form className="contas-antigas__decisao" onSubmit={review} noValidate>
          <div className="contas-antigas__cabecalho">
            <strong>Permissões ({approved} aprovadas, {pending} sem decisão)</strong>
            <Button type="button" size="sm" variant="secondary" onClick={() => decideAll("approved")}>Aprovar todas</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => decideAll("denied")}>Negar todas</Button>
          </div>
          <ul className="contas-antigas__permissoes">
            {data.permissions.map((key) => {
              const label = decisionLabel(key, screenNames);
              return (
                <li key={key}>
                  <span title={label}>{label}</span>
                  <Button type="button" size="sm" variant={decisions[key] === "approved" ? "primary" : "ghost"} aria-pressed={decisions[key] === "approved"}
                    aria-label={`Aprovar: ${label}`} onClick={() => setDecisions((current) => ({ ...current, [key]: "approved" }))}>Aprovar</Button>
                  <Button type="button" size="sm" variant={decisions[key] === "denied" ? "danger" : "ghost"} aria-pressed={decisions[key] === "denied"}
                    aria-label={`Negar: ${label}`} onClick={() => setDecisions((current) => ({ ...current, [key]: "denied" }))}>Negar</Button>
                </li>
              );
            })}
          </ul>
          <fieldset className="contas-antigas__patios">
            <legend>Pátios liberados</legend>
            {data.yards.map((yard) => (
              <Checkbox key={yard.id} label={yard.name} checked={yards.includes(yard.id)}
                onChange={(event) => setYards((current) => (event.target.checked ? [...current, yard.id] : current.filter((value) => value !== yard.id)))} />
            ))}
          </fieldset>
          {confirming ? (
            <div className="contas-antigas__confirmar">
              <p>Reativar {data.name} com {approved} permissões aprovadas, {data.permissions.length - approved} negadas e {yards.length} pátio(s)? O convite de acesso é enviado em seguida.</p>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => setConfirming(false)}>Voltar</Button>
              <Button type="button" disabled={saving} onClick={() => void confirm()}>{saving ? "Salvando…" : "Confirmar"}</Button>
            </div>
          ) : (
            <div className="contas-antigas__confirmar">
              <Input label="Motivo" value={reason} onChange={(event) => setReason(event.target.value)} />
              <Button type="submit">Reativar conta</Button>
            </div>
          )}
        </form>
      ) : null}
      {error ? <p className="contas-antigas__erro" role="alert">{error}</p> : null}
    </div>
  );
}
