import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Button, Input } from "../ui";
import { lookupCep } from "../../modules/registry/geo/cep.service";
import type { CepAddress, CepApiContext } from "../../modules/registry/geo/cep.types";

// B-CEP-EM-TODO-ENDERECO — o campo ÚNICO de CEP do sistema. Toda tela que cadastra endereço usa este campo (direto ou por
// `CepAddressFields`/`AddressFields`); a trava é `tests/cep-em-todo-endereco.test.ts`. Quem pode
// buscar é decidido no servidor (as permissões das telas com endereço).
//
// Ao completar 8 dígitos DIGITADOS busca sozinho (nunca ao abrir com endereço gravado). Resposta de um CEP que já mudou é
// descartada. O preenchimento é da tela (`onFound`), tudo continua editável, e a falha nunca trava o formulário.

/** Endereço em um campo só: rua e bairro (e, quando a tela não tem cidade e UF, eles também). */
export type CepAddressLine = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly withCity?: boolean;
};

export type CepFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  readonly context?: CepApiContext;
  readonly label?: string;
  readonly helper?: string;
  /** Sem `value` o campo guarda o próprio texto: serve só para preencher, quando o cadastro não guarda o CEP. */
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly onFound?: (address: CepAddress) => void;
  readonly line?: CepAddressLine;
  /** Campo que recebe o foco (se estiver vazio e a pessoa ainda estiver no CEP). Em geral, o número. */
  readonly focusId?: string;
  /** Botão "Buscar CEP" para tentar de novo. */
  readonly withButton?: boolean;
  readonly children?: ReactNode;
};

const rowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)" };
const statusStyle: CSSProperties = { display: "block", marginTop: "var(--space-4)", fontSize: "var(--text-xs)", color: "var(--text-secondary)" };
const warningStyle: CSSProperties = { ...statusStyle, color: "var(--color-status-warning)" };

/** Conserva o que foi digitado e permite atualizar valores preenchidos pela busca anterior. */
export function useCepFill() {
  const filled = useRef<Record<string, string>>({});
  return (key: string, current: string, next: string): string => {
    if (!next || (current.trim() && current !== filled.current[key])) return current;
    filled.current[key] = next;
    return next;
  };
}

export function cepAddressLine(address: CepAddress, withCity = false): string {
  const street = [address.logradouro, address.bairro].filter(Boolean).join(", ");
  if (!withCity) return street;
  return [street, [address.cidade, address.uf].filter(Boolean).join(" - ")].filter(Boolean).join(", ");
}

export function CepField({ context, label = "CEP", helper, value, onValueChange, onFound, line, focusId, withButton, children, disabled, ...props }: CepFieldProps) {
  const [own, setOwn] = useState("");
  const [status, setStatus] = useState<{ readonly text: string; readonly warning: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const text = value ?? own;
  const latest = useRef({ text, onFound, line });
  latest.current = { text, onFound, line };
  const sequence = useRef(0);
  const searched = useRef("");
  const filledLine = useRef("");

  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );

  async function search(raw: string, input: HTMLInputElement | null) {
    const digits = raw.replace(/\D/g, "");
    const current = ++sequence.current;
    searched.current = digits;
    setLoading(true);
    setStatus({ text: "Buscando…", warning: false });
    const result = await lookupCep(context ?? {}, digits);
    // Outro CEP foi digitado, o campo foi limpo por fora ou a janela fechou: esta resposta não vale mais.
    if (current !== sequence.current) return;
    setLoading(false);
    if (value !== undefined && latest.current.text.replace(/\D/g, "") !== digits) return setStatus(null);
    if (result.status !== "found") return setStatus({ text: result.message, warning: true });

    let message = "Endereço preenchido pelo CEP.";
    const target = latest.current.line;
    if (target) {
      const next = cepAddressLine(result.address, target.withCity);
      if (next && (!target.value.trim() || target.value === filledLine.current)) {
        filledLine.current = next;
        target.onChange(next);
      } else if (next) {
        message = `CEP encontrado: ${next}. O endereço já digitado foi mantido.`;
      }
    }
    latest.current.onFound?.(result.address);
    setStatus({ text: message, warning: false });

    // CEP de cidade inteira não traz a rua: o foco fica, porque o próximo campo a preencher não é o número.
    if (!result.address.logradouro || !focusId || !input || typeof document === "undefined" || document.activeElement !== input) return;
    const next = document.getElementById(focusId) as HTMLInputElement | null;
    if (!next || next.value) return;
    // Em janela baixa o campo pode estar acima da vista: rola pelo rótulo, para ele não ficar cortado.
    next.focus({ preventScroll: true });
    next.closest?.("label")?.scrollIntoView?.({ block: "nearest" });
  }

  function type(raw: string, input: HTMLInputElement | null) {
    if (value === undefined) setOwn(raw);
    onValueChange?.(raw);
    const digits = raw.replace(/\D/g, "");
    if (digits.length === 8) {
      if (digits !== searched.current) void search(raw, input);
      return;
    }
    sequence.current += 1;
    searched.current = "";
    setLoading(false);
    setStatus(null);
  }

  const field = (
    <Input
      inputMode="numeric"
      autoComplete="off"
      maxLength={9}
      {...props}
      label={label}
      helper={status ? undefined : helper}
      disabled={disabled}
      value={text}
      onChange={(event) => type(event.target.value, event.target)}
    />
  );

  return (
    <div>
      {withButton ? (
        <div style={rowStyle}>
          <div style={{ flex: 1 }}>{field}</div>
          <Button type="button" variant="secondary" onClick={() => void search(text, null)} disabled={disabled || loading || !context}>
            {loading ? "Buscando…" : "Buscar CEP"}
          </Button>
        </div>
      ) : (
        field
      )}
      {children}
      <small aria-live="polite" role="status" style={status?.warning ? warningStyle : statusStyle}>
        {status?.text ?? ""}
      </small>
    </div>
  );
}
