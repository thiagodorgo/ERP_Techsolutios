import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";

import { DetailProp } from "../../../components/patterns";
import { Button, Modal } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { legacyHoldSourceLabel, legacyPullRefusal } from "../legacy-archive.labels";
import { runLegacyYardLoad, type LegacyYardLoad, type LegacyYardLoadPreview } from "../legacy-archive.service";
import type { LegacyArchiveApiContext } from "../legacy-archive.types";

// B-CADASTROS-COMPLETOS F10 (CA-F10-3): puxa um pátio do sistema antigo. A conferência não grava e vem antes. Ao
// terminar, o servidor devolve o caminho da janela de completar só para quem pode completar; a tela segue esse caminho.
export function LegacyPullYardModal({ context, onClose, onLoaded }: {
  readonly context: LegacyArchiveApiContext;
  readonly onClose: () => void;
  readonly onLoaded: (completionPath: string | undefined) => void;
}) {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState<LegacyYardLoadPreview | null>(null);
  const [result, setResult] = useState<LegacyYardLoad | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const yardCode = code.trim();
  const valid = /^[1-9]\d*$/.test(yardCode);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || result || !valid) return;
    setBusy(true);
    setMessage(null);
    try {
      if (!preview) {
        setPreview(await runLegacyYardLoad(context, yardCode, true));
        return;
      }
      const loaded = await runLegacyYardLoad(context, yardCode, false);
      onLoaded(loaded.completionPath);
      if (loaded.completionPath) {
        navigate(loaded.completionPath);
        onClose();
      } else setResult(loaded);
    } catch (failure) {
      setMessage(legacyPullRefusal(failure instanceof ApiError ? failure.reason : undefined, preview !== null));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Puxar pátio" size="lg" open onClose={busy ? undefined : onClose}>
      <form className="legacy-criteria-form" onSubmit={(event) => void submit(event)}>
        <div className="legacy-criteria-fields">
          <label>
            Código do pátio no sistema antigo
            <input className="ui-input" type="text" inputMode="numeric" required autoComplete="off" value={code} disabled={busy || result !== null}
              onChange={(event) => { setCode(event.target.value); setPreview(null); setMessage(null); }} />
          </label>
        </div>
        {preview && !result ? (
          <div className="legacy-criteria-fields" role="status">
            {preview.tables.map(({ sourceTable, sourceCount, holdCount }) => (
              <DetailProp key={sourceTable} label={legacyHoldSourceLabel(sourceTable)}>
                {sourceCount.toLocaleString("pt-BR")} no sistema antigo · {holdCount.toLocaleString("pt-BR")} ficam em espera
              </DetailProp>
            ))}
          </div>
        ) : null}
        {result ? (
          <div className="legacy-criteria-fields" role="status">
            <DetailProp label="Lidos">{result.rowsRead}</DetailProp>
            <DetailProp label="Gravados">{result.rowsWritten}</DetailProp>
            <DetailProp label="Em espera">{result.rowsHeld}</DetailProp>
          </div>
        ) : null}
        {message ? <p className="ui-alert ui-alert--danger" role="alert">{message}</p> : null}
        <div className="legacy-criteria-actions">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{result ? "Fechar" : "Cancelar"}</Button>
          {result ? null : (
            <Button type="submit" disabled={busy || !valid}>
              {preview ? (busy ? "Puxando…" : "Puxar pátio") : busy ? "Conferindo…" : "Conferir sem gravar"}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
