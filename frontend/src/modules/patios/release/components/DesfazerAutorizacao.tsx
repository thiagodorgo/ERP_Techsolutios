import { Undo2 } from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";

import { Alert, Button, Modal } from "../../../../components/ui";
import { formatDateTime } from "../../processes/processes.adapter";
import type { UndoApprovalInput } from "../release.types";

// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, com o motivo, enquanto o veículo não
// saiu. Só a autorização cai. A tela pede o motivo; quem pode e até quando é o servidor que decide.
const REASON_MIN_LETTERS = 3;
const REASON_MAX = 500;

const columns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: "var(--space-24)", alignItems: "start" };
const summary: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "var(--space-16)", fontSize: "var(--text-sm)" };
const list: CSSProperties = { margin: "var(--space-8) 0 0", paddingLeft: "var(--space-20)", color: "var(--text-secondary)" };
const footer: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };
const muted: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: "var(--space-4) 0 0" };

export function DesfazerAutorizacao({
  approvedAt,
  busy,
  error,
  refused,
  onOpen,
  onUndo,
}: {
  readonly approvedAt: string;
  readonly busy: boolean;
  readonly error: string | null;
  /** Recusa definitiva: tentar de novo nesta janela não muda a resposta. */
  readonly refused: boolean;
  readonly onOpen: () => void;
  readonly onUndo: (input: UndoApprovalInput) => void;
}) {
  // Um id por janela aberta: reenviar a mesma janela repete o id, e o servidor devolve o que já gravou.
  const [clientActionId, setClientActionId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const open = clientActionId !== null;
  const ready = !refused && (reason.match(/\p{L}/gu)?.length ?? 0) >= REASON_MIN_LETTERS;
  const refusal = error ? (
    <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
      <Alert title="A autorização não foi desfeita" tone="danger">
        {error}
      </Alert>
    </div>
  ) : null;

  function start(): void {
    onOpen();
    setReason("");
    setClientActionId(globalThis.crypto.randomUUID());
  }

  return (
    <>
      {open ? null : refusal}
      <Button type="button" variant="secondary" onClick={start} disabled={busy} style={{ minHeight: 44 }}>
        <Undo2 size={15} aria-hidden /> Desfazer autorização
      </Button>
      <Modal title="Desfazer a autorização da saída" open={open} onClose={() => setClientActionId(null)} size="lg">
        {refusal}
        <div style={columns}>
          <div style={summary}>
            <strong>Autorização registrada em {formatDateTime(approvedAt)}</strong>
            <ul style={list}>
              <li>O veículo não sai até alguém autorizar de novo.</li>
              <li>Quem retira, transporte e pagamento ficam como estão.</li>
              <li>O documento continua guardado e pode ser escolhido outra vez.</li>
              <li>Quem mais autoriza neste pátio recebe um aviso.</li>
            </ul>
          </div>
          <div>
            <label className="ui-field" htmlFor="release-undo-reason">
              <span>Por que a autorização está sendo desfeita?</span>
              <textarea
                id="release-undo-reason"
                className="ui-input"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={4}
                maxLength={REASON_MAX}
                required
                aria-required="true"
                autoFocus
                placeholder="Ex.: o ofício anexado é de outro veículo."
              />
            </label>
            <p style={muted}>O motivo fica na linha do tempo do veículo, junto com o seu nome.</p>
          </div>
        </div>
        <footer style={footer}>
          <Button type="button" variant="ghost" onClick={() => setClientActionId(null)} disabled={busy} style={{ minHeight: 44 }}>
            Voltar
          </Button>
          <Button
            type="button"
            variant="danger"
            onClick={() => (clientActionId ? onUndo({ reason, approvedAt, clientActionId }) : undefined)}
            disabled={busy || !ready} // WAITS_FOR_REASON
            style={{ minHeight: 44 }}
          >
            {busy ? "Desfazendo…" : "Confirmar e desfazer"}
          </Button>
        </footer>
      </Modal>
    </>
  );
}

export default DesfazerAutorizacao;
