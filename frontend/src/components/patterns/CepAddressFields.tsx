import type { CSSProperties } from "react";
import { useState } from "react";

import { Alert, Button, Input } from "../ui";
import { lookupCep } from "../../modules/registry/geo/cep.service";
import type { CepApiContext } from "../../modules/registry/geo/cep.types";

// B-LEG-M12-01 (emenda ENDERECO-E-CEP, item 2) — componente ÚNICO de endereço, na biblioteca.
// CEP com busca preenche os campos (logradouro, complemento, bairro, cidade, UF e IBGE) e deixa
// TODOS editáveis. O mesmo componente entra em todo cadastro que tem endereço (pessoas, pátio,
// organização) — os blocos M08 montam o formulário chamando este componente.

export type AddressFormValue = {
  readonly cep: string;
  readonly logradouro: string;
  readonly numero: string;
  readonly complemento: string;
  readonly bairro: string;
  readonly cidade: string;
  readonly uf: string;
  readonly ibge: string;
};

export type CepAddressFieldsProps = {
  readonly context?: CepApiContext;
  readonly value?: Partial<AddressFormValue>;
  readonly onChange?: (value: AddressFormValue) => void;
  readonly disabled?: boolean;
};

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: "var(--space-12)",
};

const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
const cepRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)" };
const cepFieldStyle: CSSProperties = { flex: 1 };

const EMPTY: AddressFormValue = {
  cep: "",
  logradouro: "",
  numero: "",
  complemento: "",
  bairro: "",
  cidade: "",
  uf: "",
  ibge: "",
};

export function CepAddressFields({ context, value, onChange, disabled }: CepAddressFieldsProps) {
  const [fields, setFields] = useState<AddressFormValue>({ ...EMPTY, ...(value ?? {}) });
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<"info" | "warning">("info");
  const [loading, setLoading] = useState(false);

  function commit(next: AddressFormValue) {
    setFields(next);
    onChange?.(next);
  }

  function setField<K extends keyof AddressFormValue>(key: K, fieldValue: AddressFormValue[K]) {
    commit({ ...fields, [key]: fieldValue });
  }

  async function buscar() {
    if (!context) {
      setMessage("Não foi possível consultar o CEP; digite o endereço à mão.");
      setMessageTone("warning");
      return;
    }

    setLoading(true);
    setMessage(null);
    const result = await lookupCep(context, fields.cep);
    setLoading(false);

    if (result.status === "found") {
      commit({ ...fields, ...result.address });
      setMessage("Endereço preenchido pelo CEP.");
      setMessageTone("info");
      return;
    }

    setMessage(result.message);
    setMessageTone("warning");
  }

  return (
    <div>
      <div style={gridStyle}>
        <div style={fullWidth}>
          <div style={cepRowStyle}>
            <div style={cepFieldStyle}>
              <Input
                id="address-cep"
                label="CEP *"
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={9}
                placeholder="00000-000"
                value={fields.cep}
                disabled={disabled}
                onChange={(event) => setField("cep", event.target.value)}
              />
            </div>
            <Button type="button" variant="secondary" onClick={() => void buscar()} disabled={disabled || loading || !context}>
              {loading ? "Buscando…" : "Buscar CEP"}
            </Button>
          </div>
        </div>

        <div style={fullWidth}>
          <Input
            id="address-logradouro"
            label="Logradouro"
            autoComplete="address-line1"
            value={fields.logradouro}
            disabled={disabled}
            onChange={(event) => setField("logradouro", event.target.value)}
          />
        </div>

        <div>
          <Input
            id="address-numero"
            label="Número"
            value={fields.numero}
            disabled={disabled}
            onChange={(event) => setField("numero", event.target.value)}
          />
        </div>

        <div>
          <Input
            id="address-complemento"
            label="Complemento"
            autoComplete="address-line2"
            value={fields.complemento}
            disabled={disabled}
            onChange={(event) => setField("complemento", event.target.value)}
          />
        </div>

        <div>
          <Input
            id="address-bairro"
            label="Bairro"
            autoComplete="address-level2"
            value={fields.bairro}
            disabled={disabled}
            onChange={(event) => setField("bairro", event.target.value)}
          />
        </div>

        <div>
          <Input
            id="address-cidade"
            label="Cidade"
            autoComplete="address-level1"
            value={fields.cidade}
            disabled={disabled}
            onChange={(event) => setField("cidade", event.target.value)}
          />
        </div>

        <div>
          <Input
            id="address-uf"
            label="UF"
            maxLength={2}
            autoComplete="address-level1"
            value={fields.uf}
            disabled={disabled}
            onChange={(event) => setField("uf", event.target.value.toUpperCase())}
          />
        </div>

        <div>
          <Input
            id="address-ibge"
            label="Código IBGE"
            inputMode="numeric"
            maxLength={7}
            value={fields.ibge}
            disabled={disabled}
            onChange={(event) => setField("ibge", event.target.value)}
          />
        </div>
      </div>

      {message ? (
        <div style={{ marginTop: "var(--space-8)" }}>
          <Alert title={messageTone === "info" ? "Endereço" : "Atenção"} tone={messageTone}>
            {message}
          </Alert>
        </div>
      ) : null}
    </div>
  );
}