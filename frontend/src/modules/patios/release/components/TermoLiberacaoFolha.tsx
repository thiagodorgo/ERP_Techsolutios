import type { ReactNode } from "react";

import { formatDocumentBr } from "../../../../lib/mascaras-br";
import { textWidth } from "../../../../lib/metrica-helvetica";
import { BranchLetterhead, TERMO_PAGE_WIDTH_PT, TERMO_TEXT_FILL } from "../../../registry/branches/components/BranchLetterhead";
import type { ReleaseTerm } from "../release.types";
import {
  computeTermChargesMoldGeometry,
  formatTermMoney,
  termChargeCellText,
  termChargeColumns,
  termChargesFitMold,
  type TermChargesGeometry,
} from "./termoItensTabela";

// B-LEG-IMPRESSOS-F2b — a folha do termo de liberação no MOLDE do sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO):
// mesma página A4 em pt, mesma ordem de desenho, mesmo texto fixo e mesma geometria do `imprLiberacao` do velho
// (jsPDF A4, y = linha de base, texto cinza 40). Componente PURO: tudo chega por propriedade (o termo vem da rota
// GET /impound-processes/:id/release/term; o logo, já autenticado, como object URL). Sem dado → valor vazio no lugar
// do valor, como o velho. Itens cobrados (#34–#35) e o dado da observação (#36) ficam para a F2c; o título segue
// `term.titleVariant`, que hoje é sempre o comum (F2d).

export const TERMO_PAGE_HEIGHT_PT = 841.89;

const FONT_FAMILY = "Helvetica, Arial, sans-serif";
const SHEET_WHITE = "#FFFFFF";
const LEGACY_EVEN_ROW_FILL = "rgb(245,245,245)";
const RULE_X1 = 20;
const RULE_X2 = 580;
const MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"] as const;

const DECLARATION_LINES = [
  "Para os devidos fins, DECLARO ter recebido o veículo mencionado nas mesmas condições no momento de seu ",
  "recolhimento, e ainda, declaro ter vistoriado o veículo e constatado não haver qualquer outra situação que",
  "desabone a empresa responsável pela guarda e segurança do veículo.",
  "Em caso de anomalias ou avarias de qualquer espécie no bem, o mesmo deve ser imediatamente relatado para",
  "a empresa responsável pela guarda no momento de sua retirada, sendo que, não feito no momento da retirada,",
  "compreende-se a fidelidade de condições, como no momento de seu recolhimento.",
] as const;
const DECLARATION_FIRST_Y = 615;
const DECLARATION_WIDTH = 535.28;
/** Texto justificado: o ajuste entra só entre palavras, e a última linha de cada parágrafo não é esticada. */
const DECLARATION_WORD_SPACING = DECLARATION_LINES.map((line, index) => {
  if (line.endsWith(".") || index === DECLARATION_LINES.length - 1) return undefined;
  const text = line.trimEnd();
  return Number(((DECLARATION_WIDTH - textWidth(text, 10)) / (text.split(" ").length - 1)).toFixed(3));
});
const DECLARATION_STEP = 12;
const SIGNATURE_LINE = "______________________________________";

export type TermoLiberacaoFolhaProps = {
  readonly term: ReleaseTerm;
  /** Object URL do logo já decodificado; ausente → a caixa do logo fica vazia. */
  readonly logoUrl?: string | null;
  /** Força a variante judicial mesmo sem saldo (perfil que não vê valores). */
  readonly judicial?: boolean;
  /** Saldo devedor da liberação judicial ("0.00"). Presente → variante judicial. */
  readonly judicialBalance?: string | null;
  /** Observação dos itens cobrados. Vazia → nem rótulo nem texto. */
  readonly observation?: string;
  /** "Hoje" para o local e data quando não há data de saída (injetável no teste). */
  readonly today?: Date;
};

/** "1234.5" → 123450 centavos; texto que não é número → 0 (o velho imprime 0,00). */
function toCents(raw: string): number {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return 0;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

/** Centavos → "1.234,56" (o `number_format(v, 2, ',', '.')` do velho, sem símbolo). */
function formatAmount(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const integer = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${integer},${String(abs % 100).padStart(2, "0")}`;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** dd/mm/aaaa no fuso informado pelo termo; respostas antigas mantêm a compatibilidade. */
function formatShortDate(value: string | null, timeZone?: string): string {
  const date = toDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("pt-BR", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

/** "<cidade>, dd de Mês de aaaa" (mês por extenso, inicial maiúscula). */
function formatPlaceDate(city: string, date: Date, timeZone?: string): string {
  const parts = new Map(new Intl.DateTimeFormat("pt-BR", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${city}, ${parts.get("day")} de ${MONTHS[Number(parts.get("month")) - 1]} de ${parts.get("year")}`;
}

function Text({
  k,
  x,
  y,
  size,
  bold = false,
  wordSpacing,
  maxWidth,
  children,
}: {
  readonly k: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly bold?: boolean;
  readonly wordSpacing?: number;
  /** Texto que passaria deste limite é estreitado para não cobrir o campo ao lado. */
  readonly maxWidth?: number;
  readonly children: ReactNode;
}) {
  const fitted = maxWidth !== undefined && typeof children === "string" && textWidth(children, size, bold) > maxWidth;
  return (
    <text {...(fitted ? { textLength: maxWidth, lengthAdjust: "spacingAndGlyphs" } : {})} x={x} y={y} fontSize={size} fontWeight={bold ? "bold" : "normal"} fill={TERMO_TEXT_FILL} wordSpacing={wordSpacing} data-termo={k} xmlSpace="preserve">
      {children}
    </text>
  );
}

function Rule({ y }: { readonly y: number }) {
  return <line x1={RULE_X1} y1={y} x2={RULE_X2} y2={y} stroke="#000000" strokeWidth={0.2} data-termo-regua="" />;
}

type FieldRow = { readonly key: string; readonly label: string; readonly x: number; readonly y: number; readonly valueX: number; readonly value: string; readonly maxWidth?: number };

/** CPF ou CNPJ só com dígitos ganha a pontuação; o que já veio pontuado ou oculto sai como veio. */
const plainDocument = (value: string): string => (/^\d+$/.test(value) ? formatDocumentBr(value) : value);

function Field({ row }: { readonly row: FieldRow }) {
  return (
    <>
      <Text k={`label:${row.key}`} x={row.x} y={row.y} size={8}>
        {row.label}
      </Text>
      <Text k={`value:${row.key}`} x={row.valueX} y={row.y} size={8} bold maxWidth={row.maxWidth}>
        {row.value}
      </Text>
    </>
  );
}

function ChargesTable({ term, layout }: { readonly term: ReleaseTerm; readonly layout: TermChargesGeometry }) {
  const charges = term.charges;
  if (!charges) return null;
  const columns = termChargeColumns(charges);
  let x = 30;
  return (
    <g data-termo-grupo="charges">
      <Text k="chargesTitle" x={30} y={355} size={12} bold>
        Itens Cobrados
      </Text>
      {columns.map((column, columnIndex) => {
        const width = layout.columnWidths[columnIndex];
        const currentX = x;
        x += width;
        return (
          <g key={`header:${column.key}`}>
            <rect x={currentX} y={layout.headerY} width={width} height={18.05} fill="rgb(41,128,185)" stroke="rgb(44,62,80)" strokeWidth={0.55} />
            <text
              x={currentX + 5}
              y={layout.headerY + 12}
              fontSize={7}
              fontWeight="bold"
              fill={SHEET_WHITE}
              textAnchor="start"
              data-charge-section="header"
              data-charge-column={column.key}
            >
              {column.label}
            </text>
          </g>
        );
      })}
      {charges.items.map((item, rowIndex) => {
        const row = layout.rows[rowIndex];
        let cellX = 30;
        const totalText = formatTermMoney(item.total);
        return (
          <g key={`row:${rowIndex}`}>
            <rect x={30} y={row.y} width={535.28} height={row.height} fill={rowIndex % 2 === 0 ? LEGACY_EVEN_ROW_FILL : SHEET_WHITE} data-charge-row={rowIndex + 1} />
            {columns.map((column, columnIndex) => {
              const width = layout.columnWidths[columnIndex];
              const align = layout.alignments[columnIndex];
              const currentX = cellX;
              cellX += width;
              const value = column.key === "total" ? totalText : termChargeCellText(item, column.key);
              const lines = row.cellLines[columnIndex];
              return (
                <g key={`cell:${rowIndex}:${column.key}`}>
                  <rect x={currentX} y={row.y} width={width} height={row.height} fill="none" stroke="rgb(44,62,80)" strokeWidth={0.55} />
                  {lines.map((line, lineIndex) => (
                    <text
                      key={`${lineIndex}:${line}`}
                      x={align === "right" ? currentX + width - 5 : currentX + 5}
                      y={row.y + 12 + lineIndex * 8.05}
                      fontSize={7}
                      fontWeight="normal"
                      fill="rgb(80,80,80)"
                      textAnchor={align === "right" ? "end" : "start"}
                      data-charge-section="body"
                      data-charge-column={column.key}
                    >
                      {lineIndex === 0 && lines.length === 1 ? value : line}
                    </text>
                  ))}
                </g>
              );
            })}
          </g>
        );
      })}
    </g>
  );
}

export function TermoLiberacaoFolha({ term, logoUrl = null, judicial = false, judicialBalance = null, observation = "", today }: TermoLiberacaoFolhaProps) {
  const isJudicial = judicial || judicialBalance != null;
  const isPrfTitle = term.titleVariant === "PRF";
  const rawAmount = isJudicial ? judicialBalance : term.amount.receivedTotal;
  const amountCents = rawAmount === null ? null : toCents(rawAmount);
  const amountText = amountCents === null
    ? "Valor não disponível para o seu perfil"
    : `${isJudicial ? "Saldo Devedor: R$ " : "Valor Recebido: R$ "}${formatAmount(amountCents)}`;
  const charges = term.charges;
  const chargesLayout = charges ? computeTermChargesMoldGeometry(charges) : null;
  const chargesFitMold = charges && chargesLayout ? termChargesFitMold(charges, chargesLayout) : true;
  const showObservation = observation.trim().length > 0;
  const followersDelta = chargesLayout && !chargesFitMold ? chargesLayout.followersDelta : 0;
  const showReceiptFooter = !isJudicial && amountCents !== null && amountCents !== 0;
  // No velho o valor e a data herdam o peso do último texto desenhado: negrito (seção de itens) sem observação,
  // normal depois do texto da observação.
  const amountBold = !showObservation;
  const plateLabelX = 43;
  const isForeign = term.recipient.documentKind === "FOREIGN";

  const timeZone = term.yard.timeZone;
  const releasedAt = term.amount.releasedAt;
  let dateLine: string | null;
  if (term.kind === "FOR_REPAIR") {
    const exit = toDate(releasedAt);
    const time = exit ? new Intl.DateTimeFormat("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(exit) : "";
    dateLine = `Data da Saída: ${formatShortDate(releasedAt, timeZone)}${time ? ` às ${time}` : ""}`;
  }
  else if (isJudicial) dateLine = releasedAt ? `Data da Saída: ${formatShortDate(releasedAt, timeZone)}` : null;
  else if (amountCents === null || amountCents === 0) dateLine = `Data da Saída: ${formatShortDate(releasedAt, timeZone)}`;
  else dateLine = `Data do Recebimento: ${formatShortDate(term.amount.paidAt, timeZone)}`;
  const placeDate = formatPlaceDate(term.yard.city, toDate(releasedAt) ?? today ?? new Date(), timeZone);

  const vehicle: readonly FieldRow[] = [
    { key: "enteredDate", label: "Entrada:", x: 36, y: 180, valueX: 70, value: term.vehicle.enteredDate },
    { key: "enteredTime", label: "Hora:", x: 190, y: 180, valueX: 215, value: term.vehicle.enteredTime },
    { key: "origin", label: "Origem:", x: 37, y: 190, valueX: 70, value: term.vehicle.origin, maxWidth: 116 },
    { key: "removalDocumentNumber", label: "DRV:", x: 190, y: 190, valueX: 215, value: term.vehicle.removalDocumentNumber },
    { key: "typeName", label: "Tipo:", x: 345, y: 190, valueX: 370, value: term.vehicle.typeName },
    { key: "plate", label: "Placa:", x: plateLabelX, y: 200, valueX: 70, value: term.vehicle.plate },
    { key: "brand", label: "Marca:", x: 185, y: 200, valueX: 215, value: term.vehicle.brand },
    { key: "model", label: "Modelo:", x: 335, y: 200, valueX: 370, value: term.vehicle.model },
    { key: "color", label: "Cor:", x: 50, y: 210, valueX: 70, value: term.vehicle.color },
    { key: "chassis", label: "Chassi:", x: 183, y: 210, valueX: 215, value: term.vehicle.chassis },
    { key: "renavam", label: "Renavam:", x: 329, y: 210, valueX: 370, value: term.vehicle.renavam },
    { key: "ownerName", label: "Proprietário:", x: 21, y: 220, valueX: 70, value: term.vehicle.ownerName },
    { key: "ownerDocument", label: "CPF/CNPJ:", x: 322, y: 220, valueX: 370, value: plainDocument(term.vehicle.ownerDocument) },
  ];
  const recipient: readonly FieldRow[] = [
    { key: "recipientName", label: "Nome:", x: 40, y: 260, valueX: 70, value: term.recipient.name },
    isForeign
      ? { key: "recipientDocument", label: "Identificação:", x: 285, y: 260, valueX: 370, value: term.recipient.document }
      : { key: "recipientDocument", label: "CPF/CNPJ:", x: 322, y: 260, valueX: 370, value: plainDocument(term.recipient.document) },
    { key: "recipientPhone", label: "Fone:", x: 43, y: 270, valueX: 70, value: term.recipient.phone },
  ];
  const yard: readonly FieldRow[] = [
    { key: "yardAddress", label: "Endereço:", x: 30, y: 310, valueX: 70, value: term.yard.addressLine },
    { key: "yardNeighborhood", label: "Bairro:", x: 43, y: 320, valueX: 70, value: term.yard.neighborhood },
    { key: "yardCity", label: "Cidade:", x: 39, y: 330, valueX: 70, value: term.yard.cityState },
  ];

  const observationLayout = chargesLayout && !chargesFitMold ? chargesLayout.observation : null;
  const amountY = 575 + followersDelta;
  const dateY = 590 + followersDelta;
  const declarationY = DECLARATION_FIRST_Y + followersDelta;
  const placeDateY = 700 + followersDelta;
  const signatureLineY = 750 + followersDelta;
  const signatureLabelY = 762 + followersDelta;
  const footnoteY = 800 + followersDelta;
  const movedFollowers: readonly { readonly key: string; readonly y: number }[] = [
    { key: "amount", y: amountY },
    ...(dateLine != null ? [{ key: "date", y: dateY }] : []),
    { key: "declaration", y: declarationY },
    { key: "placeDate", y: placeDateY },
    { key: "signatureLines", y: signatureLineY },
    { key: "signatureLabels", y: signatureLabelY },
    ...(showReceiptFooter ? [{ key: "footnote", y: footnoteY }] : []),
  ];
  const firstOverflowIndex = chargesLayout && !chargesFitMold ? movedFollowers.findIndex((entry) => entry.y > 810) : -1;
  let tailFollowers: typeof movedFollowers = [];
  if (firstOverflowIndex >= 0) {
    const tail = movedFollowers.slice(firstOverflowIndex);
    tailFollowers = tail;
  }
  const tailKeys = new Set(tailFollowers.map((entry) => entry.key));
  const secondPageY = (key: string): number => {
    const firstY = tailFollowers[0]?.y ?? 50;
    const entry = tailFollowers.find((candidate) => candidate.key === key);
    return 50 + (entry?.y ?? firstY) - firstY;
  };

  return (
    <>
    <svg
      viewBox={`0 0 ${TERMO_PAGE_WIDTH_PT} ${TERMO_PAGE_HEIGHT_PT}`}
      width="100%"
      fontFamily={FONT_FAMILY}
      style={{ display: "block", background: SHEET_WHITE, fontKerning: "none" }}
      data-termo-folha=""
      data-termo-page="1"
    >
      <g data-termo-grupo="letterhead">
        <BranchLetterhead
          state={{ status: "idle" }}
          variant="termo"
          resolved={{
            legalName: term.issuer.legalName,
            document: term.issuer.document,
            address: term.letterhead.address,
            phone: term.letterhead.phone,
            email: term.letterhead.email,
            logoUrl,
          }}
        />
      </g>
      <g data-termo-grupo="title">
        {isPrfTitle ? (
          <>
            <Text k="title1" x={80} y={110} size={16} bold>
              TERMO DE LIBERAÇÃO DE VEÍCULO APREENDIDO PELA
            </Text>
            <Text k="title2" x={170} y={130} size={16} bold>
              POLÍCIA RODOVIÁRIA FEDERAL
            </Text>
          </>
        ) : (
          <>
            <Text k="title1" x={70} y={120} size={16} bold>
              TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO
            </Text>
            {isJudicial ? (
              <Text k="subtitle" x={220} y={135} size={10}>
                (Liberado por Ordem Judicial)
              </Text>
            ) : null}
          </>
        )}
      </g>
      <g data-termo-grupo="vehicle">
        <Rule y={150} />
        <Text k="sectionVehicle" x={30} y={165} size={12} bold>
          Dados do Veículo
        </Text>
        {vehicle.map((row) => (
          <Field key={row.key} row={row} />
        ))}
      </g>
      <g data-termo-grupo="recipient">
        <Rule y={230} />
        <Text k="sectionRecipient" x={30} y={245} size={12} bold>
          Responsável pela Retirada do Veículo
        </Text>
        {recipient.map((row) => (
          <Field key={row.key} row={row} />
        ))}
      </g>
      <g data-termo-grupo="yard">
        <Rule y={280} />
        <Text k="sectionYard" x={30} y={295} size={12} bold>
          Dados do Pátio
        </Text>
        {yard.map((row) => (
          <Field key={row.key} row={row} />
        ))}
        <Rule y={340} />
      </g>
      {charges && chargesLayout ? <ChargesTable term={term} layout={chargesLayout} /> : null}
      {showObservation ? (
        <g data-termo-grupo="obs">
          <Text k="obsLabel" x={30} y={observationLayout?.labelY ?? 490} size={8}>
            Obs:
          </Text>
          {(observationLayout?.lines ?? [observation]).map((line, index) => (
            <Text key={`${index}:${line}`} k="obsText" x={30} y={observationLayout?.lineYs[index] ?? 500} size={8}>
              {line}
            </Text>
          ))}
        </g>
      ) : null}
      {!tailKeys.has("amount") ? <g data-termo-grupo="amount">
        <Text k="amount" x={30} y={amountY} size={12} bold={amountBold}>
          {amountText}
        </Text>
      </g> : null}
      {dateLine != null && !tailKeys.has("date") ? (
        <g data-termo-grupo="date">
          <Text k="date" x={30} y={dateY} size={10} bold={amountBold}>
            {dateLine}
          </Text>
        </g>
      ) : null}
      {!tailKeys.has("declaration") ? <g data-termo-grupo="declaration">
        {DECLARATION_LINES.map((line, index) => (
          <Text key={line} k={`declaration${index + 1}`} x={30} y={declarationY + DECLARATION_STEP * index} size={10} wordSpacing={DECLARATION_WORD_SPACING[index]}>
            {line}
          </Text>
        ))}
      </g> : null}
      {!tailKeys.has("placeDate") ? <g data-termo-grupo="placeDate">
        <Text k="placeDate" x={350} y={placeDateY} size={10}>
          {placeDate}
        </Text>
      </g> : null}
      {!tailKeys.has("signatureLines") || !tailKeys.has("signatureLabels") ? <g data-termo-grupo="signatures">
        {!tailKeys.has("signatureLines") ? <><Text k="signatureLineLeft" x={30} y={signatureLineY} size={10}>
          {SIGNATURE_LINE}
        </Text>
        <Text k="signatureLineRight" x={350} y={signatureLineY} size={10}>
          {SIGNATURE_LINE}
        </Text></> : null}
        {!tailKeys.has("signatureLabels") ? <><Text k="signatureLeft" x={70} y={signatureLabelY} size={10}>
          Responsável pela Retirada
        </Text>
        <Text k="signatureRight" x={390} y={signatureLabelY} size={10}>
          Responsável pela Entrega
        </Text></> : null}
      </g> : null}
      {showReceiptFooter && !tailKeys.has("footnote") ? (
        <g data-termo-grupo="footnote">
          <Text k="footnote" x={30} y={footnoteY} size={10}>
            *Documento válido como RECIBO de quitação de débitos.
          </Text>
        </g>
      ) : null}
    </svg>
    {tailFollowers.length > 0 ? (
      <svg
        viewBox={`0 0 ${TERMO_PAGE_WIDTH_PT} ${TERMO_PAGE_HEIGHT_PT}`}
        width="100%"
        fontFamily={FONT_FAMILY}
        style={{ display: "block", background: SHEET_WHITE, fontKerning: "none" }}
        data-termo-folha=""
        data-termo-page="2"
      >
        {tailKeys.has("amount") ? <g data-termo-grupo="amount">
          <Text k="amount" x={30} y={secondPageY("amount")} size={12} bold={amountBold}>
            {amountText}
          </Text>
        </g> : null}
        {dateLine != null && tailKeys.has("date") ? <g data-termo-grupo="date">
          <Text k="date" x={30} y={secondPageY("date")} size={10} bold={amountBold}>{dateLine}</Text>
        </g> : null}
        {tailKeys.has("declaration") ? <g data-termo-grupo="declaration">
          {DECLARATION_LINES.map((line, index) => (
            <Text key={line} k={`declaration${index + 1}`} x={30} y={secondPageY("declaration") + DECLARATION_STEP * index} size={10} wordSpacing={DECLARATION_WORD_SPACING[index]}>{line}</Text>
          ))}
        </g> : null}
        {tailKeys.has("placeDate") ? <g data-termo-grupo="placeDate">
          <Text k="placeDate" x={350} y={secondPageY("placeDate")} size={10}>{placeDate}</Text>
        </g> : null}
        {tailKeys.has("signatureLines") || tailKeys.has("signatureLabels") ? <g data-termo-grupo="signatures">
          {tailKeys.has("signatureLines") ? <>
            <Text k="signatureLineLeft" x={30} y={secondPageY("signatureLines")} size={10}>{SIGNATURE_LINE}</Text>
            <Text k="signatureLineRight" x={350} y={secondPageY("signatureLines")} size={10}>{SIGNATURE_LINE}</Text>
          </> : null}
          {tailKeys.has("signatureLabels") ? <>
            <Text k="signatureLeft" x={70} y={secondPageY("signatureLabels")} size={10}>Responsável pela Retirada</Text>
            <Text k="signatureRight" x={390} y={secondPageY("signatureLabels")} size={10}>Responsável pela Entrega</Text>
          </> : null}
        </g> : null}
        {showReceiptFooter && tailKeys.has("footnote") ? <g data-termo-grupo="footnote">
          <Text k="footnote" x={30} y={secondPageY("footnote")} size={10}>*Documento válido como RECIBO de quitação de débitos.</Text>
        </g> : null}
      </svg>
    ) : null}
    </>
  );
}

export default TermoLiberacaoFolha;
