import { useId, useState } from "react";
import { Alert, Button } from "../../../../components/ui";
import { AUCTION_RETURN_PAUSED } from "../auction-return-paused";
import { resultOutcomeLabel } from "../auction-result-import";
import { useEventResultImport } from "../useEventResultImport";
import type { EventLotAccess } from "./EventLotActions";
import { ResultImportHistory } from "./ResultImportHistory";

const PAGE_SIZE = 20;

export function EventResultImport({ eventId, access }: { readonly eventId: string; readonly access: EventLotAccess }) {
  const permissions = access.context.permissions ?? [];
  const required = ["screen:patios.auctions", "auction:record_result", "impound:transition"] as const;
  if (!access.canRecordResult || !required.every((key) => permissions.includes(key))) return null;
  // Trocar organização, sessão, evento ou permissões desmonta leitura e envio pendentes.
  const identity = JSON.stringify([eventId, access.context]);
  return <ImportForm key={identity} eventId={eventId} access={access} />;
}

function ImportForm({ eventId, access }: { readonly eventId: string; readonly access: EventLotAccess }) {
  const { state, choose, send } = useEventResultImport(access.context, eventId, access.onChanged);
  const [opened, setOpened] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [page, setPage] = useState(0);
  const inputId = useId();
  const busy = state.phase === "reading" || state.phase === "sending";
  const preview = state.phase === "preview" || state.phase === "sending" ? state.file : null;
  const receipt = state.phase === "receipt" ? state.receipt : null;
  const blockedReturn = Boolean(AUCTION_RETURN_PAUSED && preview?.hasReturn);
  const count = preview?.lines.length ?? receipt?.rows.length ?? 0;
  const message = "message" in state ? state.message : null;
  return (
    <section className="leiloes-lote" aria-label="Resultados por arquivo" aria-busy={busy || undefined}>
      <div className="leiloes-lote__top">Resultados por arquivo</div>
      <div className="pat-ab-detail-actions">
        <Button size="sm" variant="secondary" aria-expanded={opened} onClick={() => setOpened(!opened)} disabled={busy}>Importar resultados</Button>
      </div>
      {opened ? (
        <div className="pat-ab-detail-content">
          {state.phase === "forbidden" ? <Alert tone="danger" title="Acesso não permitido">A sua permissão para importar resultados mudou. Recarregue a tela.</Alert> : (
            <>
              <label htmlFor={inputId}>Arquivo de resultados (CSV, até 1 MB)</label>
              <input id={inputId} type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => {
                setConfirmed(false); setPage(0); void choose(event.currentTarget.files?.[0]);
              }} />
              {state.phase === "idle" && !message ? <p className="rnota">Escolha o arquivo para conferir as linhas antes de importar. Nenhum resultado é gravado nesta prévia.</p> : null}
              {state.phase === "reading" ? <p role="status">Lendo o arquivo…</p> : null}
              {message ? <div role="alert"><Alert tone="warning" title="Importação não concluída">{message}</Alert></div> : null}
              {preview ? (
                <>
                  <p className="rnota">Prévia: {count} linha(s). O servidor confere cada veículo e resultado ao importar; linhas recusadas vêm com o motivo no recibo.</p>
                  {blockedReturn ? <Alert tone="warning" title="Retorno à custódia pausado">O arquivo contém resultado deserto ou sem pagamento. Esses resultados aguardam a liberação do retorno; este arquivo não será enviado.</Alert> : null}
                </>
              ) : null}
              {receipt ? (
                <div role="status">
                  <p>Recibo da importação: {receipt.total} linha(s); {receipt.applied} registrada(s), {receipt.replayed} já registrada(s), {receipt.rejected} recusada(s), {receipt.pending} a conferir.</p>
                  {receipt.repeatedFile ? <p>Arquivo já recebido. O recibo foi conferido novamente pelo servidor.</p> : null}
                </div>
              ) : null}
              {count > 0 ? (
                <>
                  <table className="pat-table" aria-label={preview ? "Prévia dos resultados" : "Recibo por linha"}>
                    <thead><tr><th scope="col">Linha</th><th scope="col">{preview ? "Resultado" : "Situação"}</th>{preview ? <><th scope="col">Rodada</th><th scope="col">Valor informado</th></> : null}<th scope="col">Conferência</th></tr></thead>
                    <tbody>
                      {preview?.lines.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((line) => <tr key={line.row}><td>{line.row}</td><td>{resultOutcomeLabel(line.outcome)}</td><td>{line.round}</td><td>{line.amount || "—"}</td><td>{line.issue ?? "A conferir no servidor"}</td></tr>)}
                      {receipt?.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((line) => <tr key={line.row}><td>{line.row}</td><td>{line.label}</td><td>{line.message ?? "—"}</td></tr>)}
                    </tbody>
                  </table>
                  {count > PAGE_SIZE ? <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" disabled={page === 0 || busy} onClick={() => setPage(page - 1)}>Página anterior</Button><span>Página {page + 1} de {Math.ceil(count / PAGE_SIZE)}</span><Button size="sm" variant="secondary" disabled={(page + 1) * PAGE_SIZE >= count || busy} onClick={() => setPage(page + 1)}>Próxima página</Button></div> : null}
                </>
              ) : null}
              {preview && !blockedReturn ? <>
                <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.currentTarget.checked)} /> Conferi as {count} linha(s) e quero registrar os resultados aceitos pelo servidor.</label>
                <div className="pat-ab-detail-actions"><Button size="sm" disabled={!confirmed || busy} onClick={() => { if (confirmed && !blockedReturn) { setConfirmed(false); setPage(0); void send(); } }}>{state.phase === "sending" ? "Importando…" : "Confirmar importação"}</Button></div>
              </> : null}
            </>
          )}
        </div>
      ) : null}
      <ResultImportHistory context={access.context} eventId={eventId} refreshKey={receipt} />
    </section>
  );
}
