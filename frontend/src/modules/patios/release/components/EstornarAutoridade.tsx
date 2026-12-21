import { ShieldOff } from "lucide-react";
import { useState } from "react";

import { Alert, Button, Card } from "../../../../components/ui";
import type { RevertInput } from "../release.types";

// B-LEG-M01-05 (05c, D6) — o servidor exige `client_action_id` UUID; sem `crypto.randomUUID` não há recurso alternativo
// (um id fora do formato seria recusado do mesmo jeito).
function newRevertActionId(): string {
  return globalThis.crypto.randomUUID();
}

// B-LEG-M09-05 — revogar o ato da autoridade (release:revert + impound:transition, decisão do dono Q2: aprovador
// DIFERENTE, com permissão própria). Espelho do cartão AprovacaoAutoridade: referência do ato (≤120) e motivo (≤500),
// ambos OBRIGATÓRIOS como no backend. A UI não checa quem aprovou: o 409 release_authority_self_revert do backend é a
// fonte da mensagem. A revogação é append-only: título, nota e cobrança não se revertem, e documento fiscal vivo barra
// (422 fiscal_rito_required). O painel só monta este cartão com as duas chaves e a autorização registrada.
export function EstornarAutoridade({
  busy,
  error,
  onRevert,
}: {
  readonly busy: boolean;
  readonly error: string | null;
  readonly onRevert: (input: RevertInput) => void;
}) {
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  // Um id por cartão montado: o reenvio do mesmo cartão repete o id (o servidor devolve o registro já gravado).
  const [clientActionId] = useState(newRevertActionId);
  const ready = reference.trim().length > 0 && reason.trim().length > 0;

  return (
    <Card title="Revogar a autorização da autoridade">
      {error ? (
        <Alert title="Não foi possível revogar a autorização" tone="danger">
          {error}
        </Alert>
      ) : null}

      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 12px" }}>
        Revogue o ato da autoridade quando ele for cancelado (ordem judicial ou outro destino). O processo volta à custódia
        ativa; cobranças e documentos já emitidos não são desfeitos.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <label className="ui-field" htmlFor="release-revert-reference">
          <span>Referência do ato que revoga (ofício, processo)</span>
          <input
            id="release-revert-reference"
            className="ui-input"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            maxLength={120}
            required
            aria-required="true"
            placeholder="Ex.: Ofício nº 1234/2026 — Autoridade solicitante"
          />
        </label>
        <label className="ui-field" htmlFor="release-revert-reason">
          <span>Motivo da revogação</span>
          <textarea
            id="release-revert-reason"
            className="ui-input"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            maxLength={500}
            required
            aria-required="true"
            placeholder="Por que a autorização está sendo revogada."
          />
        </label>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <Button
            type="button"
            variant="danger"
            onClick={() => onRevert({ reference, reason, clientActionId })}
            disabled={busy || !ready}
            aria-label="Revogar autorização da autoridade"
          >
            <ShieldOff size={15} aria-hidden /> {busy ? "Revogando…" : "Revogar autorização"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default EstornarAutoridade;
