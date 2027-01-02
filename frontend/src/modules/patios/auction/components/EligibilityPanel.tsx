import { StatePanel } from "../../../../components/patterns";
import { Gavel, Recycle, ShieldCheck } from "lucide-react";
import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Card, Input, Modal, Select } from "../../../../components/ui";
import type { UnrecoverableInput } from "../auction.types";

// ACTIVE_CUSTODY — entrada do rito de leilão: (1) "Marcar elegível a leilão" (o backend resolve as 6 pré-condições
// REAIS: convênio público, prazo >= 60d, trilha de notificações, notificação inicial ao proprietário, cadeia I2,
// sem liberação em curso — a UI NÃO as deriva, só as lista como "verificado no servidor"); (2) "Reciclar por
// inservibilidade" (§§16-18: sucata/inservível + fundamento) — IRREVERSÍVEL → CONFIRMAÇÃO explícita. A (2) só existe
// com `canRecycle`: a reciclagem direta nasce desativada no servidor.



const SERVER_PRECONDITIONS = [
  "Pátio sob convênio público (art. 328).",
  "Prazo de elegibilidade atingido (a partir de 60 dias da entrada).",
  "Trilha de notificações legais completa.",
  "Notificação inicial ao proprietário emitida (ou dispensada).",
  "Cadeia de integridade da custódia verificada (I2).",
  "Sem liberação em andamento.",
];

export function EligibilityPanel({
  canTransition,
  conductIsExternal = false,
  canRecycle,
  busy,
  error,
  onMarkEligible,
  onRecycleUnrecoverable,
}: {
  readonly canTransition: boolean;
  /** A pessoa tem a permissão, mas a condução interna está desligada no servidor: o motivo não é o perfil dela. */
  readonly conductIsExternal?: boolean;
  readonly canRecycle: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onMarkEligible: () => void;
  readonly onRecycleUnrecoverable: (input: UnrecoverableInput) => void;
}) {
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [classification, setClassification] = useState<UnrecoverableInput["classification"]>("UNRECOVERABLE");
  const [reason, setReason] = useState("");
  const [legalBasis, setLegalBasis] = useState<UnrecoverableInput["legalBasis"]>("OVER_ONE_YEAR");
  const [authorityReference, setAuthorityReference] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  function handleRecycle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setLocalError(null);
    if (!reason.trim()) {
      setLocalError("Informe o fundamento da inservibilidade (art. §§16-18).");
      return;
    }
    if (legalBasis === "UNRECOVERABLE" && !authorityReference.trim()) {
      setLocalError("Informe a referência do ato da autoridade responsável pelo leilão.");
      return;
    }
    setRecycleOpen(false);
    onRecycleUnrecoverable({ classification, reason: reason.trim(), legalBasis, authorityReference: authorityReference.trim() || undefined });
  }

  return (
    <Card title="Leilão">
      {error ? (
        <Alert title="Não foi possível concluir" tone="danger">
          {error}
        </Alert>
      ) : null}

      <p style={{ fontSize: 13, color: "var(--tela-texto-2)", margin: "0 0 10px" }}>
        Torne o processo elegível a leilão quando o rito administrativo estiver cumprido
        {canRecycle ? ", ou recicle diretamente um bem inservível (§§16-18)." : "."}
      </p>

      <div style={{ marginBottom: 12 }}>
        <p style={{ fontSize: 12, fontWeight: 700, color: "var(--text-strong)", margin: "0 0 4px" }}>Pré-condições (verificadas no servidor)</p>
        {SERVER_PRECONDITIONS.map((precondition) => (
          <p key={precondition} className="ondas-eligibilitypanel-1" >
            <ShieldCheck size={14} aria-hidden color="var(--tela-info)" style={{ flexShrink: 0, marginTop: 1 }} /> {precondition}
          </p>
        ))}
      </div>

      {canTransition ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" onClick={onMarkEligible} disabled={busy} aria-label="Marcar elegível a leilão">
            <Gavel size={15} aria-hidden /> {busy ? "Processando…" : "Marcar elegível a leilão"}
          </Button>
          {canRecycle ? ( // RECYCLE_BUTTON_ONLY_WHEN_ON
            <Button type="button" variant="danger" onClick={() => setRecycleOpen(true)} disabled={busy} aria-label="Reciclar por inservibilidade">
              <Recycle size={15} aria-hidden /> Reciclar por inservibilidade
            </Button>
          ) : null}
        </div>
      ) : (
        <StatePanel tone="empty" title="Somente leitura" detail={conductIsExternal ? "A condução do leilão é externa." : "Você não tem permissão para conduzir o leilão deste processo."} />
      )}

      <Modal title="Reciclar por inservibilidade" open={canRecycle && recycleOpen} onClose={() => setRecycleOpen(false)}>
        <form onSubmit={handleRecycle} noValidate>
          {localError ? (
            <Alert title="Não foi possível reciclar" tone="danger">
              {localError}
            </Alert>
          ) : null}
          <p style={{ fontSize: 14, color: "var(--tela-texto)" }}>
            A reciclagem direta é <strong>IRREVERSÍVEL</strong>: o veículo segue para baixa no Renavam. Informe a
            classificação e o fundamento do ato (§§16-18).
          </p>
          <Select label="Classificação *" value={classification} onChange={(event) => setClassification(event.target.value as UnrecoverableInput["classification"])} required>
            <option value="UNRECOVERABLE">Inservível</option>
            <option value="SCRAP">Sucata</option>
          </Select>
          <Select label="Hipótese legal *" value={legalBasis} onChange={(event) => setLegalBasis(event.target.value as UnrecoverableInput["legalBasis"])} required>
            <option value="OVER_ONE_YEAR">Sucata ou material inservível há mais de um ano (§ 16)</option>
            <option value="UNRECOVERABLE">Irrecuperável, com ato da autoridade e prazo de 60 dias (§ 18)</option>
          </Select>
          {legalBasis === "UNRECOVERABLE" ? <Input label="Referência do ato da autoridade *" value={authorityReference} onChange={(event) => setAuthorityReference(event.target.value)} maxLength={500} required /> : null}
          <p className="text-muted">O servidor confere a entrada, o aviso ao proprietário e o prazo legal antes de registrar a reciclagem.</p>
          <label className="ui-field">
            <span>Fundamento *</span>
            <textarea
              className="ui-input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="Fundamento da inservibilidade (ex.: laudo técnico)."
            />
          </label>
          <footer className="ondas-eligibilitypanel-2" >
            <Button type="button" variant="ghost" onClick={() => setRecycleOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" variant="danger" disabled={busy}>
              {busy ? "Reciclando…" : "Confirmar reciclagem"}
            </Button>
          </footer>
        </form>
      </Modal>
    </Card>
  );
}

export default EligibilityPanel;
