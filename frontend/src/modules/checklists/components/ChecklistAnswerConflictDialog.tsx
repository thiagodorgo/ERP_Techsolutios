import { Button, Modal } from "../../../components/ui";

export function ChecklistAnswerConflictDialog({
  componentLabel,
  currentValue,
  draftValue,
  onClose,
  onResolve,
}: {
  readonly componentLabel: string;
  readonly currentValue: unknown;
  readonly draftValue: unknown;
  readonly onClose: () => void;
  readonly onResolve: (keepDraft: boolean) => void;
}) {
  return (
    <Modal title="Revisar resposta alterada" open onClose={onClose} size="lg">
      <p>Outra pessoa salvou este campo enquanto a vistoria estava aberta. Escolha qual resposta usar.</p>
      <dl className="pat-form-colunas ckl-answer-conflict__values">
        <div><dt>Campo</dt><dd>{componentLabel}</dd></div>
        <div><dt>Resposta atual</dt><dd>{displayAnswer(currentValue)}</dd></div>
        <div><dt>Seu rascunho</dt><dd>{displayAnswer(draftValue)}</dd></div>
      </dl>
      <footer className="pat-ab-detail-actions ckl-answer-conflict__actions">
        <Button type="button" variant="secondary" onClick={() => onResolve(false)}>Usar resposta atual</Button>
        <Button type="button" onClick={() => onResolve(true)}>Manter meu rascunho</Button>
      </footer>
    </Modal>
  );
}

function displayAnswer(value: unknown): string {
  if (value == null || value === "") return "Sem resposta";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (Array.isArray(value)) return value.map(displayAnswer).join(", ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
