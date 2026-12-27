import { ArrowUpFromLine, HandCoins, ReceiptText, type LucideIcon } from "lucide-react";

import type { YardCashLine } from "../../release/cash/yard-cash-session.types";
import type { CashOutKind } from "../cash-page.types";

// Os botões que movimentam o caixa, no cabeçalho da página. Mais um botão é mais um item em `actions`.

type Action = { readonly key: string; readonly label: string; readonly icon: LucideIcon; readonly primary?: boolean; readonly title?: string; /** Por que não abre agora. */ readonly why: string | null; readonly onClick: () => void };

const OFFLINE = "Sem conexão com o servidor agora.";

export type CaixaAcoesProps = {
  /** O pátio escolhido; null = todos os pátios. */
  readonly line: YardCashLine | null;
  readonly offline: boolean;
  readonly canReceive: boolean;
  readonly canPayOut: boolean;
  readonly onReceive: () => void;
  readonly onPayOut: (kind: CashOutKind, line: YardCashLine) => void;
};

export function CaixaAcoes({ line, offline, canReceive, canPayOut, onReceive, onPayOut }: CaixaAcoesProps) {
  const closed = line !== null && line.current === null;
  const noDrawer = offline ? OFFLINE : line === null ? "Escolha um pátio para pagar despesa ou fazer retirada." : closed ? "Abra o caixa para pagar despesa ou fazer retirada." : null;
  const payOut = (kind: CashOutKind) => () => { if (line && noDrawer === null) onPayOut(kind, line); };
  const actions: readonly Action[] = [
    ...(canReceive ? [{ key: "receber", label: "Receber", icon: HandCoins, primary: !closed, why: offline ? OFFLINE : null, title: closed ? "Com o caixa fechado, só Pix, cartão, transferência e boleto." : undefined, onClick: onReceive }] : []),
    ...(canPayOut ? [ // CASH_OUT_BUTTONS
      { key: "despesa", label: "Pagar despesa", icon: ReceiptText, why: noDrawer, onClick: payOut("expense") },
      { key: "retirada", label: "Retirada", icon: ArrowUpFromLine, why: noDrawer, onClick: payOut("withdrawal") },
    ] : []),
  ];
  return (
    <>
      {actions.map(({ key, label, icon: Icon, primary, why, title, onClick }) => (
        <button key={key} type="button" className={primary ? "pat-btn pat-btn--primary" : "pat-btn"} disabled={why !== null} title={why ?? title} onClick={onClick}><Icon size={14} aria-hidden="true" /> {label}</button>
      ))}
      {canPayOut && noDrawer && !offline ? <span className="cx-acoes__porque" role="status">{noDrawer}</span> : null}
    </>
  );
}
