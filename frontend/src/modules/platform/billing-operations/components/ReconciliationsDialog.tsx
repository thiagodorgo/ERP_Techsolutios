import { CheckCircle2, Hourglass, Scale } from "lucide-react";
import { Fragment, useEffect, useState, type FormEvent } from "react";

import { StatePanel, FilterChip, KpiStatCard, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatCents } from "../../../patios/payments/impound-payments.format";
import { listBillingOrganizations } from "../billing-ops.service";
import {
  decideReconciliation, EVIDENCE_LABEL, listReconciliations, matchesReconciliation, reconciliationRefusal,
  type Reconciliation, type ReconciliationFilter,
} from "../reconciliations";

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly rows: readonly Reconciliation[] }
  | { readonly status: "denied" }
  | { readonly status: "error" };

const FILTER_LABELS: Readonly<Record<ReconciliationFilter, string>> = { open: "Aguardando parecer", different: "Com diferença", closed: "Encerradas" };

const day = (iso: string) => (Number.isNaN(Date.parse(iso)) ? "Sem data" : new Date(iso).toLocaleDateString("pt-BR"));
const money = (value: number | null, missing: string) => (value === null ? missing : `${value < 0 ? "- " : ""}${formatCents(Math.abs(value))}`);

export function ReconciliationsDialog({ canDecide, canReadOrganizations, onClose }: {
  readonly canDecide: boolean;
  readonly canReadOrganizations: boolean;
  readonly onClose: () => void;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState<ReconciliationFilter>("open");
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    listReconciliations().then((rows) => { if (active) setState({ status: "ready", rows }); })
      .catch((reason: unknown) => {
        if (active) setState({ status: reason instanceof ApiError && reason.status === 403 ? "denied" : "error" });
      });
    return () => { active = false; };
  }, [revision]);

  useEffect(() => {
    if (!canReadOrganizations) return;
    let active = true;
    listBillingOrganizations().then((list) => { if (active) setNames(Object.fromEntries(list.map((org) => [org.id, org.name]))); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [canReadOrganizations]);

  const rows = state.status === "ready" ? state.rows : [];
  const visible = rows.filter((row) => matchesReconciliation(row, filter));
  const count = (key: ReconciliationFilter) => rows.filter((row) => matchesReconciliation(row, key)).length;
  const choose = (key: ReconciliationFilter) => { setFilter(key); setOpenId(null); setNotice(""); };
  const organization = (row: Reconciliation) => names[row.tenantId] ?? "Organização sem nome disponível";

  return (
    <Modal title="Conferência de tarifas" size="lg" open onClose={onClose}>
      <div className="acessos-tela">
        {state.status === "loading" ? <p role="status">Consultando as conferências…</p> : null}
        {state.status === "denied" ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode ver a conferência de tarifas." /> : null}
        {state.status === "error" ? (
          <Alert title="Não foi possível consultar as conferências" tone="danger">
            <Button type="button" variant="secondary" onClick={() => { setState({ status: "loading" }); setRevision((value) => value + 1); }}>Tentar de novo</Button>
          </Alert>
        ) : null}
        {state.status === "ready" ? (
          <>
            {notice ? <p className="acessos-tela__salvo" role="status">{notice}</p> : null}
            <div className="pat-kpi-row pat-kpi-row--3">
              <KpiStatCard icon={Hourglass} iconColor="var(--ps-aviso)" iconBg="var(--ps-aviso-fundo)" value={count("open")}
                label={FILTER_LABELS.open} pressed={filter === "open"} onClick={() => choose("open")} />
              <KpiStatCard icon={Scale} iconColor="var(--tela-perigo)" iconBg="var(--ps-superficie-2)" value={count("different")}
                label={FILTER_LABELS.different} pressed={filter === "different"} onClick={() => choose("different")} />
              <KpiStatCard icon={CheckCircle2} iconColor="var(--ps-ok)" iconBg="var(--ps-ok-fundo)" value={count("closed")}
                label={FILTER_LABELS.closed} pressed={filter === "closed"} onClick={() => choose("closed")} />
            </div>
            <FilterChip label={filter === "open" ? null : FILTER_LABELS[filter]} onClear={() => choose("open")} />
            <div className="acessos-tela__lista">
              <table className="pat-ab-table">
                <thead><tr><th>Organização</th><th>Aberta em</th><th>Tarifa estimada</th><th>Tarifa real</th><th>Diferença</th><th>Situação</th></tr></thead>
                <tbody>
                  {visible.length === 0 ? (
                    <tr><td colSpan={6}><p className="acessos-tela__vazio">Nenhuma conferência neste filtro.</p></td></tr>
                  ) : visible.map((row) => {
                    const expanded = openId === row.id;
                    const toggle = () => setOpenId(expanded ? null : row.id);
                    return (
                      <Fragment key={row.id}>
                        <tr className="pat-ab-row" tabIndex={0} aria-expanded={expanded} aria-label={`${organization(row)} · ${day(row.openedAt)}`}
                          onClick={toggle}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
                            else if (event.key === "Escape") setOpenId(null);
                          }}>
                          <td title={organization(row)}>{organization(row)}</td>
                          <td>{day(row.openedAt)}</td>
                          <td>{money(row.expectedFeeCents, "—")}</td>
                          <td>{money(row.actualFeeCents, "Pendente")}</td>
                          <td>{money(row.differenceCents, "—")}</td>
                          <td><StatusPill sm label={row.open ? "Aguardando parecer" : "Encerrada"}
                            bg={row.open ? "var(--ps-aviso-fundo)" : "var(--ps-ok-fundo)"} fg={row.open ? "var(--ps-aviso)" : "var(--ps-ok)"} /></td>
                        </tr>
                        {expanded ? (
                          <tr className="pat-ab-detail-row"><td colSpan={6} className="pat-ab-detail-cell">
                            <Decision row={row} canDecide={canDecide} onDone={(message) => {
                              setNotice(message);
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
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

function Decision({ row, canDecide, onDone }: { readonly row: Reconciliation; readonly canDecide: boolean; readonly onDone: (message: string) => void }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const value = note.trim();
    if (value.length < 3 || value.length > 500) return setError("Escreva o parecer com 3 a 500 letras.");
    setError("");
    setSaving(true);
    try {
      await decideReconciliation(row.id, value);
      onDone("Parecer registrado. A conferência foi encerrada.");
    } catch (failure) {
      const message = reconciliationRefusal(failure);
      if (failure instanceof ApiError && failure.reason === "reconciliation_already_closed") return onDone(message);
      setError(message);
      setSaving(false);
    }
  }

  return (
    <div className="acessos-tela__detalhe">
      <p className="pat-ab-detail-note">{EVIDENCE_LABEL[row.evidence]}{row.closedAt ? ` · Encerrada em ${day(row.closedAt)}` : ""}</p>
      {row.open && canDecide ? (
        <form className="acessos-tela__form" onSubmit={(event) => void submit(event)} noValidate>
          <Input label="Parecer" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          <Button type="submit" disabled={saving}>{saving ? "Registrando…" : "Registrar parecer"}</Button>
        </form>
      ) : row.open ? <p className="pat-ab-detail-note">Seu perfil só consulta a conferência.</p> : null}
      {error ? <p className="acessos-tela__erro" role="alert">{error}</p> : null}
    </div>
  );
}
