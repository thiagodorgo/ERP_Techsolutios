// Gerador com semente para a máscara de cartão. Dígitos verificadores próprios, sem importar nada de src/.
// Nenhum número real: tudo sai do sorteio.
export type Rng = () => number;

export function seeded(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (rng: Rng, min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
export const pick = <T>(rng: Rng, list: readonly T[]): T => list[int(rng, 0, list.length - 1)]!;
export const digits = (rng: Rng, size: number) => Array.from({ length: size }, () => int(rng, 0, 9)).join("");
const two = (value: number) => String(value).padStart(2, "0");

export function luhnValid(value: string): boolean {
  let sum = 0;
  [...value].reverse().forEach((ch, i) => {
    const doubled = Number(ch) * (i % 2 === 1 ? 2 : 1);
    sum += Math.floor(doubled / 10) + (doubled % 10);
  });
  return sum % 10 === 0;
}

const BRANDS: ReadonlyArray<readonly [string, number]> = [
  ["4", 16], ["4", 13], ["4", 19], ["51", 16], ["55", 16], ["2221", 16], ["2720", 16], ["2500", 16], ["34", 15], ["37", 15],
  ["300", 14], ["36", 14], ["38", 14], ["6011", 16], ["65", 16], ["62", 16], ["62", 19], ["3528", 16], ["3589", 16],
  ["5067", 16], ["636368", 16], ["606282", 16], ["6304", 16], ["5018", 13], ["2202", 16],
];

export function card(rng: Rng): string {
  const [prefix, length] = pick(rng, BRANDS);
  const body = prefix + digits(rng, length - prefix.length - 1);
  return body + [..."0123456789"].find((check) => luhnValid(body + check))!;
}

const PRINTED: Readonly<Record<number, readonly (readonly number[])[]>> = {
  14: [[4, 6, 4]], 15: [[4, 6, 5]], 16: [[4, 4, 4, 4]], 19: [[4, 4, 4, 4, 3]],
};

export function printedGroups(rng: Rng, number: string): string[] {
  const shapes = PRINTED[number.length];
  if (!shapes || rng() < 0.3) return [number];
  let at = 0;
  return pick(rng, shapes).map((size) => number.slice(at, (at += size)));
}

function mod11(value: string, maxWeight: number): number {
  let sum = 0;
  [...value].reverse().forEach((ch, i) => { sum += Number(ch) * (2 + (i % (maxWeight - 1))); });
  return sum % 11 < 2 ? 0 : 11 - (sum % 11);
}

/** CNPJ de filial abaixo de 100 com os dois verificadores certos. */
export function isCompanyNumber(value: string): boolean {
  if (!/^\d{8}00\d{4}$/.test(value)) return false;
  const first = mod11(value.slice(0, 12), 9);
  return value.slice(12) === `${first}${mod11(value.slice(0, 12) + first, 9)}`;
}

const DDD = ["11", "19", "21", "27", "31", "34", "41", "47", "51", "54", "61", "67", "71", "79", "81", "86", "91", "99"];
const date = (rng: Rng) => `${two(int(rng, 1, 28))}/${two(int(rng, 1, 12))}/${int(rng, 1990, 2035)}`;
const money = (rng: Rng) => {
  const whole = String(int(rng, 0, 9_999_999)).replace(/\B(?=(\d{3})+$)/g, ".");
  return `${whole},${two(int(rng, 0, 99))}`;
};
const phone = (rng: Rng) => {
  const ddd = pick(rng, DDD);
  const mobile = rng() < 0.5;
  const head = mobile ? `9${digits(rng, 4)}` : `${int(rng, 2, 5)}${digits(rng, 3)}`;
  const number = pick(rng, [`${head}-${digits(rng, 4)}`, `${head} ${digits(rng, 4)}`, `${head}${digits(rng, 4)}`]);
  return pick(rng, [`(${ddd}) ${number}`, `${ddd} ${number}`, `+55 ${ddd} ${number}`]);
};
const cpf = (rng: Rng) => {
  const base = digits(rng, 9);
  const first = mod11(base, 11);
  return base + first + mod11(base + first, 12);
};
const cnpj = (rng: Rng) => {
  const base = `${digits(rng, 8)}00${two(int(rng, 1, 99))}`;
  const first = mod11(base, 9);
  return base + first + mod11(base + first, 9);
};
const invoiceKey = (rng: Rng) => {
  const base = `${pick(rng, ["35", "41", "42", "43", "51", "52", "31", "23"])}${two(int(rng, 20, 29))}${two(int(rng, 1, 12))}${cnpj(rng)}${pick(rng, ["55", "57", "65"])}${digits(rng, 21)}`;
  return base + mod11(base, 9);
};
const LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ";
const letters = (rng: Rng, size: number) => Array.from({ length: size }, () => pick(rng, [...LETTERS])).join("");

/** Um gerador por tipo de dado legítimo. */
export const LEGITIMATE: Readonly<Record<string, (rng: Rng) => string>> = {
  "processo judicial": (rng) => `${digits(rng, 7)}-${digits(rng, 2)}.${int(rng, 1990, 2035)}.${int(rng, 1, 9)}.${digits(rng, 2)}.${digits(rng, 4)}`,
  "linha digitável do boleto": (rng) => {
    const parts = [5, 5, 5, 6, 5, 6, 1, 14].map((size) => digits(rng, size));
    return `${parts[0]}.${parts[1]} ${parts[2]}.${parts[3]} ${parts[4]}.${parts[5]} ${parts[6]} ${parts[7]}`;
  },
  "linha digitável do boleto sem pontos": (rng) => [10, 11, 11, 1, 14].map((size) => digits(rng, size)).join(" "),
  "linha digitável de tributo": (rng) => {
    const block = () => `${digits(rng, 11)}${pick(rng, ["-", " "])}${digits(rng, 1)}`;
    return rng() < 0.5 ? [block(), block(), block(), block()].join(" ") : [12, 12, 12, 12].map((size) => digits(rng, size)).join(" ");
  },
  "boleto corrido": (rng) => digits(rng, pick(rng, [44, 47, 48])),
  "telefone com DDD": phone,
  "dois telefones": (rng) => `${phone(rng)}${pick(rng, [" ", ", ", " / ", "\n", " e "])}${phone(rng)}`,
  "dois telefones com um DDD": (rng) => {
    const line = () => `${int(rng, 2, 5)}${digits(rng, 3)}-${digits(rng, 4)}`;
    return rng() < 0.5 ? `(${pick(rng, DDD)}) ${line()}${pick(rng, [" / ", ", ", " "])}${line()}` : `${pick(rng, DDD)} ${line()} / ${line()}`;
  },
  "data": date,
  "duas datas": (rng) => `${date(rng)}${pick(rng, [" ", " - ", " a ", ", "])}${date(rng)}`,
  "datas corridas": (rng) => `${date(rng).replaceAll("/", "")} ${date(rng).replaceAll("/", "")}`,
  "data e hora": (rng) => `${date(rng)} ${two(int(rng, 0, 23))}:${two(int(rng, 0, 59))}:${two(int(rng, 0, 59))}`,
  "data e valor": (rng) => `${date(rng)} ${rng() < 0.5 ? "R$ " : ""}${money(rng)}`,
  "valores": (rng) => `R$ ${money(rng)} ${money(rng)} ${money(rng)}`,
  "CPF": (rng) => { const n = cpf(rng); return rng() < 0.5 ? n : `${n.slice(0, 3)}.${n.slice(3, 6)}.${n.slice(6, 9)}-${n.slice(9)}`; },
  "CNPJ corrido": cnpj,
  "CNPJ": (rng) => { const n = cnpj(rng); return `${n.slice(0, 2)}.${n.slice(2, 5)}.${n.slice(5, 8)}/${n.slice(8, 12)}-${n.slice(12)}`; },
  "CPF com espaços e número ao lado": (rng) => `${cpf(rng).replace(/(...)(...)(...)(..)/, "$1 $2 $3 $4")} ${digits(rng, int(rng, 2, 5))}`,
  "CNPJ com espaços": (rng) => cnpj(rng).replace(/(..)(...)(...)(....)(..)/, "$1 $2 $3 $4 $5"),
  "chassi": (rng) => `${pick(rng, ["9BW", "9BD", "93Y", "8AP", "9C2"])}${letters(rng, 2)}${digits(rng, 2)}${letters(rng, 1)}${digits(rng, 9)}`,
  "chassi com 14 dígitos no fim": (rng) => `9BR${pick(rng, ["30", "36", "38", "39"])}${digits(rng, 12)}`,
  "renavam": (rng) => digits(rng, 11),
  "renavam, telefone e data": (rng) => `${digits(rng, 11)} ${phone(rng)} ${date(rng)}`,
  "chave de nota corrida": invoiceKey,
  "chave de nota em grupos": (rng) => invoiceKey(rng).match(/.{4}/g)!.join(" "),
  "placa e telefone": (rng) => `${letters(rng, 3)}${int(rng, 0, 9)}${letters(rng, 1)}${digits(rng, 2)} ${phone(rng)}`,
  "identificador interno": (rng) => {
    const hex = (size: number) => Array.from({ length: size }, () => pick(rng, [..."0123456789abcdef"])).join("");
    return [hex(8), hex(4), `4${hex(3)}`, `a${hex(3)}`, hex(12)].join("-");
  },
};
