import { Ban, Download, FilePlus2, Info, Paperclip, ReceiptText, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list/types";
import { DetailProp, FilterChip, StaleDataBanner, StatusPill } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { canReadFiscalDocuments, formatDateTime, newClientActionId } from "../fiscal-documents.labels";
import type { FiscalApiContext } from "../fiscal-documents.types";
import {
  MANUAL_NOTE_FILE_ACCEPT,
  MANUAL_NOTE_FILES_MAX,
  MANUAL_NOTE_ORIGIN,
  MANUAL_NOTE_STATUS,
  MANUAL_NOTE_TYPE_LABEL,
  canWriteManualNotes,
  formatFileSize,
  formatIssueDay,
  manualNoteFileRefusal,
} from "../manual-notes.labels";
import { fetchManualNoteFile, listManualNoteFiles, uploadManualNoteFile } from "../manual-notes.service";
import type { ManualNote, ManualNoteFile, ManualNoteStatus } from "../manual-notes.types";
import { useManualNotes } from "../useManualNotes";
import { RegisterManualNoteDialog, VoidManualNoteDialog, type ManualNoteNotice } from "./ManualNoteDialogs";

// B-LEG-M07-05 (05c) — as notas lançadas à mão do veículo, logo depois das notas emitidas pelo sistema. Tela-modelo:
// `NfseProcessPanel` (lista de uma linha que abre o detalhe embaixo, ações só no detalhe). Escrever exige as duas chaves
// da emissão; ler, a da consulta. Quem emite sem consultar lança e vê o resultado do próprio lançamento, sem a lista.
// Uma aparência só. O servidor não devolve valor nesta nota, então a tela não fala em valor.

type Window = { readonly kind: "register" } | { readonly kind: "void"; readonly note: ManualNote };

export function ManualNotesPanel({ processId, inRemoval = false, onWindowChange }: {
  readonly processId: string;
  /** Veículo ainda em remoção: o servidor recusa consultar e lançar, então nada é pedido e a tela diz por quê. */
  readonly inRemoval?: boolean;
  /** Avisa quem hospeda que há janela aberta (a ficha não troca de veículo por baixo dela). */
  readonly onWindowChange?: (open: boolean) => void;
}) {
  const { can } = usePermissions();
  const perms = useMemo(() => ({ has: can }), [can]);
  const canRead = canReadFiscalDocuments(perms);
  const canWrite = canWriteManualNotes(perms) && !inRemoval;
  const reads = canRead && !inRemoval;
  const list = useManualNotes(processId, { enabled: reads });
  useAutoRefresh(() => list.refresh(), { enabled: reads });

  const [filter, setFilter] = useState<ManualNoteStatus | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [window, setWindow] = useState<Window | null>(null);
  const [notice, setNotice] = useState<ManualNoteNotice | null>(null);

  const windowOpen = window !== null;
  useEffect(() => {
    onWindowChange?.(windowOpen);
    return () => onWindowChange?.(false);
  }, [windowOpen, onWindowChange]);

  const open = (next: Window) => {
    setNotice(null);
    setWindow(next);
  };
  const refresh = list.refresh;
  const settled = useCallback(
    (next: ManualNoteNotice, noteId: string | null) => {
      setNotice(next);
      if (noteId) {
        setFilter(null);
        setOpenKey(noteId);
      }
      void refresh();
    },
    [refresh],
  );

  const notes = list.notes ?? [];
  const rows = filter ? notes.filter((note) => note.status === filter) : notes;

  let body: ReactNode;
  if (canRead && inRemoval) {
    body = (
      <div className="pat-banner pat-banner--info" data-state="in-removal">
        <Info size={15} aria-hidden="true" />
        <span>O veículo ainda está em remoção. A nota pode ser lançada depois da chegada ao pátio.</span>
      </div>
    );
  } else if (!canRead || list.failure === "forbidden") {
    body = (
      <div className="pat-banner pat-banner--warning" role="note">
        <ShieldAlert size={15} aria-hidden="true" />
        <span>
          <b>Sem acesso à lista de notas.</b> {!canRead ? (canWrite ? "O seu perfil lança notas, mas não consulta as que já existem." : "O seu perfil não consulta as notas deste processo. Fale com o administrador da organização.") : "O seu perfil não atende o pátio deste processo."}
        </span>
      </div>
    );
  } else if (list.failure === "not_eligible") {
    body = (
      <div className="pat-banner pat-banner--info" data-state="empty">
        <Info size={15} aria-hidden="true" />
        <span>As notas lançadas à mão ficam disponíveis depois que o veículo der entrada no pátio.</span>
      </div>
    );
  } else if (list.failure === "error") {
    body = (
      <div className="pat-banner pat-banner--error" role="alert">
        <span>
          <b>Não foi possível carregar as notas lançadas à mão.</b>{" "}
          <button type="button" className="pat-link" onClick={list.retry}>
            Tentar novamente
          </button>
        </span>
      </div>
    );
  } else if (list.notes === null) {
    body = <Skeleton lines={3} />;
  } else if (notes.length === 0) {
    body = (
      <div className="pat-banner pat-banner--info" data-state="empty">
        <Info size={15} aria-hidden="true" />
        <span>
          <b>Nenhuma nota lançada à mão.</b> {canWrite ? "Use este espaço quando a nota deste veículo tiver sido emitida fora do sistema." : "Quem emite notas pode lançar aqui a nota emitida fora do sistema."}
        </span>
      </div>
    );
  } else {
    const columns: DenseColumn<ManualNote>[] = [
      { key: "type", header: "Tipo", render: (note) => note.documentType === "NFSE" ? "Nota de serviço" : "CT-e" },
      { key: "number", header: "Número", width: "12%", tabular: true, render: (note) => note.documentNumber },
      { key: "issued", header: "Emissão", width: "18%", tabular: true, render: (note) => formatIssueDay(note.issueDate) },
      { key: "origin", header: "Origem", width: "23%", render: () => <StatusPill sm {...MANUAL_NOTE_ORIGIN} /> },
      { key: "status", header: "Situação", width: "19%", render: (note) => <StatusPill sm {...MANUAL_NOTE_STATUS[note.status]} /> },
    ];
    body = (
      <>
        <div role="group" aria-label="Notas por situação" className="pat-ab-detail-actions" style={{ marginBottom: 10 }}>
          {(["REGISTERED", "VOIDED"] as const).map((status) => (
            <button key={status} type="button" className={filter === status ? "pat-btn pat-btn--engaged" : "pat-btn"} aria-pressed={filter === status} onClick={() => setFilter((current) => (current === status ? null : status))}>
              {`${status === "REGISTERED" ? "Registradas" : "Anuladas"}: ${notes.filter((note) => note.status === status).length}`}
            </button>
          ))}
        </div>
        <FilterChip label={filter ? (filter === "REGISTERED" ? "registradas" : "anuladas") : null} onClear={() => setFilter(null)} />
        {rows.length === 0 ? (
          <div className="pat-banner pat-banner--info" data-state="empty">
            <span>Nenhuma nota nesta situação.</span>
          </div>
        ) : (
          <DenseTable
            columns={columns}
            rows={rows}
            keyForRow={(note) => note.id}
            sort={null}
            onSort={() => undefined}
            onRowClick={(note) => setOpenKey((current) => (current === note.id ? null : note.id))}
            expandedKey={openKey}
            detailColumnWidth={24}
            cellTitle={(note, key) => (key === "type" ? MANUAL_NOTE_TYPE_LABEL[note.documentType] : key === "number" ? note.documentNumber : undefined)}
            renderDetail={(note) => <ManualNoteDetail key={note.id} context={list.context} processId={processId} note={note} canWrite={canWrite} onVoid={() => open({ kind: "void", note })} />}
          />
        )}
      </>
    );
  }

  return (
    <section className="ui-card" data-notas-a-mao="" aria-label="Notas lançadas à mão">
      <div className="ui-card__header" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h2 style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 15, margin: 0 }}>
          <ReceiptText size={16} aria-hidden="true" />
          Notas lançadas à mão
        </h2>
        <span className="pat-cell-muted" style={{ fontSize: 12 }}>
          emitidas fora do sistema
        </span>
        {canWrite && list.failure !== "not_eligible" ? (
          <button type="button" className="pat-btn" style={{ marginLeft: "auto" }} onClick={() => open({ kind: "register" })}>
            <FilePlus2 size={14} aria-hidden="true" />
            Lançar nota à mão
          </button>
        ) : null}
      </div>
      {list.stale ? <StaleDataBanner lastUpdatedAt={list.lastUpdatedAt} onRetry={() => void refresh()} /> : null}
      {notice ? (
        <div className={`pat-banner pat-banner--${notice.tone}`} role="status" data-aviso-nota="">
          <span>
            {notice.text}{" "}
            <button type="button" className="pat-link" onClick={() => setNotice(null)}>
              Dispensar
            </button>
          </span>
        </div>
      ) : null}
      {body}
      {window?.kind === "register" ? <RegisterManualNoteDialog key={processId} context={list.context} processId={processId} onClose={() => setWindow(null)} onSettled={settled} /> : null}
      {window?.kind === "void" ? <VoidManualNoteDialog key={window.note.id} context={list.context} processId={processId} note={window.note} onClose={() => setWindow(null)} onSettled={settled} /> : null}
    </section>
  );
}

function ManualNoteDetail({ context, processId, note, canWrite, onVoid }: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly note: ManualNote;
  readonly canWrite: boolean;
  readonly onVoid: () => void;
}) {
  const active = note.status === "REGISTERED";
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo">{MANUAL_NOTE_TYPE_LABEL[note.documentType]}</DetailProp>
          <DetailProp label="Número">{note.documentNumber}</DetailProp>
          <DetailProp label="Identificação">
            {note.documentUrl?.startsWith("https://") ? (
              <a className="pat-link" href={note.documentUrl} target="_blank" rel="noopener noreferrer">
                Abrir a nota no site do governo
              </a>
            ) : (
              "Chave de acesso guardada com a nota"
            )}
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Data de emissão">{formatIssueDay(note.issueDate)}</DetailProp>
          <DetailProp label="Lançada à mão em">{formatDateTime(note.createdAt)}</DetailProp>
          {active ? null : <DetailProp label="Anulada em">{formatDateTime(note.voidedAt)}</DetailProp>}
        </div>
        {note.justification || note.notes || (!active && note.voidReason) ? (
          <div className="pat-ab-detail-col" style={{ gridColumn: "1 / -1" }}>
            {note.justification ? <DetailProp label="Justificativa do lançamento">{note.justification}</DetailProp> : null}
            {note.notes ? <DetailProp label="Observação">{note.notes}</DetailProp> : null}
            {!active && note.voidReason ? <DetailProp label="Motivo da anulação">{note.voidReason}</DetailProp> : null}
          </div>
        ) : null}
      </div>
      <ManualNoteFiles context={context} processId={processId} noteId={note.id} canUpload={canWrite && active}>
        {canWrite && active ? (
          <button type="button" className="pat-btn pat-btn--perigo" onClick={onVoid}>
            <Ban size={14} aria-hidden="true" />
            Anular nota
          </button>
        ) : null}
      </ManualNoteFiles>
      {active && !canWrite ? (
        <span className="pat-cell-muted" style={{ fontSize: 12 }}>
          Seu perfil só consulta; anexar e anular é com quem emite notas.
        </span>
      ) : null}
    </div>
  );
}

/** Os arquivos de UMA nota, lidos quando a linha abre. Arquivo não se apaga: errou, anula a nota e lança outra. */
function ManualNoteFiles({ context, processId, noteId, canUpload, children }: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly noteId: string;
  readonly canUpload: boolean;
  readonly children?: ReactNode;
}) {
  const [files, setFiles] = useState<readonly ManualNoteFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<{ readonly file: File; readonly clientActionId: string } | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const running = useRef(false);

  const load = useCallback(async () => {
    try {
      setFiles(await listManualNoteFiles(context, processId, noteId));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [context, processId, noteId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function once(what: string, task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(what);
    setMessage(null);
    try {
      await task();
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  const upload = (item: { readonly file: File; readonly clientActionId: string }) =>
    once("upload", async () => {
      setPending(null);
      let refusal: string | null = null;
      try {
        await uploadManualNoteFile(context, processId, noteId, item.file, item.clientActionId);
      } catch (error) {
        refusal = manualNoteFileRefusal(error);
        const status = (error as { status?: unknown } | null)?.status;
        // Sem resposta do servidor: o mesmo arquivo com a mesma chave não entra duas vezes.
        if (refusal !== null && (typeof status !== "number" || status >= 500)) setPending(item);
      }
      await load();
      setMessage(refusal === null ? null : `${item.file.name}: ${refusal}`);
    });

  const download = (file: ManualNoteFile) =>
    once(file.id, async () => {
      try {
        const url = URL.createObjectURL(await fetchManualNoteFile(context, processId, noteId, file.id));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.fileName;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch {
        setMessage(`${file.fileName}: não foi possível baixar agora. Tente de novo.`);
      }
    });

  const full = (files?.length ?? 0) >= MANUAL_NOTE_FILES_MAX;
  return (
    <>
      <div role="group" aria-label="Arquivos da nota" data-arquivos-da-nota="">
        <span className="pat-ab-detail-label">{files ? `Arquivos da nota (${files.length} de ${MANUAL_NOTE_FILES_MAX})` : "Arquivos da nota"}</span>
        {failed ? (
          <p role="alert" style={{ fontSize: 12.5, margin: "4px 0 0" }}>
            Não foi possível carregar os arquivos.{" "}
            <button type="button" className="pat-link" onClick={() => void load()}>
              Tentar novamente
            </button>
          </p>
        ) : files === null ? (
          <Skeleton lines={1} />
        ) : files.length === 0 ? (
          <p className="pat-cell-muted" style={{ fontSize: 12.5, margin: "4px 0 0" }}>
            Nenhum arquivo anexado.
          </p>
        ) : (
          <ul style={{ listStyle: "none", margin: "4px 0 0", padding: 0 }}>
            {files.map((file) => (
              <li key={file.id} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 36, fontSize: 13 }}>
                <Paperclip size={14} aria-hidden="true" />
                <span title={file.fileName} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {file.fileName}
                </span>
                <span className="pat-cell-muted">{formatFileSize(file.sizeBytes)}</span>
                {file.status === "stored" ? (
                  <button type="button" className="pat-link" disabled={busy !== null} aria-label={`Baixar ${file.fileName}`} onClick={() => void download(file)}>
                    <Download size={13} aria-hidden="true" /> {busy === file.id ? "Baixando…" : "Baixar"}
                  </button>
                ) : (
                  <span className="pat-cell-muted">em verificação</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {message ? (
          <p role="alert" className="form-error" style={{ margin: "6px 0 0" }}>
            {message}{" "}
            {pending ? (
              <button type="button" className="pat-link" disabled={busy !== null} onClick={() => void upload(pending)}>
                Repetir envio
              </button>
            ) : null}
          </p>
        ) : null}
      </div>
      {canUpload || children ? (
        <div className="pat-ab-detail-actions">
          {canUpload ? (
            <>
              <input
                ref={input}
                type="file"
                hidden
                accept={MANUAL_NOTE_FILE_ACCEPT}
                aria-label="Escolher arquivo da nota"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void upload({ file, clientActionId: newClientActionId() });
                }}
              />
              <button type="button" className="pat-btn" disabled={busy !== null || full || files === null} onClick={() => input.current?.click()}>
                <Paperclip size={14} aria-hidden="true" />
                {busy === "upload" ? "Enviando…" : "Anexar arquivo"}
              </button>
            </>
          ) : null}
          {children}
          {canUpload ? (
            <span className="pat-cell-muted" style={{ fontSize: 12 }}>
              {full ? "A nota já tem o máximo de arquivos." : "PDF, JPG, PNG ou WebP. O arquivo não pode ser apagado depois."}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
