import { CheckCircle2, CircleSlash, Lock, SlidersHorizontal } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { FilterChip, KpiStatCard, StatusPill } from "../../../components/patterns";
import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import {
  adjustmentLabel, countScreens, matchesScreenFilter, openClosedLabel, SCREEN_FILTER_LABELS, screenAction,
  screenRefusalMessage, type ScreenAccessRow, type ScreenAction, type ScreenFilter, type UserScreenAccess,
} from "../screen-access.view-model";
import { readUserScreenAccess, restoreUserScreenGrant, setUserScreenGrant } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

const ACTION_LABEL: Readonly<Record<ScreenAction, string>> = {
  allow: "Liberar tela", deny: "Bloquear tela", restore: "Voltar ao padrão",
};

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: UserScreenAccess }
  | { readonly status: "denied" }
  | { readonly status: "error" };

function Result({ value }: { readonly value: "open" | "closed" }) {
  const open = value === "open";
  return <StatusPill sm label={openClosedLabel(value)} bg={open ? "var(--ps-ok-fundo)" : "var(--ps-superficie-2)"}
    fg={open ? "var(--ps-ok)" : "var(--ps-texto-mudo)"} dot={open ? "var(--ps-ok)" : "var(--ps-texto-mudo)"} />;
}

export function UserScreenAccessDialog({ user, context, canAdjust, onClose }: {
  readonly user: User;
  readonly context: UsersApiContext;
  /** Só quem gerencia a pessoa altera; o servidor decide de qualquer forma. */
  readonly canAdjust: boolean;
  readonly onClose: () => void;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState<ScreenFilter>("all");
  const [module, setModule] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const current = useRef({ context, userId: user.id });
  current.current = { context, userId: user.id };

  useEffect(() => {
    let active = true;
    setState((previous) => previous.status === "ready" ? previous : { status: "loading" });
    readUserScreenAccess(context, user.id).then((data) => { if (active) setState({ status: "ready", data }); })
      .catch((reason: unknown) => {
        if (active) setState({ status: reason instanceof ApiError && reason.status === 403 ? "denied" : "error" });
      });
    return () => { active = false; };
  }, [context, user.id, revision]);

  const rows = state.status === "ready" ? state.data.screens : [];
  const counts = countScreens(rows);
  const modules = [...new Set(rows.map((row) => row.moduleLabel))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const visible = rows.filter((row) => matchesScreenFilter(row, filter) && (module === "all" || row.moduleLabel === module))
    .sort((a, b) => a.moduleLabel.localeCompare(b.moduleLabel, "pt-BR") || a.label.localeCompare(b.label, "pt-BR"));
  const toggleFilter = (next: ScreenFilter) => { setFilter(filter === next ? "all" : next); setOpenId(null); };

  return (
    <Modal title={`Acessos por tela · ${user.name}`} size="lg" open onClose={onClose}>
      <div className="acessos-tela">
        {state.status === "loading" ? <p role="status">Consultando os acessos…</p> : null}
        {state.status === "denied" ? (
          <Alert title="Acesso não permitido" tone="warning">Só o administrador da empresa consulta os acessos por tela.</Alert>
        ) : null}
        {state.status === "error" ? (
          <Alert title="Não foi possível consultar os acessos" tone="danger">
            <Button type="button" variant="secondary" onClick={() => setRevision((value) => value + 1)}>Tentar de novo</Button>
          </Alert>
        ) : null}
        {state.status === "ready" ? (
          <>
            {state.data.target.state !== "active" ? (
              <Alert title="Este usuário não está ativo" tone="warning">Enquanto estiver assim, nenhuma tela abre para ele.</Alert>
            ) : null}
            {saved ? <p className="acessos-tela__salvo" role="status">{saved}</p> : null}
            <div className="acessos-tela__indicadores">
              <KpiStatCard icon={CheckCircle2} iconColor="var(--ps-ok)" iconBg="var(--ps-ok-fundo)" value={counts.open}
                label="Telas liberadas" pressed={filter === "open"} onClick={() => toggleFilter("open")} />
              <KpiStatCard icon={CircleSlash} iconColor="var(--ps-texto-mudo)" iconBg="var(--ps-superficie-2)" value={counts.closed}
                label="Telas fechadas" pressed={filter === "closed"} onClick={() => toggleFilter("closed")} />
              <KpiStatCard icon={SlidersHorizontal} iconColor="var(--color-core-primary)" iconBg="var(--ps-superficie-2)" value={counts.adjusted}
                label="Com ajuste individual" pressed={filter === "adjusted"} onClick={() => toggleFilter("adjusted")} />
              <KpiStatCard icon={Lock} iconColor="var(--tela-perigo)" iconBg="var(--ps-superficie-2)" value={counts.blocked}
                label="Falta a operação" pressed={filter === "blocked"} onClick={() => toggleFilter("blocked")} />
            </div>
            <div className="acessos-tela__filtros">
              <Select label="Módulo" value={module} onChange={(event) => { setModule(event.target.value); setOpenId(null); }}>
                <option value="all">Todos os módulos</option>
                {modules.map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
              <FilterChip label={filter === "all" ? null : SCREEN_FILTER_LABELS[filter]} onClear={() => setFilter("all")} />
            </div>
            <div className="acessos-tela__lista">
              <table className="pat-ab-table">
                <thead><tr><th>Tela</th><th>Módulo</th><th>Padrão do perfil</th><th>Ajuste</th><th>Resultado</th></tr></thead>
                <tbody>
                  {visible.length === 0 ? (
                    <tr><td colSpan={5}><p className="acessos-tela__vazio">Nenhuma tela com este filtro.</p></td></tr>
                  ) : visible.map((row) => {
                    const expanded = openId === row.screenId;
                    const toggle = () => setOpenId(expanded ? null : row.screenId);
                    return (
                      <Fragment key={row.screenId}>
                        <tr className="pat-ab-row" tabIndex={0} aria-expanded={expanded}
                          aria-label={`${row.label} · ${openClosedLabel(row.result)}`} onClick={toggle}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
                            else if (event.key === "Escape") setOpenId(null);
                          }}>
                          <td title={row.label}>{row.label}</td>
                          <td title={row.moduleLabel}>{row.moduleLabel}</td>
                          <td>{openClosedLabel(row.default)}</td>
                          <td title={adjustmentLabel(row)}>{adjustmentLabel(row)}</td>
                          <td><Result value={row.result} /></td>
                        </tr>
                        {expanded ? (
                          <tr className="pat-ab-detail-row"><td colSpan={5} className="pat-ab-detail-cell">
                            <ScreenDetail key={`${row.screenId}:${row.adjustment}`} row={row} canAdjust={canAdjust}
                              onSubmit={async (action, reason, expiresAt) => {
                                const userId = user.id;
                                if (action === "restore") await restoreUserScreenGrant(context, userId, row.adjustmentId as string, reason);
                                else await setUserScreenGrant(context, userId, row.screenId, action, reason, expiresAt);
                                if (current.current.context !== context || current.current.userId !== userId) return;
                                setSaved(`${ACTION_LABEL[action]} em “${row.label}” salvo. A pessoa precisa entrar de novo.`);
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

function ScreenDetail({ row, canAdjust, onSubmit }: {
  readonly row: ScreenAccessRow;
  readonly canAdjust: boolean;
  readonly onSubmit: (action: ScreenAction, reason: string, expiresAt: string | null) => Promise<void>;
}) {
  const action = screenAction(row);
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const note = !canAdjust ? "Seu perfil só consulta o acesso desta pessoa."
    : !row.adjustable ? "Esta tela segue o perfil da pessoa e não aceita ajuste individual."
      : row.blockedByAction ? "A tela está aberta no perfil, mas falta a permissão da operação. Ajuste o perfil da pessoa."
        : null;
  const expiresAt = action === "allow" && until ? new Date(`${until}T23:59:59`) : null;

  function review(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return setError("Informe o motivo.");
    if (action === "allow" && !(expiresAt && expiresAt.getTime() > Date.now())) return setError("Informe até quando a liberação vale.");
    setError("");
    setConfirming(true);
  }

  async function confirm() {
    if (!action || saving) return;
    setSaving(true);
    setError("");
    try {
      await onSubmit(action, reason.trim(), expiresAt?.toISOString() ?? null);
    } catch (failure) {
      setError(failure instanceof ApiError ? screenRefusalMessage(failure.status, failure.reason) : screenRefusalMessage(undefined, undefined));
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="acessos-tela__detalhe">
      <p className="pat-ab-detail-note">
        Padrão do perfil: {openClosedLabel(row.default).toLowerCase()} · {adjustmentLabel(row)} · Resultado: {openClosedLabel(row.result).toLowerCase()}
      </p>
      {note ? <p className="pat-ab-detail-note">{note}</p> : null}
      {canAdjust && action ? (
        confirming ? (
          <div className="acessos-tela__confirmar">
            <p>{ACTION_LABEL[action]} em “{row.label}”? Motivo: {reason.trim()}{expiresAt ? ` · vale até ${expiresAt.toLocaleDateString("pt-BR")}` : ""}.
              As sessões abertas da pessoa serão encerradas.</p>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => setConfirming(false)}>Voltar</Button>
            <Button type="button" variant={action === "deny" ? "danger" : "primary"} disabled={saving} onClick={() => void confirm()}>
              {saving ? "Salvando…" : "Confirmar"}
            </Button>
          </div>
        ) : (
          <form className="acessos-tela__form" onSubmit={review} noValidate>
            <Input label="Motivo" value={reason} onChange={(event) => setReason(event.target.value)} />
            {action === "allow" ? <Input label="Vale até" type="date" value={until} onChange={(event) => setUntil(event.target.value)} /> : null}
            <Button type="submit" variant={action === "deny" ? "danger" : "primary"}>{ACTION_LABEL[action]}</Button>
          </form>
        )
      ) : null}
      {error ? <p className="acessos-tela__erro" role="alert">{error}</p> : null}
    </div>
  );
}
