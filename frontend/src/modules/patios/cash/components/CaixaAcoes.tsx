import { ArrowDownToLine, ArrowUpFromLine, HandCoins, ReceiptText, type LucideIcon } from "lucide-react";

import type { YardCashLine } from "../../release/cash/yard-cash-session.types";
import type { DrawerKind } from "../cash-page.types";

// Os botões que movimentam o caixa, no cabeçalho da página. Mais um botão é mais um item em `actions`.

type Action = { readonly key: string; readonly label: string; readonly icon: LucideIcon; readonly primary?: boolean; readonly title?: string; /** Por que não abre agora. */ readonly why: string | null; readonly onClick: () => void };

const OFFLINE = "Sem conexão com o servidor agora.";

export type CaixaAcoesProps = {
  /** O pátio escolhido; null = todos os pátios. */
  readonly line: YardCashLine | null;
  readonly offline: boolean;
  readonly canReceive: boolean;
  readonly canPayOut: boolean;
  readonly canCashIn: boolean;
  readonly onReceive: () => void;
  /** Abre a janela de entrada avulsa, despesa ou retirada. */
  readonly onDrawer: (kind: DrawerKind, line: YardCashLine) => void;
};

export function CaixaAcoes({ line, offline, canReceive, canPayOut, canCashIn, onReceive, onDrawer }: CaixaAcoesProps) {
  const closed = line !== null && line.current === null;
  const what = canCashIn ? "entrada, despesa ou retirada" : "despesa ou retirada";
  const noDrawer = offline ? OFFLINE : line === null ? `Escolha um pátio para ${what}.` : closed ? `Abra o caixa para ${what}.` : null;
  const open = (kind: DrawerKind) => () => { if (line && noDrawer === null) onDrawer(kind, line); };
  const actions: readonly Action[] = [
    ...(canReceive ? [{ key: "receber", label: "Receber", icon: HandCoins, primary: !closed, why: offline ? OFFLINE : null, title: closed ? "Dinheiro pede o caixa aberto; Pix, cartão, transferência e boleto, não." : undefined, onClick: onReceive }] : []),
    ...(canCashIn ? [{ key: "entrada", label: "Entrada", icon: ArrowDownToLine, why: noDrawer, onClick: open("supply") }] : []), // CASH_IN_BUTTON
    ...(canPayOut ? [ // CASH_OUT_BUTTONS
      { key: "despesa", label: "Pagar despesa", icon: ReceiptText, why: noDrawer, onClick: open("expense") },
      { key: "retirada", label: "Retirada", icon: ArrowUpFromLine, why: noDrawer, onClick: open("withdrawal") },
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
