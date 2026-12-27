import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Button, Input, Modal, Select } from "../../../../components/ui";
import { DetailProp } from "../../../../components/patterns";
import { isUnknownActionOutcome, newClientActionId } from "../fiscal-documents.labels";
import type { FiscalApiContext } from "../fiscal-documents.types";
import {
  JUSTIFICATION_MAX,
  JUSTIFICATION_MIN,
  MANUAL_NOTE_FILE_ACCEPT,
  MANUAL_NOTE_FILES_MAX,
  MANUAL_NOTE_TYPE_LABEL,
  NOTES_MAX,
  REGISTER_UNCERTAIN,
  VOID_REASON_MAX,
  VOID_REASON_MIN,
  VOID_UNCERTAIN,
  checkManualNote,
  checkVoidReason,
  formatIssueDay,
  manualNoteFileRefusal,
  manualNoteRefusal,
  todayInSaoPaulo,
  type ManualNoteField,
  type ManualNoteProblem,
} from "../manual-notes.labels";
import { registerManualNote, uploadManualNoteFile, voidManualNote } from "../manual-notes.service";
import { MANUAL_NOTE_TYPES, type ManualNote, type ManualNoteType } from "../manual-notes.types";

// As janelas de lançar e de anular a nota lançada à mão. Uma chave por janela aberta: repetir depois de uma queda de rede
// leva a mesma chave e os mesmos dados (os campos travam), e o servidor devolve a nota já gravada em vez de criar outra.
// Fechar com o pedido no ar não some com o resultado: ele vai para o aviso do painel.

export type ManualNoteNotice = { readonly tone: "info" | "warning"; readonly text: string };
export type ManualNoteSettled = (notice: ManualNoteNotice, noteId: string | null) => void;

type Sending = { readonly busy: boolean; readonly uncertain: boolean; readonly problem: ManualNoteProblem | null };
const IDLE: Sending = { busy: false, uncertain: false, problem: null };

/** Um pedido por vez, com a chave da janela, e quem saiu da tela não perde o resultado. */
function useWindow() {
  const clientActionId = useRef(newClientActionId()).current;
  const running = useRef(false);
  const closed = useRef(false);
  const [sending, setSending] = useState(IDLE);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    try {
      await task();
    } finally {
      running.current = false;
    }
  }
  return { clientActionId, closed, sending, setSending, run };
}

function FieldError({ problem, field }: { readonly problem: ManualNoteProblem | null; readonly field: ManualNoteField }) {
  return problem?.field === field ? (
    <small id={`nota-mao-${field}-erro`} className="form-error" role="alert">
      {problem.text}
    </small>
  ) : null;
}

const invalid = (problem: ManualNoteProblem | null, field: ManualNoteField) =>
  problem?.field === field ? { "aria-invalid": true as const, "aria-describedby": `nota-mao-${field}-erro` } : {};

function Frame({ title, sending, submitLabel, busyLabel, danger = false, onClose, onSubmit, children }: {
  readonly title: string;
  readonly sending: Sending;
  readonly submitLabel: string;
  readonly busyLabel: string;
  readonly danger?: boolean;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}) {
  // Esc fecha, e o foco volta para quem abriu (lido antes de o foco entrar no primeiro campo).
  const opener = useRef(document.activeElement as HTMLElement | null).current;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [opener]);
  return (
    <Modal title={title} open size="lg" onClose={onClose}>
      <form
        className="rp-janela"
        aria-label={title}
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
        {sending.problem && sending.problem.field === null ? (
          <div className={sending.uncertain ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--error"} role="alert">
            <span>{sending.problem.text}</span>
          </div>
        ) : null}
        <footer className="rp-janela__rodape">
          <Button type="button" variant="secondary" onClick={onClose}>
            {sending.busy || sending.uncertain ? "Fechar" : "Cancelar"}
          </Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} disabled={sending.busy}>
            {sending.busy ? busyLabel : sending.uncertain ? "Tentar de novo" : submitLabel}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

type Upload = { readonly file: File; readonly clientActionId: string; readonly refusal: string | null };

export function RegisterManualNoteDialog({ context, processId, onClose, onSettled }: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly onClose: () => void;
  readonly onSettled: ManualNoteSettled;
}) {
  const { clientActionId, closed, sending, setSending, run } = useWindow();
  const today = todayInSaoPaulo();
  const [documentType, setDocumentType] = useState<ManualNoteType>("NFSE");
  const [documentNumber, setDocumentNumber] = useState("");
  const [issueDate, setIssueDate] = useState("");
  const [identifiedBy, setIdentifiedBy] = useState<"accessKey" | "documentUrl">("accessKey");
  const [accessKey, setAccessKey] = useState("");
  const [documentUrl, setDocumentUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [justification, setJustification] = useState("");
  const [files, setFiles] = useState<readonly File[]>([]);
  const [filesProblem, setFilesProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<ManualNote | null>(null);
  const [failed, setFailed] = useState<readonly Upload[]>([]);
  const { problem } = sending;

  /** Envia um arquivo por vez; o que não entrou fica na lista com o motivo. */
  async function send(note: ManualNote, uploads: readonly Upload[]) {
    const left: Upload[] = [];
    for (const upload of uploads) {
      try {
        await uploadManualNoteFile(context, processId, note.id, upload.file, upload.clientActionId);
      } catch (error) {
        const refusal = manualNoteFileRefusal(error);
        if (refusal !== null) left.push({ ...upload, refusal });
      }
    }
    setFailed(left);
    setSending(IDLE);
    const number = `Nota nº ${note.documentNumber} lançada à mão.`;
    onSettled(
      left.length === 0
        ? { tone: "info", text: number }
        : { tone: "warning", text: `${number} ${left.length === 1 ? "1 arquivo não entrou" : `${left.length} arquivos não entraram`}: ${left.map((item) => item.file.name).join(", ")}.` },
      note.id,
    );
    if (left.length === 0 && !closed.current) onClose();
  }

  const submit = () =>
    run(async () => {
      const input = {
        documentType,
        documentNumber: documentNumber.trim(),
        issueDate,
        ...(identifiedBy === "accessKey" ? { accessKey: accessKey.replace(/[.\s]/g, "") } : { documentUrl: documentUrl.trim() }),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        justification: justification.trim(),
      };
      const found = checkManualNote(input, today);
      if (found) return setSending({ ...IDLE, problem: found });
      if (filesProblem) return;
      setSending((current) => ({ ...current, busy: true, problem: null }));
      let note: ManualNote;
      try {
        note = await registerManualNote(context, processId, input, clientActionId);
      } catch (error) {
        const uncertain = isUnknownActionOutcome(error);
        const refusal = uncertain ? { field: null, text: REGISTER_UNCERTAIN } : manualNoteRefusal(error, "justification");
        setSending({ busy: false, uncertain, problem: refusal });
        if (closed.current) onSettled({ tone: "warning", text: uncertain ? "Não deu para confirmar se a nota foi lançada. Confira a lista antes de lançar outra." : `A nota não foi lançada. ${refusal.text}` }, null);
        return;
      }
      setSaved(note);
      await send(note, files.map((file) => ({ file, clientActionId: newClientActionId(), refusal: null })));
    });

  if (saved && failed.length > 0) {
    return (
      <Frame title="Lançar nota à mão" sending={{ ...sending, uncertain: true }} submitLabel="Tentar de novo" busyLabel="Enviando…" onClose={onClose} onSubmit={() => void run(async () => { setSending({ ...IDLE, busy: true }); await send(saved, failed); })}>
        <div className="pat-banner pat-banner--warning" role="alert" data-arquivos-pendentes="">
          <div>
            <b>{`Nota nº ${saved.documentNumber} lançada, mas ${failed.length === 1 ? "1 arquivo não entrou" : `${failed.length} arquivos não entraram`}.`}</b>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {failed.map((item) => (
                <li key={item.clientActionId}>
                  {item.file.name}: {item.refusal}
                </li>
              ))}
            </ul>
            <p style={{ margin: "6px 0 0" }}>Tente de novo ou feche: o arquivo também pode ser anexado depois, no detalhe da nota.</p>
          </div>
        </div>
      </Frame>
    );
  }

  const locked = sending.busy || sending.uncertain;
  return (
    <Frame title="Lançar nota à mão" sending={sending} submitLabel="Lançar nota" busyLabel={saved ? "Enviando arquivos…" : "Lançando…"} onClose={onClose} onSubmit={() => void submit()}>
      <p className="rp-nota">Para nota emitida fora do sistema. Ela fica registrada neste veículo como lançada à mão; nada é enviado à prefeitura.</p>
      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="rp-janela__campos">
          <div>
            <Select label="Tipo da nota" name="tipo" autoFocus value={documentType} onChange={(event) => setDocumentType(event.currentTarget.value as ManualNoteType)} {...invalid(problem, "documentType")}>
              {MANUAL_NOTE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {MANUAL_NOTE_TYPE_LABEL[type]}
                </option>
              ))}
            </Select>
            <FieldError problem={problem} field="documentType" />
          </div>
          <div>
            <Input label="Número" name="numero" inputMode="numeric" autoComplete="off" required maxLength={20} value={documentNumber} onChange={(event) => setDocumentNumber(event.currentTarget.value)} {...invalid(problem, "documentNumber")} />
            <FieldError problem={problem} field="documentNumber" />
          </div>
          <div>
            <Input label="Data de emissão" name="emissao" type="date" required min="2000-01-01" max={today} value={issueDate} onChange={(event) => setIssueDate(event.currentTarget.value)} {...invalid(problem, "issueDate")} />
            <FieldError problem={problem} field="issueDate" />
          </div>
          <Select label="Identificar a nota por" name="identificar" value={identifiedBy} onChange={(event) => setIdentifiedBy(event.currentTarget.value as "accessKey" | "documentUrl")}>
            <option value="accessKey">Chave de acesso</option>
            <option value="documentUrl">Link da nota</option>
          </Select>
          <div className="nota-mao__dobro">
            {identifiedBy === "accessKey" ? (
              <>
                <Input label="Chave de acesso" name="chave" inputMode="numeric" autoComplete="off" required value={accessKey} onChange={(event) => setAccessKey(event.currentTarget.value)} placeholder="44 algarismos, com ou sem espaços" {...invalid(problem, "accessKey")} />
                <FieldError problem={problem} field="accessKey" />
              </>
            ) : (
              <>
                <Input label="Link da nota" name="link" type="url" autoComplete="off" required maxLength={2048} value={documentUrl} onChange={(event) => setDocumentUrl(event.currentTarget.value)} placeholder="https:// … .gov.br" {...invalid(problem, "documentUrl")} />
                <FieldError problem={problem} field="documentUrl" />
              </>
            )}
          </div>
          <div className="rp-janela__largo">
            <label className="ui-field">
              <span>Justificativa</span>
              <textarea className="ui-input" name="justificativa" rows={3} required maxLength={JUSTIFICATION_MAX} value={justification} onChange={(event) => setJustification(event.currentTarget.value)} placeholder="Por que esta nota está sendo lançada à mão" {...invalid(problem, "justification")} />
              <small>{`Obrigatória, de ${JUSTIFICATION_MIN} a ${JUSTIFICATION_MAX} caracteres. Fica no histórico de alterações: não escreva CPF, CNPJ, e-mail nem link.`}</small>
            </label>
            <FieldError problem={problem} field="justification" />
          </div>
          <div>
            <Input label="Observação (opcional)" name="observacao" maxLength={NOTES_MAX} value={notes} onChange={(event) => setNotes(event.currentTarget.value)} {...invalid(problem, "notes")} />
            <FieldError problem={problem} field="notes" />
          </div>
          <div className="nota-mao__dobro">
            <Input
              label={`Arquivos da nota (opcional, até ${MANUAL_NOTE_FILES_MAX})`}
              name="arquivos"
              type="file"
              multiple
              accept={MANUAL_NOTE_FILE_ACCEPT}
              helper="PDF, JPG, PNG ou WebP. Depois de lançado, o arquivo não pode ser apagado."
              onChange={(event) => {
                const chosen = [...(event.currentTarget.files ?? [])];
                setFiles(chosen);
                setFilesProblem(chosen.length > MANUAL_NOTE_FILES_MAX ? `Escolha no máximo ${MANUAL_NOTE_FILES_MAX} arquivos.` : null);
              }}
            />
            {filesProblem ? (
              <small className="form-error" role="alert">
                {filesProblem}
              </small>
            ) : null}
          </div>
        </div>
      </fieldset>
    </Frame>
  );
}

export function VoidManualNoteDialog({ context, processId, note, onClose, onSettled }: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly note: ManualNote;
  readonly onClose: () => void;
  readonly onSettled: ManualNoteSettled;
}) {
  const { clientActionId, closed, sending, setSending, run } = useWindow();
  const [reason, setReason] = useState("");
  const { problem } = sending;

  const submit = () =>
    run(async () => {
      const found = checkVoidReason(reason);
      if (found) return setSending({ ...IDLE, problem: found });
      setSending((current) => ({ ...current, busy: true, problem: null }));
      try {
        await voidManualNote(context, processId, note.id, reason.trim(), clientActionId);
      } catch (error) {
        const uncertain = isUnknownActionOutcome(error);
        const refusal = uncertain ? { field: null, text: VOID_UNCERTAIN } : manualNoteRefusal(error, "reason");
        setSending({ busy: false, uncertain, problem: refusal });
        if (closed.current) onSettled({ tone: "warning", text: uncertain ? "Não deu para confirmar se a nota foi anulada. Confira a situação na lista." : `A nota não foi anulada. ${refusal.text}` }, note.id);
        return;
      }
      onSettled({ tone: "info", text: `Nota nº ${note.documentNumber} anulada. Ela continua na lista, com os arquivos.` }, note.id);
      if (!closed.current) onClose();
    });

  return (
    <Frame title="Anular nota lançada à mão" sending={sending} submitLabel="Anular nota" busyLabel="Anulando…" danger onClose={onClose} onSubmit={() => void submit()}>
      <div className="rp-janela__campos">
        <DetailProp label="Tipo">{MANUAL_NOTE_TYPE_LABEL[note.documentType]}</DetailProp>
        <DetailProp label="Número">{note.documentNumber}</DetailProp>
        <DetailProp label="Data de emissão">{formatIssueDay(note.issueDate)}</DetailProp>
        <div className="rp-janela__largo">
          <label className="ui-field">
            <span>Motivo da anulação</span>
            <textarea className="ui-input" name="motivo" rows={3} required autoFocus maxLength={VOID_REASON_MAX} disabled={sending.busy || sending.uncertain} value={reason} onChange={(event) => setReason(event.currentTarget.value)} placeholder="Ex.: número digitado errado; a nota certa será lançada em seguida." {...invalid(problem, "reason")} />
            <small>{`Obrigatório, de ${VOID_REASON_MIN} a ${VOID_REASON_MAX} caracteres. Fica no histórico de alterações: não escreva CPF, CNPJ, e-mail nem link.`}</small>
          </label>
          <FieldError problem={problem} field="reason" />
        </div>
      </div>
      <p className="rp-nota">A anulação vale só para o registro no sistema e não pode ser desfeita. Ela não cancela a nota na prefeitura.</p>
    </Frame>
  );
}
