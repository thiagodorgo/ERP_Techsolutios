/** Pergunta de escolha única (botões de opção), sem opção marcada de saída quando `value` é vazio. */
export function ChoiceField({
  id,
  legend,
  name,
  value,
  options,
  onChange,
  error,
}: {
  readonly id: string;
  readonly legend: string;
  readonly name: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  readonly error?: string;
}) {
  return (
    <fieldset id={id} tabIndex={-1} aria-describedby={error ? `${id}-error` : undefined} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700, padding: 0, marginBottom: "var(--space-6)" }}>{legend}</legend>
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-16)", minHeight: 44 }}>
        {options.map((option) => (
          <label key={option.value} className="ui-checkbox">
            <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
            {option.label}
          </label>
        ))}
      </div>
      {error ? (
        <small className="form-error" id={`${id}-error`} role="alert">
          {error}
        </small>
      ) : null}
    </fieldset>
  );
}
