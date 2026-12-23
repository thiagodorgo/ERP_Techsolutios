import assert from "node:assert/strict";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-LEG-M03-03a — T-01 a T-04 do plano v3 (R-6, diária por data). Motor PURO (memória): tabela dourada do
// contrato de contagem, fuso com e sem horário de verão, franquia/teto do item diária e a propriedade em 500
// pares com semente fixa. Sem termos novos, ROLLING_24H e CALENDAR dão o valor de antes (A-05, nada retroage).

import {
  buildAccrualParams,
  computeDuePeriods,
  localWallClock,
  summarizeAccrual,
  type AccrualParams,
  type AccrualSuspension,
} from "../src/modules/charging/charge.accrual.js";

const MS_PER_DAY = 86_400_000;
const SP = "America/Sao_Paulo"; // UTC-3 sem DST (pós-2019)
const NY = "America/New_York"; // DST vivo (spring-forward 2026-03-08 / fall-back 2026-11-01)

// PRNG determinístico (mulberry32) — o mesmo dos testes do motor já existentes (sem dependência nova).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function params(over: Partial<AccrualParams> & Pick<AccrualParams, "t0" | "asOf">): AccrualParams {
  return { timezone: SP, model: "DATE_BASED", cap: "UNLIMITED", suspensions: [], ...over };
}

const REGRAS = {
  padrao: undefined,
  meiaNoite: { midnight: true, overnight: false },
  pernoite: { midnight: false, overnight: true },
} as const;

// Relógio local SP (UTC-3 fixo) → instante UTC.
function sp(y: number, m: number, d: number, hh = 12, mm = 0): Date {
  return new Date(Date.UTC(y, m - 1, d, hh + 3, mm));
}

function localDateStr(instant: Date, timeZone: string): string {
  const w = localWallClock(instant, timeZone);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

const t0 = sp(2026, 3, 2, 12, 0); // segunda-feira, meio-dia local

// ── T-01 — tabela dourada de R-6 (contrato de contagem nas três regras) ────────────────────────────────────

type CasoDourado = {
  readonly nome: string;
  readonly t0: Date;
  readonly asOf: Date;
  readonly suspensions?: readonly AccrualSuspension[];
  readonly esperados: { readonly padrao: number; readonly meiaNoite: number; readonly pernoite: number };
};

const TABELA_DOURADA: readonly CasoDourado[] = [
  { nome: "asOf == t0 → 0 nas três regras", t0, asOf: t0, esperados: { padrao: 0, meiaNoite: 0, pernoite: 0 } },
  { nome: "asOf < t0 → 0 (congelamento retroativo não gera diária)", t0, asOf: new Date(t0.getTime() - 3600_000), esperados: { padrao: 0, meiaNoite: 0, pernoite: 0 } },
  { nome: "mesmo dia (+1h) → mínimo 1; pernoite 0", t0, asOf: new Date(t0.getTime() + 3600_000), esperados: { padrao: 1, meiaNoite: 1, pernoite: 0 } },
  { nome: "23:30 → 00:10 do dia seguinte", t0: sp(2026, 3, 2, 23, 30), asOf: sp(2026, 3, 3, 0, 10), esperados: { padrao: 1, meiaNoite: 2, pernoite: 1 } },
  { nome: "+1 dia exato", t0, asOf: new Date(t0.getTime() + MS_PER_DAY), esperados: { padrao: 1, meiaNoite: 2, pernoite: 1 } },
  { nome: "+2 dias", t0, asOf: new Date(t0.getTime() + 2 * MS_PER_DAY), esperados: { padrao: 2, meiaNoite: 3, pernoite: 2 } },
  { nome: "+3 dias e 5 horas", t0, asOf: new Date(t0.getTime() + 3 * MS_PER_DAY + 5 * 3600_000), esperados: { padrao: 3, meiaNoite: 4, pernoite: 3 } },
  { nome: "+180 dias (teto do motor alcançado)", t0, asOf: new Date(t0.getTime() + 180 * MS_PER_DAY), esperados: { padrao: 180, meiaNoite: 181, pernoite: 180 } },
  {
    nome: "suspensão fechada no meio (1 data inteira suspensa)",
    t0,
    asOf: new Date(t0.getTime() + 3 * MS_PER_DAY),
    suspensions: [{ from: sp(2026, 3, 3, 8), to: sp(2026, 3, 5, 8) }],
    esperados: { padrao: 2, meiaNoite: 3, pernoite: 2 },
  },
  {
    nome: "suspensão aberta (leilão em curso) suspende as datas seguintes",
    t0,
    asOf: new Date(t0.getTime() + 4 * MS_PER_DAY),
    suspensions: [{ from: sp(2026, 3, 4, 0) }],
    esperados: { padrao: 2, meiaNoite: 3, pernoite: 2 },
  },
  { nome: "asOf > t0 no MESMO dia local (08:00 → 23:59) → D=0", t0: sp(2026, 3, 2, 8, 0), asOf: sp(2026, 3, 2, 23, 59), esperados: { padrao: 1, meiaNoite: 1, pernoite: 0 } },
  { nome: "1 segundo depois da entrada → mínimo 1; pernoite 0", t0, asOf: new Date(t0.getTime() + 1000), esperados: { padrao: 1, meiaNoite: 1, pernoite: 0 } },
  { nome: "meia-noite EXATA do dia seguinte → D=1", t0, asOf: sp(2026, 3, 3, 0, 0), esperados: { padrao: 1, meiaNoite: 2, pernoite: 1 } },
  { nome: "virada de ano (31/12 23:00 → 01/01 01:00) → D=1", t0: sp(2025, 12, 31, 23, 0), asOf: sp(2026, 1, 1, 1, 0), esperados: { padrao: 1, meiaNoite: 2, pernoite: 1 } },
  { nome: "ano bissexto (28/02/2024 → 01/03/2024) → D=2", t0: sp(2024, 2, 28, 12), asOf: sp(2024, 3, 1, 12), esperados: { padrao: 2, meiaNoite: 3, pernoite: 2 } },
  {
    nome: "suspensão PARCIAL dentro do dia da entrada não suspende data nenhuma",
    t0,
    asOf: new Date(t0.getTime() + 2 * MS_PER_DAY),
    suspensions: [{ from: sp(2026, 3, 2, 14), to: sp(2026, 3, 2, 20) }],
    esperados: { padrao: 2, meiaNoite: 3, pernoite: 2 },
  },
  {
    nome: "suspensão fechada que cobre DUAS datas inteiras no meio",
    t0,
    asOf: new Date(t0.getTime() + 5 * MS_PER_DAY),
    suspensions: [{ from: sp(2026, 3, 3, 8), to: sp(2026, 3, 6, 8) }],
    esperados: { padrao: 3, meiaNoite: 4, pernoite: 3 },
  },
  { nome: "+181 dias: nDue passa o teto do motor (o teto entra depois, no nAccrue)", t0, asOf: new Date(t0.getTime() + 181 * MS_PER_DAY), esperados: { padrao: 181, meiaNoite: 182, pernoite: 181 } },
];

test("T-01 R-6: tabela dourada — nDue nas três regras (padrão max(1,D), meia-noite D+1, pernoite D)", () => {
  for (const caso of TABELA_DOURADA) {
    for (const [regra, dateRules] of Object.entries(REGRAS)) {
      const summary = summarizeAccrual(params({ t0: caso.t0, asOf: caso.asOf, suspensions: caso.suspensions ?? [], dateRules }));
      const esperado = caso.esperados[regra as keyof CasoDourado["esperados"]];
      assert.equal(summary.nDue, esperado, `${caso.nome} [${regra}]`);
    }
  }
  assert.ok(TABELA_DOURADA.length >= 14, "a tabela dourada tem 14 cenários de contagem ou mais (A-02): ${TABELA_DOURADA.length}");
});

test("T-01 R-6: a diária nunca é negativa e capReached só pelo teto do motor", () => {
  const summary = summarizeAccrual(params({ t0, asOf: new Date(t0.getTime() + 180 * MS_PER_DAY) }));
  assert.equal(summary.nAccrue, 180, "cap UNLIMITED conta até o teto do motor (180, D-DONO-2311)");
  assert.equal(summary.capReached, true);
  const trinta = summarizeAccrual(params({ t0, asOf: new Date(t0.getTime() + 180 * MS_PER_DAY), cap: "THIRTY_DAYS_LEGACY" }));
  assert.equal(trinta.nAccrue, 30);
  assert.equal(trinta.capReached, true);
});

// ── T-02 — data LOCAL do pátio, com e sem horário de verão ──────────────────────────────────────────────────

test("T-02 R-6: conta por data local em fuso SEM DST (America/Sao_Paulo) — 23:59 → 00:01 vale 2 regras", () => {
  const entrada = sp(2026, 6, 10, 23, 59);
  const virada = sp(2026, 6, 11, 0, 1);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada })).nDue, 1);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, dateRules: REGRAS.meiaNoite })).nDue, 2);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, dateRules: REGRAS.pernoite })).nDue, 1);
});

test("T-02 R-6: spring-forward NY (2026-03-08) — 23:30 EST → 00:10 EST (40 min físicos) cruza a data local", () => {
  const entrada = new Date("2026-03-08T04:30:00.000Z"); // 2026-03-07 23:30 EST
  const virada = new Date("2026-03-08T05:10:00.000Z"); // 2026-03-08 00:10 EST
  assert.equal(localDateStr(entrada, NY), "2026-03-07");
  assert.equal(localDateStr(virada, NY), "2026-03-08");
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY })).nDue, 1);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY, dateRules: REGRAS.meiaNoite })).nDue, 2);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY, dateRules: REGRAS.pernoite })).nDue, 1);
});

test("T-02 R-6: janela de 5 dias atravessando o spring-forward NY não duplica nem pula data", () => {
  const entrada = new Date("2026-03-05T17:00:00.000Z"); // 2026-03-05 12:00 EST
  const asOf = new Date("2026-03-10T16:00:00.000Z"); // 2026-03-10 12:00 EDT
  const periods = computeDuePeriods(params({ t0: entrada, asOf, timezone: NY }));
  assert.equal(periods.length, 5);
  assert.deepEqual(
    periods.map((period) => period.refDate),
    ["2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09"],
  );
});

test("T-02 R-6: fall-back NY (2026-11-01) — 23:30 EDT → 00:10 EDT cruza a data local uma vez só", () => {
  const entrada = new Date("2026-11-01T03:30:00.000Z"); // 2026-10-31 23:30 EDT
  const virada = new Date("2026-11-01T04:10:00.000Z"); // 2026-11-01 00:10 EDT
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY })).nDue, 1);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY, dateRules: REGRAS.meiaNoite })).nDue, 2);
  assert.equal(summarizeAccrual(params({ t0: entrada, asOf: virada, timezone: NY, dateRules: REGRAS.pernoite })).nDue, 1);
  const periods = computeDuePeriods(params({ t0: entrada, asOf: virada, timezone: NY, dateRules: REGRAS.meiaNoite }));
  assert.deepEqual(periods.map((period) => period.refDate), ["2026-10-31", "2026-11-01"]);
});

// ── T-03 — franquia e teto do item diária (R-6: nCobrada = max(0, nDue − F); nAccrue = min(nCobrada, motor, C)) ──

test("T-03 R-6: franquia desconta períodos (parte inteira) e nunca resulta negativo", () => {
  const asOf = new Date(t0.getTime() + 5 * MS_PER_DAY); // nDue padrão = 5
  const comFranquia2 = summarizeAccrual(params({ t0, asOf, dailyFreeAllowance: 2 }));
  assert.equal(comFranquia2.nDue, 5);
  assert.equal(comFranquia2.nCharged, 3);
  assert.equal(comFranquia2.freeAllowanceCount, 2);
  assert.equal(comFranquia2.nAccrue, 3);

  const parteInteira = summarizeAccrual(params({ t0, asOf, dailyFreeAllowance: 2.7 }));
  assert.equal(parteInteira.nCharged, 3, "F = parte inteira de 2.700000 = 2");

  const franquiaMaior = summarizeAccrual(params({ t0, asOf, dailyFreeAllowance: 10 }));
  assert.equal(franquiaMaior.nCharged, 0);
  assert.equal(franquiaMaior.freeAllowanceCount, 5);
  assert.equal(franquiaMaior.nAccrue, 0);

  const semFranquia = summarizeAccrual(params({ t0, asOf, dailyFreeAllowance: null, dailyItemCap: null }));
  assert.equal(semFranquia.nCharged, semFranquia.nDue);
  assert.equal(semFranquia.freeAllowanceCount, 0);
});

test("T-03 R-6: teto do item limita nAccrue; teto do motor nunca é afrouxado pelo teto do item", () => {
  const asOf6 = new Date(t0.getTime() + 6 * MS_PER_DAY); // nDue = 6
  const comTeto4 = summarizeAccrual(params({ t0, asOf: asOf6, dailyItemCap: 4 }));
  assert.equal(comTeto4.nCharged, 6);
  assert.equal(comTeto4.nAccrue, 4);
  assert.equal(comTeto4.capReached, false, "capReached é do teto do MOTOR, não do item");

  const combinado = summarizeAccrual(params({ t0, asOf: new Date(t0.getTime() + 5 * MS_PER_DAY), dailyFreeAllowance: 1, dailyItemCap: 2 }));
  assert.equal(combinado.nDue, 5);
  assert.equal(combinado.nCharged, 4);
  assert.equal(combinado.nAccrue, 2);

  const tetoZero = summarizeAccrual(params({ t0, asOf: new Date(t0.getTime() + 5 * MS_PER_DAY), dailyItemCap: 0 }));
  assert.equal(tetoZero.nAccrue, 5, "C = 0 ⇒ sem teto de item");
});

test("T-03 R-6/A-04: teto de item 9999 NÃO passa de 180 (SIX_MONTHS/UNLIMITED) nem de 30 (THIRTY_DAYS_LEGACY)", () => {
  const asOf = new Date(t0.getTime() + 200 * MS_PER_DAY); // nDue = 200
  const centoEOitenta = summarizeAccrual(params({ t0, asOf, dailyItemCap: 9999 }));
  assert.equal(centoEOitenta.nCharged, 200);
  assert.equal(centoEOitenta.nAccrue, 180);
  assert.equal(centoEOitenta.capReached, true);

  const trinta = summarizeAccrual(params({ t0, asOf, cap: "THIRTY_DAYS_LEGACY", dailyItemCap: 9999 }));
  assert.equal(trinta.nAccrue, 30);
  assert.equal(trinta.capReached, true);
});

test("T-03 R-6: a legenda do período k é a (k+F)-ésima data local não suspensa a partir da entrada", () => {
  const periods = computeDuePeriods(params({ t0, asOf: new Date(t0.getTime() + 4 * MS_PER_DAY), dailyFreeAllowance: 2 }));
  // nDue = 4, nCharged = 2 → períodos 1 e 2 = 3ª e 4ª datas locais (02,03,04,05,06 de março).
  assert.deepEqual(periods.map((period) => period.refDate), ["2026-03-04", "2026-03-05"]);
  assert.deepEqual(periods.map((period) => period.periodSeq), [1, 2]);

  const comSuspensao = computeDuePeriods(
    params({
      t0,
      asOf: new Date(t0.getTime() + 4 * MS_PER_DAY),
      dailyFreeAllowance: 1,
      suspensions: [{ from: sp(2026, 3, 3, 8), to: sp(2026, 3, 5, 8) }], // 04/03 inteiramente suspenso
    }),
  );
  // datas não suspensas: 02, 03, 05, 06 → com F=1, períodos 1 e 2 = 2ª e 3ª datas = 03 e 05.
  assert.deepEqual(comSuspensao.map((period) => period.refDate), ["2026-03-03", "2026-03-05"]);
});

// ── buildAccrualParams (A-06) — o construtor único lê os termos do contexto ────────────────────────────────

test("buildAccrualParams: mapeia retrato → parâmetros (parte inteira dos termos, regras como booleanos)", () => {
  const construido = buildAccrualParams(
    {
      enteredAt: t0,
      timezone: SP,
      model: "DATE_BASED",
      cap: "SIX_MONTHS",
      suspensions: [],
      dailyDateMidnightRule: true,
      dailyDateOvernightRule: false,
      dailyFreeAllowance: 2.9,
      dailyItemCap: 7.5,
    },
    new Date(t0.getTime() + 3 * MS_PER_DAY),
  );
  assert.deepEqual(construido.dateRules, { midnight: true, overnight: false });
  assert.equal(construido.dailyFreeAllowance, 2);
  assert.equal(construido.dailyItemCap, 7);
  const summary = summarizeAccrual(construido);
  assert.equal(summary.nDue, 4); // meia-noite: D+1 = 3+1
  assert.equal(summary.nCharged, 2); // 4 − F(2)
  assert.equal(summary.nAccrue, 2); // min(2, C=7, 180)
});

test("buildAccrualParams: contexto sem enteredAt lança (nunca cobra sem t0); termos ausentes = sem termo", () => {
  assert.throws(
    () => buildAccrualParams({ timezone: SP, model: "DATE_BASED", cap: "UNLIMITED", suspensions: [] }, new Date()),
    /enteredAt/,
  );
  const semTermos = buildAccrualParams({ enteredAt: t0, timezone: SP, model: "DATE_BASED", cap: "UNLIMITED", suspensions: [] }, t0);
  assert.deepEqual(semTermos.dateRules, { midnight: false, overnight: false });
  assert.equal(semTermos.dailyFreeAllowance, 0);
  assert.equal(semTermos.dailyItemCap, 0);
});

// ── T-04 — propriedade em 500 pares com semente fixa ────────────────────────────────────────────────────────

test("T-04 propriedade (500 pares, semente fixa): 0 ≤ nAccrue ≤ min(nDue, teto do motor); não decresce com asOf", () => {
  const rng = mulberry32(0xd03a);
  const modelos = ["ROLLING_24H", "CALENDAR", "DATE_BASED"] as const;
  const caps = ["SIX_MONTHS", "THIRTY_DAYS_LEGACY", "UNLIMITED"] as const;
  for (let i = 0; i < 500; i += 1) {
    const inicio = new Date(Date.UTC(2020, 0, 1) + Math.floor(rng() * 8 * 365 * MS_PER_DAY) + Math.floor(rng() * MS_PER_DAY));
    const delta = Math.floor(rng() * 400 * MS_PER_DAY);
    const observacao = new Date(inicio.getTime() + delta);
    const model = modelos[Math.floor(rng() * modelos.length)]!;
    const cap = caps[Math.floor(rng() * caps.length)]!;
    const dateRules =
      model === "DATE_BASED"
        ? rng() < 0.34
          ? REGRAS.meiaNoite
          : rng() < 0.5
            ? REGRAS.pernoite
            : REGRAS.padrao
        : REGRAS.padrao;
    const dailyFreeAllowance = rng() < 0.5 ? Math.floor(rng() * 6) : null;
    const dailyItemCap = rng() < 0.5 ? (rng() < 0.2 ? 9999 : 1 + Math.floor(rng() * 10)) : null;
    const base = params({ t0: inicio, asOf: observacao, model, cap, dateRules: dateRules ?? undefined, dailyFreeAllowance, dailyItemCap });
    const summary = summarizeAccrual(base);

    const tetoMotor = summary.capCount ?? Number.POSITIVE_INFINITY;
    assert.ok(summary.nAccrue >= 0, `nAccrue >= 0 (par ${i})`);
    assert.ok(summary.nAccrue <= Math.min(summary.nDue, tetoMotor), `nAccrue <= min(nDue, teto do motor) (par ${i})`);
    assert.equal(summary.nCharged, Math.max(0, summary.nDue - (dailyFreeAllowance ?? 0)), `nCharged = max(0, nDue − F) (par ${i})`);
    assert.equal(summary.freeAllowanceCount, summary.nDue - summary.nCharged, `freeAllowanceCount (par ${i})`);
    const esperadoAposTetoItem =
      dailyItemCap !== null && dailyItemCap > 0 ? Math.min(summary.nCharged, dailyItemCap) : summary.nCharged;
    assert.equal(summary.nAccrue, Math.min(esperadoAposTetoItem, tetoMotor), `nAccrue = min(nCharged, C, motor) (par ${i})`);

    // Não decresce com asOf (mesmos termos).
    const depois = summarizeAccrual({ ...base, asOf: new Date(observacao.getTime() + MS_PER_DAY) });
    assert.ok(depois.nDue >= summary.nDue, `nDue não decresce (par ${i})`);
    assert.ok(depois.nAccrue >= summary.nAccrue, `nAccrue não decresce (par ${i})`);

    // Períodos coerentes com o resumo.
    const periods = computeDuePeriods(base);
    assert.equal(periods.length, summary.nAccrue, `computeDuePeriods == nAccrue (par ${i})`);
    periods.forEach((period, index) => assert.equal(period.periodSeq, index + 1));
  }
});

test("T-04/A-05 propriedade: SEM termos novos, ROLLING_24H e CALENDAR dão exatamente o valor de antes", () => {
  const rng = mulberry32(0x1e9ac);
  for (let i = 0; i < 500; i += 1) {
    const inicio = new Date(Date.UTC(2020, 0, 1) + Math.floor(rng() * 8 * 365 * MS_PER_DAY) + Math.floor(rng() * MS_PER_DAY));
    const delta = Math.floor(rng() * 400 * MS_PER_DAY);
    const observacao = new Date(inicio.getTime() + delta);
    const cap = rng() < 0.5 ? "SIX_MONTHS" : rng() < 0.5 ? "THIRTY_DAYS_LEGACY" : "UNLIMITED";

    // ROLLING_24H: floor(Δ/24h) (sem suspensões) — fórmula original do motor.
    const rolling = summarizeAccrual(params({ t0: inicio, asOf: observacao, model: "ROLLING_24H", cap }));
    assert.equal(rolling.nDue, Math.floor(delta / MS_PER_DAY), `ROLLING nDue (par ${i})`);
    assert.equal(rolling.nCharged, rolling.nDue, "sem franquia, nCharged == nDue");
    assert.equal(rolling.nAccrue, Math.min(rolling.nDue, rolling.capCount ?? Infinity));

    // CALENDAR: datas locais distintas em [t0, asOf] (inclusivo) — fórmula original do motor.
    const calendar = summarizeAccrual(params({ t0: inicio, asOf: observacao, model: "CALENDAR", cap }));
    const datasInclusivas =
      delta === 0
        ? 1
        : Math.round(
            (Date.UTC(
              Number(localDateStr(observacao, SP).slice(0, 4)),
              Number(localDateStr(observacao, SP).slice(5, 7)) - 1,
              Number(localDateStr(observacao, SP).slice(8, 10)),
            ) -
              Date.UTC(
                Number(localDateStr(inicio, SP).slice(0, 4)),
                Number(localDateStr(inicio, SP).slice(5, 7)) - 1,
                Number(localDateStr(inicio, SP).slice(8, 10)),
              )) /
              MS_PER_DAY,
          ) + 1;
    assert.equal(calendar.nDue, datasInclusivas, `CALENDAR nDue (par ${i})`);
    assert.equal(calendar.nAccrue, Math.min(calendar.nDue, calendar.capCount ?? Infinity));
  }
});
