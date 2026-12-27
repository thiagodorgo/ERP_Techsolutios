import { useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Select } from "../../../../components/ui";
import { chargeGroup, cityLabel, linkReason, period, saveRefusal, serviceName, type CityNames } from "../fiscal-configuration.labels";
import { saveChargeServiceLink } from "../fiscal-configuration.service";
import type { ChargeServiceEntry, ConfigurableYard, FiscalApiContext, ServiceClassification } from "../fiscal-configuration.types";

/** Detalhe de uma cobrança: o serviço fiscal de hoje, o que falta e a escolha. Só oferece o que o servidor listou. */
export function ChargeLinkDetail({ context, yard, entry, current, cities, onSaved, onOpenClassifications }: {
  readonly context: FiscalApiContext;
  readonly yard: ConfigurableYard;
  readonly entry: ChargeServiceEntry;
  readonly current: ServiceClassification | null;
  readonly cities: CityNames;
  readonly onSaved: (message: string) => Promise<void> | void;
  readonly onOpenClassifications: () => void;
}) {
  const [choice, setChoice] = useState(entry.classificationId ?? "");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function save(classificationId: string | null) {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await saveChargeServiceLink(context, yard.id, entry, classificationId);
      await onSaved(classificationId ? "Serviço fiscal salvo para esta cobrança." : "Serviço fiscal retirado desta cobrança.");
    } catch (error) {
      setRefusal(saveRefusal(error));
    } finally {
      setBusy(false);
    }
  }

  const reason = linkReason(entry.reason);
  const offered = entry.options.some((option) => option.id === choice);
  const changed = choice !== (entry.classificationId ?? "") && choice !== "";

  return (
    <div className="pat-ab-detail-content">
      {reason ? <Alert title={entry.status === "invalidated" ? "O serviço fiscal desta cobrança precisa de correção" : "Esta cobrança ainda não pode virar nota"} tone="warning">{reason}</Alert> : null}
      {refusal ? <Alert title="Não foi possível salvar" tone="danger">{refusal}</Alert> : null}
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2 fiscal-config-detail">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo">{chargeGroup(entry)}</DetailProp>
          <DetailProp label="Pátio">{yard.name}</DetailProp>
          <DetailProp label="Município do pátio">{cityLabel(yard.cityIbgeCode, cities)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Serviço fiscal">{current ? serviceName(current) : "Nenhum"}</DetailProp>
          <DetailProp label="Código municipal">{current?.municipalServiceCode ?? "—"}</DetailProp>
          <DetailProp label="Vigência">{current ? period(current) : "—"}</DetailProp>
        </div>
      </div>
      {entry.options.length > 0 ? (
        <div className="fiscal-config-choice">
          <Select label="Serviço fiscal desta cobrança" value={offered ? choice : ""} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
            <option value="">Selecione</option>
            {entry.options.map((option) => (
              <option key={option.id} value={option.id}>
                {`${serviceName(option)} — ${cityLabel(option.serviceMunicipalityCode, cities)}, código ${option.municipalServiceCode ?? "não informado"}`}
              </option>
            ))}
          </Select>
          <Button type="button" disabled={busy || !changed || !offered} onClick={() => void save(choice)}>
            {busy ? "Salvando…" : "Salvar escolha"}
          </Button>
        </div>
      ) : (
        <p className="fiscal-config-note">Nenhuma classificação publicada serve para este pátio. Registre a fonte oficial e publique uma classificação do mesmo município.</p>
      )}
      {entry.options.length === 0 || entry.classificationId ? (
        <div className="pat-ab-detail-actions">
          {entry.options.length === 0 ? <Button type="button" size="sm" variant="secondary" onClick={onOpenClassifications}>Ver classificações</Button> : null}
          {entry.classificationId ? <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>Retirar serviço fiscal</Button> : null}
        </div>
      ) : null}
    </div>
  );
}
