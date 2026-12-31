import { StatePanel } from "../../../../components/patterns";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseTable } from "../../../../components/dense-list";
import { StatusPill } from "../../../../components/patterns";
import { Alert, Card, Input, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { EntityAttachmentsTab } from "../../../attachments";
import { formatBusinessDay, formatInstantDate, responseLabel, todayBusinessDay } from "../notifications.adapter";
import { createReceivedDocument, fetchReceivedDocuments, voidReceivedDocument } from "../notifications.service";
import type { LoadStatus, NotificationsApiContext, ReceivedDocument } from "../notifications.types";

// B-LEG-M01-08 — dossiê › "Ofícios recebidos" (paridade com os ofícios do sistema anterior: data, descrição e arquivo;
// incluir, ver e excluir). Excluir vira ANULAR com motivo: o ofício sai da lista e continua na trilha ("Mostrar
// anulados"). O arquivo entra pelos anexos do sistema (conteúdo verificado no servidor). Padrão de lista da casa: linha de
// uma altura que abre o detalhe logo abaixo, um por vez. Ler: impound:read; registrar/anular/anexar: impound:notify.

const DESCRIPTION_MAX = 1000;
const SENDER_MAX = 200;
const REASON_MAX = 500;

function failure(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return "O seu perfil não pode alterar ofícios deste processo.";
    if (error.status === 409) return "Este ofício já foi anulado. Atualize a lista.";
    return error.safeMessage;
  }
  return fallback;
}

function ResponsePill({ document }: { readonly document: ReceivedDocument }) {
  if (document.voided) return <StatusPill sm label="Anulado" bg="var(--tela-neutro-fundo)" fg="var(--tela-texto-2)" />;
  if (document.responseState === "OVERDUE" || document.responseState === "DUE_TODAY") {
    return <StatusPill sm label={document.responseState === "OVERDUE" ? "Vencido" : "Vence hoje"} bg="var(--tela-aviso-fundo-2)" fg="var(--tela-aviso)" />;
  }
  if (document.responseState === "OPEN") return <StatusPill sm label={formatBusinessDay(document.responseDueOn)} bg="var(--tela-info-fundo)" fg="var(--tela-info-forte)" />;
  return <span className="pat-cell-muted">sem prazo</span>;
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

export function ReceivedDocumentsSection({
  processId,
  context,
  canNotify,
}: {
  readonly processId: string;
  readonly context: NotificationsApiContext;
  readonly canNotify: boolean;
}) {
  const [items, setItems] = useState<ReceivedDocument[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [showVoided, setShowVoided] = useState(false);
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await fetchReceivedDocuments(context, processId, showVoided));
      setStatus("ready");
    } catch (error) {
      setStatus(error instanceof ApiError && error.status === 403 ? "forbidden" : "error");
    }
  }, [context, processId, showVoided]);

  useEffect(() => {
    void load();
  }, [load]);

  const overdueCount = items.filter((item) => !item.voided && item.responseState === "OVERDUE").length;
  const rows = onlyOverdue ? items.filter((item) => !item.voided && item.responseState === "OVERDUE") : items;

  const columns: readonly DenseColumn<ReceivedDocument>[] = [
    { key: "data", header: "DATA", width: 104, tabular: true, render: (item) => formatBusinessDay(item.receivedOn) },
    { key: "descricao", header: "DESCRIÇÃO", render: (item) => item.description },
    { key: "orgao", header: "ÓRGÃO", width: "24%", render: (item) => item.sender ?? <span className="pat-cell-muted">não informado</span> },
    { key: "prazo", header: "RESPOSTA", width: 118, render: (item) => <ResponsePill document={item} /> },
  ];

  let body: ReactNode;
  if (status === "loading") body = <Skeleton lines={3} />;
  else if (status === "forbidden") body = <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não tem permissão para ver os ofícios deste processo." />;
  else if (status === "error")
    body = (
      <>
        <StatePanel tone="error" title="Não foi possível carregar os ofícios" detail="Tente de novo em instantes." />
        <button type="button" className="pat-btn" onClick={() => void load()}>
          Tentar de novo
        </button>
      </>
    );
  else if (rows.length === 0)
    body = <StatePanel tone="empty" title={onlyOverdue ? "Nenhum ofício com prazo vencido" : "Nenhum ofício recebido"} detail="Os ofícios e documentos recebidos de órgãos sobre este veículo ficam aqui." />;
  else
    body = (
      <DenseTable
        columns={columns}
        rows={rows}
        keyForRow={(item) => item.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(item) => setOpenKey((current) => (current === item.id ? null : item.id))}
        expandedKey={openKey}
        renderDetail={(item) => (
          <ReceivedDocumentDetail
            document={item}
            context={context}
            canNotify={canNotify}
            onVoided={() => {
              setOpenKey(null);
              void load();
            }}
          />
        )}
        cellTitle={(item, key) => (key === "descricao" ? item.description : key === "orgao" ? (item.sender ?? undefined) : undefined)}
      />
    );

  return (
    <Card
      title="Ofícios recebidos"
      action={
        canNotify ? (
          <button type="button" className="pat-btn pat-btn--primary" aria-expanded={formOpen} onClick={() => setFormOpen((open) => !open)}>
            <Plus size={15} aria-hidden="true" />
            Registrar ofício
          </button>
        ) : undefined
      }
    >
      {formOpen && canNotify ? (
        <ReceivedDocumentForm
          processId={processId}
          context={context}
          onCancel={() => setFormOpen(false)}
          onCreated={(created) => {
            setFormOpen(false);
            void load();
            if (created) setOpenKey(created.id);
          }}
        />
      ) : null}
      {status === "ready" ? (
        <div className="pat-ab-detail-actions" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={onlyOverdue ? "pat-btn pat-btn--engaged" : "pat-btn"}
            aria-pressed={onlyOverdue}
            onClick={() => setOnlyOverdue((value) => !value)}
          >
            Prazo de resposta vencido: {overdueCount}
          </button>
          <button type="button" className={showVoided ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-pressed={showVoided} onClick={() => setShowVoided((value) => !value)}>
            Mostrar anulados
          </button>
        </div>
      ) : null}
      {body}
    </Card>
  );
}

function ReceivedDocumentDetail({
  document,
  context,
  canNotify,
  onVoided,
}: {
  readonly document: ReceivedDocument;
  readonly context: NotificationsApiContext;
  readonly canNotify: boolean;
  readonly onVoided: () => void;
}) {
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitVoid = async () => {
    setBusy(true);
    setError(null);
    try {
      await voidReceivedDocument(context, document.processId, document.id, reason.trim());
      onVoided();
    } catch (caught) {
      setError(failure(caught, "Não foi possível anular agora. Tente de novo."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <Field label="Data do ofício">{formatBusinessDay(document.receivedOn)}</Field>
          <Field label="Órgão">{document.sender ?? "não informado"}</Field>
          <Field label="Registrado em">{formatInstantDate(document.createdAt)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Descrição">{document.description}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Resposta">{responseLabel(document)}</Field>
          {document.voided ? <Field label="Anulado em">{formatInstantDate(document.voidedAt)}</Field> : null}
          {document.voided ? <Field label="Motivo">{document.voidReason ?? "—"}</Field> : null}
        </div>
      </div>
      <EntityAttachmentsTab entityType="impound_received_document" entityId={document.id} canUpload={canNotify && !document.voided} canDelete={canNotify && !document.voided} />
      {canNotify && !document.voided ? (
        <div className="pat-ab-detail-actions">
          {voiding ? (
            <>
              <label className="ui-field" style={{ flex: 1, minWidth: 240 }}>
                <span>Motivo da anulação</span>
                <input className="ui-input" maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />
              </label>
              <button type="button" className="pat-btn pat-btn--primary" disabled={busy || !reason.trim()} onClick={() => void submitVoid()}>
                Confirmar anulação
              </button>
              <button type="button" className="pat-btn" disabled={busy} onClick={() => setVoiding(false)}>
                Cancelar
              </button>
            </>
          ) : (
            <button type="button" className="pat-btn" onClick={() => setVoiding(true)}>
              Anular ofício
            </button>
          )}
        </div>
      ) : null}
      {error ? (
        <Alert title="Não anulado" tone="danger">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}

function ReceivedDocumentForm({
  processId,
  context,
  onCancel,
  onCreated,
}: {
  readonly processId: string;
  readonly context: NotificationsApiContext;
  readonly onCancel: () => void;
  readonly onCreated: (created: ReceivedDocument | null) => void;
}) {
  const today = todayBusinessDay();
  const [receivedOn, setReceivedOn] = useState(today);
  const [description, setDescription] = useState("");
  const [sender, setSender] = useState("");
  const [responseDueOn, setResponseDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = Boolean(receivedOn) && receivedOn <= today && description.trim().length > 0 && (!responseDueOn || responseDueOn >= receivedOn);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await createReceivedDocument(context, processId, {
        receivedOn,
        description: description.trim(),
        sender: sender.trim() || undefined,
        responseDueOn: responseDueOn || undefined,
      });
      onCreated(created);
    } catch (caught) {
      setError(failure(caught, "Não foi possível registrar o ofício. Tente de novo."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pat-ab-detail-content" style={{ marginBottom: 12 }}>
      <div className="pat-ab-detail-grid">
        <Input label="Data do ofício" type="date" value={receivedOn} max={today} onChange={(event) => setReceivedOn(event.target.value)} required />
        <Input label="Órgão (opcional)" value={sender} maxLength={SENDER_MAX} onChange={(event) => setSender(event.target.value)} />
        <Input
          label="Responder até (opcional)"
          type="date"
          value={responseDueOn}
          min={receivedOn || undefined}
          onChange={(event) => setResponseDueOn(event.target.value)}
        />
      </div>
      <label className="ui-field">
        <span>Descrição</span>
        <textarea className="ui-input" rows={3} maxLength={DESCRIPTION_MAX} value={description} onChange={(event) => setDescription(event.target.value)} required />
      </label>
      <p className="pat-ab-detail-note">O arquivo do ofício é anexado no detalhe, depois de registrado.</p>
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--primary" disabled={!valid || busy} aria-busy={busy || undefined} onClick={() => void submit()}>
          Registrar
        </button>
        <button type="button" className="pat-btn" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
      {error ? (
        <Alert title="Não registrado" tone="danger">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
