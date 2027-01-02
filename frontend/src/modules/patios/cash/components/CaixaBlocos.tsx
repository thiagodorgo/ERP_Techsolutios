import { ArrowDownLeft, ArrowLeftRight, Banknote, CreditCard, FileText, QrCode, Scale, Wallet, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { KpiStatCard } from "../../../../components/patterns";
import { Card } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { cashDay, cashMoment, isOtherDay } from "../../release/cash/yard-cash-session.adapter";
import type { YardCashLine, YardCashProblem } from "../../release/cash/yard-cash-session.types";
import { pastCashDay } from "../cash-page.adapter";
import { CASH_METHODS, type CashDayTotals, type CashMethod, type CashToReview } from "../cash-page.types";

// B-PAGINA-DO-CAIXA F2 — os quatro blocos e a faixa por forma de pagamento. Nenhum número nasce aqui: o que o servidor não
// manda aparece como "—".

export const CASH_METHOD_LABELS: Readonly<Record<CashMethod, string>> = { cash: "Dinheiro", pix: "Pix", card: "Cartão", transfer: "Transferência", boleto: "Boleto", counter_received: "Balcão, sem meio informado" };
export const CASH_METHOD_ICONS: Readonly<Record<CashMethod, LucideIcon>> = { cash: Banknote, pix: QrCode, card: CreditCard, transfer: ArrowLeftRight, boleto: FileText, counter_received: CreditCard };
export const OUTSIDE_DRAWER = "Não passa pela gaveta";

const PROBLEM_TITLES: Readonly<Record<YardCashProblem, string>> = {
  yard_account_missing: "Sem conta",
  yard_account_inactive: "Conta desativada",
  yard_disabled: "Pátio desativado",
};

const tint = (token: string) => `color-mix(in srgb, var(${token}) 14%, var(--surface-panel))`;
const ring = (on: boolean) => (on ? "var(--color-status-info)" : undefined);
const OTHER_DAY_TAG = { label: "De outro dia", bg: tint("--color-status-warning"), fg: "var(--color-status-escalated)" };

export type CaixaBlocosProps = {
  /** Pátios no alcance; `null` enquanto carrega ou quando não se sabe. */
  readonly lines: readonly YardCashLine[] | null;
  /** O pátio escolhido (ou o único). `null` = todos os pátios. */
  readonly line: YardCashLine | null;
  readonly totals: CashDayTotals | null;
  readonly review: CashToReview | null;
  readonly method: CashMethod | undefined;
  readonly now: Date;
  /** Quando o quadro (situação e gaveta) foi lido. */
  readonly boardAt?: string | null;
  /** Ausente quando a janela não pode abrir agora (sem conexão, por exemplo). */
  readonly onOpenCash?: () => void;
  readonly onMethod: (method: CashMethod | undefined) => void;
  /** Com vários pátios e nenhum escolhido, "Situação" leva à aba "Pátio por pátio". */
  readonly onShowYards?: () => void;
  readonly yardsShown?: boolean;
  /** "Diferenças" leva aos caixas anteriores filtrados; outro clique tira o filtro. */
  readonly onShowReview?: () => void;
  readonly reviewShown?: boolean;
};

export function CaixaBlocos({ lines, line, totals, review, method, now, boardAt, onOpenCash, onMethod, onShowYards, yardsShown, onShowReview, reviewShown }: CaixaBlocosProps) {
  const received = receivedLabel(totals, now);
  const cashOnly = method === "cash";
  return (
    <div className="cx-blocos">
      <Situacao lines={lines} line={line} now={now} onOpenCash={onOpenCash} onShowYards={onShowYards} yardsShown={yardsShown} />
      {totals ? (
        <KpiStatCard
          icon={ArrowDownLeft}
          iconColor="var(--color-status-info)"
          iconBg={tint("--color-status-info")}
          value={formatMoney(totals.received)} // FROM_SERVER
          label={received}
          hint={`${formatMoney(totals.byMethod.cash)} em dinheiro`}
          ariaLabel={`${received}: ${formatMoney(totals.received)}. Ver o dia inteiro`}
          pressed={method === undefined}
          border={ring(method === undefined)}
          onClick={() => onMethod(undefined)}
        />
      ) : (
        <KpiStatCard icon={ArrowDownLeft} iconColor="var(--color-status-info)" iconBg={tint("--color-status-info")} value="—" label={received} />
      )}
      <KpiStatCard
        icon={Banknote}
        iconColor="var(--color-status-success)"
        iconBg={tint("--color-status-success")}
        value={line?.current ? formatMoney(line.current.expected) : "—"}
        label="Deve ter na gaveta"
        hint={line?.current && boardAt && isOtherDay(boardAt, now) ? `Valor lido ${cashMoment(boardAt, now)}` : drawerHint(lines, line)}
        ariaLabel={`Deve ter na gaveta${line?.current ? `: ${formatMoney(line.current.expected)}` : ""}. Ver só o que entrou em dinheiro`}
        pressed={cashOnly}
        border={ring(cashOnly)}
        onClick={totals ? () => onMethod(cashOnly ? undefined : "cash") : undefined}
      />
      <KpiStatCard
        icon={Scale}
        iconColor={review && review.count > 0 ? "var(--color-status-warning)" : "var(--color-status-draft)"}
        iconBg={review && review.count > 0 ? tint("--color-status-warning") : tint("--color-status-draft")}
        value={review ? review.count : "—"}
        label="Diferenças a conferir"
        hint={review ? reviewHint(review) : undefined}
        ariaLabel={`Diferenças a conferir${review ? `: ${review.count}. ${reviewShown ? "Tirar o filtro" : "Ver os caixas anteriores"}` : ""}`}
        pressed={reviewShown ?? false}
        border={ring(reviewShown ?? false)}
        onClick={onShowReview}
      />
    </div>
  );
}

function Situacao({ lines, line, now, onOpenCash, onShowYards, yardsShown }: Pick<CaixaBlocosProps, "lines" | "line" | "now" | "onOpenCash" | "onShowYards" | "yardsShown">) {
  const open = { icon: Wallet, iconColor: "var(--color-status-success)", iconBg: tint("--color-status-success") };
  const idle = { icon: Wallet, iconColor: "var(--color-status-draft)", iconBg: tint("--color-status-draft") };
  if (lines === null) return <KpiStatCard {...idle} value="—" label="Situação do caixa" />;
  if (line === null) {
    const opened = lines.filter((item) => item.current !== null);
    const old = opened.filter((item) => isOtherDay(item.current!.openedAt, now));
    const hint = old.length === 0 ? "Escolha um pátio para abrir ou fechar" : old.length === 1 ? `1 aberto desde ${cashDay(old[0]!.current!.openedAt)}` : `${old.length} abertos de outro dia`;
    return (
      <KpiStatCard {...(opened.length > 0 ? open : idle)} value={`${opened.length} de ${lines.length}`} label="Caixas abertos" hint={hint} tag={old.length > 0 ? OTHER_DAY_TAG : undefined}
        ariaLabel={`Caixas abertos: ${opened.length} de ${lines.length}. Ver pátio por pátio`} pressed={yardsShown ?? false} border={ring(yardsShown ?? false)} onClick={onShowYards} />
    );
  }
  if (line.current) {
    const { openedAt, openedBy } = line.current;
    return (
      <KpiStatCard {...open} value="Aberto" label="Situação do caixa" hint={`por ${openedBy}, ${cashMoment(openedAt, now)}`} tag={isOtherDay(openedAt, now) ? OTHER_DAY_TAG : undefined} ariaLabel={`Caixa aberto por ${openedBy}. Conferir e fechar`} onClick={onOpenCash} />
    );
  }
  if (line.problem) return <KpiStatCard {...idle} value={PROBLEM_TITLES[line.problem]} label="Situação do caixa" hint="Este pátio não abre caixa agora" />;
  return <KpiStatCard {...idle} value="Fechado" label="Situação do caixa" hint={onOpenCash ? "Clique para abrir" : undefined} ariaLabel="Caixa fechado. Abrir caixa" onClick={onOpenCash} />;
}

/** O total de um dia que já passou (a atualização falhou na virada) sai com a data dele, nunca como "hoje". */
function receivedLabel(totals: CashDayTotals | null, now: Date): string {
  const past = pastCashDay(totals?.day, now);
  return past ? `Entrou em ${past}` : "Entrou hoje";
}

function drawerHint(lines: readonly YardCashLine[] | null, line: YardCashLine | null): string | undefined {
  if (lines === null) return undefined;
  if (line === null) return "Escolha um pátio para ver o valor";
  return line.current ? "Só dinheiro, com o troco inicial" : "Nenhum caixa aberto";
}

function reviewHint({ count, short, over }: CashToReview): string {
  if (count === 0) return "Nenhuma em 30 dias";
  const parts = [short === "0.00" ? "" : `Faltou ${formatMoney(short)}`, over === "0.00" ? "" : `${short === "0.00" ? "Sobrou" : "sobrou"} ${formatMoney(over)}`];
  return parts.filter(Boolean).join(", ");
}

/** Clicar filtra a lista; clicar de novo tira o filtro. A barra compara as formas entre si, sem criar número. */
export function FaixaPorForma({ totals, method, now, onMethod }: { readonly totals: CashDayTotals; readonly now: Date; readonly method: CashMethod | undefined; readonly onMethod: (method: CashMethod | undefined) => void }) {
  const methods = CASH_METHODS.filter((key) => key !== "counter_received" || totals.byMethod[key] !== "0.00");
  const amounts = methods.map((key) => Math.max(0, Number(totals.byMethod[key])));
  const largest = Math.max(...amounts);
  return (
    <div className="cx-formas" role="group" aria-label={`${receivedLabel(totals, now)} por forma de pagamento`}>
      {methods.map((key, index) => {
        const Icon = CASH_METHOD_ICONS[key];
        const selected = method === key;
        const value = formatMoney(totals.byMethod[key]);
        const drawer = key === "cash" ? "Passa pela gaveta" : OUTSIDE_DRAWER;
        return (
          <button key={key} type="button" className="cx-forma" data-forma={key} aria-pressed={selected} aria-label={`${CASH_METHOD_LABELS[key]}: ${value}. ${drawer}. ${selected ? "Tirar o filtro" : "Filtrar a lista"}`} onClick={() => onMethod(selected ? undefined : key)}>
            <span className="cx-forma__nome"><Icon size={14} aria-hidden="true" /> {CASH_METHOD_LABELS[key]}</span>
            <b className="cx-forma__valor">{value}</b>
            <span className="cx-forma__barra" aria-hidden="true"><i style={{ "--cx-parte": `${largest > 0 ? (amounts[index]! / largest) * 100 : 0}%` } as CSSProperties} /></span>
            <span className="cx-forma__gaveta">{drawer}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ResumoPorPessoa({ people }: { readonly people: NonNullable<CashDayTotals["byPerson"]> }) {
  const methods = CASH_METHODS.filter((key) => key !== "counter_received" || people.some((person) => person.byMethod[key] !== "0.00"));
  return <Card title="Recebimentos por pessoa">
    {people.length === 0 ? <p>Nenhum recebimento registrado neste dia.</p> : <div style={{ overflowX: "auto" }}>
      <table className="pat-ab-table" aria-label="Recebimentos por pessoa e forma">
        <thead><tr><th scope="col">Pessoa</th>{methods.map((key) => <th scope="col" key={key}>{CASH_METHOD_LABELS[key]}</th>)}<th scope="col">Total</th></tr></thead>
        <tbody>{people.map((person) => <tr key={person.userId || "sem-usuario"}>
          <th scope="row">{person.name}</th>{methods.map((key) => <td key={key}>{formatMoney(person.byMethod[key])}</td>)}<td><strong>{formatMoney(person.received)}</strong></td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Card>;
}
