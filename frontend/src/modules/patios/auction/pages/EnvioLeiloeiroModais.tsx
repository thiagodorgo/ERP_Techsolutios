import { useState } from "react";
import { Link } from "react-router-dom";
import { usePermissions } from "../../../../providers/PermissionProvider";

import { Modal } from "../../../../components/ui";
import type { AuctionEventListItem } from "../auction.types";
import type { AuctioneerOption, LotDispatch } from "../lot-dispatch.types";
import { formatDateBr } from "./views/leiloes.shared";

// B-LEG-M06-LOTE-ENVIO (F6) — as janelas do envio ao leiloeiro, em paisagem: montar o lote (escolhe o leiloeiro) e
// enviar ou reenviar (confere para quem vai). Montar não envia; enviar só registra o pedido, e a situação vem da lista.

type ModalProps = { readonly busy: boolean; readonly error: string | null; readonly onClose: () => void };

function Resumo({ rows }: { readonly rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="leiloes-envio__resumo">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Rodape({ busy, onClose, label, disabled }: { readonly busy: boolean; readonly onClose: () => void; readonly label: string; readonly disabled?: boolean }) {
  return (
    <div className="leiloes-form__footer">
      <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>Fechar</button>
      <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || disabled}>{busy ? "Aguarde…" : label}</button>
    </div>
  );
}

function Recusa({ error }: { readonly error: string | null }) {
  return error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null;
}

const optionLabel = (item: AuctioneerOption): string =>
  `${item.name}${item.registrationNumber ? ` · matrícula ${item.registrationNumber}` : ""}${item.email === null ? " (sem e-mail)" : ""}`;

export function MontarLoteModal({ event, vehicleCount, auctioneers, busy, error, onClose, onReload, onSubmit }: ModalProps & {
  readonly event: AuctionEventListItem;
  readonly vehicleCount: number | null;
  readonly auctioneers: readonly AuctioneerOption[] | null;
  readonly onReload: () => void;
  readonly onSubmit: (auctioneerId: string) => void;
}) {
  const [chosen, setChosen] = useState("");
  const { can } = usePermissions();
  const active = (auctioneers ?? []).filter((item) => item.active);
  const available = active.filter((item) => item.email !== null);
  // Só um leiloeiro possível já vem escolhido; a escolha some se ele deixar de estar disponível.
  const auctioneerId = available.some((item) => item.id === chosen) ? chosen : chosen === "" && available.length === 1 ? available[0]!.id : "";
  const selected = available.find((item) => item.id === auctioneerId);
  return (
    <Modal title="Montar lote para o leiloeiro" open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        onSubmit={(submit) => {
          submit.preventDefault();
          if (auctioneerId && !busy) onSubmit(auctioneerId);
        }}
      >
        <div className="leiloes-form__grade-janela">
          <div className="leiloes-form">
            {auctioneers === null ? (
              <div role="alert" className="leiloes-envio__erro">
                <span>Não foi possível carregar os leiloeiros.</span>
                <button type="button" className="pat-btn" onClick={onReload}>Tentar de novo</button>
              </div>
            ) : active.length === 0 ? (
              <p className="leiloes-form__aviso">Nenhum leiloeiro ativo no seu alcance. {can("impound:read") ? <Link to="/patios/leiloes?cadastro=leiloeiros">{can("impound:update") ? "Cadastrar leiloeiro" : "Consultar leiloeiros"}</Link> : "Peça a quem cuida dos cadastros."}</p>
            ) : (
              <label className="leiloes-field" htmlFor="envio-leiloeiro">
                <span className="leiloes-field__label">Leiloeiro</span>
                <select id="envio-leiloeiro" value={auctioneerId} onChange={(change) => setChosen(change.target.value)} disabled={busy} required>
                  <option value="">Escolha o leiloeiro</option>
                  {active.map((item) => (
                    <option key={item.id} value={item.id} disabled={item.email === null}>{optionLabel(item)}</option>
                  ))}
                </select>
                <span className="leiloes-field__hint">{selected?.email ? `O e-mail irá para ${selected.email}.` : "O e-mail irá para o endereço que está no cadastro do leiloeiro."}</span>
              </label>
            )}
            <Resumo rows={[["Leilão", event.name], ["Data do leilão", formatDateBr(event.auctionOn)], ["Veículos no lote", vehicleCount === null ? "—" : String(vehicleCount)]]} />
          </div>
          <div className="leiloes-envio__quadro">
            <strong>O que vai no pacote</strong>
            <ul>
              <li>Uma pasta por veículo, com os dados e as fotos</li>
              <li>Uma lista com todos os veículos do lote</li>
            </ul>
          </div>
          <div className="leiloes-envio__quadro">
            <strong>O que acontece agora</strong>
            <ul>
              <li>O sistema monta o pacote com os veículos que estão no leilão neste momento</li>
              <li>Nada é enviado ainda: quando ficar pronto, aparece a opção de enviar</li>
            </ul>
          </div>
        </div>
        <Recusa error={error} />
        <Rodape busy={busy} onClose={onClose} label="Montar lote" disabled={!auctioneerId} />
      </form>
    </Modal>
  );
}

export function EnviarLoteModal({ resend, event, dispatch, auctioneerName, busy, error, onClose, onSubmit }: ModalProps & {
  readonly resend: boolean;
  readonly event: AuctionEventListItem;
  readonly dispatch: LotDispatch;
  readonly auctioneerName: string | null;
  readonly onSubmit: () => void;
}) {
  return (
    <Modal title={resend ? "Reenviar lote ao leiloeiro" : "Enviar lote ao leiloeiro"} open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        onSubmit={(submit) => {
          submit.preventDefault();
          if (!busy) onSubmit();
        }}
      >
        <div className="leiloes-form__cols leiloes-envio-janela__previa">
          <section className="leiloes-envio__quadro">
            <strong>Dados do envio</strong>
            <Resumo
              rows={[
                ["Leilão", event.name],
                ["Data do leilão", formatDateBr(event.auctionOn)],
                ["Leiloeiro", auctioneerName ?? "—"],
                ["Vai para o e-mail", dispatch.recipientEmail ?? "—"],
                ["Veículos no pacote", dispatch.itemCount === null ? "—" : String(dispatch.itemCount)],
              ]}
            />
          </section>
          <section className="leiloes-envio__quadro">
            <FotosDoPacote dispatch={dispatch} />
          </section>
          <section className="leiloes-envio__quadro">
            <strong>O que o leiloeiro recebe</strong>
            <ul>
              <li>Um link para baixar o pacote, válido por 7 dias</li>
              <li>Um link para confirmar que recebeu</li>
              {resend ? <li>Os links do envio anterior deixam de valer</li> : null}
            </ul>
            <strong>Quem mais recebe</strong>
            <ul>
              <li>Uma cópia vai para quem pode enviar os lotes desta filial</li>
            </ul>
          </section>
        </div>
        <Recusa error={error} />
        <Rodape busy={busy} onClose={onClose} label={resend ? "Reenviar ao leiloeiro" : "Enviar ao leiloeiro"} />
      </form>
    </Modal>
  );
}

function FotosDoPacote({ dispatch }: { readonly dispatch: LotDispatch }) {
  const lots = dispatch.lotsWithoutPhotos;
  if (lots === null) return <><strong>Fotos do pacote</strong><p>Este pacote não tem registro de veículos sem foto.</p></>;
  if (lots.length === 0) return <><strong>Fotos do pacote</strong><p>Todos os veículos deste pacote têm foto.</p></>;
  const vehicles = dispatch.vehiclesWithoutPhotos
    ?? lots.map((lotNumber) => ({ lotNumber, plate: null, model: null }));
  return (
    <>
      <strong>Veículos sem foto ({lots.length})</strong>
      <ul className="leiloes-envio-janela__fotos">
        {vehicles.map(({ lotNumber, plate, model }) => (
          <li key={lotNumber}>{[plate, model, `Lote ${lotNumber}`].filter(Boolean).join(" · ")}</li>
        ))}
      </ul>
    </>
  );
}
