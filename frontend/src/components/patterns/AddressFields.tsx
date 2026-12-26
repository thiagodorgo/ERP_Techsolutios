import type { CSSProperties } from "react";

import { Input } from "../ui";
import { CepField } from "./CepField";

export type AddressValue = {
  readonly postalCode: string;
  readonly street: string;
  readonly number: string;
  readonly complement: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly ibge: string;
};

type ApiContext = { readonly token?: string; readonly tenantId?: string; readonly role?: string; readonly permissions?: string[] };
const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-12)", gridColumn: "1 / -1" };

export function AddressFields({ value, onChange, context }: { readonly value: AddressValue; readonly onChange: (value: AddressValue) => void; readonly context: ApiContext }) {
  const set = (field: keyof AddressValue, next: string) => onChange({ ...value, [field]: next });

  return <fieldset style={grid}>
    <legend>Endereço do proprietário</legend>
    <CepField label="CEP" context={context} value={value.postalCode} withButton focusId="owner-address-number" onValueChange={(next) => set("postalCode", next)} onFound={(address) => onChange({ ...value, postalCode: address.cep, street: address.logradouro || value.street, complement: value.complement || address.complemento, neighborhood: address.bairro || value.neighborhood, city: address.cidade || value.city, state: address.uf || value.state, ibge: address.ibge || value.ibge })} />
    <Input label="Logradouro" value={value.street} onChange={(event) => set("street", event.target.value)} />
    <Input id="owner-address-number" label="Número" value={value.number} onChange={(event) => set("number", event.target.value)} />
    <Input label="Complemento" value={value.complement} onChange={(event) => set("complement", event.target.value)} />
    <Input label="Bairro" value={value.neighborhood} onChange={(event) => set("neighborhood", event.target.value)} />
    <Input label="Cidade" value={value.city} onChange={(event) => set("city", event.target.value)} />
    <Input label="UF" value={value.state} maxLength={2} onChange={(event) => set("state", event.target.value.toUpperCase())} />
    <Input label="IBGE" value={value.ibge} maxLength={7} onChange={(event) => set("ibge", event.target.value)} />
  </fieldset>;
}
