import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { confirmCteTransport, type CteMunicipality, type CteTransportConfirmation } from "../cte-process.service";
import type { FiscalApiContext } from "../fiscal-documents.types";

export type CteTransportSuggestions = {
  readonly originCity?: string | null;
  readonly destinationCity?: string | null;
};

const states = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");
const suggestedMunicipality = (city?: string | null): CteMunicipality => ({ city: city ?? "", uf: "", ibge: "" });

export function CteTransportDialog({ context, processId, current, suggestions, onClose, onConfirmed, onReload }: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly current: CteTransportConfirmation | null;
  readonly suggestions: CteTransportSuggestions;
  readonly onClose: () => void;
  readonly onConfirmed: () => void;
  readonly onReload: () => void;
}) {
  const [origin, setOrigin] = useState(() => current?.origin ?? suggestedMunicipality(suggestions.originCity));
  const [destination, setDestination] = useState(() => current?.destination ?? suggestedMunicipality(suggestions.destinationCity));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; reload: boolean } | null>(null);
  const sending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const trigger = document.activeElement;
    form.current?.querySelector("input")?.focus();
    return () => {
      active.current = false;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || problem?.reload) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await confirmCteTransport(context, processId, { version: current?.version ?? 0, origin, destination });
      if (active.current) onConfirmed();
    } catch (error) {
      if (!active.current) return;
      if (error instanceof ApiError && (error.status === 409 || error.status === 403 || error.status === 404)) {
        const message = error.status === 409
          ? "O trajeto foi atualizado enquanto você preenchia. Confira os dados atuais."
          : "Seu acesso ao processo mudou. Atualize a consulta.";
        setProblem({ message, reload: true });
      } else {
        setProblem({ message: "Não foi possível confirmar o trajeto. Confira os municípios e tente novamente.", reload: false });
      }
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && !busy) {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget.querySelector('[role="dialog"]');
    const fields = dialog?.querySelectorAll<HTMLElement>("button:enabled, input:enabled, select:enabled");
    const first = fields?.item(0);
    const last = fields?.item(fields.length - 1);
    const target = event.shiftKey && event.target === first ? last : !event.shiftKey && event.target === last ? first : null;
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }

  return (
    <div onKeyDown={handleKeys}>
      <Modal open title="Confirmar trajeto do transporte" size="lg" onClose={busy ? undefined : onClose}>
        <form ref={form} className="rp-janela" onSubmit={(event) => void submit(event)}>
          <p>Confira os municípios do transporte. A confirmação salva o trajeto para o documento fiscal.</p>
          <MunicipalityFields label="Origem" value={origin} onChange={setOrigin} disabled={busy} />
          <MunicipalityFields label="Destino" value={destination} onChange={setDestination} disabled={busy} />
          {problem && <div role="alert" className="pat-banner pat-banner--error">{problem.message}</div>}
          <footer className="rp-janela__rodape">
            <button type="button" className="ui-button ui-button--secondary" onClick={onClose} disabled={busy}>Voltar</button>
            {problem?.reload
              ? <button type="button" className="ui-button ui-button--primary" onClick={onReload}>Atualizar trajeto</button>
              : <button type="submit" className="ui-button ui-button--primary" disabled={busy}>
                  {busy ? "Confirmando…" : "Confirmar trajeto"}
                </button>}
          </footer>
        </form>
      </Modal>
    </div>
  );
}

function MunicipalityFields({ label, value, onChange, disabled }: {
  readonly label: string;
  readonly value: CteMunicipality;
  readonly onChange: (value: CteMunicipality) => void;
  readonly disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="rp-janela__campos cte-transport-fields">
      <legend>{label}</legend>
      <label className="ui-field">
        <span>Município</span>
        <input className="ui-input" required maxLength={160} pattern=".*[^ ].*" value={value.city}
          onChange={(event) => onChange({ ...value, city: event.target.value })} />
      </label>
      <label className="ui-field">
        <span>Estado</span>
        <select className="ui-input" required value={value.uf}
          onChange={(event) => onChange({ ...value, uf: event.target.value })}>
          <option value="">Selecione</option>
          {states.map((state) => <option key={state}>{state}</option>)}
        </select>
      </label>
      <label className="ui-field">
        <span>Código do município (IBGE)</span>
        <input className="ui-input" required inputMode="numeric" pattern="[0-9]{7}" maxLength={7} value={value.ibge}
          onChange={(event) => onChange({ ...value, ibge: event.target.value })} />
      </label>
    </fieldset>
  );
}
