import { Alert, Button, Modal } from "../../components/ui";

export function RefusedFormDraft({ fields, onClose }: {
  readonly fields: readonly { readonly id: string; readonly label: string; readonly value: string; readonly changed: boolean }[];
  readonly onClose: () => void;
}) {
  const changes = fields.filter((field) => field.changed);
  function close() {
    if (changes.length === 0 || window.confirm("Fechar e descartar o texto que você digitou?")) onClose();
  }

  return (
    <Modal title="Edição interrompida" open onClose={close} size="lg">
      <div role="alert">
        <Alert tone="warning" title="Acesso recusado na atualização">
          {changes.length > 0
            ? "O texto que você digitou está aqui para copiar. A edição está bloqueada enquanto seu acesso estiver indisponível."
            : "A edição está bloqueada enquanto seu acesso estiver indisponível."}
        </Alert>
      </div>
      {changes.map((field) => (
        <label className="ui-field" key={field.id}>
          <span>{field.label}</span>
          <textarea className="ui-input" id={field.id} value={field.value} readOnly rows={field.value.includes("\n") ? 3 : 1} />
        </label>
      ))}
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" onClick={close}>Fechar</Button>
      </div>
    </Modal>
  );
}
