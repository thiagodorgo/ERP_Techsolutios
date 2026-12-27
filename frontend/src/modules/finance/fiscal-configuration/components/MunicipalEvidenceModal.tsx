import { useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import { cityLabel, saveRefusal, serviceName, type CityNames } from "../fiscal-configuration.labels";
import { saveMunicipalEvidence } from "../fiscal-configuration.service";
import type { ConfigurableYard, FiscalApiContext, ServiceClassification } from "../fiscal-configuration.types";

const isOfficialAddress = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** Fonte oficial do código municipal: município, código e o endereço público onde o código foi conferido. */
export function MunicipalEvidenceModal({ item, context, yards, cities, onClose, onSaved }: {
  readonly item: ServiceClassification;
  readonly context: FiscalApiContext;
  readonly yards: readonly ConfigurableYard[];
  readonly cities: CityNames;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const known = [...new Set([item.serviceMunicipalityCode, ...yards.map((yard) => yard.cityIbgeCode)].filter((code): code is string => Boolean(code)))];
  const [city, setCity] = useState(item.serviceMunicipalityCode ?? (known.length === 1 ? known[0]! : ""));
  const [code, setCode] = useState(item.municipalServiceCode ?? "");
  const [source, setSource] = useState(item.municipalSourceRef ?? "");
  const [errors, setErrors] = useState<{ city?: string; code?: string; source?: string }>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Classificação já publicada antes desta regra: o código é o que as notas usam e não muda aqui.
  const codeLocked = item.status === "ACTIVE" && Boolean(item.municipalServiceCode);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const found = {
      ...(city ? {} : { city: "Escolha o município." }),
      ...(code.trim() ? {} : { code: "Informe o código municipal." }),
      ...(isOfficialAddress(source.trim()) ? {} : { source: "Informe o endereço completo da página oficial, começando com https://." }),
    };
    setErrors(found);
    setRefusal(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await saveMunicipalEvidence(context, item.id, { serviceMunicipalityCode: city, municipalServiceCode: code.trim(), municipalSourceRef: source.trim() });
      onSaved();
    } catch (error) {
      setRefusal(saveRefusal(error));
      setBusy(false);
    }
  }

  return (
    <Modal title="Registrar fonte oficial" open onClose={onClose} size="lg">
      <form className="fiscal-config-form" onSubmit={(event) => void submit(event)} noValidate>
        <p className="fiscal-config-note">{serviceName(item)}</p>
        {refusal ? <Alert title="Não foi possível salvar" tone="danger">{refusal}</Alert> : null}
        {known.length === 0 ? <Alert title="Nenhum pátio com município" tone="warning">Complete o município no cadastro do pátio antes de registrar a fonte oficial.</Alert> : null}
        <div className="fiscal-config-form__grid">
          <div>
            <Select label="Município *" value={city} onChange={(event) => setCity(event.target.value)} aria-invalid={Boolean(errors.city)} autoFocus>
              <option value="">Selecione</option>
              {known.map((option) => <option key={option} value={option}>{cityLabel(option, cities)}</option>)}
            </Select>
            {errors.city ? <span role="alert" className="fiscal-config-form__error">{errors.city}</span> : null}
          </div>
          <div>
            <Input label="Código municipal do serviço *" value={code} maxLength={80} readOnly={codeLocked} aria-invalid={Boolean(errors.code)} helper={codeLocked ? "Já publicado com este código: aqui só se registra a fonte." : undefined} onChange={(event) => setCode(event.target.value)} />
            {errors.code ? <span role="alert" className="fiscal-config-form__error">{errors.code}</span> : null}
          </div>
          <div className="fiscal-config-form__wide">
            <Input label="Endereço da fonte oficial *" type="url" value={source} maxLength={2048} placeholder="https://" aria-invalid={Boolean(errors.source)} helper="A página da prefeitura ou a lei em que o código foi conferido." onChange={(event) => setSource(event.target.value)} />
            {errors.source ? <span role="alert" className="fiscal-config-form__error">{errors.source}</span> : null}
          </div>
        </div>
        <footer className="fiscal-config-form__footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar fonte oficial"}</Button>
        </footer>
      </form>
    </Modal>
  );
}
