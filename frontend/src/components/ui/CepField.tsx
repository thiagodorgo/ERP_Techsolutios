import { useState } from "react";

import { ApiError } from "../../services/api/client";
import { lookupCep, type CepAddress } from "../../services/geo/cep.service";

// B-LEG-M12-11 — campo de CEP único (emenda ENDERECO-E-CEP): busca no backend, preenche o endereço
// e deixa todos os campos editáveis. O fallback manual é sempre possível: erro de provedor não trava.

function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function formatPostalCode(value: string): string {
  return onlyDigits(value).slice(0, 8).replace(/^(\d{5})(\d)/, "$1-$2");
}

export type CepFieldProps = {
  readonly value: string | null;
  readonly disabled?: boolean;
  readonly onValueChange: (value: string) => void;
  readonly onAddressResolved: (address: CepAddress) => void;
};

export function CepField({ value, disabled = false, onValueChange, onAddressResolved }: CepFieldProps) {
  const [state, setState] = useState<"idle" | "loading" | "found" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);

  async function search() {
    const cep = onlyDigits(value ?? "");
    if (!/^\d{8}$/.test(cep)) {
      setState("error");
      setMessage("Informe um CEP com 8 dígitos.");
      return;
    }

    setState("loading");
    setMessage(null);
    try {
      const address = await lookupCep(cep);
      onAddressResolved(address);
      setState("found");
      setMessage("Endereço preenchido pelo CEP. Confira e complete número e complemento.");
    } catch (error) {
      setState("error");
      if (error instanceof ApiError && error.status === 404) {
        setMessage("CEP não encontrado. Digite o endereço manualmente.");
      } else if (error instanceof ApiError && error.status === 503) {
        setMessage("Não foi possível consultar o CEP agora. Digite o endereço manualmente.");
      } else if (error instanceof ApiError && error.status === 400) {
        setMessage("CEP inválido. Digite o endereço manualmente.");
      } else {
        setMessage("Não foi possível consultar o CEP. Digite o endereço manualmente.");
      }
    }
  }

  return (
    <label className="ui-field">
      <span>CEP</span>
      <span className="ui-cep">
        <input
          className="ui-input"
          inputMode="numeric"
          maxLength={9}
          value={formatPostalCode(value ?? "")}
          disabled={disabled}
          onChange={(event) => {
            onValueChange(onlyDigits(event.currentTarget.value));
            setState("idle");
            setMessage(null);
          }}
        />
        <button type="button" className="ui-button ui-button--secondary ui-button--sm" disabled={disabled || state === "loading"} onClick={() => void search()}>
          {state === "loading" ? "Buscando…" : "Buscar"}
        </button>
      </span>
      {message ? <small role="status">{message}</small> : null}
    </label>
  );
}
