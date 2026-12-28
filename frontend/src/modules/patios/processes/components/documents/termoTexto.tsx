import { textWidth, wrapWords } from "../../../../../lib/metrica-helvetica";
import { TERMO_TEXT_FILL } from "../../../../registry/branches/components/BranchLetterhead";

// B-LEG-M02-12 — texto corrido dos termos de saída (condutor e oficina): justificado entre as margens do molde. A linha
// com campo em branco e a última do parágrafo ficam como estão (nunca esticadas). O ajuste entra só nos espaços entre
// palavras. Parágrafo longo empurra o que vem abaixo; se a folha não comportar, o passo entre linhas (e, por último, o
// corpo) diminui: cada termo é sempre UMA página.

export const TERMO_MARGIN_X = 30;
export const TERMO_BODY_WIDTH_PT = 535.28;
/** Espaço que não quebra: mantém junto o que não pode ser separado na virada da linha. */
export const NBSP = "\u00a0";
/** Ajuste máximo por espaço (pt); acima disso a linha ficaria esburacada e sai alinhada à esquerda. */
const MAX_WORD_SPACING_PT = 9;

export type TermoLine = { readonly text: string; readonly wordSpacing: number };
export type TermoStep = { readonly size: number; readonly step: number };

/** Do molde (corpo 10, passo 20) ao mais apertado; o layout usa o primeiro que couber na página. */
export const TERMO_STEPS: readonly TermoStep[] = [10, 9, 8, 7].flatMap((size) =>
  Array.from({ length: 21 - (size + 2) }, (_, index) => ({ size, step: 20 - index })),
);

export function justifyParagraph(text: string, size: number, width = TERMO_BODY_WIDTH_PT): readonly TermoLine[] {
  const lines = wrapWords(text, width, size, / +/);
  return lines.map((line, index) => {
    const spaces = line.match(/[ \u00a0]/g)?.length ?? 0;
    if (index === lines.length - 1 || line.includes("_") || spaces === 0) return { text: line, wordSpacing: 0 };
    const wordSpacing = Number(((width - textWidth(line, size)) / spaces).toFixed(3));
    return { text: line, wordSpacing: wordSpacing > MAX_WORD_SPACING_PT ? 0 : wordSpacing };
  });
}

export type TermoParagraph = { readonly y: number; readonly lines: readonly TermoLine[]; readonly size: number; readonly step: number };

export function placeParagraph(text: string, y: number, { size, step }: TermoStep, width = TERMO_BODY_WIDTH_PT): TermoParagraph {
  return { y, lines: justifyParagraph(text, size, width), size, step };
}

/** Linha de base da última linha do parágrafo. */
export function paragraphEnd(paragraph: TermoParagraph): number {
  return paragraph.y + (paragraph.lines.length - 1) * paragraph.step;
}

export function TermoParagraphText({ campo, paragraph }: { readonly campo: string; readonly paragraph: TermoParagraph }) {
  return (
    <g data-paragrafo={campo}>
      {paragraph.lines.map((line, index) => (
        <text
          key={index}
          x={TERMO_MARGIN_X}
          y={paragraph.y + index * paragraph.step}
          fontSize={paragraph.size}
          fontWeight="normal"
          fill={TERMO_TEXT_FILL}
          wordSpacing={line.wordSpacing || undefined}
          data-linha={index + 1}
          xmlSpace="preserve"
        >
          {line.text}
        </text>
      ))}
    </g>
  );
}

/** Data por extenso na norma culta: mês em minúscula e o primeiro dia como ordinal ("1º de janeiro de 2027"). */
export function termoDate(issuedDateLong: string): string {
  return issuedDateLong.toLocaleLowerCase("pt-BR").replace(/^1 de /, "1º de ");
}

/** Partes de um endereço ou nome composto, sem vírgula solta quando uma delas não existe. */
export function joinParts(...parts: readonly string[]): string {
  return parts.map((part) => part.trim()).filter(Boolean).join(", ");
}
