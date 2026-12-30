import { PackagePlus, RotateCw, Send, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../../../components/dense-list";
import { StaleDataBanner } from "../../../../../components/patterns";
import { Alert, Chip } from "../../../../../components/ui";
import type { AuctionEventListItem } from "../../auction.types";
import { lotDispatchActions, lotDispatchAttemptLabel, lotDispatchStatusView } from "../../lot-dispatch.adapter";
import type { LotDispatch } from "../../lot-dispatch.types";
import { formatCountDash, formatDateTimeBr } from "./leiloes.shared";
import type { LeiloesViewModel } from "./leiloes.view-model";

// B-LEG-M06-LOTE-ENVIO (F6) — "Envio ao leiloeiro", no detalhe do leilão. Peça PURA, igual nas aparências A, B e C. A
// situação é sempre a do servidor; as ações só aparecem para quem pode enviar lotes e ficam embaixo, nunca na linha.

export function EnvioLeiloeiro({ model, item, vehicleCount }: { readonly model: LeiloesViewModel; readonly item: AuctionEventListItem; readonly vehicleCount: number | null }) {
  const { envio } = model;
  const actions = lotDispatchActions(envio.dispatches);
  const { current } = actions;
  const total = envio.dispatches.length;
  const showActions = model.access.sendLot && envio.status === "ready" && item.status !== "CANCELLED";
  const noVehicles = vehicleCount === 0;
  const rowActions = showActions && current && (actions.canSend || actions.canResend) ? (
    <div className="pat-ab-detail-actions">
      {actions.canSend ? (
        <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onEnvio({ kind: "enviar", event: item, dispatch: current })}>
          <Send size={14} aria-hidden="true" /> Enviar ao leiloeiro
        </button>
      ) : null}
      {actions.canResend ? (
        <button type="button" className="pat-btn" onClick={() => model.onEnvio({ kind: "reenviar", event: item, dispatch: current })}>
          <RotateCw size={14} aria-hidden="true" /> Reenviar ao leiloeiro
        </button>
      ) : null}
    </div>
  ) : null;
  return (
    <section className="leiloes-lote" aria-label="Envio ao leiloeiro" data-envio-leiloeiro={envio.status}>
      <div className="leiloes-lote__top">
        Envio ao leiloeiro {envio.status === "ready" ? <span>{total === 0 ? "nenhum lote montado" : `${total} lote${total === 1 ? "" : "s"} montado${total === 1 ? "" : "s"}`}</span> : null}
      </div>
      {envio.notice ? (
        <div role="alert" className="leiloes-envio__aviso">
          <Alert title={envio.notice.title} tone="warning">{envio.notice.message}</Alert>
        </div>
      ) : null}
      {envio.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={envio.onRetry} /> : null}
      <EnvioCorpo key={item.id} model={model} current={current} canPrepare={showActions} noVehicles={noVehicles} rowActions={rowActions} />
      {showActions && actions.canPrepare && !noVehicles ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onEnvio({ kind: "montar", event: item, vehicleCount })}>
            <PackagePlus size={14} aria-hidden="true" /> {total === 0 ? "Montar lote" : "Montar outro lote"}
          </button>
        </div>
      ) : null}
      {envio.dispatches.some((dispatch) => dispatch.attempts.some((attempt) => attempt.status === "SENT")) ? (
        <div className="pat-ab-detail-actions">
          <Link className="pat-btn" to={`/patios/leiloes?retorno=${encodeURIComponent(item.id)}`}><Undo2 size={14} aria-hidden="true" /> Retorno do leilão</Link>
        </div>
      ) : null}
    </section>
  );
}

function EnvioCorpo({ model, current, canPrepare, noVehicles, rowActions }: {
  readonly model: LeiloesViewModel;
  readonly current: LotDispatch | null;
  readonly canPrepare: boolean;
  readonly noVehicles: boolean;
  readonly rowActions: ReactNode;
}) {
  const { envio } = model;
  const [openDispatch, setOpenDispatch] = useState<string | null>(null);
  if (envio.status === "loading") {
    return <p className="rnota" aria-busy="true" aria-label="Carregando o envio ao leiloeiro"><span className="pat-skel" style={{ width: 220, height: 12 }} /></p>;
  }
  if (envio.status === "forbidden") return <p className="rnota">O seu perfil não vê os envios ao leiloeiro.</p>;
  if (envio.status === "error") {
    return (
      <div role="alert" className="leiloes-envio__erro">
        <span>Não foi possível carregar os envios ao leiloeiro.</span>
        <button type="button" className="pat-btn" onClick={envio.onRetry}>Tentar de novo</button>
      </div>
    );
  }
  if (!current) {
    const next = noVehicles ? " Inclua veículos no leilão para montar o lote." : canPrepare ? " Monte o lote para juntar os dados e as fotos dos veículos; o envio é um passo à parte." : "";
    return <p className="rnota">Nada foi enviado ao leiloeiro.{next}</p>;
  }
  const names = new Map((envio.auctioneers ?? []).map((entry) => [entry.id, entry.name]));
  const columns: DenseColumn<LotDispatch>[] = [
    { key: "leiloeiro", header: "Leiloeiro", render: (dispatch) => names.get(dispatch.auctioneerId) ?? "—" },
    { key: "veiculos", header: "Veículos", width: "15%", tabular: true, render: (dispatch) => formatCountDash(dispatch.itemCount) },
    {
      key: "situacao", header: "Situação", width: "34%",
      render: (dispatch) => {
        const view = lotDispatchStatusView(dispatch);
        return <span data-envio-situacao={dispatch.status}><Chip tone={view.tone}>{view.label}</Chip></span>;
      },
    },
    { key: "montado", header: "Montado em", width: "23%", tabular: true, render: (dispatch) => formatDateTimeBr(dispatch.createdAt) },
  ];
  return (
    <>
      <DenseTable
        columns={columns}
        rows={envio.dispatches}
        keyForRow={(dispatch) => dispatch.id}
        sort={null}
        onSort={() => undefined}
        expandedKey={openDispatch}
        onRowClick={(dispatch) => setOpenDispatch(openDispatch === dispatch.id ? null : dispatch.id)}
        cellTitle={(dispatch, key) => key === "leiloeiro" ? names.get(dispatch.auctioneerId) : undefined}
        renderDetail={(dispatch) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2 leiloes-lote__detalhe">
              <div className="pat-ab-detail-col">
                <h3>Dados do envio</h3>
                <span>Leiloeiro · {names.get(dispatch.auctioneerId) ?? "—"}</span>
                <span>E-mail · {dispatch.recipientEmail ?? "—"}</span>
                <span>Última mudança · {formatDateTimeBr(dispatch.updatedAt)}</span>
                <span>Baixado em {formatDateTimeBr(dispatch.downloadedAt)}</span>
                <span>Confirmado em {formatDateTimeBr(dispatch.confirmedAt)}</span>
              </div>
              <div className="pat-ab-detail-col">
                <h3>Tentativas de envio</h3>
                {dispatch.attempts.length === 0 ? (
                  <p className="rnota">Nenhuma tentativa de envio registrada.</p>
                ) : (
                  <ul className="leiloes-lote__tentativas">
                    {dispatch.attempts.map((attempt) => (
                      <li key={attempt.number}>
                        <span>Tentativa {attempt.number} · {lotDispatchAttemptLabel(attempt.status)}</span>
                        <span>{formatDateTimeBr(attempt.date)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            {current.id === dispatch.id ? rowActions : null}
          </div>
        )}
      />
      <p className="rnota" role="status">{lotDispatchStatusView(current).note}</p>
    </>
  );
}
