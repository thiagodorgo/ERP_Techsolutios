import { useState } from "react";

import { formatMoney } from "../../charges/charges.adapter";
import { cashTime } from "../../release/cash/yard-cash-session.adapter";
import type { ReleaseApiContext } from "../../release/release.types";
import { differenceLabel } from "../cash-page.adapter";
import { reviewCashSession } from "../cash-page.service";
import type { CashHistoryItem } from "../cash-page.types";
import { useCashAct } from "../useCashOut";
import { Fato, JanelaDecisao } from "./CaixaJanela";

const day = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" });
const dateTime = (at: string) => `${day.format(new Date(at))} às ${cashTime(at)}`;
const showMoney = (value: string | null) => value === null ? "—" : formatMoney(value);

/**
 * B-PAGINA-DO-CAIXA F4 — conferir a diferença de um caixa fechado: a marca do gestor, com o que ele apurou.
 * Marcar não muda valor nem cria lançamento. O servidor recusa caixa aberto, caixa sem diferença, diferença
 * já conferida e o autor do próprio fechamento; a recusa aparece em frase humana com a nota preservada e o
 * histórico é relido, pois só a releitura diz o que ficou gravado.
 */
export function ConferirDiferencaModal({ row, context, onReviewed, onClose }: {
  readonly row: CashHistoryItem;
  readonly context: ReleaseApiContext;
  /** A marca mudou (ou o servidor recusou): revalidar pela releitura do histórico. */
  readonly onReviewed: () => void;
  readonly onClose: () => void;
}) {
  const { busy, notice, run } = useCashAct(onReviewed, "review");
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  async function confirm(): Promise<void> {
    const length = note.trim().length;
    if (length < 3 || length > 500) return setMissing(true);
    if (!(await run(() => reviewCashSession(context, row.id, note.trim())))) return;
    onReviewed();
    onClose();
  }
  return (
    <JanelaDecisao
      title="Conferir a diferença"
      subtitle={<>{`${row.yardName} · fechado por `}<strong>{row.closedBy ?? "—"}</strong>{row.closedAt ? `, ${dateTime(row.closedAt)}` : ""}</>}
      facts={<>
        <Fato label="Devia ter">{showMoney(row.expected)}</Fato>
        <Fato label="Contado" strong>{showMoney(row.counted)}</Fato>
        <Fato label="Diferença">{differenceLabel(row.difference)}</Fato>
        {row.differenceJustification ? <Fato label="Motivo escrito no fechamento">{row.differenceJustification}</Fato> : null}
      </>}
      effect="Marcar não muda valor nem cria lançamento. A diferença fica conferida, com o seu nome e o que você apurou, e sai da lista a conferir."
      reasonLabel="O que você apurou?"
      missingText="Escreva o que você apurou, com 3 a 500 letras."
      confirm="Marcar como conferida"
      busy={busy} notice={notice}
      reason={note} onReason={(value) => { setMissing(false); setNote(value); }} missing={missing}
      onConfirm={() => void confirm()} onClose={onClose}
    />
  );
}
