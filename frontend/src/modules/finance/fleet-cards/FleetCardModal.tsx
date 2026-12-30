import { useRef, useState, type FormEvent } from "react";

import { Modal } from "../../../components/ui";
import { fleetCardError, type FleetCard, type FleetCardInput } from "./fleet-cards.service";

// B-FROTA-INTERLIGADA F3 — cadastro e edição do cartão da frota. Tela-modelo: `accounts/components/NovaContaModal.tsx`.

type Field = "label" | "operatorName" | "lastDigits" | "closingDay" | "dueDay";
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

export function FleetCardModal({ editing, onSave, onSaved, onClose }: {
  readonly editing?: FleetCard;
  readonly onSave: (input: FleetCardInput) => Promise<FleetCard>;
  readonly onSaved: (card: FleetCard) => void;
  readonly onClose: () => void;
}) {
  const [values, setValues] = useState<Readonly<Record<Field, string>>>({
    label: editing?.label ?? "",
    operatorName: editing?.operatorName ?? "",
    lastDigits: editing?.lastDigits ?? "",
    closingDay: String(editing?.closingDay ?? ""),
    dueDay: String(editing?.dueDay ?? ""),
  });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const title = editing ? "Editar cartão da frota" : "Novo cartão da frota";

  /** O que todo campo recebe: valor, troca e erro. */
  const field = (name: Field) => ({
    name,
    className: "ui-input",
    value: values[name],
    onChange: (event: { target: { value: string } }) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [name]: value }));
      setErrors((current) => ({ ...current, [name]: undefined }));
    },
    ...(errors[name] ? { "aria-invalid": true, "aria-describedby": `cartao-erro-${name}` } : {}),
  });
  const errorOf = (name: Field) => (errors[name] ? <small id={`cartao-erro-${name}`} role="alert">{errors[name]}</small> : null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const lastDigits = values.lastDigits.trim();
    const found: Partial<Record<Field, string>> = {
      ...(values.label.trim() ? {} : { label: "Dê um apelido ao cartão." }),
      ...(values.operatorName.trim() ? {} : { operatorName: "Informe a operadora." }),
      ...(lastDigits && !/^\d{1,4}$/.test(lastDigits) ? { lastDigits: "Informe de 1 a 4 dígitos finais." } : {}),
      ...(values.closingDay ? {} : { closingDay: "Escolha o dia." }),
      ...(values.dueDay ? {} : { dueDay: "Escolha o dia." }),
    };
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    inFlight.current = true;
    setSending(true);
    try {
      onSaved(await onSave({
        label: values.label.trim(), operator_name: values.operatorName.trim(), last_digits: lastDigits || null,
        closing_day: Number(values.closingDay), due_day: Number(values.dueDay),
      }));
    } catch (caught) {
      const { message, field: target } = fleetCardError(caught);
      if (target && target in values) setErrors({ [target]: message });
      else setFailure(message);
      setSending(false);
    } finally {
      inFlight.current = false;
    }
  }

  const days = <><option value="">Escolha…</option>{DAYS.map((day) => <option key={day} value={day}>{`Dia ${day}`}</option>)}</>;
  return (
    <Modal title={title} size="lg" open onClose={sending ? undefined : onClose}>
      <form onSubmit={submit} aria-label={title} className="conta-janela" noValidate>
        <fieldset disabled={sending} style={{ display: "contents" }}>
          <div className="conta-janela__campos">
            <label className="ui-field conta-janela__dobro">
              <span>Apelido *</span>
              <input {...field("label")} maxLength={80} autoComplete="off" required placeholder="Ex.: Diesel dos guinchos" />
              {errorOf("label")}
            </label>
            <label className="ui-field">
              <span>Dígitos finais (opcional)</span>
              <input {...field("lastDigits")} maxLength={4} inputMode="numeric" autoComplete="off" placeholder="Ex.: 0042" />
              {errorOf("lastDigits")}
            </label>
            <label className="ui-field">
              <span>Operadora *</span>
              <input {...field("operatorName")} maxLength={80} autoComplete="off" required placeholder="Quem emite o cartão" />
              {errorOf("operatorName")}
            </label>
            <label className="ui-field">
              <span>Fecha no *</span>
              <select {...field("closingDay")} required>{days}</select>
              {errorOf("closingDay")}
            </label>
            <label className="ui-field">
              <span>Vence no *</span>
              <select {...field("dueDay")} required>{days}</select>
              {errorOf("dueDay")}
            </label>
          </div>
        </fieldset>
        <p className="baixa-agrupada__nota">
          Nunca informe o número do cartão. A compra feita no dia do fechamento ainda entra na fatura que fecha nesse dia. Mês sem o dia escolhido usa o último dia.
          {editing ? " A mudança vale para as próximas compras; as contas já lançadas ficam como estão." : ""}
        </p>
        {failure ? <div className="ui-alert ui-alert--danger" role="alert">{failure}</div> : null}
        <div className="pat-ab-detail-actions conta-janela__acoes">
          <button type="button" className="pat-btn" onClick={onClose} disabled={sending}>Cancelar</button>
          <button type="submit" className="pat-btn pat-btn--primary" disabled={sending}>
            {sending ? "Salvando…" : editing ? "Salvar alterações" : "Cadastrar cartão"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
