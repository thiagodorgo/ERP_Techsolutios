import { FilePlus2, Layers, Wallet } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { cashMoment } from "../../patios/release/cash/yard-cash-session.adapter";
import { getYardCashBoard } from "../../patios/release/cash/yard-cash-session.service";
import type { YardCashLine } from "../../patios/release/cash/yard-cash-session.types";
import type { FinanceApiContext } from "../entries/financial-entries.types";

export type FinanceCashBoard = {
  readonly enabled: boolean;
  readonly status: "loading" | "ready" | "failed";
  readonly lines: readonly YardCashLine[];
  readonly refresh: () => Promise<void>;
};

const SHOWN = 4;

/** Quais caixas estão abertos agora. Só consulta para quem tem o acesso da tela do Caixa. */
export function useFinanceCashBoard(context: FinanceApiContext, enabled: boolean): FinanceCashBoard {
  const [state, setState] = useState<{ readonly context: FinanceApiContext | null; readonly status: "ready" | "failed"; readonly lines: readonly YardCashLine[] }>({ context: null, status: "ready", lines: [] });
  const refresh = useCallback(async () => {
    if (!enabled || !context.tenantId) return;
    try {
      const lines = await getYardCashBoard(context);
      setState({ context, status: "ready", lines });
    } catch {
      setState({ context, status: "failed", lines: [] });
    }
  }, [context, enabled]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const current = state.context === context;
  return { enabled, status: current ? state.status : "loading", lines: current ? state.lines : [], refresh };
}

function cashText(line: YardCashLine): string {
  if (line.current) return `aberto ${cashMoment(line.current.openedAt, new Date())}`;
  return line.problem ? "precisa de ajuste" : "fechado";
}

export type FinanceShortcutLink = { readonly to: string; readonly label: string };

/** Faixa abaixo do cabeçalho do Financeiro: as subtelas próprias, a baixa agrupada e a situação do caixa de cada pátio. */
export function FinanceiroAtalhos({ board, onBatch, onNewPayable, onCash, links = [] }: { readonly board: FinanceCashBoard; readonly onBatch?: () => void; readonly onNewPayable?: () => void; readonly onCash: (yardId?: string) => void; readonly links?: readonly FinanceShortcutLink[] }) {
  if (!onBatch && !onNewPayable && !board.enabled && links.length === 0) return null;
  const lines = [...board.lines].sort((a, b) => Number(b.current !== null) - Number(a.current !== null));
  return (
    <div className="baixa-agrupada-atalhos" role="group" aria-label="Atalhos do Financeiro">
      {links.map((link) => (
        <Link key={link.to} className="financeiro-bc__block" to={link.to}>
          {link.label}
        </Link>
      ))}
      {onNewPayable ? (
        <button type="button" className="financeiro-bc__block" onClick={onNewPayable}>
          <FilePlus2 size={15} aria-hidden="true" />
          Nova conta a pagar
        </button>
      ) : null}
      {onBatch ? (
        <button type="button" className="financeiro-bc__block" onClick={onBatch}>
          <Layers size={15} aria-hidden="true" />
          Baixa agrupada
        </button>
      ) : null}
      {board.enabled ? (
        <>
          <button type="button" className="financeiro-bc__block" onClick={() => onCash()}>
            <Wallet size={15} aria-hidden="true" />
            Caixa do dia
            {board.status === "ready" && board.lines.length > SHOWN ? <b>{`${board.lines.filter((line) => line.current).length} de ${board.lines.length} abertos`}</b> : null}
          </button>
          {board.status === "failed" ? <span className="baixa-agrupada__nota">Não foi possível consultar os caixas agora.</span> : null}
          {lines.slice(0, SHOWN).map((line) => (
            <button key={line.yardId} type="button" className="financeiro-bc__block baixa-agrupada-atalhos__caixa" data-aberto={line.current !== null} onClick={() => onCash(line.yardId)}>
              <span>{line.yardName}</span>
              <small>{cashText(line)}</small>
            </button>
          ))}
        </>
      ) : null}
    </div>
  );
}
