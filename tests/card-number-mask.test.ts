// A máscara de cartão em texto livre, pela propriedade: todo cartão sai com no máximo os 4 últimos dígitos e nenhum
// outro dado muda um caractere. Só números públicos de teste ou sorteados com semente fixa.
import assert from "node:assert/strict";
import test from "node:test";

import { maskRawPanInFreeText as mask } from "../src/modules/charging/card-number-mask.js";
import { maskRawPanInFreeText as maskFromBoundaries } from "../src/modules/charging/m03-payment-boundaries.js";
import { card, digits, int, isCompanyNumber, LEGITIMATE, luhnValid, pick, printedGroups, seeded } from "./helpers/card-number-samples.js";

const DRAWS = 5000;
const SEPARATORS: Readonly<Record<string, string>> = {
  "espaço": " ", "dois espaços": "  ", "ponto": ".", "hífen": "-", "hífen com espaços": " - ", "LF": "\n", "CRLF": "\r\n", "tabulação": "\t",
  "NBSP": "\u00a0", "travessão": "\u2014", "meia-risca": "\u2013", "barra": "/", "sublinhado": "_", "vírgula": ",", "dois-pontos": ":",
  "ponto e vírgula": ";", "barra vertical": "|", "invisível": "\u200b", "emoji": "\u{1f4b3}", "asterisco": "*",
};
const joined = (groups: readonly string[], separator: string) => groups.join(separator);
const fours = (value: string) => value.match(/.{1,4}/g)!;
const stars = (groups: readonly string[], separator: string) => {
  let left = groups.join("").length - 4;
  return groups.map((group) => [...group].map((ch) => (left-- > 0 ? "*" : ch)).join("")).join(separator);
};

test("há uma máscara só: a fronteira de pagamento exporta a mesma função", () => {
  assert.equal(maskFromBoundaries, mask);
});

for (const [name, separator] of Object.entries(SEPARATORS)) {
  test(`G1: cartão impresso com ${name} entre os grupos`, () => {
    for (const number of ["4111111111111111", "5555555555554444", "4000000000000000006"]) {
      const groups = fours(number);
      assert.equal(mask(joined(groups, separator)), stars(groups, separator));
    }
    assert.equal(mask(joined(["3782", "822463", "10005"], separator)), stars(["3782", "822463", "10005"], separator));
    assert.equal(mask(joined(["3056", "930902", "5904"], separator)), stars(["3056", "930902", "5904"], separator));
  });
}

test("G1b: dígitos de outros alfabetos", () => {
  // largura total, arábico-índico, persa, devanágari, bengali, tailandês, matemático e shan/pwo (blocos vizinhos)
  for (const zero of [0xff10, 0x0660, 0x06f0, 0x0966, 0x09e6, 0x0e50, 0x1d7ce, 0x1d7e2, 0x116d0, 0x116da]) {
    const groups = fours("4111111111111111").map((group) => [...group].map((d) => String.fromCodePoint(zero + Number(d))).join(""));
    const masked = mask(`a ${groups.join(" ")} b`)!;
    assert.equal(masked, `a **** **** **** ${groups[3]} b`, zero.toString(16));
  }
  assert.equal(mask("4\ufe0f\u20e31\ufe0f\u20e311 1111 1111 1111"), "*\ufe0f\u20e3*\ufe0f\u20e3** **** **** 1111");
});

test("caractere invisível no meio do grupo não conta, e entre um número e o cartão separa", () => {
  assert.equal(mask("41\u200b11 1111 11\u200d11 1111"), "**\u200b** **** **\u200d** 1111");
  assert.equal(mask("41\u200b11-1111-1111-1111"), "**\u200b**-****-****-1111", "o invisível não é um segundo separador");
  assert.equal(mask("4111111\u00ad111111111"), "*******\u00ad*****1111");
  assert.equal(mask("12\u200b4111111111111111\u200b34"), "12\u200b************1111\u200b34");
});

test("G2: número vizinho não desalinha", () => {
  assert.equal(mask("4619 4846 5872 2683 1127"), luhnValid("4619484658722683") ? "**** **** **** 2683 1127" : "4619 **** **** **** 1127");
  assert.equal(mask("11 4111 1111 1111 1111"), "11 **** **** **** 1111");
  assert.equal(mask("(11) 4111 1111 1111 1111"), "(11) **** **** **** 1111");
  assert.equal(mask("4111 1111 1111 1111 12/29 123"), "**** **** **** 1111 12/29 123");
  assert.equal(mask("412 4111111111111111"), "412 ************1111");
  assert.equal(mask("4111 1111 1111 1111 5555 5555 5555 4444"), "**** **** **** 1111 **** **** **** 4444");
  assert.equal(mask("X4111111111111111X"), "X************1111X");
  assert.equal(mask("NR378282246310005"), "NR***********0005", "17 caracteres com letra só na ponta não são chassi");
});

test("agrupamento livre: 8-8, 4-12, dígito a dígito e em pares, com um separador só", () => {
  for (const separator of [" ", "-", ".", "/", "\n", ","]) {
    for (const sizes of [[8, 8], [4, 12], [12, 4], [6, 10], [4, 4, 8], [2, 2, 2, 2, 2, 2, 2, 2], Array<number>(16).fill(1), [1, 3, 3, 3, 3, 3]]) {
      let at = 0;
      const groups = sizes.map((size) => "4111111111111111".slice(at, (at += size)));
      assert.equal(mask(`ref ${joined(groups, separator)} fim`), `ref ${stars(groups, separator)} fim`, `${sizes.join("-")} [${separator}]`);
    }
  }
});

test("nunca corta grupo: número maior que o cartão, prefixo sem bandeira e verificador errado ficam", () => {
  for (const text of [
    "41111111111111111", "99411111111111111199", "4111 1111 1111 1112", "4111111111111112", // tamanho ou verificador
    "9111 1111 1111 1117", "1234567812345670", "10000000002350", // passa no verificador, sem bandeira
    "550e8400-e29b-41d4-a716-446655440000", "", "sem número",
  ]) assert.equal(mask(text), text);
  assert.equal(mask(undefined), undefined);
});

test("G4/G5: os casos do voto ficam idênticos", () => {
  for (const text of [
    "0001234-56.2026.8.26.0100", "Processo nº 0001234-56.2026.8.26.0100, vara 2", "+55 11 99876-5003",
    "11 99876-5003 11 99876-5004", "(11) 4123-4567 / 4123-4568", "25/12/2026 1.234,56", "25/12/2026 26/12/2026", "25122026 26122026",
    "CNPJ 06.841.418/0004-50 25122012 28072013", "R$ 5.880.733,56 17092017 28042028",
    "23793.38128 60007.827136 95000.063305 9 84410000012345", "150.00", "R$ 1.234.567,89", "14/12/2026 23:59:59",
  ]) assert.equal(mask(text), text);
});

// Sorteia até achar um texto cujos dígitos, juntos, passariam por cartão.
function findText(seed: number, build: (rng: ReturnType<typeof seeded>) => string, accept = (all: string) => luhnValid(all)): string {
  const rng = seeded(seed);
  for (;;) {
    const text = build(rng);
    if (accept(text.replace(/\D/g, ""))) return text;
  }
}

test("números soltos: separadores variados no agrupamento livre e palavra entre os números não formam cartão", () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const mixed = findText(seed, (rng) => `auto 4${digits(rng, 3)}/${digits(rng, 3)}-${digits(rng, 2)} ${digits(rng, 7)}`);
    assert.equal(mask(mixed), mixed);
    const words = findText(seed, (rng) => `vaga 4${digits(rng, 3)} fila ${digits(rng, 4)} lote ${digits(rng, 4)} ficha ${digits(rng, 4)}`);
    assert.equal(mask(words), words);
  }
});

test("número ao lado de linha digitável de tributo, de chassi ou de identificador interno não forma cartão com um pedaço deles", () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const slip = findText(seed, (rng) => `4${digits(rng, 3)} ${digits(rng, 12)}`);
    const rng = seeded(seed);
    const taxSlip = `guia ${slip} ${digits(rng, 12)} ${digits(rng, 12)} ${digits(rng, 12)}`;
    assert.equal(mask(taxSlip), taxSlip);
    const tail = findText(seed, (draw) => `4${digits(draw, 7)} ${digits(draw, 8)}`).split(" ");
    const vin = `9BWZA2B1C${tail[0]} ${tail[1]}`;
    assert.equal(mask(vin), vin);
  }
});

test("o número vizinho que só alonga um cartão impresso não é tocado", () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const text = findText(seed, (rng) => `4${digits(rng, 2)} 4111 1111 1111 1111`);
    assert.equal(mask(text), `${text.slice(0, 3)} **** **** **** 1111`);
  }
});

test("onze grupos de quatro sem o verificador da chave de nota não escondem cartão", () => {
  for (let seed = 1; seed <= 30; seed += 1) {
    const rng = seeded(seed);
    const key = LEGITIMATE["chave de nota corrida"]!(rng);
    const broken = `${key.slice(0, 24)}4111111111111111${key.slice(40, 43)}`;
    for (const check of "0123456789") {
      const text = fours(broken + check).join(" ");
      const kept = mask(text) === text;
      if (check === validKeyCheck(broken)) assert.ok(kept, "chave certa fica");
      else assert.ok(!mask(text)!.includes("4111 1111 1111 1111"), text);
    }
  }
});

function validKeyCheck(base: string): string {
  let sum = 0;
  [...base].reverse().forEach((ch, i) => { sum += Number(ch) * (2 + (i % 8)); });
  return String(sum % 11 < 2 ? 0 : 11 - (sum % 11));
}

test("numeração em sequência não é cartão", () => {
  const first = Array.from({ length: 900 }, (_, i) => 4100 + i).find((n) => luhnValid([n, n + 1, n + 2, n + 3].join("")))!;
  const text = `lacres ${[first, first + 1, first + 2, first + 3].join(" ")}`;
  assert.equal(mask(text), text);
});

test("identificador interno só com dígitos nos primeiros grupos fica", () => {
  const rng = seeded(7);
  let seen = 0;
  while (seen < 20) {
    const head = `${pick(rng, ["4", "51", "62"])}${digits(rng, 15)}`.slice(0, 16);
    if (!luhnValid(head)) continue;
    seen += 1;
    const id = `${head.slice(0, 8)}-${head.slice(8, 12)}-${head.slice(12)}-a716-446655440000`;
    assert.equal(mask(id), id);
  }
});

test("identificador do próprio processo fica só por inteiro", () => {
  const own = ["4111111111111111", "ABC1D23", "4111"];
  assert.equal(mask("motor 4111111111111111.", own), "motor 4111111111111111.");
  assert.equal(mask("💳 motor 4111111111111111", own), "💳 motor 4111111111111111");
  assert.equal(mask("4111111111111111.003", own), "************1111.003");
  assert.equal(mask("X4111111111111111X", own), "X************1111X");
  assert.equal(mask("4111 1111 1111 1111", own), "**** **** **** 1111", "um pedaço igual a um identificador não protege o cartão");
});

test("mascarar de novo não muda nada", () => {
  const rng = seeded(11);
  for (let i = 0; i < 1000; i += 1) {
    const once = mask(`${digits(rng, int(rng, 1, 4))} ${printedGroups(rng, card(rng)).join(" ")} ${digits(rng, int(rng, 1, 4))} ${digits(rng, 4)}`)!;
    assert.equal(mask(once), once);
  }
});

// Sobra do cartão: quantos dígitos dele continuam à mostra, medidos na posição em que foram escritos.
function leftOver(prefix: string, written: string, output: string): number {
  const from = [...prefix].length;
  return [...output].slice(from, from + [...written].length).filter((ch) => /\p{Nd}/u.test(ch)).length;
}

test(`sorteio: ${DRAWS} cartões por separador, com ruído antes e depois`, () => {
  const rng = seeded(20261225);
  const separators = Object.values(SEPARATORS);
  let neighbours = 0;
  let companies = 0;
  for (const separator of separators) {
    for (let i = 0; i < DRAWS; i += 1) {
      const groups = printedGroups(rng, card(rng));
      const written = joined(groups, separator);
      const before = rng() < 0.8 ? `${pick(rng, ["", "lote ", "R$ ", "("])}${digits(rng, int(rng, 1, 6))}${pick(rng, [separator, ...separators])}` : "";
      const after = rng() < 0.8 ? `${pick(rng, [separator, ...separators])}${digits(rng, int(rng, 1, 6))}` : "";
      const output = mask(before + written + after)!;
      // Diners corrido que também é um CNPJ válido: o texto não diz qual é, e o CNPJ vence (cerca de 1 em 10 mil Diners).
      if (groups.length === 1 && isCompanyNumber(written)) companies += 1;
      else assert.ok(leftOver(before, written, output) <= 4, JSON.stringify([before, written, after, output]));
      assert.equal([...output].length, [...(before + written + after)].length);
      if (output.startsWith(before) && output.endsWith(after)) neighbours += 1;
    }
  }
  assert.ok(companies <= 5, `ambíguos: ${companies}`);
  // O vizinho só muda quando ele mesmo completa outro número válido de bandeira.
  assert.ok(neighbours / (separators.length * DRAWS) > 0.98, String(neighbours / (separators.length * DRAWS)));
});

test(`sorteio: ${DRAWS} cartões com um separador diferente em cada vão`, () => {
  const rng = seeded(20261226);
  const separators = Object.values(SEPARATORS);
  let leaks = 0;
  for (let i = 0; i < DRAWS; i += 1) {
    const groups = printedGroups(rng, card(rng));
    const written = groups.map((group, at) => (at === 0 ? group : pick(rng, separators) + group)).join("");
    const before = `${digits(rng, int(rng, 1, 5))}${pick(rng, separators)}`;
    const after = `${pick(rng, separators)}${digits(rng, int(rng, 1, 5))}`;
    if (leftOver(before, written, mask(before + written + after)!) > 4) leaks += 1;
  }
  assert.equal(leaks, 0);
});

for (const [name, generate] of Object.entries(LEGITIMATE)) {
  test(`sorteio: ${DRAWS} × ${name} sai idêntico`, () => {
    const rng = seeded(4242);
    for (let i = 0; i < DRAWS; i += 1) {
      const text = `${pick(rng, ["", "Ref. ", "obs: "])}${generate(rng)}${pick(rng, ["", ".", " ok"])}`;
      assert.equal(mask(text), text);
    }
  });
}

test("cartão ao lado de cada dado legítimo: o cartão some e o dado fica", () => {
  const rng = seeded(99);
  let intact = 0;
  let total = 0;
  for (const [name, generate] of Object.entries(LEGITIMATE)) {
    for (let i = 0; i < 400; i += 1) {
      const written = fours("4111111111111111").join(pick(rng, [" ", "-", "."]));
      const legit = generate(rng);
      const [before, after] = rng() < 0.5 ? [`${legit}; `, ""] : ["", `; ${legit}`];
      const output = mask(before + written + after)!;
      assert.ok(leftOver(before, written, output) <= 4, `${name}: ${output}`);
      total += 1;
      if (output.startsWith(before) && output.endsWith(after)) intact += 1;
    }
  }
  assert.ok(intact / total > 0.99, `${intact}/${total}`);
});

test("texto de 100 mil caracteres responde sem estouro", () => {
  for (const text of ["4111 1111 1111 1111 ".repeat(5000), "4 ".repeat(50_000), "1".repeat(100_000), "11 4111-1111 ".repeat(7600)]) {
    const start = performance.now();
    mask(text, ["4111"]);
    assert.ok(performance.now() - start < 5000);
  }
});
