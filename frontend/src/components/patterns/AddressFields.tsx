import type { CSSProperties } from "react";
import { useState } from "react";

import { apiData } from "../../services/api/client";
import { Button, Input } from "../ui";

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
  const [lookingUp, setLookingUp] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const set = (field: keyof AddressValue, next: string) => onChange({ ...value, [field]: next });

  async function lookup() {
    setLookingUp(true);
    setMessage(null);
    try {
      const address = await apiData<{ cep: string; logradouro: string; complemento: string; bairro: string; cidade: string; uf: string; ibge: string }>(`/geo/cep/${encodeURIComponent(value.postalCode)}`, context);
      onChange({ ...value, postalCode: address.cep, street: address.logradouro, complement: address.complemento || value.complement, neighborhood: address.bairro, city: address.cidade, state: address.uf, ibge: address.ibge });
    } catch {
      setMessage("Não foi possível consultar o CEP. Digite o endereço manualmente.");
    } finally {
      setLookingUp(false);
    }
  }

  return <fieldset style={grid}>
    <legend>Endereço do proprietário</legend>
    <div><Input label="CEP" value={value.postalCode} inputMode="numeric" maxLength={9} onChange={(event) => set("postalCode", event.target.value)} /><Button type="button" variant="ghost" onClick={() => void lookup()} disabled={lookingUp}>{lookingUp ? "Buscando…" : "Buscar CEP"}</Button></div>
    <Input label="Logradouro" value={value.street} onChange={(event) => set("street", event.target.value)} />
    <Input label="Número" value={value.number} onChange={(event) => set("number", event.target.value)} />
    <Input label="Complemento" value={value.complement} onChange={(event) => set("complement", event.target.value)} />
    <Input label="Bairro" value={value.neighborhood} onChange={(event) => set("neighborhood", event.target.value)} />
    <Input label="Cidade" value={value.city} onChange={(event) => set("city", event.target.value)} />
    <Input label="UF" value={value.state} maxLength={2} onChange={(event) => set("state", event.target.value.toUpperCase())} />
    <Input label="IBGE" value={value.ibge} maxLength={7} onChange={(event) => set("ibge", event.target.value)} />
    {message ? <small role="status">{message}</small> : null}
  </fieldset>;
}
