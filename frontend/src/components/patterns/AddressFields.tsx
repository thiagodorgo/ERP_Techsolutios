import { Input } from "../ui";
import { CepField, useCepFill } from "./CepField";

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

export function AddressFields({ value, onChange, context }: { readonly value: AddressValue; readonly onChange: (value: AddressValue) => void; readonly context: ApiContext }) {
  const cepFill = useCepFill();
  const set = (field: keyof AddressValue, next: string) => onChange({ ...value, [field]: next });

  return <section className="process-address" aria-label="Endereço do proprietário">
    <h3 className="process-form-section">Endereço do proprietário</h3>
    <CepField label="CEP" context={context} value={value.postalCode} withButton focusId="owner-address-number" onValueChange={(next) => set("postalCode", next)} onFound={(address) => onChange({ ...value, postalCode: address.cep, street: cepFill("street", value.street, address.logradouro), complement: cepFill("complement", value.complement, address.complemento), neighborhood: cepFill("neighborhood", value.neighborhood, address.bairro), city: cepFill("city", value.city, address.cidade), state: cepFill("state", value.state, address.uf), ibge: cepFill("ibge", value.ibge, address.ibge) })} />
    <Input label="Logradouro" value={value.street} onChange={(event) => set("street", event.target.value)} />
    <Input id="owner-address-number" label="Número" className="ui-input process-short-input" value={value.number} onChange={(event) => set("number", event.target.value)} />
    <Input label="Complemento" value={value.complement} onChange={(event) => set("complement", event.target.value)} />
    <Input label="Bairro" value={value.neighborhood} onChange={(event) => set("neighborhood", event.target.value)} />
    <Input label="Cidade" value={value.city} onChange={(event) => set("city", event.target.value)} />
    <Input label="UF" className="ui-input process-short-input" value={value.state} maxLength={2} onChange={(event) => set("state", event.target.value.toUpperCase())} />
    <Input label="IBGE" className="ui-input process-short-input" value={value.ibge} maxLength={7} onChange={(event) => set("ibge", event.target.value)} />
  </section>;
}
