// Largura dos textos impressos em Helvetica (e nas fontes de mesma métrica: Arial, Liberation Sans). Serve às folhas
// desenhadas em pt (SVG da página A4), onde a quebra de linha e o ajuste ao papel são calculados aqui, não pelo navegador.

const HELVETICA_WIDTHS: Readonly<Record<string, number>> = {
  " ": 278, "!": 278, '"': 355, "#": 556, "$": 556, "%": 889, "&": 667, "'": 191,
  "(": 333, ")": 333, "*": 389, "+": 584, ",": 278, "-": 333, ".": 278, "/": 278,
  "0": 556, "1": 556, "2": 556, "3": 556, "4": 556, "5": 556, "6": 556, "7": 556, "8": 556, "9": 556,
  ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833,
  n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  "\u00a0": 278, "º": 365, "ª": 370, "–": 556, "—": 1000,
};

const HELVETICA_BOLD_WIDTHS: Readonly<Record<string, number>> = {
  ...HELVETICA_WIDTHS,
  A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889,
  n: 611, o: 611, p: 611, q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500,
};

const ACCENT_BASE: Readonly<Record<string, string>> = {
  Á: "A", À: "A", Â: "A", Ã: "A", Ä: "A", á: "a", à: "a", â: "a", ã: "a", ä: "a",
  É: "E", È: "E", Ê: "E", Ë: "E", é: "e", è: "e", ê: "e", ë: "e",
  Í: "I", Ì: "I", Î: "I", Ï: "I", í: "i", ì: "i", î: "i", ï: "i",
  Ó: "O", Ò: "O", Ô: "O", Õ: "O", Ö: "O", ó: "o", ò: "o", ô: "o", õ: "o", ö: "o",
  Ú: "U", Ù: "U", Û: "U", Ü: "U", ú: "u", ù: "u", û: "u", ü: "u", Ç: "C", ç: "c",
};

/** Largura do texto, em pt. */
export function textWidth(text: string, fontSize: number, bold = false): number {
  const widths = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let units = 0;
  for (const raw of text) {
    const char = ACCENT_BASE[raw] ?? raw;
    units += widths[char] ?? 556;
  }
  return (units * fontSize) / 1000;
}

function splitLongToken(token: string, maxWidth: number, fontSize: number): string[] {
  if (!token) return [""];
  const lines: string[] = [];
  let line = "";
  for (const char of token) {
    if (line && textWidth(line + char, fontSize) > maxWidth) {
      lines.push(line);
      line = char;
    } else {
      line += char;
    }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

/** Quebra em linhas que cabem em `maxWidth`. `separator` diz onde a linha pode quebrar; o padrão é qualquer espaço. */
export function wrapWords(value: string, maxWidth: number, fontSize: number, separator: RegExp = /\s+/): string[] {
  const text = value.trim();
  if (!text) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(separator)) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, fontSize) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    const pieces = splitLongToken(word, maxWidth, fontSize);
    lines.push(...pieces.slice(0, -1));
    line = pieces.at(-1) ?? "";
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
