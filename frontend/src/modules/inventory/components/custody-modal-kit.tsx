import type { ReactNode } from "react";

import { Input } from "../../../components/ui";

// Ω4C PR-08 — kit dos sub-modais de custódia. Diferenciação do AutEM: registro-principal (azul) ×
// registro-filho (laranja/âmbar). Faixa de destaque no topo, sem tocar o componente Modal compartilhado.


export function CustodyAccent({ children }: { readonly children: ReactNode }) {
  return <div className="pat-maintenance-child-accent">{children}</div>;
}

export function CustodyField({
  id,
  label,
  value,
  onChange,
  error,
  required,
  maxLength,
  inputMode,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly inputMode?: "numeric" | "decimal";
  readonly helper?: string;
}) {
  return (
    <div>
      <Input
        id={id}
        label={required ? `${label} *` : label}
        value={value}
        maxLength={maxLength}
        inputMode={inputMode}
        helper={helper}
        required={required}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error ? (
        <small className="form-error" id={`${id}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

export function focusCustodyField(fieldIds: Record<string, string>, field: string) {
  if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
  const element = document.getElementById(fieldIds[field]);
  if (element && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus();
  }
}
