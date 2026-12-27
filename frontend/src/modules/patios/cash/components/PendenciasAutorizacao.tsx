import { Check, Image as ImageIcon, X } from "lucide-react";
import { useEffect, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { downloadAttachment, revokeAttachmentUrl } from "../../../attachments/attachments.service";
import { formatMoney } from "../../charges/charges.adapter";
import { cashDay, cashTime, isOtherDay } from "../../release/cash/yard-cash-session.adapter";
import type { YardCashLine } from "../../release/cash/yard-cash-session.types";
import type { ReleaseApiContext } from "../../release/release.types";
import { approveCashOut, rejectCashOut } from "../cash-page.service";
import { isSamePerson } from "../cash-page.adapter";
import type { CashOutAnswer, CashOutKind, CashSource, PendingCashOut, PendingCashOuts } from "../cash-page.types";
import { useCashAct } from "../useCashOut";
import { CaixaJanela, Fato, JanelaDecisao } from "./CaixaJanela";

// B-CAIXA-SAIDAS F3 — "Esperando autorização", só para quem autoriza. Linha de uma altura que abre o detalhe; os botões
// ficam no detalhe, e cada decisão confirma numa janela.

export const CASH_OUT_LABELS: Readonly<Record<CashOutKind, string>> = { expense: "Despesa", withdrawal: "Retirada" };

type Janela = { readonly name: "autorizar" | "recusar" | "foto"; readonly item: PendingCashOut };

export function PendenciasAutorizacao({ source, lines, yardNames, showYard, context, userName, now, onDecided, onRetry }: {
  readonly source: CashSource<PendingCashOuts>;
  readonly lines: readonly YardCashLine[];
  readonly yardNames: ReadonlyMap<string, string>;
  readonly showYard: boolean;
  readonly context: ReleaseApiContext;
  /** Quem está usando a tela: ninguém autoriza o próprio pedido. */
  readonly userName: string | undefined;
  readonly now: Date;
  readonly onDecided: (answer: CashOutAnswer) => void;
  readonly onRetry: () => void;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [janela, setJanela] = useState<Janela | null>(null);
  if (source.forbidden) return null;
  const report = source.data;
  const when = (iso: string) => (isOtherDay(iso, now) ? `${cashDay(iso)} ${cashTime(iso)}` : cashTime(iso));
  const columns: readonly (DenseColumn<PendingCashOut> | null)[] = [
    { key: "at", header: "Hora", width: 96, tabular: true, render: (row) => when(row.requestedAt) },
    { key: "kind", header: "Tipo", width: 90, render: (row) => CASH_OUT_LABELS[row.kind] },
    { key: "destination", header: "Destino", render: (row) => row.destination },
    showYard ? { key: "yard", header: "Pátio", width: 140, render: (row) => yardNames.get(row.yardId) ?? "—" } : null,
    { key: "who", header: "Quem pediu", width: 150, render: (row) => row.requestedBy },
    { key: "amount", header: "Valor", width: 124, align: "right", tabular: true, render: (row) => <b>{formatMoney(row.amount)}</b> },
  ];
  /** O pedido só pode ser pago pelo caixa em que nasceu, enquanto ele estiver aberto. */
  const drawerOf = (item: PendingCashOut) => lines.find((line) => line.yardId === item.yardId && line.current?.id === item.cashSessionId)?.current ?? null;

  return (
    <section className="ui-card cx-movimento" aria-labelledby="cx-espera-titulo">
      <div className="cx-movimento__barra">
        <h2 id="cx-espera-titulo" className="cx-movimento__titulo cx-espera__titulo">Esperando autorização</h2>
        {report && report.total > 0 ? <span className="cx-movimento__conta" aria-live="polite">{report.items.length < report.total ? `Mostrando ${report.items.length} de ${report.total}, dos mais antigos` : report.total === 1 ? "1 pedido" : `${report.total} pedidos`}</span> : null}
      </div>
      {!report ? (
        source.failed
          ? <StatePanel embedded tone="error" title="Não foi possível carregar os pedidos" detail="O servidor não respondeu como esperado. Nenhum pedido foi pago nem recusado por isso." actions={<StatePanelAction label="Tentar de novo" onClick={onRetry} />} />
          : <div className="pat-skel"><Skeleton lines={2} /></div>
      ) : report.items.length === 0 ? (
        <p className="cx-falha">Nenhum pedido esperando autorização.</p>
      ) : (
        <DenseTable
          rows={report.items} keyForRow={(row) => row.id} columns={columns.filter((column) => column !== null)} sort={null} onSort={() => undefined}
          expandedKey={expandedId} onRowClick={(row) => setExpandedId((current) => (current === row.id ? null : row.id))}
          cellTitle={(row, key) => (key === "destination" ? row.destination : key === "who" ? row.requestedBy : undefined)}
          renderDetail={(row) => {
            const open = drawerOf(row) !== null;
            const own = isSamePerson(row.requestedBy, userName); // OWN_REQUEST
            return (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid">
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Tipo">{CASH_OUT_LABELS[row.kind]}</DetailProp>
                    <DetailProp label={row.kind === "expense" ? "Para quem" : "Para onde"}>{row.destination}</DetailProp>
                    {row.description ? <DetailProp label="O que é">{row.description}</DetailProp> : null}
                    {row.responsibleName ? <DetailProp label="Quem vai levar">{row.responsibleName}</DetailProp> : null}
                  </div>
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Quem pediu">{row.requestedBy}</DetailProp>
                    <DetailProp label="Pedido">{`${cashDay(row.requestedAt)} às ${cashTime(row.requestedAt)}`}</DetailProp>
                    <DetailProp label="Pátio">{yardNames.get(row.yardId) ?? "—"}</DetailProp>
                  </div>
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp>
                    <DetailProp label="Comprovante">{row.receiptId ? "Com foto" : "Sem foto"}</DetailProp>
                  </div>
                </div>
                {open ? null : <p className="caixa-patio__aviso">O caixa deste pedido já foi fechado, e ele não pode mais ser pago. Recuse e peça um novo no caixa aberto.</p>}
                {open && own ? <p className="cx-falha">Este pedido é seu. Outro gestor precisa autorizar.</p> : null}
                <div className="pat-ab-detail-actions">
                  {open && !own ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => setJanela({ name: "autorizar", item: row })}><Check size={14} aria-hidden="true" /> Autorizar</button> : null}
                  <button type="button" className="pat-btn" onClick={() => setJanela({ name: "recusar", item: row })}><X size={14} aria-hidden="true" /> Recusar</button>
                  {row.receiptId ? <button type="button" className="pat-btn" onClick={() => setJanela({ name: "foto", item: row })}><ImageIcon size={14} aria-hidden="true" /> Ver comprovante</button> : null}
                </div>
              </div>
            );
          }}
        />
      )}
      {janela?.name === "foto" ? <Comprovante key={janela.item.receiptId!} context={context} receiptId={janela.item.receiptId!} onClose={() => setJanela(null)} /> : null}
      {janela && janela.name !== "foto" ? (
        <Decisao key={`${janela.name}:${janela.item.id}`} name={janela.name} item={janela.item} drawer={drawerOf(janela.item)?.expected ?? null} context={context} onDecided={onDecided} onRetry={onRetry} onClose={() => setJanela(null)} />
      ) : null}
    </section>
  );
}

function Decisao({ name, item, drawer, context, onDecided, onRetry, onClose }: {
  readonly name: "autorizar" | "recusar";
  readonly item: PendingCashOut;
  readonly drawer: string | null;
  readonly context: ReleaseApiContext;
  readonly onDecided: (answer: CashOutAnswer) => void;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  const { busy, notice, run } = useCashAct(onRetry);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const approving = name === "autorizar";
  async function confirm(): Promise<void> {
    if (!approving && reason.trim().length < 3) return setMissing(true);
    const answer = await run(() => (approving ? approveCashOut(context, item.id) : rejectCashOut(context, item.id, reason.trim())));
    if (!answer) return;
    onDecided(answer.data);
    onClose();
  }
  return (
    <JanelaDecisao
      title={approving ? "Autorizar saída" : "Recusar pedido"} subtitle={<>Pedido de <strong>{item.requestedBy}</strong></>}
      facts={<>
        <Fato label={CASH_OUT_LABELS[item.kind]} strong>{formatMoney(item.amount)}</Fato>
        <Fato label={item.kind === "expense" ? "Para quem" : "Para onde"}>{item.destination}</Fato>
        {approving ? <Fato label="Deve ter na gaveta">{drawer ? formatMoney(drawer) : "Não informado"}</Fato> : null}
      </>}
      effect={approving ? "O dinheiro sai da gaveta agora. Você fica registrado como quem autorizou." : "Nada sai da gaveta. O motivo fica registrado no pedido."}
      reasonLabel={approving ? undefined : "Por que está recusando?"} reason={reason} missing={missing} onReason={(value) => { setMissing(false); setReason(value); }}
      confirm={approving ? `Autorizar ${formatMoney(item.amount)}` : "Recusar"} danger={!approving} busy={busy} notice={notice} onConfirm={() => void confirm()} onClose={onClose}
    />
  );
}

function Comprovante({ context, receiptId, onClose }: { readonly context: ReleaseApiContext; readonly receiptId: string; readonly onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    let mine: string | null = null;
    setFailed(false);
    downloadAttachment(context, receiptId).then(
      (file) => {
        mine = file.objectUrl;
        if (alive) setUrl(mine);
        else revokeAttachmentUrl(mine);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
      revokeAttachmentUrl(mine);
    };
  }, [context, receiptId, attempt]);
  return (
    <CaixaJanela title="Comprovante" onClose={onClose}>
      {failed ? <StatePanel embedded tone="error" title="Não foi possível abrir a foto" detail="O servidor não respondeu como esperado." actions={<StatePanelAction label="Tentar de novo" onClick={() => setAttempt((current) => current + 1)} />} />
        : url ? <img className="cx-comprovante" src={url} alt="Foto do comprovante" /> : <Skeleton lines={6} />}
    </CaixaJanela>
  );
}
