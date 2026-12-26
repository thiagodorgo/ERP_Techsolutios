import { useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal, Select, formatBrazilianPostalCode } from "../../../../components/ui";
import { CepField, useCepFill } from "../../../../components/patterns/CepField";
import { useProcessPeople } from "../../processes/useProcessPeople";
import type { ProcessPartyDto, ProcessesApiContext } from "../../processes/processes.types";
import type { CepAddress } from "../../../registry/geo/cep.types";
import type { RecipientContactKey, RecipientInput, ReleaseDto } from "../release.types";

// F22 — quem retira é pedido UMA vez: na abertura da liberação. A liberação antiga, aberta sem os dados, abre esta mesma
// janela e completa só o que falta. O que já está gravado não volta como campo em branco.
type Field = "recipientName" | Extract<RecipientContactKey, "recipientPhone" | "recipientPostalCode" | "recipientStreet" | "recipientNumber" | "recipientComplement" | "recipientNeighborhood" | "recipientCity" | "recipientState">;
type Errors = Partial<Record<Field | "person" | "authorization", string>>;

export type RetiradorFailure = { readonly reason: string | null; readonly message: string };

const REQUIRED: readonly Field[] = ["recipientName", "recipientPhone", "recipientStreet", "recipientNumber", "recipientCity", "recipientState"];
const LABELS: Readonly<Record<Field, string>> = {
  recipientName: "Nome completo",
  recipientPhone: "Telefone com DDD",
  recipientPostalCode: "CEP",
  recipientStreet: "Rua",
  recipientNumber: "Número",
  recipientComplement: "Complemento",
  recipientNeighborhood: "Bairro",
  recipientCity: "Cidade",
  recipientState: "UF",
};
const MAX: Readonly<Record<Field, number>> = {
  recipientName: 200,
  recipientPhone: 20,
  recipientPostalCode: 9,
  recipientStreet: 120,
  recipientNumber: 20,
  recipientComplement: 60,
  recipientNeighborhood: 80,
  recipientCity: 80,
  recipientState: 2,
};
const PHONE_MESSAGE = "Informe de 8 a 11 números, com o DDD.";

function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (value.startsWith("+") || digits.length > 11 || digits.length < 7) return value;
  const head = digits.length - 4;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, head)}-${digits.slice(head)}`;
}

function phoneOk(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  const national = value.startsWith("+") ? digits.slice(2) : digits;
  return /^\+?[\d\s()-]+$/.test(value) && national.length >= 8 && national.length <= 11;
}

/** O cadastro da pessoa já tem este dado? Sem a lista de contatos não dá para saber: quem cobra é o servidor. */
function onPersonFile(person: ProcessPartyDto, key: Field): boolean {
  const contacts = person.party?.contacts;
  if (!contacts) return true;
  const current = contacts.filter((contact) => contact.isCurrent !== false);
  if (key === "recipientPhone") return current.some((contact) => contact.kind === "PHONE" && contact.phone);
  const name = key.slice("recipient".length);
  const field = `${name[0]?.toLowerCase()}${name.slice(1)}` as "street" | "number" | "city" | "state";
  return current.some((contact) => contact.kind === "ADDRESS" && contact[field]);
}

export function RetiradorModal({
  processId,
  context,
  vehicle,
  release,
  canReadPersonal,
  busy,
  blocked,
  notice,
  onSubmit,
  onClose,
}: {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly vehicle: string;
  /** Nulo = abertura da liberação. Com liberação = completar a que foi aberta sem os dados. */
  readonly release: ReleaseDto | null;
  readonly canReadPersonal: boolean;
  readonly busy: boolean;
  readonly blocked: boolean;
  /** Aviso que não é de campo (restrição, conferência, resposta que não chegou). */
  readonly notice: string | null;
  readonly onSubmit: (input: RecipientInput) => Promise<RetiradorFailure | null>;
  readonly onClose: () => void;
}) {
  const cepFill = useCepFill();
  const people = useProcessPeople(context, processId);
  const [partyId, setPartyId] = useState("");
  const [values, setValues] = useState<Partial<Record<Field | "document" | "authorization", string>>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);

  const eligible = people.denied ? [] : people.items.filter((person) => !person.endedAt);
  const options = eligible.filter((person, index) => eligible.findIndex((other) => other.partyId === person.partyId) === index);
  const person = options.find((item) => item.partyId === partyId);

  const askName = !release?.recipientName;
  const saved = (key: Field): string => (release && key !== "recipientName" ? (release[key] ?? "") : "");
  /** Na liberação já aberta, o que está gravado não se pede de novo. */
  const asked = (key: Field): boolean => (key === "recipientName" ? askName && !person : !release || !saved(key) || (canReadPersonal && !REQUIRED.includes(key)));
  const value = (key: Field): string => values[key] ?? (canReadPersonal ? saved(key) : "");
  const required = (key: Field): boolean => REQUIRED.includes(key) && asked(key) && (!person || !onPersonFile(person, key));

  function type(key: Field | "document" | "authorization", next: string): void {
    setValues((current) => ({ ...current, [key]: next }));
    setErrors((current) => ({ ...current, [key === "document" ? "person" : key]: undefined }));
    setFailure(null);
  }

  /** O CEP preenche só o que esta janela está pedindo; número e complemento digitados ficam. */
  function fillByCep(address: CepAddress): void {
    const found: ReadonlyArray<readonly [Field, string]> = [
      ["recipientStreet", address.logradouro],
      ["recipientNeighborhood", address.bairro],
      ["recipientCity", address.cidade],
      ["recipientState", address.uf],
    ];
    for (const [key, next] of found) if (next && asked(key)) type(key, cepFill(key, value(key), next));
  }

  function emptyRequired(all: boolean): Errors {
    return Object.fromEntries(
      REQUIRED.filter((key) => (all ? asked(key) : required(key)) && !value(key).trim()).map((key) => [key, "Campo obrigatório."]),
    );
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || blocked) return;
    const found: Errors = emptyRequired(false);
    const phone = value("recipientPhone").trim();
    if (asked("recipientPhone") && phone && !phoneOk(phone)) found.recipientPhone = PHONE_MESSAGE;
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;

    const contact = Object.fromEntries(
      (Object.keys(LABELS) as Field[]).flatMap((key) => {
        const typed = asked(key) ? values[key]?.trim() : "";
        return typed ? [[key, typed]] : [];
      }),
    ) as RecipientInput;
    const refused = await onSubmit({
      ...contact,
      ...(person
        ? { recipientPartyId: person.partyId, recipientName: undefined, recipientAuthorization: values.authorization }
        : askName
          ? { recipientDocument: values.document }
          : {}),
    });
    if (!refused) return;
    if (refused.reason === "release_recipient_incomplete") {
      const missing = emptyRequired(true);
      setErrors(missing);
      setFailure(Object.keys(missing).length > 0 ? "Faltam dados de quem retira. Complete os campos marcados." : "O servidor ainda não recebeu todos os dados de quem retira. Confira os campos.");
    } else if (refused.reason === "recipient_phone_invalid") {
      setErrors({ recipientPhone: PHONE_MESSAGE });
    } else if (refused.reason === "third_party_authorization_required") {
      setErrors({ authorization: refused.message });
    } else if (refused.reason === "procuracao_required" || refused.reason === "recipient_party_not_found") {
      setErrors({ person: refused.message });
    } else {
      setFailure(refused.message);
    }
  }

  const problem = (key: keyof Errors) =>
    errors[key] ? (
      <p id={`retirador-erro-${key}`} className="quitacao__erro" role="alert">
        {errors[key]}
      </p>
    ) : null;

  const cepInput = () =>
    asked("recipientPostalCode") ? (
      <div>
        <CepField
          id="retirador-recipientPostalCode"
          name="recipientPostalCode"
          label={LABELS.recipientPostalCode}
          context={context}
          value={value("recipientPostalCode")}
          disabled={busy}
          focusId="retirador-recipientNumber"
          onValueChange={(next) => type("recipientPostalCode", formatBrazilianPostalCode(next))}
          onFound={fillByCep}
        />
        {problem("recipientPostalCode")}
      </div>
    ) : null;

  const input = (key: Field) =>
    asked(key) ? (
      <div>
        <Input
          id={`retirador-${key}`}
          name={key}
          label={required(key) ? `${LABELS[key]} *` : LABELS[key]}
          value={value(key)}
          maxLength={MAX[key]}
          type={key === "recipientPhone" ? "tel" : "text"}
          autoComplete="off"
          autoFocus={key === (askName ? "recipientName" : REQUIRED.find((field) => asked(field)))}
          disabled={busy}
          aria-invalid={Boolean(errors[key])}
          aria-describedby={errors[key] ? `retirador-erro-${key}` : undefined}
          onChange={(event) => {
            const next = event.target.value;
            type(key, key === "recipientState" ? next.toUpperCase() : next);
          }}
          onBlur={() => (key === "recipientPhone" && values[key] ? setValues((current) => ({ ...current, [key]: formatPhone(current[key] ?? "") })) : undefined)}
        />
        {problem(key)}
      </div>
    ) : null;

  const close = () => (busy ? undefined : onClose());

  return (
    <Modal title={release ? "Completar quem retira" : "Iniciar liberação"} open onClose={close} size="lg">
      <form className="quitacao" data-retirador="" noValidate onSubmit={(event) => void submit(event)} onKeyDown={(event) => (event.key === "Escape" ? close() : undefined)}>
        <p className="quitacao__veiculo">
          Veículo <strong>{vehicle}</strong>
          {release ? " · informe só o que falta." : " · informe quem retira. Não será pedido de novo."}
        </p>
        {notice || failure ? (
          <div role="alert">
            <Alert title={release ? "Não foi possível salvar" : "A liberação não foi aberta"} tone="danger">
              {failure ?? notice}
            </Alert>
          </div>
        ) : null}
        <div className="quitacao__colunas">
          <section className="quitacao__coluna">
            <h3>Quem retira</h3>
            {release?.recipientName ? (
              <dl className="quitacao__fatos">
                <div>
                  <dt>Já informado</dt>
                  <dd>{release.recipientName}</dd>
                </div>
              </dl>
            ) : (
              <>
                {people.error ? (
                  <p className="quitacao__ajuda" role="status">
                    {people.error} Você pode informar os dados à mão.
                  </p>
                ) : null}
                {options.length > 0 ? (
                  <div>
                    <Select
                      label="Pessoa do processo"
                      name="person"
                      value={partyId}
                      disabled={busy}
                      onChange={(event) => {
                        setPartyId(event.target.value);
                        setErrors({});
                        setFailure(null);
                      }}
                    >
                      <option value="">Outra pessoa (informar os dados)</option>
                      {options.map((item) => (
                        <option key={item.partyId} value={item.partyId}>
                          {item.roleLabel} · {item.snapshot.displayName}
                        </option>
                      ))}
                    </Select>
                    {problem("person")}
                  </div>
                ) : null}
                {input("recipientName")}
                {person ? (
                  <>
                    <p className="quitacao__ajuda">Telefone e endereço em branco: valem os do cadastro desta pessoa.</p>
                    <div>
                      <Input label="Autorização (se for terceiro)" name="authorization" maxLength={200} value={values.authorization ?? ""} disabled={busy} autoComplete="off" onChange={(event) => type("authorization", event.target.value)} />
                      {problem("authorization")}
                    </div>
                  </>
                ) : (
                  <Input label="Documento" name="document" maxLength={60} value={values.document ?? ""} disabled={busy} autoComplete="off" onChange={(event) => type("document", event.target.value)} />
                )}
              </>
            )}
          </section>
          <section className="quitacao__coluna">
            <h3>Contato e endereço</h3>
            {input("recipientPhone")}
            {cepInput()}
            {input("recipientStreet")}
            {input("recipientNumber")}
          </section>
          <section className="quitacao__coluna">
            <h3>Complemento do endereço</h3>
            {input("recipientComplement")}
            {input("recipientNeighborhood")}
            {input("recipientCity")}
            {input("recipientState")}
          </section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" onClick={close} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || blocked}>
            {busy ? "Enviando…" : release ? "Salvar e continuar" : "Abrir a liberação"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
