import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";

import { DenseExpandableRow } from "../../../../components/dense-list/DenseExpandableRow";
import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Card, Input, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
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

export function PartnerCredentialsCard({ context }: { readonly context: AuthorityCredentialApiContext }) {
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void listPartnerCredentials(context, controller.signal).then(
      (items) => { if (!controller.signal.aborted) setState({ kind: "ready", items }); },
      (error: unknown) => { if (!controller.signal.aborted) setState({ kind: isDenied(error) ? "denied" : "error" }); },
    );
    return () => controller.abort();
  }, [context, attempt]);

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
    open(null);
    setState({ kind: "loading" });
    setAttempt((current) => current + 1);
  }

  if (state.kind === "denied") return null;
  return (
    <Card title="Credenciais de consulta para parceiros" action={state.kind === "ready" ? (
      <button type="button" className="pat-btn pat-btn--primary" onClick={() => open({ kind: "issue", partnerName: "", partnerCnpj: "" })}>Nova credencial de parceiro</button>
    ) : undefined}>
      {state.kind === "loading" ? <div aria-label="Carregando credenciais de parceiros" aria-busy="true"><Skeleton lines={3} /></div> : null}
      {state.kind === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar as credenciais de parceiros" detail="Confira a conexão." actions={<StatePanelAction label="Tentar novamente" onClick={refresh} />} /> : null}
      {state.kind === "ready" && (state.items.length ? (
        <table className="pat-ab-table" aria-label="Credenciais de parceiros">
          <thead><tr><th>Parceiro</th><th>CNPJ</th><th>Situação</th><th aria-label="Abrir detalhes" /></tr></thead>
          <tbody>{state.items.map((item) => (
            <DenseExpandableRow key={item.id} rowKey={item.id} expanded={expandedId === item.id} colSpan={4}
              onToggle={() => setExpandedId((current) => current === item.id ? null : item.id)}
              cells={[
                { key: "partner", content: item.partnerName, title: item.partnerName },
                { key: "cnpj", content: item.partnerCnpj },
                { key: "status", content: item.status },
              ]}
              detail={<div className="pat-ab-detail-content">
                {item.status === "Ativa" ? (
                  <button type="button" className="pat-btn" onClick={() => open({ kind: "cancel", id: item.id, reason: "" })}>Cancelar credencial</button>
                ) : <p>Motivo do cancelamento: {item.revokeReason ?? "Não informado"}</p>}
              </div>}
            />
          ))}</tbody>
        </table>
      ) : <p>Nenhuma credencial de parceiro cadastrada.</p>)}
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
                  <div className="page-stack">
                    <Input label="Nome do parceiro" name="partnerName" required value={dialog.partnerName} onChange={(event) => setDialog({ ...dialog, partnerName: event.target.value })} />
                    <Input label="CNPJ" name="partnerCnpj" required inputMode="numeric" maxLength={18} value={dialog.partnerCnpj} onChange={(event) => setDialog({ ...dialog, partnerCnpj: event.target.value })} />
                  </div>
                ) : (
                  <Input label="Motivo do cancelamento" name="reason" required value={dialog.reason} onChange={(event) => setDialog({ ...dialog, reason: event.target.value })} />
                )}
                {actionError ? <p role="alert">{actionError}</p> : null}
                <div className="pat-ab-detail-actions">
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
    </Card>
  );
}
