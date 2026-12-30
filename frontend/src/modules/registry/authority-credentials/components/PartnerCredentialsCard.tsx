import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { PageHeader, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Card, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatCnpj } from "../../branches/branches.adapter";
import {
  cancelPartnerCredential,
  issuePartnerCredential,
  listPartnerCredentials,
  type PartnerCredential,
} from "../authority-credentials.service";
import type { AuthorityCredentialApiContext } from "../authority-credentials.types";

type ListState =
  | { readonly kind: "loading" | "denied" | "error" }
  | { readonly kind: "ready"; readonly items: readonly PartnerCredential[] };

type Dialog =
  | { readonly kind: "issue"; readonly partnerName: string; readonly partnerCnpj: string }
  | { readonly kind: "cancel"; readonly id: string; readonly reason: string }
  | { readonly kind: "issued"; readonly access: string };

function isDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

function dateLabel(value: string | null): string {
  const timestamp = Date.parse(value ?? "");
  return Number.isFinite(timestamp) ? dateFormat.format(timestamp) : "Não informada";
}

function PartnerStatus({ status }: Pick<PartnerCredential, "status">) {
  return status === "Ativa"
    ? <StatusPill sm label={status} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
    : <StatusPill sm label={status} bg="var(--ps-perigo-fundo)" fg="var(--ps-perigo)" dot="var(--ps-perigo)" />;
}

const partnerColumns: readonly DenseColumn<PartnerCredential>[] = [
  { key: "partner", header: "Parceiro", render: (item) => <span title={item.partnerName}>{item.partnerName}</span> },
  { key: "cnpj", header: "CNPJ", width: "29%", render: (item) => formatCnpj(item.partnerCnpj) },
  { key: "status", header: "Situação", width: "20%", render: (item) => <PartnerStatus status={item.status} /> },
];

export function PartnerCredentialsCard({ context, active, tabs, onReady, onDenied }: {
  readonly context: AuthorityCredentialApiContext;
  readonly active: boolean;
  readonly tabs: ReactNode;
  readonly onReady: () => void;
  readonly onDenied: () => void;
}) {
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<PartnerCredential["status"] | "">("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void listPartnerCredentials(context, controller.signal).then(
      (items) => {
        if (controller.signal.aborted) return;
        setState({ kind: "ready", items });
        onReady();
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (isDenied(error)) {
          setState({ kind: "denied" });
          onDenied();
        } else setState({ kind: "error" });
      },
    );
    return () => controller.abort();
  }, [context, attempt, onReady, onDenied]);

  function open(next: Dialog | null) {
    setDialog(next);
    setActionError(null);
  }

  function update(item: PartnerCredential) {
    setState((current) => current.kind === "ready"
      ? { kind: "ready", items: [item, ...current.items.filter((previous) => previous.id !== item.id)] }
      : current);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind !== "ready" || !dialog || dialog.kind === "issued" || pending) return;
    setPending(true);
    setActionError(null);
    try {
      if (dialog.kind === "issue") {
        const { credential, accessKey } = await issuePartnerCredential(context, dialog.partnerName.trim(), dialog.partnerCnpj.trim());
        update(credential);
        open({ kind: "issued", access: accessKey });
      } else {
        update(await cancelPartnerCredential(context, dialog.id, dialog.reason.trim()));
        open(null);
      }
    } catch (error) {
      if (isDenied(error)) {
        setState({ kind: "denied" });
        open(null);
        onDenied();
      } else {
        setActionError(error instanceof ApiError && error.status === 409
          ? "Já existe uma credencial ativa para este CNPJ ou a credencial já foi cancelada. Atualize a lista."
          : "Não foi possível concluir a solicitação. Confira os dados e atualize a lista antes de tentar novamente.");
      }
    } finally {
      setPending(false);
    }
  }

  function close() {
    if (!pending) open(null);
  }

  function onDialogKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && !pending) {
      event.stopPropagation();
      close();
    }
  }

  function refresh() {
    onDenied();
    open(null);
    setState({ kind: "loading" });
    setAttempt((current) => current + 1);
  }

  if (!active || state.kind === "denied") return null;
  const visible = state.kind === "ready"
    ? state.items.filter((item) => !statusFilter || item.status === statusFilter)
    : [];
  return (
    <>
      <PageHeader kicker="Administração" title="Credenciais" subtitle="Administre o acesso de parceiros à consulta veicular." actions={state.kind === "ready" ? (
        <button type="button" className="pat-btn pat-btn--primary" onClick={() => open({ kind: "issue", partnerName: "", partnerCnpj: "" })}>Nova credencial de parceiro</button>
      ) : undefined} />
      <Card>
        <div className="pat-table__topbar credentials-toolbar">
          {tabs}
          {state.kind === "ready" ? (
            <>
              <Select label="Situação" value={statusFilter} onChange={(event) => {
                setStatusFilter(event.target.value as PartnerCredential["status"] | "");
                setExpandedId(null);
              }}>
                <option value="">Todas</option>
                <option value="Ativa">Ativas</option>
                <option value="Cancelada">Canceladas</option>
              </Select>
              <span className="pat-table__count">{visible.length} de {state.items.length}</span>
            </>
          ) : null}
        </div>
        {state.kind === "loading" ? <div aria-label="Carregando credenciais de parceiros" aria-busy="true"><Skeleton lines={3} /></div> : null}
        {state.kind === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar as credenciais de parceiros" detail="Confira a conexão." actions={<StatePanelAction label="Tentar novamente" onClick={refresh} />} /> : null}
        {state.kind === "ready" && (visible.length ? (
          <DenseTable columns={partnerColumns} rows={visible} sort={null} onSort={() => {}}
            keyForRow={(item) => item.id} expandedKey={expandedId}
            onRowClick={(item) => setExpandedId((current) => current === item.id ? null : item.id)}
            renderDetail={(item) => (
              <div className="pat-ab-detail-content">
                <dl className="lookup-properties">
                  <div><dt>Criada em</dt><dd>{dateLabel(item.createdAt)}</dd></div>
                  {item.status === "Cancelada" ? (
                    <>
                      <div><dt>Cancelada em</dt><dd>{dateLabel(item.revokedAt)}</dd></div>
                      <div><dt>Motivo do cancelamento</dt><dd>{item.revokeReason ?? "Não informado"}</dd></div>
                    </>
                  ) : null}
                </dl>
                {item.status === "Ativa" ? (
                  <div className="pat-ab-detail-actions">
                    <button type="button" className="pat-btn pat-btn--perigo" onClick={() => open({ kind: "cancel", id: item.id, reason: "" })}>Cancelar credencial</button>
                  </div>
                ) : null}
              </div>
            )}
          />
        ) : <StatePanel embedded tone="empty"
          title={statusFilter ? "Nenhuma credencial nesta situação" : "Nenhuma credencial de parceiro cadastrada"}
          detail={statusFilter ? "Selecione Todas para ver as credenciais cadastradas." : "Emita uma credencial para autorizar a consulta de um parceiro."}
        />)}
      </Card>
      {dialog ? (
        <div onKeyDown={onDialogKey}>
          <Modal open size="lg" onClose={close}
            title={dialog.kind === "issue" ? "Nova credencial de parceiro" : dialog.kind === "cancel" ? "Cancelar credencial" : "Acesso do parceiro"}>
            {dialog.kind === "issued" ? (
              <>
                <p>Copie esta chave agora. Ela aparece apenas nesta emissão.</p>
                <output className="pat-mono" style={{ overflowWrap: "anywhere" }}>{dialog.access}</output>
              </>
            ) : (
              <form onSubmit={(event) => void submit(event)}>
                {dialog.kind === "issue" ? (
                  <div className="credentials-form-fields">
                    <Input label="Nome do parceiro" name="partnerName" required value={dialog.partnerName} onChange={(event) => setDialog({ ...dialog, partnerName: event.target.value })} />
                    <Input label="CNPJ" name="partnerCnpj" required inputMode="numeric" maxLength={18} value={dialog.partnerCnpj} onChange={(event) => setDialog({ ...dialog, partnerCnpj: event.target.value })} />
                  </div>
                ) : (
                  <Input label="Motivo do cancelamento" name="reason" required value={dialog.reason} onChange={(event) => setDialog({ ...dialog, reason: event.target.value })} />
                )}
                {actionError ? <p role="alert">{actionError}</p> : null}
                <div className="pat-ab-detail-actions credentials-form-actions">
                  <button type="button" className="pat-btn" disabled={pending} onClick={close}>Voltar</button>
                  {actionError ? <button type="button" className="pat-btn" onClick={refresh}>Atualizar lista</button> : null}
                  <button type="submit" className="pat-btn pat-btn--primary" disabled={pending}>
                    {pending ? "Salvando…" : dialog.kind === "issue" ? "Emitir credencial" : "Confirmar cancelamento"}
                  </button>
                </div>
              </form>
            )}
          </Modal>
        </div>
      ) : null}
    </>
  );
}
