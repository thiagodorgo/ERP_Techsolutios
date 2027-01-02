import { StatePanel, StatePanelAction } from "../../../components/patterns";
import { CheckCircle2, CircleSlash, Lock, SlidersHorizontal } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { FilterChip, KpiStatCard, StatusPill } from "../../../components/patterns";
import { Alert, Button, Input, Modal, Select } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import {
  adjustmentLabel, countScreens, matchesScreenFilter, openClosedLabel, SCREEN_FILTER_LABELS, screenAction,
  screenRefusalMessage, type ScreenAccessModule, type ScreenAccessRow, type ScreenAction, type ScreenFilter, type UserScreenAccess,
} from "../screen-access.view-model";
import { readUserScreenAccess, restoreUserScreenGrant, setUserScreenGrant } from "../users.service";
import type { User, UsersApiContext } from "../users.types";

const ACTION_LABEL: Readonly<Record<ScreenAction, string>> = {
  allow: "Liberar tela", deny: "Bloquear tela", restore: "Voltar ao padrão",
};

/** "Tela Estoque em custódia liberada até 03/01/2027. A pessoa precisa entrar de novo." */
function savedMessage(action: ScreenAction, module: string | undefined, screen: string, expiresAt: string | null): string {
  const what = module ? `Módulo ${module}` : `Tela ${screen}`;
  const end = module ? "o" : "a";
  const until = action === "allow" && expiresAt ? ` até ${new Date(expiresAt).toLocaleDateString("pt-BR")}` : "";
  const done = action === "allow" ? `liberad${end}${until}` : action === "deny" ? `bloquead${end}` : "de volta ao padrão do perfil";
  return `${what} ${done}. A pessoa precisa entrar de novo.`;
}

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
  const labels = rows.map((row) => row.label);
  // Nome que se repete leva o módulo ao lado.
  const nameOf = (row: ScreenAccessRow) => labels.indexOf(row.label) === labels.lastIndexOf(row.label) ? row.label : `${row.label} · ${row.moduleLabel}`;
  const toggleFilter = (next: ScreenFilter) => { setFilter(filter === next ? "all" : next); setOpenId(null); };

  return (
    <Modal title={`Acessos por tela · ${user.name}`} size="lg" open onClose={onClose}>
      <div className="acessos-tela">
        {state.status === "loading" ? <p role="status">Consultando os acessos…</p> : null}
        {state.status === "denied" ? (
          <StatePanel tone="forbidden" title="Acesso não permitido" detail="Você não pode consultar os acessos desta pessoa." />
        ) : null}
        {state.status === "error" ? (
          <StatePanel tone="error" title="Não foi possível consultar os acessos" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={() => setRevision((value) => value + 1)} />} />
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
                          aria-label={`${nameOf(row)} · ${openClosedLabel(row.result)}`} onClick={toggle}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
                            else if (event.key === "Escape") setOpenId(null);
                          }}>
                          <td title={nameOf(row)}>{nameOf(row)}</td>
                          <td title={row.moduleLabel}>{row.moduleLabel}</td>
                          <td>{openClosedLabel(row.default)}</td>
                          <td title={adjustmentLabel(row)}>{adjustmentLabel(row)}</td>
                          <td><Result value={row.result} /></td>
                        </tr>
                        {expanded ? (
                          <tr className="pat-ab-detail-row"><td colSpan={5} className="pat-ab-detail-cell">
                            <ScreenDetail key={`${user.id}:${state.data.target.state}:${row.screenId}:${row.adjustment}`} row={row} name={nameOf(row)} canAdjust={canAdjust} modules={state.data.modules ?? []}
                              onSubmit={async (action, reason, expiresAt, accessMode, moduleKey) => {
                                const userId = user.id;
                                if (action === "restore") await restoreUserScreenGrant(context, userId, row.adjustmentId as string, reason);
                                else await setUserScreenGrant(context, userId, row.screenId, action, reason, expiresAt, accessMode, moduleKey);
                                if (current.current.context !== context || current.current.userId !== userId) return;
                                const scope = state.data.modules?.find((item) => item.key === (action === "restore" ? row.adjustmentModuleKey : moduleKey))?.label;
                                setSaved(savedMessage(action, scope, nameOf(row), expiresAt));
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

function ScreenDetail({ row, name, canAdjust, modules, onSubmit }: {
  readonly row: ScreenAccessRow;
  readonly name: string;
  readonly modules: readonly ScreenAccessModule[];
  readonly canAdjust: boolean;
  readonly onSubmit: (action: ScreenAction, reason: string, expiresAt: string | null, accessMode: "view" | "use", moduleKey?: string) => Promise<void>;
}) {
  const [action, setAction] = useState(() => screenAction(row));
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const [accessMode, setAccessMode] = useState<"view" | "use">(row.canGrantView ? "view" : "use");
  const [moduleKey, setModuleKey] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // A capacidade específica inclui a exceção do gestor; manageable é só o alcance geral da lista.
  const mayAct = (action === "restore" ? row.canRestore : action === "deny" ? row.canBlock : row.canGrantView || row.canGrantUse) === true;
  const scopeOptions = modules.filter((item) => row.moduleKeys?.includes(item.key)
    && (action === "deny" ? item.canBlock : accessMode === "view" ? item.canGrantView : item.canGrantUse));
  const selectedModule = scopeOptions.find((item) => item.key === moduleKey);
  const requiresExpiration = selectedModule?.requiresExpiration ?? row.requiresExpiration === true;
  const note = !row.adjustable ? "Esta tela segue o perfil da pessoa e não aceita ajuste individual."
      : !mayAct ? !canAdjust ? "Seu perfil só consulta o acesso desta pessoa."
        : "Você só pode liberar o que já possui. Para ampliar ou alterar o próprio acesso, peça ao gestor do grupo."
        : row.blockedByAction ? "Escolha Ver ou Usar para liberar também a operação desta tela." : null;
  const expiresAt = action === "allow" && until ? new Date(`${until}T23:59:59`) : null;

  function review(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return setError("Informe o motivo.");
    if (action === "allow" && ((requiresExpiration && !expiresAt) || (expiresAt && !(expiresAt.getTime() > Date.now())))) return setError("Informe até quando a liberação vale.");
    setError("");
    setConfirming(true);
  }

  async function confirm() {
    if (!action || saving) return;
    setSaving(true);
    setError("");
    try {
      await onSubmit(action, reason.trim(), expiresAt?.toISOString() ?? null, accessMode, selectedModule?.key);
    } catch (failure) {
      setError(failure instanceof ApiError ? screenRefusalMessage(failure.status, failure.reason) : screenRefusalMessage(undefined, undefined));
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="acessos-tela__detalhe">
      {note ? <p className="pat-ab-detail-note">{note}</p> : null}
      {mayAct && action ? (
        confirming ? (
          <div className="acessos-tela__confirmar">
            <p>{ACTION_LABEL[action]} em “{selectedModule?.label ?? modules.find((item) => item.key === row.adjustmentModuleKey)?.label ?? name}”? Motivo: {reason.trim()}{expiresAt ? ` · vale até ${expiresAt.toLocaleDateString("pt-BR")}` : ""}.
              As sessões abertas da pessoa serão encerradas.</p>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => setConfirming(false)}>Voltar</Button>
            <Button type="button" variant={action === "deny" ? "danger" : "primary"} disabled={saving} onClick={() => void confirm()}>
              {saving ? "Salvando…" : "Confirmar"}
            </Button>
          </div>
        ) : (
          <form className="acessos-tela__form" onSubmit={review} noValidate>
            <Input label="Motivo" value={reason} onChange={(event) => setReason(event.target.value)} />
            {row.adjustment === "none" && row.result === "open" && row.canBlock && (row.canGrantView || row.canGrantUse) ? (
              <Select label="Alteração" value={action} onChange={(event) => { setAction(event.target.value as ScreenAction); setModuleKey(""); setError(""); }}>
                <option value="deny">Bloquear</option>
                <option value="allow">Liberar Ver ou Usar</option>
              </Select>
            ) : null}
            {action === "allow" ? (
              <Select label="Acesso" value={accessMode} onChange={(event) => { setAccessMode(event.target.value as "view" | "use"); setModuleKey(""); }}>
                {row.canGrantView ? <option value="view">Ver</option> : null}
                {row.canGrantUse ? <option value="use">Usar</option> : null}
              </Select>
            ) : null}
            {(action === "allow" || action === "deny") && scopeOptions.length > 0 ? (
              <Select label="Aplicar em" value={moduleKey} onChange={(event) => setModuleKey(event.target.value)}>
                <option value="">Esta tela</option>
                {scopeOptions.map((item) => <option key={item.key} value={item.key}>Módulo: {item.label}</option>)}
              </Select>
            ) : null}
            {action === "allow" ? <Input label="Vale até" type="date" value={until} onChange={(event) => setUntil(event.target.value)} /> : null}
            {action === "allow" ? <p className="pat-ab-detail-note">{requiresExpiration ? "Prazo obrigatório: este acesso envolve dinheiro." : "Prazo opcional para este acesso."}</p> : null}
            <Button type="submit" variant={action === "deny" ? "danger" : "primary"}>{ACTION_LABEL[action]}</Button>
          </form>
        )
      ) : null}
      {error ? <p className="acessos-tela__erro" role="alert">{error}</p> : null}
    </div>
  );
}
