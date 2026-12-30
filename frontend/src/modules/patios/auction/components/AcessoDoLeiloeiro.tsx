import { Copy, KeyRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { AuctionApiContext } from "../auction.types";
import {
  issueAuctioneerPortalKey, PORTAL_VALIDITY_DAYS, readAuctioneerPortal, revokeAuctioneerPortalKey, type AuctioneerPortalAccess,
} from "../auctioneer-portal.service";
import type { AuctioneerOption } from "../lot-dispatch.types";
import { formatDateTimeBr } from "../pages/views/leiloes.shared";

type State = { readonly kind: "loading" | "denied" | "error" } | { readonly kind: "ready"; readonly access: AuctioneerPortalAccess };

const REFUSALS: Readonly<Record<string, string>> = {
  auctioneer_portal_disabled: "O portal do leiloeiro está desligado. Nenhuma chave foi criada.",
  auctioneer_inactive: "Este leiloeiro está inativo. Reative o cadastro antes de criar a chave.",
  auctioneer_portal_key_absent: "A chave já tinha sido cancelada.",
  revoke_reason_too_long: "Escreva o motivo com até 300 letras.",
};

/** Chave do leiloeiro para o portal: quem confere permissão, validade e cancelamento é o servidor. */
export function AcessoDoLeiloeiro({ context, auctioneers, initialId }: {
  readonly context: AuctionApiContext;
  readonly auctioneers: readonly Pick<AuctioneerOption, "id" | "name">[];
  readonly initialId: string | null;
}) {
  const [open, setOpen] = useState(false);
  if (auctioneers.length === 0) return null;
  return (
    <>
      <button type="button" className="pat-btn" onClick={() => setOpen(true)}>
        <KeyRound size={14} aria-hidden="true" /> Acesso do leiloeiro ao portal
      </button>
      {open ? <Janela context={context} auctioneers={auctioneers} initialId={initialId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Janela({ context, auctioneers, initialId, onClose }: Parameters<typeof AcessoDoLeiloeiro>[0] & { readonly onClose: () => void }) {
  const [auctioneerId, setAuctioneerId] = useState(auctioneers.some(({ id }) => id === initialId) ? initialId! : auctioneers[0]!.id);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [days, setDays] = useState<number>(PORTAL_VALIDITY_DAYS[0]);
  const [reason, setReason] = useState("");
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    readAuctioneerPortal(context, auctioneerId).then(
      (access) => { if (alive) setState({ kind: "ready", access }); },
      (failure: unknown) => { if (alive) setState({ kind: failure instanceof ApiError && failure.status === 403 ? "denied" : "error" }); },
    );
    return () => { alive = false; };
  }, [context, auctioneerId, attempt]);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setAttempt((current) => current + 1);
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.reason : undefined;
      setError((code && REFUSALS[code]) ?? "Não foi possível confirmar a mudança. Confira a situação da chave antes de tentar de novo.");
    } finally {
      setBusy(false);
      reload();
    }
  }

  const create = () => run(async () => {
    setIssued(null);
    setCopied(false);
    setIssued(await issueAuctioneerPortalKey(context, auctioneerId, days));
  });
  const cancel = () => run(async () => {
    await revokeAuctioneerPortalKey(context, auctioneerId, reason.trim());
    setIssued(null);
    setReason("");
  });
  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(issued ?? "");
      setCopied(true);
    } catch {
      setError("Não foi possível copiar. Selecione a chave e copie.");
    }
  };

  const access = state.kind === "ready" ? state.access : null;
  return (
    <Modal title="Acesso do leiloeiro ao portal" open size="lg" onClose={() => { if (!busy) onClose(); }}>
      <div className="leiloes-form leiloes-envio-janela" aria-busy={state.kind === "loading"}>
        <div className="leiloes-form__grade-janela">
          <section className="leiloes-form">
            <label className="leiloes-field" htmlFor="portal-leiloeiro">
              <span className="leiloes-field__label">Leiloeiro</span>
              <select id="portal-leiloeiro" value={auctioneerId} disabled={busy} onChange={(event) => {
                setAuctioneerId(event.target.value);
                setState({ kind: "loading" });
                setIssued(null);
                setReason("");
                setError(null);
              }}>
                {auctioneers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
              <span className="leiloes-field__hint">No portal ele vê, baixa e confirma só os lotes enviados a ele.</span>
            </label>
            {access?.entryUrl ? <p className="leiloes-form__aviso">Endereço do portal: {access.entryUrl}</p> : null}
            {issued ? (
              <div className="leiloes-envio__quadro" role="status">
                <strong>Copie esta chave agora. Ela aparece só desta vez.</strong>
                <output className="pat-mono" style={{ overflowWrap: "anywhere" }}>{issued}</output>
                <div className="pat-ab-detail-actions">
                  <button type="button" className="pat-btn" onClick={() => void copy()}><Copy size={14} aria-hidden="true" /> {copied ? "Chave copiada" : "Copiar chave"}</button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="leiloes-envio__quadro" aria-label="Chave de acesso">
            <strong>Chave de acesso</strong>
            {state.kind === "loading" ? <Skeleton lines={3} /> : null}
            {state.kind === "denied" ? <p>O seu perfil não cuida do acesso ao portal.</p> : null}
            {state.kind === "error" ? (
              <div role="alert" className="leiloes-envio__erro">
                <span>Não foi possível carregar o acesso.</span>
                <button type="button" className="pat-btn" onClick={reload}>Tentar de novo</button>
              </div>
            ) : null}
            {access ? (
              <>
                {!access.enabled ? <p role="status">O portal está desligado. O leiloeiro não consegue entrar e nenhuma chave nova pode ser criada.</p> : null}
                <p>{!access.key ? "Nenhuma chave vigente."
                  : `${access.key.expired ? "Vencida em" : "Vale até"} ${formatDateTimeBr(access.key.expiresAt)}. Criada em ${formatDateTimeBr(access.key.createdAt)}.`}</p>
                {access.enabled ? (
                  <>
                    <label className="leiloes-field" htmlFor="portal-validade">
                      <span className="leiloes-field__label">Validade da chave nova</span>
                      <select id="portal-validade" value={days} disabled={busy} onChange={(event) => setDays(Number(event.target.value))}>
                        {PORTAL_VALIDITY_DAYS.map((value) => <option key={value} value={value}>{value} dias</option>)}
                      </select>
                      {access.key ? <span className="leiloes-field__hint">A chave atual deixa de valer na hora.</span> : null}
                    </label>
                    <button type="button" className="pat-btn pat-btn--primary" disabled={busy} onClick={() => void create()}>
                      {access.key ? "Trocar a chave" : "Criar chave"}
                    </button>
                  </>
                ) : null}
                {access.key ? (
                  <form onSubmit={(event) => { event.preventDefault(); if (reason.trim()) void cancel(); }}>
                    <label className="leiloes-field" htmlFor="portal-motivo">
                      <span className="leiloes-field__label">Motivo do cancelamento</span>
                      <input id="portal-motivo" value={reason} maxLength={300} disabled={busy} onChange={(event) => setReason(event.target.value)} />
                    </label>
                    <div className="pat-ab-detail-actions">
                      <button type="submit" className="pat-btn pat-btn--perigo" disabled={busy || !reason.trim()}>Cancelar a chave</button>
                    </div>
                  </form>
                ) : null}
              </>
            ) : null}
          </section>

          <section className="leiloes-envio__quadro" aria-label="Últimos acessos">
            <strong>Últimos acessos</strong>
            {access && access.accesses.length === 0 ? <p>Nenhum acesso registrado.</p> : null}
            {access && access.accesses.length > 0 ? (
              <ul className="leiloes-envio-janela__fotos">
                {access.accesses.map((entry, index) => <li key={`${entry.occurredAt}-${index}`}>{entry.label} em {formatDateTimeBr(entry.occurredAt)}</li>)}
              </ul>
            ) : null}
          </section>
        </div>
        {error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null}
        <div className="leiloes-form__footer">
          <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>Fechar</button>
        </div>
      </div>
    </Modal>
  );
}
