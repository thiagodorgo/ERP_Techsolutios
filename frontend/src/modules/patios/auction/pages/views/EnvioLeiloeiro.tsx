import { PackagePlus, RotateCw, Send } from "lucide-react";
import { Fragment, useState } from "react";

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
  const total = envio.dispatches.length;
  const showActions = model.access.sendLot && envio.status === "ready" && item.status !== "CANCELLED";
  const noVehicles = vehicleCount === 0;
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
      <EnvioCorpo key={item.id} model={model} current={actions.current} canPrepare={showActions} noVehicles={noVehicles} />
      {showActions && (actions.canPrepare || actions.canSend || actions.canResend) ? (
        <div className="pat-ab-detail-actions">
          {actions.current && actions.canSend ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => model.onEnvio({ kind: "enviar", event: item, dispatch: actions.current! })}>
              <Send size={14} aria-hidden="true" /> Enviar ao leiloeiro
            </button>
          ) : null}
          {actions.current && actions.canResend ? (
            <button type="button" className="pat-btn" onClick={() => model.onEnvio({ kind: "reenviar", event: item, dispatch: actions.current! })}>
              <RotateCw size={14} aria-hidden="true" /> Reenviar ao leiloeiro
            </button>
          ) : null}
          {actions.canPrepare && !noVehicles ? (
            <button type="button" className={actions.canResend ? "pat-btn" : "pat-btn pat-btn--primary"} onClick={() => model.onEnvio({ kind: "montar", event: item, vehicleCount })}>
              <PackagePlus size={14} aria-hidden="true" /> {total === 0 ? "Montar lote" : "Montar outro lote"}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function EnvioCorpo({ model, current, canPrepare, noVehicles }: { readonly model: LeiloesViewModel; readonly current: LotDispatch | null; readonly canPrepare: boolean; readonly noVehicles: boolean }) {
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
  return (
    <>
      <div className="leiloes-envio__tabela">
        <table className="leiloes-lote__table" aria-label="Lotes montados para o leiloeiro">
          <thead>
            <tr>
              <th>LEILOEIRO</th>
              <th>E-MAIL</th>
              <th>VEÍCULOS</th>
              <th>SITUAÇÃO</th>
              <th>MONTADO EM</th>
              <th>ÚLTIMA MUDANÇA</th>
            </tr>
          </thead>
          <tbody>
            {envio.dispatches.map((dispatch) => {
              const view = lotDispatchStatusView(dispatch);
              const expanded = openDispatch === dispatch.id;
              const toggle = () => setOpenDispatch(expanded ? null : dispatch.id);
              return (
                <Fragment key={dispatch.id}>
                  <tr
                    className="pat-ab-row"
                    data-envio-situacao={dispatch.status}
                    tabIndex={0}
                    aria-expanded={expanded}
                    onClick={toggle}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        toggle();
                      }
                    }}
                  >
                    <td>{names.get(dispatch.auctioneerId) ?? "—"}</td>
                    <td title={dispatch.recipientEmail ?? undefined}>{dispatch.recipientEmail ?? "—"}</td>
                    <td>{formatCountDash(dispatch.itemCount)}</td>
                    <td><Chip tone={view.tone}>{view.label}</Chip></td>
                    <td className="pat-mono">{formatDateTimeBr(dispatch.createdAt)}</td>
                    <td className="pat-mono">{formatDateTimeBr(dispatch.updatedAt)}</td>
                  </tr>
                  {expanded ? (
                    <tr className="pat-ab-detail">
                      <td colSpan={6}>
                        <div className="pat-ab-detail-content">
                          <div className="pat-ab-detail-grid">
                            <div className="pat-ab-detail-col">
                              <div className="pat-ab-detail-field">Baixado em {formatDateTimeBr(dispatch.downloadedAt)}</div>
                              <div className="pat-ab-detail-field">Confirmado em {formatDateTimeBr(dispatch.confirmedAt)}</div>
                            </div>
                            <div className="pat-ab-detail-col">
                              {dispatch.attempts.length === 0 ? (
                                <p className="rnota">Nenhuma tentativa de envio registrada.</p>
                              ) : (
                                <ul>
                                  {dispatch.attempts.map((attempt) => (
                                    <li key={attempt.number}>
                                      Tentativa {attempt.number} · {lotDispatchAttemptLabel(attempt.status)} · {formatDateTimeBr(attempt.date)}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="rnota" role="status">{lotDispatchStatusView(current).note}</p>
    </>
  );
}
