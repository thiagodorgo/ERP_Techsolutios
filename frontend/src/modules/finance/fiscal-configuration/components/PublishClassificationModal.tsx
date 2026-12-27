import { useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Modal } from "../../../../components/ui";
import { cityLabel, period, saveRefusal, serviceName, type CityNames } from "../fiscal-configuration.labels";
import { publishClassification } from "../fiscal-configuration.service";
import type { FiscalApiContext, ServiceClassification } from "../fiscal-configuration.types";

/** Publicar libera a classificação para as notas: a janela mostra o que será publicado antes de confirmar. */
export function PublishClassificationModal({ item, scope, context, cities, onClose, onSaved }: {
  readonly item: ServiceClassification;
  readonly scope: string;
  readonly context: FiscalApiContext;
  readonly cities: CityNames;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      await publishClassification(context, item.id);
      onSaved();
    } catch (error) {
      setRefusal(saveRefusal(error));
      setBusy(false);
    }
  }

  return (
    <Modal title="Publicar classificação" open onClose={onClose} size="lg">
      <div className="fiscal-config-form">
        {refusal ? <Alert title="Não foi possível publicar" tone="danger">{refusal}</Alert> : null}
        <p className="fiscal-config-note">Depois de publicada, a classificação pode ser escolhida nos pátios do mesmo município, e a fonte oficial não muda mais.</p>
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2 fiscal-config-detail">
          <div className="pat-ab-detail-col">
            <DetailProp label="Serviço">{serviceName(item)}</DetailProp>
            <DetailProp label="Vale para">{scope}</DetailProp>
            <DetailProp label="Vigência">{period(item)}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Município">{cityLabel(item.serviceMunicipalityCode, cities)}</DetailProp>
            <DetailProp label="Código municipal">{item.municipalServiceCode ?? "—"}</DetailProp>
            <DetailProp label="Fonte oficial">{item.municipalSourceRef ?? "—"}</DetailProp>
          </div>
        </div>
        <footer className="fiscal-config-form__footer">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button type="button" onClick={() => void confirm()} disabled={busy}>{busy ? "Publicando…" : "Publicar"}</Button>
        </footer>
      </div>
    </Modal>
  );
}
