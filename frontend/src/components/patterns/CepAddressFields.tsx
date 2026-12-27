import type { CSSProperties } from "react";
import { useState } from "react";

import { Input } from "../ui";
import { CepField, useCepFill } from "./CepField";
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
  const cepFill = useCepFill();
  const [fields, setFields] = useState<AddressFormValue>({ ...EMPTY, ...(value ?? {}) });

  function commit(next: AddressFormValue) {
    setFields(next);
    onChange?.(next);
  }

  function setField<K extends keyof AddressFormValue>(key: K, fieldValue: AddressFormValue[K]) {
    commit({ ...fields, [key]: fieldValue });
  }

  return (
    <div>
      <div style={gridStyle}>
        <div style={fullWidth}>
          <CepField
            id="address-cep"
            label="CEP *"
            autoComplete="postal-code"
            placeholder="00000-000"
            context={context}
            value={fields.cep}
            disabled={disabled}
            withButton
            focusId="address-numero"
            onValueChange={(next) => setField("cep", next)}
            onFound={(address) =>
              // O que a pessoa já digitou em número e complemento não é apagado; campo que o CEP não informa também não.
              commit({
                ...fields,
                cep: address.cep,
                logradouro: cepFill("logradouro", fields.logradouro, address.logradouro),
                complemento: cepFill("complemento", fields.complemento, address.complemento),
                bairro: cepFill("bairro", fields.bairro, address.bairro),
                cidade: cepFill("cidade", fields.cidade, address.cidade),
                uf: cepFill("uf", fields.uf, address.uf),
                ibge: cepFill("ibge", fields.ibge, address.ibge),
              })
            }
          />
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
    </div>
  );
}