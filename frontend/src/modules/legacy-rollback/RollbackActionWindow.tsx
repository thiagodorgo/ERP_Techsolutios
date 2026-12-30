import { useId, useRef, useState, type FormEvent } from "react";
import type { RollbackRow, RollbackView } from "./legacy-rollback.service";
import { REFERENCE_PATTERN, referenceFor, rollbackRefusal, rollbackSteps, runRollbackStep, type RollbackStep } from "./rollback-actions";
import { RollbackDialog } from "./RollbackDialog";

/** Confirma um passo da volta. Repetir depois de uma falha reenvia o mesmo pedido, sem duplicar o registro. */
export function RollbackActionWindow({ tenantId, view, step, row, onClose, onDone }: {
  tenantId: string; view: RollbackView; step: RollbackStep; row?: RollbackRow; onClose: () => void; onDone: () => void;
}) {
  const form = useId();
  const clientActionId = useRef(crypto.randomUUID());
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { label, detail } = rollbackSteps[step];
  const requested = referenceFor(step, row);
  const invalidReference = requested !== null && !REFERENCE_PATTERN.test(reference.trim());
  // Pedido com outro conteúdo é outro pedido.
  const change = (apply: () => void) => {
    apply();
    setRefusal(null);
    clientActionId.current = crypto.randomUUID();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending || !note.trim() || invalidReference) return;
    setSending(true);
    setRefusal(null);
    try {
      await runRollbackStep(tenantId, view, step, { clientActionId: clientActionId.current, note, reference, row });
      onDone();
    } catch (error) {
      setRefusal(rollbackRefusal(error));
      setSending(false);
    }
  };
  return (
    <RollbackDialog title={label} busy={sending} onClose={onClose} footer={<>
      <button type="button" className="pat-btn" disabled={sending} onClick={onClose}>Cancelar</button>
      <button type="submit" form={form} className="pat-btn pat-btn--primary" disabled={sending || !note.trim() || invalidReference}>
        {sending ? "Registrando…" : label}
      </button>
    </>}>
      <form id={form} className="legacy-rollback__form" onSubmit={(event) => void submit(event)}>
        <div>
          <p className="legacy-rollback__help">{detail}</p>
          <dl>
            <div><dt>Etapa</dt><dd>{view.phase}</dd></div>
            <div><dt>Situação</dt><dd>{view.status}</dd></div>
            {row && <div><dt>Destino</dt><dd>{row.detail}</dd></div>}
          </dl>
        </div>
        <div>
          {requested && (
            <label>{requested.label}
              <input required data-foco-inicial maxLength={80} value={reference} aria-describedby={`${form}-hint`}
                aria-invalid={reference !== "" && invalidReference} onChange={(event) => change(() => setReference(event.target.value))} />
              <small id={`${form}-hint`}>Use letras, números, hífen ou sublinhado.</small>
            </label>
          )}
          <label>Motivo
            <textarea required data-foco-inicial={requested ? undefined : true} maxLength={500} rows={4} value={note}
              onChange={(event) => change(() => setNote(event.target.value.replace(/[\r\n\t]+/g, " ")))} />
          </label>
        </div>
      </form>
      {refusal && <p className="legacy-rollback__notice" role="alert">{refusal}</p>}
    </RollbackDialog>
  );
}
