import { StatePanel } from "../../../../components/patterns/StatePanel";
import { Printer, Undo2 } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Alert, Button, Modal, Skeleton } from "../../../../components/ui";
import { decodeImageInBrowser, useDecodedLogo, type IssuingLogoState } from "../../../../lib/imagem-decodificada";
import { formatDocumentBr, formatPhoneBr } from "../../../../lib/mascaras-br";
import { formatMoney, formatRefDate } from "../../charges/charges.adapter";
import { formatReceiptInstant, receiptMethodLabel } from "../release.adapter";
import { fetchSettlementReceiptLogoUrl, getSettlementReceipt, ReleaseActionError } from "../release.service";
import type { ReleaseApiContext, SettlementReceipt, SettlementReceiptLine, SettlementReversalPlace } from "../release.types";
import { valorPorExtenso } from "../valor-por-extenso";
import { EstornarQuitacaoDialog, type ReversalDone } from "./EstornarQuitacaoDialog";

// B-LEG-M03-04c — o recibo de quitação: a folha no molde do sistema antigo (`imprReciboPagto`, D-DONO-1612-RECIBO-QUITACAO-
// APROVADO; referência em docs/claude-code-handoff/screen-refs/recibo-quitacao.reference.html) e a janela que a abre, imprime
// e reimprime. Tudo vem do retrato gravado no ato: nada é somado, arredondado nem buscado em outra leitura. Basta o id do
// recibo para abrir, então qualquer tela com o recibo em mãos pode chamar.

const RECEIPT_CSS = `
.recibo-janela { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: var(--space-16); align-items: start; }
.recibo-papel { max-height: calc(92vh - 104px); overflow: auto; padding: var(--space-16); background: var(--color-neutral-100); border-radius: var(--radius-6); }
.recibo-papel:focus-visible { outline: 2px solid var(--color-core-accent); outline-offset: 2px; }
.recibo-lado { display: grid; gap: var(--space-12); }
.recibo-lado .ui-button { min-height: 44px; justify-content: center; }
.recibo-lado dl { display: grid; gap: var(--space-8); margin: 0; }
.recibo-lado dt { font-size: var(--text-xs); font-weight: 700; color: var(--text-secondary); }
.recibo-lado dd { margin: 0; font-size: var(--text-sm); color: var(--text-primary); overflow-wrap: anywhere; }
.recibo-lado dd.recibo-lado__valor { font-size: 1.5rem; font-weight: 800; color: var(--text-strong); font-variant-numeric: tabular-nums; }
.recibo-lado__nota { margin: 0; padding-top: var(--space-8); border-top: 1px solid var(--border-subtle); font-size: var(--text-sm); color: var(--text-secondary); }
.recibo-folha { box-sizing: border-box; width: 210mm; min-height: 297mm; margin: 0 auto; padding: 15pt 20pt 22pt; background: var(--impresso-fundo); color: var(--impresso-texto); font-family: Arial, Helvetica, sans-serif; font-size: 8pt; line-height: 1.2; box-shadow: var(--shadow-overlay); -webkit-box-decoration-break: clone; box-decoration-break: clone; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.recibo-folha * { box-sizing: border-box; }
:where(.recibo-folha) p { margin: 0; }
.recibo-emissao { text-align: right; min-height: 10pt; }
.recibo-timbre { display: flex; align-items: center; gap: 10pt; min-height: 70pt; margin-top: 4pt; }
.recibo-logo { flex: 0 0 100pt; height: 70pt; display: flex; align-items: center; }
.recibo-logo img { max-width: 100%; max-height: 100%; object-fit: contain; }
.recibo-empresa { min-width: 0; overflow-wrap: anywhere; }
.recibo-empresa p { margin-bottom: 2pt; }
.recibo-empresa .recibo-razao { margin-bottom: 4pt; font-size: 16pt; font-weight: 700; }
.recibo-titulo { margin: 27pt 0 7pt; text-align: center; font-size: 16pt; line-height: 1; font-weight: 700; color: inherit; }
.recibo-estornado { margin-top: 12pt; padding: 6pt 8pt; border: 1.5pt solid var(--impresso-texto); text-align: center; font-size: 10pt; font-weight: 700; }
.recibo-veiculo { border-top: 1px solid var(--impresso-texto); padding: 10pt 10pt 6pt; }
.recibo-veiculo h3 { margin: 0 0 8pt; font-size: 12pt; font-weight: 700; color: inherit; }
.recibo-campos { display: grid; grid-template-columns: 125pt 145pt minmax(0, 1fr); row-gap: 6pt; margin: 0; }
.recibo-campo { display: grid; grid-template-columns: 36pt minmax(0, 1fr); column-gap: 4pt; min-width: 0; }
.recibo-campo[data-coluna="3"] { grid-template-columns: 46pt minmax(0, 1fr); grid-column: 3; }
.recibo-campo[data-campo-documento] { grid-template-columns: minmax(46pt, max-content) minmax(0, 1fr); grid-column: 3; }
.recibo-campo[data-largo] { grid-column: span 2; grid-template-columns: 50pt minmax(0, 1fr); }
.recibo-campo dt { text-align: right; white-space: nowrap; }
.recibo-campo dd { margin: 0; padding-right: 4pt; font-weight: 700; overflow-wrap: anywhere; }
.recibo-aviso { margin-top: 6pt; }
.recibo-itens { width: 100%; margin-top: 4pt; border-collapse: collapse; font-size: 7pt; }
.recibo-itens th, .recibo-itens td { border: .6pt solid var(--impresso-fio); padding: 5pt 4pt; vertical-align: middle; text-align: left; overflow-wrap: anywhere; }
.recibo-itens th { background: var(--impresso-cabecalho); color: var(--impresso-cabecalho-texto); font-weight: 400; }
.recibo-itens .recibo-num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.recibo-itens tbody tr:nth-child(even) { background: var(--impresso-zebra); }
.recibo-itens tr { break-inside: avoid; }
.recibo-itens thead { display: table-header-group; }
.recibo-observacao { margin-top: 12pt; line-height: 1.35; text-align: justify; hyphens: auto; white-space: pre-line; overflow-wrap: anywhere; }
.recibo-fecho { margin-top: 78pt; break-inside: avoid; }
.recibo-fecho .recibo-valor { margin-bottom: 7pt; font-size: 12pt; font-weight: 700; }
.recibo-fecho .recibo-data { margin-bottom: 7pt; font-size: 10pt; font-weight: 700; }
.recibo-declaracao { margin-top: 8pt; line-height: 1.45; text-align: justify; hyphens: auto; overflow-wrap: anywhere; }
.recibo-assinatura { width: 220pt; min-height: 16pt; margin: 58pt auto 0; padding-top: 5pt; border-top: 1px solid var(--impresso-texto); text-align: center; overflow-wrap: anywhere; }
@media screen and (max-width: 1140px) { .recibo-folha { zoom: .72; } .recibo-janela { grid-template-columns: minmax(0, 1fr) 210px; } }
@media screen and (max-width: 720px) { .recibo-folha { zoom: .42; } .recibo-janela { grid-template-columns: minmax(0, 1fr); } .recibo-lado { order: -1; } .recibo-papel { max-height: none; } }
@page { size: A4 portrait; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; height: auto !important; min-height: 0 !important; overflow: visible !important; background: var(--impresso-fundo) !important; }
  body:has([data-recibo-print-sheet]) > *:not([data-recibo-janela]) { display: none !important; }
  [data-recibo-janela] .ui-overlay, [data-recibo-janela] .ui-modal, [data-recibo-janela] .ui-modal__body, .recibo-janela, .recibo-papel { position: static !important; display: block !important; width: auto !important; max-height: none !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: none !important; box-shadow: none !important; border-radius: 0 !important; }
  [data-recibo-janela] .ui-modal > header, .recibo-lado, .recibo-fora { display: none !important; }
  .recibo-folha { margin: 0; box-shadow: none; }
}`;

/** "3.00" → "3"; "1.50" → "1,5". Só troca a escrita do texto que veio do servidor. */
function formatQuantity(value: string | null): string {
  if (value === null) return "";
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return value;
  const decimals = (match[2] ?? "").replace(/0+$/, "");
  return decimals ? `${match[1]},${decimals}` : match[1];
}

/** "2026-12-10" → "10/12/2026", sem passar por fuso; qualquer outro texto sai como veio. */
const entryDate = (value: string | null) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatRefDate(value) : value ?? "");

function payerDocument(receipt: SettlementReceipt): string {
  const { payerDocument: raw, payerDocumentType: type } = receipt;
  return raw === null ? "" : type === "CPF" || type === "CNPJ" ? formatDocumentBr(raw) : raw;
}

const joined = (parts: readonly (string | null)[], separator: string) => parts.filter(Boolean).join(separator);

type DisplayLine = SettlementReceiptLine & { readonly endDate?: string };

// Soma decimal por inteiros: o total é a soma dos líquidos congelados, nunca quantidade × preço.
function sumDecimal(a: string, b: string): string | null {
  const left = /^(\d+)(?:\.(\d+))?$/.exec(a);
  const right = /^(\d+)(?:\.(\d+))?$/.exec(b);
  if (!left || !right) return null;
  const scale = Math.max(left[2]?.length ?? 0, right[2]?.length ?? 0);
  const integer = (m: RegExpExecArray) => BigInt(m[1] + (m[2] ?? "").padEnd(scale, "0"));
  const sum = (integer(left) + integer(right)).toString().padStart(scale + 1, "0");
  return scale ? `${sum.slice(0, -scale)}.${sum.slice(-scale)}` : sum;
}

function nextDay(day: string | null): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return null;
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function toCents(value: string | null): bigint | null {
  const match = value === null ? null : /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  return match ? BigInt(match[1] + (match[2] ?? "").padEnd(2, "0")) : null;
}

// Desconto (ou acréscimo) lançado no dia: o líquido gravado não é quantidade × unitário. Esse dia fica em linha própria.
function isFullPrice(line: SettlementReceiptLine): boolean {
  const quantity = toCents(line.quantity);
  const unit = toCents(line.unitAmount);
  const amount = toCents(line.amount);
  return quantity !== null && unit !== null && amount !== null && quantity * unit === amount * 100n;
}

/** O nome impresso na coluna Item. */
const lineName = (line: SettlementReceiptLine) => line.description ?? line.kindLabel;

function displayLines(receipt: SettlementReceipt): readonly DisplayLine[] {
  if (receipt.dailyGroupingVersion !== 1) return receipt.lines;
  // Ordenar por data só as diárias independe da ordem dos IDs selecionados.
  const indexed = receipt.lines.map((line, index) => ({ line, index }));
  const daily = indexed.filter(({ line }) => line.kind === "DAILY" && line.refDate && nextDay(line.refDate))
    .sort((a, b) => a.line.refDate!.localeCompare(b.line.refDate!) || a.index - b.index);
  const groups: { line: DisplayLine; index: number }[] = [];
  for (const { line, index } of daily) {
    const previous = groups[groups.length - 1];
    const prevLine = previous?.line;
    const quantity = prevLine?.quantity && line.quantity ? sumDecimal(prevLine.quantity, line.quantity) : null;
    const total = prevLine ? sumDecimal(prevLine.amount, line.amount) : null;
    if (previous && prevLine && lineName(prevLine) === lineName(line) && prevLine.unitAmount === line.unitAmount &&
        isFullPrice(prevLine) && isFullPrice(line) &&
        nextDay(prevLine.endDate ?? prevLine.refDate) === line.refDate && quantity && total) {
      previous.line = { ...prevLine, quantity, amount: total, endDate: line.refDate ?? undefined };
      previous.index = Math.min(previous.index, index);
    } else {
      groups.push({ line, index });
    }
  }
  const starts = new Map(groups.map((group) => [group.index, group.line]));
  const dailyIndexes = new Set(daily.map(({ index }) => index));
  return indexed.flatMap(({ line, index }) => {
    const group = starts.get(index);
    if (group) return [group];
    return dailyIndexes.has(index) ? [] : [line];
  });
}

/** A folha apresenta somente dados congelados no retrato. */
export function ReciboFolha({ receipt, logoUrl }: { readonly receipt: SettlementReceipt; readonly logoUrl: string | null }) {
  const paidLabel = formatMoney(receipt.paidAmount, receipt.currency); // RECEIPT_PAID_AMOUNT
  const inWords = receipt.currency === "BRL" ? valorPorExtenso(receipt.paidAmount) : null;
  const { letterhead, vehicle, entry } = receipt;
  const company = letterhead?.legalName ? letterhead : null;
  const lines = displayLines(receipt);
  const showCap = lines.some((line) => line.quantityCap !== null);
  const showPeriod = receipt.billingPeriod.start !== null && receipt.billingPeriod.end !== null;
  const fields: readonly (readonly [string, string | null, ("3" | "largo" | "documento")?])[] = [
    ["Entrada", entryDate(receipt.entry.date)],
    ["Hora", entry.time],
    ["Origem", receipt.origin],
    ["DRV", receipt.removalDocumentNumber],
    ["Tipo", vehicle.type, "3"],
    ["Placa", vehicle.plate],
    ["Marca", vehicle.brand],
    ["Modelo", vehicle.model, "3"],
    ["Cor", vehicle.color],
    ["Chassi", vehicle.chassis],
    ["Renavam", vehicle.renavam, "3"],
    ["Proprietário", receipt.ownerName ?? receipt.payerName, "largo"],
    [receipt.ownerName && receipt.ownerName !== receipt.payerName ? "CPF/CNPJ do pagador" : "CPF/CNPJ", payerDocument(receipt), "documento"],
  ];

  return (
    <article className="recibo-folha" data-recibo-print-sheet="" lang="pt-BR" aria-label="Recibo de quitação">
      <p className="recibo-emissao">{`Emitido em ${receipt.issuedAt ? formatReceiptInstant(receipt.issuedAt, entry.timezone, true) : ""}`}</p>
      {company ? (
        <div className="recibo-timbre" data-recibo-timbre="">
          <div className="recibo-logo">{logoUrl ? <img src={logoUrl} alt="Logotipo da empresa" /> : null}</div>
          <div className="recibo-empresa">
            <p className="recibo-razao">{company.legalName}</p>
            <p>{`CNPJ: ${formatDocumentBr(company.cnpj)}`}</p>
            <p>{`Endereço: ${joined([company.street, company.number], ", ")}`}</p>
            <p>{`Bairro: ${company.district ?? ""}`}</p>
            <p>{`Cidade: ${joined([company.city, company.state], " - ")}`}</p>
            <p>{`Telefone: ${formatPhoneBr(company.phone)}`}</p>
            <p>{`E-mail: ${company.email ?? ""}`}</p>
          </div>
        </div>
      ) : null}
      {receipt.reversedAt ? (
        <p className="recibo-estornado">{`RECIBO ESTORNADO em ${formatReceiptInstant(receipt.reversedAt, entry.timezone)}. Sem validade como comprovante de pagamento.`}</p>
      ) : null}

      <h2 className="recibo-titulo">RECIBO</h2>

      <section className="recibo-veiculo">
        <h3>Dados do Veículo</h3>
        <dl className="recibo-campos">
          {fields.map(([label, value, place]) => (
            <Fragment key={label}>
              <div className="recibo-campo" data-coluna={place === "3" ? "3" : undefined} data-largo={place === "largo" ? "" : undefined} data-campo-documento={place === "documento" ? "" : undefined}>
                <dt>{`${label}:`}</dt>
                <dd>{value}</dd>
              </div>
              {/* A primeira linha do molde só tem Entrada e Hora. */}
              {label === "Hora" ? <span aria-hidden /> : null}
            </Fragment>
          ))}
        </dl>
        {receipt.entryNotice ? <p className="recibo-aviso">{receipt.entryNotice}</p> : null}
      </section>

      <table className="recibo-itens" aria-label="Itens quitados">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">Tipo de Cobrança</th>
            <th scope="col" className="recibo-num">Quantidade</th>
            {showCap ? <th scope="col" className="recibo-num">Quant. Máx.</th> : null}
            <th scope="col" className="recibo-num">Valor Unit.</th>
            <th scope="col" className="recibo-num">Valor Total</th>
            {showPeriod ? <th scope="col">Período de Cobrança</th> : null}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.key}>
              <td>{lineName(line)}</td>
              <td>{line.kindLabel}</td>
              <td className="recibo-num">{formatQuantity(line.quantity)}</td>
              {showCap ? <td className="recibo-num">{formatQuantity(line.quantityCap)}</td> : null}
              <td className="recibo-num">{line.unitAmount === null ? "" : formatMoney(line.unitAmount, receipt.currency)}</td>
              <td className="recibo-num">{formatMoney(line.amount, receipt.currency)}</td>
              {showPeriod ? <td>{line.refDate ? `${formatRefDate(line.refDate)}${line.endDate ? ` a ${formatRefDate(line.endDate)}` : ""}` : ""}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>

      {receipt.note ? <p className="recibo-observacao">{`Observações:\n${receipt.note}`}</p> : null}

      <section className="recibo-fecho">
        <p className="recibo-valor">{`Valor Recebido ${paidLabel}`}</p>
        <p className="recibo-data">{`Data do Recebimento ${formatReceiptInstant(receipt.paidAt, entry.timezone)}`}</p>
        <p className="recibo-declaracao">
          {`Recebemos de ${receipt.payerName} a importância de ${paidLabel}${inWords ? ` (${inWords})` : ""}, referente aos itens acima discriminados, pelo que damos plena e geral quitação.`}
        </p>
        <p className="recibo-assinatura">{company?.legalName ?? ""}</p>
      </section>
    </article>
  );
}

type ReceiptLoad = { readonly status: "loading" } | { readonly status: "ready"; readonly receipt: SettlementReceipt } | { readonly status: "forbidden" | "missing" | "error" };

type LogoRequest = { readonly context: ReleaseApiContext; readonly processId: string };

async function loadReceiptLogo({ context, processId }: LogoRequest, receiptId: string): Promise<Extract<IssuingLogoState, { status: "ready" | "unavailable" }>> {
  let logoUrl: string | null = null;
  try {
    logoUrl = await fetchSettlementReceiptLogoUrl(context, processId, receiptId);
    await decodeImageInBrowser(logoUrl);
    return { status: "ready", logoUrl };
  } catch {
    if (logoUrl) URL.revokeObjectURL(logoUrl);
    return { status: "unavailable" };
  }
}

/** Quem abre o recibo diz se esta pessoa pode estornar (as duas chaves) e onde o veículo está. Sem isto, nada aparece. */
export type ReceiptReversal = {
  readonly place: SettlementReversalPlace;
  /** O pátio do processo, para escolher a vaga quando a saída também é desfeita. */
  readonly yardId: string | null;
  /** Relê o que depende do recibo. `reversed` falso: o envio ficou sem resposta e não se sabe se valeu. */
  readonly onChanged: (reversed: boolean) => void;
};

/** O que aconteceu com o estorno nesta janela. `rereadFailed` nunca quer dizer que o estorno falhou. */
type ReversalOutcome = { readonly kind: "done"; readonly rereadFailed: boolean; readonly done: ReversalDone } | { readonly kind: "already" };

/** Janela do recibo: abre por id, de qualquer tela. A releitura só acontece quando muda o recibo ou a pessoa pede. */
export function ReciboQuitacao({
  processId,
  receiptId,
  context,
  reversal,
  onClose,
}: {
  readonly processId: string;
  readonly receiptId: string;
  readonly context: ReleaseApiContext;
  readonly reversal?: ReceiptReversal;
  readonly onClose: () => void;
}) {
  // O contexto da tela pode nascer de novo a cada desenho; a leitura usa o do momento em que a janela abriu.
  const [request] = useState<LogoRequest>(() => ({ context, processId }));
  const [load, setLoad] = useState<ReceiptLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [reversing, setReversing] = useState(false);
  const [outcome, setOutcome] = useState<ReversalOutcome | null>(null);
  const reversingRef = useRef(reversing);
  reversingRef.current = reversing;
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    getSettlementReceipt(request.context, request.processId, receiptId).then(
      (receipt) => {
        if (!cancelled) setLoad({ status: "ready", receipt });
      },
      (error: unknown) => {
        if (cancelled) return;
        const status = error instanceof ReleaseActionError ? error.status : 0;
        setLoad({ status: status === 401 || status === 403 ? "forbidden" : status === 404 ? "missing" : "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, receiptId, request]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape" && !reversingRef.current) closeRef.current(); // a janela de cima trata o Esc dela
    };
    window.addEventListener("keydown", onKey);
    rootRef.current?.querySelector<HTMLElement>("button")?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);

  // De volta da janela do estorno, o foco vai para a janela do recibo, que nasceu de novo.
  const wasReversing = useRef(false);
  useEffect(() => {
    if (wasReversing.current && !reversing) rootRef.current?.querySelector<HTMLElement>("button")?.focus();
    wasReversing.current = reversing;
  }, [reversing]);

  // O estorno já valeu: a marca vem da resposta dele, e reler só confirma. Falhar a releitura não desfaz nada.
  function rereadReversed(done: ReversalDone): void {
    getSettlementReceipt(request.context, request.processId, receiptId).then(
      (fresh) => {
        setLoad({ status: "ready", receipt: { ...fresh, reversedAt: fresh.reversedAt ?? done.reversedAt } });
        setOutcome({ kind: "done", rereadFailed: false, done });
      },
      () => setOutcome({ kind: "done", rereadFailed: true, done }), // REREAD_IS_NOT_THE_ACT
    );
  }
  function handleReversed(done: ReversalDone): void {
    const { reversedAt } = done;
    setReversing(false);
    setOutcome({ kind: "done", rereadFailed: false, done });
    setLoad((current) => (current.status === "ready" ? { status: "ready", receipt: { ...current.receipt, reversedAt } } : current));
    rereadReversed(done);
    reversal?.onChanged(true);
  }
  // Já estornada por outra pessoa, ou envio sem resposta: o recibo sai da tela até ser lido de novo, para não valer sem prova.
  function rereadFromScratch(alreadyReversed: boolean): void {
    setReversing(false);
    if (alreadyReversed) setOutcome({ kind: "already" });
    setLoad({ status: "loading" });
    setAttempt((current) => current + 1);
    reversal?.onChanged(alreadyReversed);
  }

  const receipt = load.status === "ready" ? load.receipt : null;
  const logo = useDecodedLogo(request, receipt?.letterhead?.logoAvailable ? receiptId : null, loadReceiptLogo);
  // Imprimir antes de o logotipo chegar faria o papel sair sem ele.
  const printReady = receipt !== null && logo.status !== "loading";

  if (reversing && receipt && reversal) {
    return createPortal(
      <EstornarQuitacaoDialog
        key={receipt.id}
        processId={processId}
        receipt={receipt}
        context={context}
        place={reversal.place}
        yardId={reversal.yardId}
        onReversed={handleReversed}
        onAlreadyReversed={() => rereadFromScratch(true)}
        onUnconfirmedClose={() => rereadFromScratch(false)}
        onPlaceChanged={() => reversal.onChanged(false)}
        onClose={() => setReversing(false)}
      />,
      document.body,
    );
  }

  return createPortal(
    <div data-recibo-janela="" ref={rootRef}>
      <style>{RECEIPT_CSS}</style>
      <Modal title="Recibo de quitação" open size="lg" onClose={onClose}>
        {outcome?.kind === "already" ? (
          <div role="status" className="recibo-fora">
            <Alert title="Esta quitação já foi estornada" tone="info">
              O estorno foi registrado antes do seu envio.
            </Alert>
          </div>
        ) : null}
        {load.status === "loading" ? (
          <div role="status" aria-label="Carregando o recibo">
            <Skeleton lines={8} />
          </div>
        ) : null}
        {load.status === "forbidden" ? (
          <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>
            O seu perfil não pode abrir o recibo deste veículo.
          </>} />
        ) : null}
        {load.status === "missing" ? (
          <StatePanel embedded tone="not-found" title="Recibo não encontrado" detail={<>
            Este recibo não está disponível para você.
          </>} />
        ) : null}
        {load.status === "error" ? (
          <div role="alert">
            <StatePanel embedded tone="error" title="Não foi possível abrir o recibo" detail={<>
              Os dados do recibo não chegaram.{" "}
              <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((current) => current + 1)}>
                Tentar de novo
              </Button>
            </>} />
          </div>
        ) : null}
        {receipt ? (
          <div className="recibo-janela">
            <div className="recibo-papel" tabIndex={0} role="region" aria-label="Folha do recibo">
              <ReciboFolha receipt={receipt} logoUrl={logo.status === "ready" ? logo.logoUrl : null} />
            </div>
            <aside className="recibo-lado">
              {outcome?.kind === "done" ? (
                <div role="status">
                  <Alert title="Quitação estornada" tone="info">
                    {reversalDoneText(outcome.done)}
                  </Alert>
                </div>
              ) : null}
              {outcome?.kind === "done" && outcome.rereadFailed && receipt.reversedAt ? (
                <Alert title="Releitura pendente" tone="warning">
                  A quitação foi estornada. Só não foi possível reler o recibo.{" "}
                  <Button type="button" size="sm" variant="secondary" onClick={() => rereadReversed(outcome.done)}>
                    Tentar de novo
                  </Button>
                </Alert>
              ) : null}
              {receipt.reversedAt ? (
                <Alert title="Recibo estornado" tone="warning">
                  Não vale mais como comprovante de pagamento.
                </Alert>
              ) : null}
              <dl>
                <Fact label="Valor recebido" emphasis>{formatMoney(receipt.paidAmount, receipt.currency)}</Fact>
                <Fact label="Data do recebimento">{formatReceiptInstant(receipt.paidAt, receipt.entry.timezone)}</Fact>
                <Fact label="Como o pagamento entrou">{receiptMethodLabel(receipt.paymentMethod)}</Fact>
                <Fact label="Quem pagou">{receipt.payerName}</Fact>
              </dl>
              <Button type="button" onClick={() => window.print()} disabled={!printReady}>
                <Printer size={16} aria-hidden /> {printReady ? "Imprimir" : "Preparando…"}
              </Button>
              {logo.status === "unavailable" ? (
                <Alert title="O logotipo não carregou" tone="info">
                  O recibo sai sem ele.
                </Alert>
              ) : null}
              {reversal && !receipt.reversedAt ? <ReversalAction place={reversal.place} paidOnline={receipt.paidOnline} onStart={() => setReversing(true)} /> : null}
            </aside>
          </div>
        ) : null}
      </Modal>
    </div>,
    document.body,
  );
}

function reversalDoneText({ location, spotCode }: ReversalDone): string {
  if (location === "OUTSIDE") return "As cobranças voltaram a ficar em aberto. A saída do veículo continua registrada.";
  if (location === "IN_YARD") return `As cobranças voltaram a ficar em aberto, e o veículo voltou para ${spotCode ? `a vaga ${spotCode}` : "o pátio"}.`;
  return "As cobranças voltaram a ficar em aberto.";
}

/** O botão do estorno, ou por que ele não está ali. */
function ReversalAction({ place, paidOnline, onStart }: { readonly place: SettlementReversalPlace; readonly paidOnline: boolean; readonly onStart: () => void }) {
  if (paidOnline) return <p className="recibo-lado__nota">Este valor foi pago pela internet. A devolução é feita pela cobrança on-line, não por aqui.</p>;
  if (place === "left") return <p className="recibo-lado__nota">Este veículo já saiu do pátio. Nesse tipo de saída, a quitação não pode ser estornada por aqui.</p>;
  if (place === "blocked") return <p className="recibo-lado__nota">Na situação atual deste processo, a quitação não pode ser estornada por aqui.</p>;
  return (
    <Button type="button" variant="secondary" onClick={onStart} aria-haspopup="dialog">
      <Undo2 size={16} aria-hidden /> Estornar quitação
    </Button>
  );
}

function Fact({ label, emphasis = false, children }: { readonly label: string; readonly emphasis?: boolean; readonly children: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={emphasis ? "recibo-lado__valor" : undefined}>{children}</dd>
    </div>
  );
}

export default ReciboQuitacao;
