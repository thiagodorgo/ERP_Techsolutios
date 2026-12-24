// B-LEG-M03-04c — valor em reais por extenso, para o recibo de quitação. Função pura sobre o texto decimal que o servidor
// manda ("1234.56"): nada passa por número de ponto flutuante, então o extenso nunca discorda dos algarismos.

const UNITS = ["", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"] as const;
const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"] as const;
const HUNDREDS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"] as const;
const SCALES = [null, ["mil", "mil"], ["milhão", "milhões"], ["bilhão", "bilhões"], ["trilhão", "trilhões"]] as const;

/** Três algarismos ("000" a "999") por extenso; "000" → "". */
function groupInWords(group: string): string {
  if (group === "100") return "cem";
  const hundred = HUNDREDS[Number(group[0])];
  const rest = Number(group.slice(1));
  const tens = rest < 20 ? UNITS[rest] : [TENS[Number(group[1])], UNITS[Number(group[2])]].filter(Boolean).join(" e ");
  return [hundred, tens].filter(Boolean).join(" e ");
}

function integerInWords(digits: string): string {
  const padded = digits.padStart(Math.ceil(digits.length / 3) * 3, "0");
  const groups = padded.match(/\d{3}/g) ?? [];
  const parts: { readonly group: string; readonly words: string }[] = [];
  groups.forEach((group, index) => {
    if (group === "000") return;
    const scale = SCALES[groups.length - 1 - index];
    if (!scale) parts.push({ group, words: groupInWords(group) });
    else if (scale[0] === "mil") parts.push({ group, words: group === "001" ? "mil" : `${groupInWords(group)} mil` });
    else parts.push({ group, words: `${groupInWords(group)} ${group === "001" ? scale[0] : scale[1]}` });
  });
  return parts.reduce((text, part, index) => {
    if (index === 0) return part.words;
    // "mil e cem", "mil e dez", mas "mil duzentos e trinta": o "e" só antes do último grupo redondo ou menor que cem.
    const joined = index === parts.length - 1 && (part.group.startsWith("0") || part.group.endsWith("00"));
    return `${text}${joined ? " e " : " "}${part.words}`;
  }, "");
}

/** "1234.56" → "mil duzentos e trinta e quatro reais e cinquenta e seis centavos". Fora do formato, `null`. */
export function valorPorExtenso(amount: string): string | null {
  const match = /^0*(\d{1,15})\.(\d{2})$/.exec(amount);
  if (!match) return null;
  const [, integer, cents] = match;
  const reais = integerInWords(integer);
  const centavos = groupInWords(`0${cents}`);
  const reaisText = !reais ? "" : integer === "1" ? "um real" : `${reais} ${/^[1-9]\d*0{6}$/.test(integer) ? "de reais" : "reais"}`;
  const centavosText = !centavos ? "" : cents === "01" ? "um centavo" : `${centavos} centavos`;
  return [reaisText, centavosText].filter(Boolean).join(" e ") || "zero reais";
}
