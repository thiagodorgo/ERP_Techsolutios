import { RotateCcw } from "lucide-react";
import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Alert, Button, Modal } from "../../../../components/ui";
import { exitRevocationErrorMessage } from "../release.adapter";
import { ReleaseActionError, revokeExit } from "../release.service";
import type { ReleaseApiContext } from "../release.types";

// B-LEG-M09-05 (P-M09-05-TELA-POS-SAIDA) — revogar a autorização de saída depois que o veículo já saiu. O pagamento e a
// saída ficam como estão, e nasce um processo de retorno, ligado a este, que espera o veículo chegar. Janela no molde de
// DesfazerAutorizacao. Quem pode, e se ainda dá, é o servidor que decide: aqui a recusa só vira frase.
const REFERENCE_MAX = 120;
const REASON_MAX = 500;
const NO_ANSWER = "A resposta do servidor não chegou. O que você escreveu continua aqui: tente de novo. Se a revogação já tiver sido registrada, ela não se repete.";

const columns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: "var(--space-24)", alignItems: "start" };
const summary: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "var(--space-16)", fontSize: "var(--text-sm)" };
const list: CSSProperties = { margin: "var(--space-8) 0 0", paddingLeft: "var(--space-20)", color: "var(--text-secondary)" };
const fields: CSSProperties = { display: "grid", gap: "var(--space-12)" };
const footer: CSSProperties = { position: "sticky", bottom: 0, display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)", background: "var(--surface-panel)" };
const linkStyle: CSSProperties = { color: "var(--color-status-info)", fontWeight: 700, textDecoration: "underline" };
const block: CSSProperties = { marginTop: "var(--space-12)" };

export function RevogarSaida({
  processId,
  context,
  vehicle,
  canRevoke,
  isApprovalAuthor,
  returnProcessId,
  onChanged,
}: {
  readonly processId: string;
  readonly context: ReleaseApiContext;
  readonly vehicle: string;
  readonly canRevoke: boolean;
  readonly isApprovalAuthor: boolean;
  /** O processo em que o veículo voltou, lido da linha do tempo deste. */
  readonly returnProcessId: string | null;
  readonly onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // O retorno que esta revogação abriu: aparece na hora, sem esperar a releitura da ficha.
  const [opened, setOpened] = useState<string | null>(null);
  // Uma chave por cartão, não por janela: fechar, abrir e enviar de novo é o mesmo pedido, e o servidor não repete o ato.
  const [clientActionId] = useState(() => globalThis.crypto.randomUUID());

  const target = opened ?? returnProcessId;
  if (target) {
    return (
      <div role="status" style={block} data-retorno="">
        <Alert title={opened ? "Saída revogada" : "Este veículo tem um processo de retorno"} tone="info">
          {opened
            ? "O processo de retorno foi aberto e espera a chegada do veículo. "
            : "A volta do veículo ao pátio é acompanhada em outro processo, ligado a este. "}
          <Link to={`/patios/processos/${encodeURIComponent(target)}`} style={linkStyle}>
            Abrir o processo de retorno
          </Link>
        </Alert>
      </div>
    );
  }
  if (!canRevoke) return null;
  if (isApprovalAuthor) {
    return (
      <p role="status" style={block}>
        {exitRevocationErrorMessage("release_authority_self_revert")}
      </p>
    );
  }

  const ready = reference.trim().length > 0 && reason.trim().length > 0;
  const close = () => (busy ? undefined : setOpen(false));

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      const returned = await revokeExit(context, processId, { reference, reason, clientActionId });
      if (returned) {
        setOpened(returned);
        setOpen(false);
      } else {
        setError(NO_ANSWER);
      }
    } catch (cause) {
      const refused = cause instanceof ReleaseActionError && cause.status >= 400 && cause.status < 500;
      setError(refused ? exitRevocationErrorMessage(cause.reason, cause.status) : NO_ANSWER);
    } finally {
      setBusy(false);
    }
    // Também na recusa e sem resposta: se outra pessoa já revogou, ou se o ato foi gravado, a ficha relida traz o retorno.
    onChanged();
  }

  return (
    <div style={block}>
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        style={{ minHeight: 44 }}
      >
        <RotateCcw size={15} aria-hidden /> Revogar a saída
      </Button>
      <Modal title="Revogar a saída" open={open} onClose={close} size="lg">
        <form noValidate data-revogar-saida="" onSubmit={(event) => void submit(event)} onKeyDown={(event) => (event.key === "Escape" ? close() : undefined)}>
          {error ? (
            <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
              <Alert title="A revogação não foi confirmada" tone="danger">
                {error}
              </Alert>
            </div>
          ) : null}
          <div style={columns}>
            <div style={summary}>
              <strong>O que acontece com {vehicle}</strong>
              <ul style={list}>
                <li>O dinheiro já pago continua registrado. Nada é devolvido nem cobrado de novo.</li>
                <li>A saída original fica no histórico, com a data e quem retirou.</li>
                <li>Nasce um processo de retorno, ligado a este, que espera a chegada do veículo.</li>
                <li>A diária do retorno só conta depois que o veículo chegar ao pátio.</li>
              </ul>
            </div>
            <div style={fields}>
              <label className="ui-field" htmlFor="exit-revoke-reference">
                <span>Documento que revoga a saída (ofício, processo) *</span>
                <input
                  id="exit-revoke-reference"
                  className="ui-input"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  maxLength={REFERENCE_MAX}
                  required
                  aria-required="true"
                  autoFocus
                  placeholder="Ex.: Ofício nº 1234/2026"
                />
              </label>
              <label className="ui-field" htmlFor="exit-revoke-reason">
                <span>Por que a saída está sendo revogada? *</span>
                <textarea
                  id="exit-revoke-reason"
                  className="ui-input"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={4}
                  maxLength={REASON_MAX}
                  required
                  aria-required="true"
                  placeholder="Ex.: a autorização era de outro veículo."
                />
              </label>
            </div>
          </div>
          <footer style={footer}>
            <Button type="button" variant="ghost" onClick={close} disabled={busy} style={{ minHeight: 44 }}>
              Voltar
            </Button>
            <Button type="submit" variant="danger" disabled={busy || !ready} style={{ minHeight: 44 }}>
              {busy ? "Revogando…" : "Confirmar e revogar"}
            </Button>
          </footer>
        </form>
      </Modal>
    </div>
  );
}

export default RevogarSaida;
