// Máscara de número de cartão em TEXTO LIVRE. É a única do sistema: comentário de cobrança (gravar e ler), observação
// do termo de liberação, observação da quitação, nome do pagador e conferência do período faturado.
//
// PROPRIEDADE: todo número de cartão (13 a 19 dígitos, prefixo e tamanho de bandeira real, dígito verificador válido)
// sai com no máximo os 4 últimos dígitos, e nenhum outro dado muda um caractere. Nunca recusa o texto.
//
// COMO LÊ. O texto é normalizado só para LEITURA (NFKC, dígito de qualquer alfabeto, caractere invisível ignorado), com
// o mapa de volta à posição original. Ele vira uma cadeia de GRUPOS de dígitos e separadores; letra quebra a cadeia. O
// candidato é sempre feito de grupos INTEIROS e vizinhos: nenhum grupo é cortado no meio.
//
// QUEM VENCE quando dois formatos disputam os mesmos grupos:
//   1. formato FORTE (processo judicial, linha digitável, chave de nota, CNPJ, lista de telefones, numeração seguida)
//      vence o cartão;
//   2. cartão no formato IMPRESSO (4-4-4-4, 4-6-5, 4-6-4, 4-4-4-4-3 ou corrido) vence telefone, data, valor e CPF: um
//      "11" solto antes do cartão não pode transformar o começo dele em telefone;
//   3. telefone com DDD, data corrida, CPF e CNPJ em grupos vencem o cartão em agrupamento LIVRE (8-8, dígito a
//      dígito…). Este só vale com o mesmo separador do começo ao fim, o que já deixa de fora data com hora, valor em
//      reais, linha digitável de tributo e qualquer sequência de números soltos com pontuação variada.
// Candidatos que se cruzam são todos mascarados: o cartão verdadeiro está entre eles e nunca sobra mais que o final.

type Group = { readonly digits: string; readonly at: readonly number[] };
type Chain = { readonly groups: readonly Group[]; readonly gaps: readonly string[] };
type Span = readonly [from: number, to: number]; // grupos, inclusive nas duas pontas

const IGNORABLE = /[\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}]/u;
const DECIMAL = /\p{Nd}/u;

// Os dígitos decimais do Unicode vêm em blocos de dez, na ordem.
function decimalValue(ch: string): string {
  if (ch >= "0" && ch <= "9") return ch;
  const code = ch.codePointAt(0)!;
  let start = code;
  while (DECIMAL.test(String.fromCodePoint(start - 1))) start -= 1;
  return String((code - start) % 10);
}

function readingOf(ch: string): string {
  if (ch >= " " && ch <= "~") return ch;
  if (/\s/u.test(ch)) return " ";
  if (/\p{L}/u.test(ch)) return "a";
  return [...ch.normalize("NFKC")].map((part) => (DECIMAL.test(part) ? decimalValue(part) : part)).join("").replace("\u2010", "-");
}

// Trecho já mascarado não é separador: o final de um cartão não se junta ao número seguinte.
function breaksChain(gap: string): boolean {
  return /\p{L}/u.test(gap) || /[*•]{3}/u.test(gap.replace(/ /g, ""));
}

// `ignorableSplits`: o caractere invisível ora some ("41" + invisível + "11" é um grupo só), ora separa um número do vizinho. O
// texto não diz qual é o caso; quando há invisível, as duas leituras valem.
function readChains(chars: readonly string[], ignorableSplits: boolean): Chain[] {
  const chains: Chain[] = [];
  let groups: Group[] = [];
  let gaps: string[] = [];
  let digits = "";
  let at: number[] = [];
  let gap = "";
  const closeGroup = () => {
    if (digits) groups.push({ digits, at });
    digits = "";
    at = [];
  };
  const closeChain = () => {
    if (groups.length > 0) chains.push({ groups, gaps });
    groups = [];
    gaps = [];
  };
  chars.forEach((ch, index) => {
    const ignorable = ch > "~" && IGNORABLE.test(ch);
    if (ignorable && !ignorableSplits) return;
    for (const part of ignorable ? " " : readingOf(ch)) {
      if (part >= "0" && part <= "9") {
        if (!digits && groups.length > 0) {
          if (breaksChain(gap)) closeChain();
          else gaps.push(gap);
        }
        gap = "";
        digits += part;
        at.push(index);
      } else {
        closeGroup();
        gap += part;
      }
    }
  });
  closeGroup();
  closeChain();
  return chains;
}

// ── O que é um número de cartão ───────────────────────────────────────────────────────────────────────────────

function luhnOk(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const value = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? value : value > 4 ? value * 2 - 9 : value * 2;
  }
  return sum % 10 === 0;
}

const LONG = [16, 17, 18, 19];
const BRANDS: ReadonlyArray<readonly [prefix: RegExp, lengths: readonly number[]]> = [
  [/^4/, [13, 16, 19]], // Visa (e Elo/Hipercard que começam por 4)
  [/^(?:5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/, [16]], // Mastercard
  [/^3[47]/, [15]], // American Express
  [/^(?:30[0-5]|3095|3[689])/, [14, ...LONG]], // Diners, Hipercard 384
  [/^35(?:2[89]|[3-8])/, LONG], // JCB
  [/^(?:60|62|63|64|65|67)/, LONG], // Discover, UnionPay, Elo, Hipercard, Maestro
  [/^(?:50|5[6-8]|6304|6390|67)/, [13, 14, 15, ...LONG]], // Maestro, Elo 50, Aura
  [/^220[0-4]/, LONG], // Mir
];

function isCardNumber(digits: string): boolean {
  return BRANDS.some(([prefix, lengths]) => lengths.includes(digits.length) && prefix.test(digits)) && luhnOk(digits);
}

const PRINTED_SHAPE = /^(?:1[3-9]|4-4-4-4(?:-[123])?|4-6-[45])$/;
const FREE_GROUP_MAX = 9; // 10 e 11 dígitos são telefone, CPF ou Renavam; 12 e 6-10 entram pela lista abaixo.
const FREE_SHAPE_EXTRA = /^(?:4-12|12-4|6-10|6-12|6-13)$/;

// ── O que tem formato próprio ─────────────────────────────────────────────────────────────────────────────────

const S = "[ ./-]{1,3}";
const DDD = "(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])";
const whole = (source: string) => new RegExp(`(?<!\\d)(?:${source})(?!\\d)`, "g");

const COURT_CASE = whole(`\\d{7}${S}\\d{2}${S}\\d{4}${S}\\d${S}\\d{2}${S}\\d{4}`);
const BANK_SLIP = whole(`(?:\\d{5}${S}\\d{5}${S}\\d{5}${S}\\d{6}${S}\\d{5}${S}\\d{6}|\\d{10}${S}\\d{11}${S}\\d{11})${S}\\d${S}\\d{14}`);
const TAX_SLIP = whole(`\\d{12}(?:${S}\\d{12}){3}`);
// Dois telefones com um DDD só: "(11) 4123-4567 / 4123-4568". Sem parênteses, só com barra, vírgula ou ponto e vírgula.
const LIST = " ?[/,;|] ?";
// Se o último "telefone" continua em mais um grupo, com o mesmo separador, ele é o começo de um cartão.
const LINE = "(?:9\\d{4}|[2-5]\\d{3})";
const PHONE_LIST = whole(
  `${DDD}\\) ?${LINE}-\\d{4}(?:(?: |${LIST})${LINE}-\\d{4}(?!-?\\d))+|${DDD}\\) ?${LINE} \\d{4}(?:${LIST}${LINE} \\d{4}(?! ?\\d))+` +
  `|${DDD} ${LINE}-\\d{4}(?:${LIST}${LINE}-\\d{4}(?!-?\\d))+`,
);
const PHONE = whole(`(?:55[ .(-]{1,3})?0?${DDD}[) ./-]{1,3}(?:(?:9[ .]?\\d{4}|[2-5]\\d{3})[ .-]{1,3}\\d{4}(?![.-]\\d)|9\\d{8}|[2-5]\\d{7})`);
const SOLID_DATE = whole("(?:0[1-9]|[12]\\d|3[01])(?:0[1-9]|1[0-2])(?:19|20)\\d{2}");
const TAX_ID = whole(`\\d{3}${S}\\d{3}${S}\\d{3}${S}\\d{2}|\\d{2}${S}\\d{3}${S}\\d{3}${S}\\d{4}${S}\\d{2}`);

const STATE_CODES = new Set("11 12 13 14 15 16 17 21 22 23 24 25 26 27 28 29 31 32 33 35 41 42 43 50 51 52 53".split(" "));

// Onze grupos de quatro também cabem em dois cartões e sobra: só é chave de nota com UF, mês, modelo e verificador certos.
function isInvoiceKey(key: string): boolean {
  let sum = 0;
  for (let i = 0; i < 43; i += 1) sum += Number(key[42 - i]) * (2 + (i % 8));
  const check = sum % 11 < 2 ? 0 : 11 - (sum % 11);
  return STATE_CODES.has(key.slice(0, 2)) && /^(?:0[1-9]|1[0-2])$/.test(key.slice(4, 6)) &&
    /^(?:55|57|58|59|62|63|65|66|67)$/.test(key.slice(20, 22)) && check === Number(key[43]);
}

// CPF (11 dígitos) ou CNPJ (14) com os dois verificadores certos.
function isTaxId(digits: string): boolean {
  const weights = digits.length === 14 ? 8 : 10;
  return [digits.length - 2, digits.length - 1].every((size) => {
    let sum = 0;
    for (let i = 0; i < size; i += 1) sum += Number(digits[size - 1 - i]) * (2 + (i % weights));
    return (sum % 11 < 2 ? 0 : 11 - (sum % 11)) === Number(digits[size]);
  });
}

// CNPJ corrido tem o tamanho do Diners: só vale com filial abaixo de 100.
const isSolidCompanyNumber = (digits: string) => /^\d{8}00\d{4}$/.test(digits) && isTaxId(digits);

// Lacres, fichas e recibos anotados em sequência: "4512 4513 4514 4515".
function isRunningCount(groups: readonly Group[]): boolean {
  return groups.length > 3 && groups.every((group, i) => i === 0 || Number(group.digits) === Number(groups[i - 1]!.digits) + 1);
}

// Um separador só dentro da chave, e da esquerda para a direita, sem sobrepor: o cartão ao lado não entra na conta.
function invoiceKeysIn({ groups, gaps }: Chain): Span[] {
  const keys: Span[] = [];
  for (let i = 0; i + 11 <= groups.length; i += 1) {
    const fours = groups.slice(i, i + 11).map((group) => group.digits);
    if (!fours.every((four) => four.length === 4) || new Set(gaps.slice(i, i + 10)).size > 1 || !isInvoiceKey(fours.join(""))) continue;
    keys.push([i, i + 10]);
    i += 10;
  }
  return keys;
}

function spansOf(chain: Chain): { readonly strong: Span[]; readonly weak: Span[] } {
  let text = "";
  const startAt = new Map<number, number>();
  const endAt = new Map<number, number>();
  chain.groups.forEach((group, i) => {
    startAt.set(text.length, i);
    text += group.digits;
    endAt.set(text.length, i);
    text += chain.gaps[i] ?? "";
  });
  const find = (pattern: RegExp, accept: (match: string) => boolean = () => true): Span[] =>
    [...text.matchAll(pattern)].flatMap((match): Span[] => {
      const from = startAt.get(match.index);
      const to = endAt.get(match.index + match[0].length);
      return from !== undefined && to !== undefined && accept(match[0]) ? [[from, to]] : [];
    });
  return {
    strong: [
      ...find(COURT_CASE), ...find(BANK_SLIP), ...find(TAX_SLIP), ...find(PHONE_LIST),
      ...chain.groups.flatMap((group, i): Span[] => (isSolidCompanyNumber(group.digits) ? [[i, i]] : [])),
      ...invoiceKeysIn(chain),
    ],
    weak: [...find(PHONE), ...find(SOLID_DATE), ...find(TAX_ID, (match) => isTaxId(match.replace(/\D/g, "")))],
  };
}

// ── Os candidatos ─────────────────────────────────────────────────────────────────────────────────────────────

const overlaps = (a: Span, b: Span) => a[0] <= b[1] && b[0] <= a[1];
const contains = (outer: Span, inner: Span) => outer[0] <= inner[0] && inner[1] <= outer[1];

function isFreeShape(sizes: readonly number[], gaps: readonly string[]): boolean {
  const separators = new Set(gaps.map((gap) => gap.replace(/ +/g, " ").replace(/^ (?=.)|(?<=.) $/g, "")));
  return separators.size === 1 && (sizes.every((size) => size <= FREE_GROUP_MAX) || FREE_SHAPE_EXTRA.test(sizes.join("-")));
}

function cardsIn(chain: Chain): Span[] {
  const printed: Span[] = [];
  const free: Span[] = [];
  chain.groups.forEach((_, from) => {
    let digits = "";
    for (let to = from; to < chain.groups.length; to += 1) {
      digits += chain.groups[to]!.digits;
      if (digits.length > 19) break;
      if (!isCardNumber(digits)) continue;
      const groups = chain.groups.slice(from, to + 1);
      if (isRunningCount(groups)) continue;
      const sizes = groups.map((group) => group.digits.length);
      if (PRINTED_SHAPE.test(sizes.join("-"))) printed.push([from, to]);
      else if (isFreeShape(sizes, chain.gaps.slice(from, to))) free.push([from, to]);
    }
  });
  if (printed.length + free.length === 0) return [];
  const { strong, weak } = spansOf(chain);
  const cards = printed.filter((card) => !strong.some((span) => overlaps(span, card)));
  // O agrupamento livre que só acrescenta um número vizinho a um cartão impresso não é outro cartão.
  return [...cards, ...free.filter((card) => ![...strong, ...weak].some((span) => overlaps(span, card)) &&
    !cards.some((inner) => contains(card, inner)))];
}

// ── Identificadores com letra ou do próprio processo ──────────────────────────────────────────────────────────

const UUID = /(?<![\p{L}\p{N}])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\p{L}\p{N}])/giu;
const VIN = /(?<![\p{L}\p{N}])[A-HJ-NPR-Z0-9]{17}(?![\p{L}\p{N}])/giu;

// Chassi tem letra NO MEIO; letra só nas pontas é um número com rótulo colado ("X4111…X").
const isVin = (value: string) => /[0-9][A-Z]+[0-9]/i.test(value);

// Trechos (em caracteres) que nenhum cartão atravessa: identificador interno e chassi, em qualquer parte; os do próprio
// processo, só quando o número inteiro está dentro deles (um pedaço igual à placa não protege um cartão).
function identifiersIn(input: string, own: readonly string[]): (number: Span) => boolean {
  const charAt: number[] = []; // posição UTF-16 → posição em caracteres
  [...input].forEach((ch, index) => { for (let unit = 0; unit < ch.length; unit += 1) charAt.push(index); });
  const span = (at: number, value: string): Span => [charAt[at]!, charAt[at + value.length - 1]!];
  const shaped = [
    ...[...input.matchAll(UUID)].map((match) => span(match.index, match[0])),
    ...[...input.matchAll(VIN)].filter((match) => isVin(match[0])).map((match) => span(match.index, match[0])),
  ];
  const known: Span[] = [];
  for (const value of new Set(own)) {
    if (!value) continue;
    for (let at = input.indexOf(value); at >= 0; at = input.indexOf(value, at + 1)) {
      const end = at + value.length;
      const free = !/[\p{L}\p{N}][./,-]?$/u.test(input.slice(Math.max(0, at - 3), at)) && !/^[./,-]?[\p{L}\p{N}]/u.test(input.slice(end, end + 3));
      if (free) known.push(span(at, value));
    }
  }
  return (number) => shaped.some((range) => overlaps(range, number)) || known.some((range) => contains(range, number));
}

/**
 * Troca por `*` os dígitos de cada número de cartão, menos os 4 últimos; separadores e o resto do texto ficam.
 * `ownIdentifiers`: identificadores do próprio processo lidos no servidor (nunca do pedido), que ficam como estão.
 */
export function maskRawPanInFreeText(input: string | undefined, ownIdentifiers: readonly string[] = []): string | undefined {
  if (typeof input !== "string" || input.length === 0) return input;
  const chars = [...input];
  const chains = readChains(chars, false);
  if (chars.some((ch) => ch > "~" && IGNORABLE.test(ch))) chains.push(...readChains(chars, true));
  const hidden = new Set<number>();
  let isIdentifier: ((number: Span) => boolean) | undefined;
  for (const chain of chains) {
    for (const [from, to] of cardsIn(chain)) {
      const at = chain.groups.slice(from, to + 1).flatMap((group) => group.at);
      isIdentifier ??= identifiersIn(input, ownIdentifiers);
      if (isIdentifier([at[0]!, at[at.length - 1]!])) continue;
      for (const index of at.slice(0, -4)) hidden.add(index);
    }
  }
  return hidden.size === 0 ? input : chars.map((ch, index) => (hidden.has(index) ? "*" : ch)).join("");
}
