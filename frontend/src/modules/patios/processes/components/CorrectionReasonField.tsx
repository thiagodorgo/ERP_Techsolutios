// Arquivo próprio: a justificativa da vistoria pela web usa o campo sem trazer a tela de vistoria junto.
export const CORRECTION_REASON_MIN = 5;
export const CORRECTION_REASON_MAX = 500;

/** Campo do motivo (5 a 500), com a contagem — o mesmo nos dois diálogos de correção. */
export function CorrectionReasonField({
  value,
  onChange,
  placeholder,
  id,
  label = "Motivo da correção *",
  hint = "Fica no histórico da vistoria e aparece no dossiê para quem pode consultá-lo.",
  autoFocus = false,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder: string;
  readonly id: string;
  readonly label?: string;
  readonly hint?: string;
  readonly autoFocus?: boolean;
}) {
  const length = value.trim().length;
  return (
    <label className="ui-field" htmlFor={id}>
      <span>{label}</span>
      <textarea
        id={id}
        className="ui-input"
        style={{ minHeight: 76, resize: "vertical", paddingTop: 8 }}
        maxLength={CORRECTION_REASON_MAX}
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={`${id}-ajuda`}
      />
      <small id={`${id}-ajuda`} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <span>{length < CORRECTION_REASON_MIN ? "Mínimo de 5 caracteres." : hint}</span>
        <span>{`${value.length} de ${CORRECTION_REASON_MAX}`}</span>
      </small>
    </label>
  );
}
