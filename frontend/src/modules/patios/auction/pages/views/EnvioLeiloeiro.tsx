import { AuctionLotNotices } from "../../components/AuctionLotNotices";
import { PackagePlus, RotateCw, Send, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../../../components/dense-list";
import { StaleDataBanner } from "../../../../../components/patterns";
import { Alert, Chip } from "../../../../../components/ui";
import type { AuctionEventListItem } from "../../auction.types";
import { AcessoDoLeiloeiro } from "../../components/AcessoDoLeiloeiro";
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
  const maySend = model.access.sendLot && envio.status === "ready" && item.status !== "CANCELLED";
  const noVehicles = vehicleCount === 0;
  const dispatchAction = maySend && current && (actions.canSend || actions.canResend) ? (
    <button
      type="button"
      className={actions.canSend ? "pat-btn pat-btn--primary" : "pat-btn"}
      onClick={() => model.onEnvio({ kind: actions.canSend ? "enviar" : "reenviar", event: item, dispatch: current })}
    >
      {actions.canSend ? <Send size={14} aria-hidden="true" /> : <RotateCw size={14} aria-hidden="true" />}
      {" "}{actions.canSend ? "Enviar ao leiloeiro" : "Reenviar ao leiloeiro"}
    </button>
  ) : null;
  return (
    <section className="leiloes-lote" aria-label="Envio ao leiloeiro" data-envio-leiloeiro={envio.status}>
      <div className="leiloes-lote__top">
        Envio ao leiloeiro {envio.status === "ready" ? <span>{total === 0 ? "nenhum lote montado" : `${total} lote${total === 1 ? "" : "s"} montado${total === 1 ? "" : "s"}`}</span> : null}
      </div>
      {envio.notice ? (
        <div role="alert" className="leiloes-envio__aviso">
          <Alert title={envio.notice.title} tone="warning">{envio.notice.message}</Alert>
          {maySend && !noVehicles && envio.notice.canRebuild && current && ["SENT", "EXPIRED", "CONFIRMED"].includes(current.status) ? (
            <div className="pat-ab-detail-actions">
              <button type="button" className="pat-btn" onClick={() => model.onEnvio({ kind: "montar", event: item, vehicleCount })}>
                <RotateCw size={14} aria-hidden="true" /> Refazer pacote com os restantes
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {envio.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={envio.onRetry} /> : null}
      <EnvioCorpo key={item.id} model={model} current={current} canPrepare={maySend} noVehicles={noVehicles} dispatchAction={dispatchAction} />
      {maySend && actions.canPrepare && !noVehicles ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className={actions.canResend ? "pat-btn" : "pat-btn pat-btn--primary"} onClick={() => model.onEnvio({ kind: "montar", event: item, vehicleCount })}>
            <PackagePlus size={14} aria-hidden="true" /> {total === 0 ? "Montar lote" : "Montar outro lote"}
          </button>
        </div>
      ) : null}
      {envio.dispatches.some(dispatch => dispatch.attempts.some(attempt => attempt.status === "SENT")) ? <AuctionLotNotices eventId={item.id} /> : null}
    </section>
  );
}

/** Ações que levam adiante um lote já enviado. Ficam na mesma linha das ações do leilão. */
export function EnvioAcoes({ model, item }: { readonly model: LeiloesViewModel; readonly item: AuctionEventListItem }) {
  const { envio } = model;
  const { current } = lotDispatchActions(envio.dispatches);
  const active = envio.auctioneers?.filter((entry) => entry.active) ?? [];
  return (
    <>
      {item.hasSentOutside || envio.dispatches.some((dispatch) => dispatch.attempts.some((attempt) => attempt.status === "SENT")) ? (
        <Link className="pat-btn" to={`/patios/leiloes?retorno=${encodeURIComponent(item.id)}`}><Undo2 size={14} aria-hidden="true" /> Retorno do leilão</Link>
      ) : null}
      {model.portalAccess && active.length > 0 ? (
        <AcessoDoLeiloeiro context={model.portalAccess} auctioneers={active} initialId={current?.auctioneerId ?? null} />
      ) : null}
    </>
  );
}

function EnvioCorpo({ model, current, canPrepare, noVehicles, dispatchAction }: {
  readonly model: LeiloesViewModel;
  readonly current: LotDispatch | null;
  readonly canPrepare: boolean;
  readonly noVehicles: boolean;
  readonly dispatchAction: ReactNode;
}) {
  const { envio } = model;
  const [openedId, setOpenedId] = useState<string | null>();
  const expandedId = openedId === undefined ? current?.id : openedId;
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
  if (envio.dispatches.length === 0) {
    const next = noVehicles ? " Inclua veículos no leilão para montar o lote." : canPrepare ? " Monte o lote para juntar os dados e as fotos dos veículos; o envio é um passo à parte." : "";
    return <p className="rnota">Nada foi enviado ao leiloeiro.{next}</p>;
  }
  const names = new Map((envio.auctioneers ?? []).map((entry) => [entry.id, entry.name]));
  const columns: DenseColumn<LotDispatch>[] = [
    {
      key: "destinatario", header: "Leiloeiro",
      render: (dispatch) => (
        <div className="leiloes-envio__destinatario">
          <span title={names.get(dispatch.auctioneerId)}>{names.get(dispatch.auctioneerId) ?? "—"}</span>
          {dispatch.recipientEmail ? <span title={dispatch.recipientEmail}>{dispatch.recipientEmail}</span> : null}
        </div>
      ),
    },
    { key: "veiculos", header: "Veículos", width: 55, align: "right", tabular: true, render: (dispatch) => formatCountDash(dispatch.itemCount) },
    {
      key: "situacao", header: "Situação", width: 192,
      render: (dispatch) => {
        const view = lotDispatchStatusView(dispatch);
        return <span data-envio-situacao={dispatch.status}><Chip tone={view.tone}>{view.label}</Chip></span>;
      },
    },
    { key: "alterado", header: "Última mudança", width: 115, tabular: true, render: (dispatch) => formatDateTimeBr(dispatch.updatedAt) },
  ];
  return (
    <div className="leiloes-envio__tabela" role="region" aria-label="Lotes montados para o leiloeiro">
      <DenseTable
        columns={columns}
        rows={envio.dispatches}
        keyForRow={(dispatch) => dispatch.id}
        sort={null}
        onSort={() => undefined}
        expandedKey={expandedId}
        onRowClick={(dispatch) => setOpenedId(dispatch.id === expandedId ? null : dispatch.id)}
        renderDetail={(dispatch) => (
          <div className="leiloes-envio__detalhe">
            <LinhaDoTempoDoLote dispatch={dispatch} isCurrent={dispatch.id === current?.id} />
            {dispatch.attempts.length > 0 ? (
              <ul className="leiloes-lote__tentativas" aria-label="Tentativas de envio">
                {dispatch.attempts.map((attempt) => (
                  <li key={attempt.number}>
                    <span>Tentativa {attempt.number} · {lotDispatchAttemptLabel(attempt.status)}</span>
                    <span>{formatDateTimeBr(attempt.date)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="rnota" role="status">{lotDispatchStatusView(dispatch).note}</p>
            {dispatch.id === current?.id && dispatchAction ? <div className="pat-ab-detail-actions">{dispatchAction}</div> : null}
          </div>
        )}
      />
    </div>
  );
}

function LinhaDoTempoDoLote({ dispatch, isCurrent }: { readonly dispatch: LotDispatch; readonly isCurrent: boolean }) {
  const label = isCurrent ? "Linha do tempo do lote vigente"
    : dispatch.status === "SUPERSEDED" ? "Linha do tempo do lote substituído" : "Linha do tempo do lote anterior";
  const milestones = [
    { label: "Montagem solicitada", date: dispatch.createdAt },
    { label: "Último envio aceito", date: dispatch.lastSentAt },
    { label: "Último download", date: dispatch.downloadedAt },
    { label: "Recebimento confirmado", date: dispatch.confirmedAt },
  ];
  return (
    <dl className="leiloes-envio__marcos" aria-label={label}>
      {milestones.map(({ label, date }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{date ? <time dateTime={date}>{formatDateTimeBr(date)}</time> : "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
