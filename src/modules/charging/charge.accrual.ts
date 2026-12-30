import { localDateStr, localWallClock, type LocalWallClock } from "../../utils/local-calendar.js";
import type { DailyCap, DailyModel } from "../jurisdiction/jurisdiction.types.js";

// Ω5P PR-07 — MOTOR DE DIÁRIAS (I4), formalização do ESTUDO §5. Função PURA (zero I/O, testável por DI):
//
//   n_diárias(asOf) = min( count(model, t0, asOf) , cap(perfil, t0) )
//
// DST-SAFE SEM LIB NOVA (dependência ZERO): a aritmética de calendário usa Intl.DateTimeFormat({timeZone}) — o
// ICU embutido no Node. Uma lib de data exigiria junta-5.
//   ROLLING_24H (federal, Res. 1025 art. 21 §1º): tempo FÍSICO ABSOLUTO — 24h são 24h em ms, imunes a DST por
//     definição. A diária N vence em t0 + N·24h; devidas = floor((asOf − t0)/24h) (convenção-piso do §5:
//     nada devido em [t0, t0+24h); 1ª vence em t0+24h — D-Ω5P-CHG-06).
//   CALENDAR (contratual): nº de DATAS-LOCAIS distintas do pátio em [t0, asOf] (entra 23:30 → 00:10 = 2 datas).
//     DST-safe extraindo Y-M-D locais via Intl.
// Teto (I4/RN-DIA-02) pela DATA DE ENTRADA via process.regime.dailyCap (regime intertemporal, ESTUDO §2.3):
//   SIX_MONTHS (CTB 271 §10 / 328 §5º): cap = count(model, t0, t0+6meses-de-calendário-no-TZ). Acumulação PARA.
//   THIRTY_DAYS_LEGACY (Tema 124/STJ): cap = 30 (fixo).
//   UNLIMITED (privado): sem teto.
// Congelamento (RN-DIA-04): asOf = frozen_at ?? now — passado pelo chamador.

export function effectiveAsOf(frozenAt: Date | null | undefined, now: Date): Date {
  return frozenAt ?? now;
}

const MS_PER_DAY = 86_400_000;

export type AccrualParams = {
  readonly t0: Date; // entered_at
  readonly asOf: Date; // frozen_at ?? now
  readonly timezone: string; // yard.timezone
  readonly model: DailyModel;
  readonly cap: DailyCap;
  readonly suspensions: readonly AccrualSuspension[];
  // B-LEG-M03-03a (R-6) — termos da diária POR DATA, congelados no retrato do processo na abertura.
  readonly dateRules?: DailyDateRules; // regras de meia-noite/pernoite (só DATE_BASED)
  readonly dailyFreeAllowance?: number | null; // F — franquia da diária (parte inteira); null/0 = sem
  readonly dailyItemCap?: number | null; // C — teto do item diária (parte inteira); null/0 = sem
  // B-LEG-M03-CONFERENCIA-PERIODO — último dia ("AAAA-MM-DD", inclusive) já cobrado E recebido pelo sistema antigo.
  // undefined = o processo não veio do antigo; null = o antigo não cobrou nada. Comparado como TEXTO, nunca por fuso.
  readonly legacyBilledThrough?: string | null;
};

// As duas regras de data da R-6 (mutuamente exclusivas — a combinação é recusada no validador do perfil).
export type DailyDateRules = {
  readonly midnight: boolean; // meia-noite: nDue = D + 1
  readonly overnight: boolean; // pernoite: nDue = D (mesmo dia = 0)
};

// Um intervalo em que a diária NÃO corre (leilão / legado congelado). `to` ausente = aberto até agora.
export type AccrualSuspension = {
  readonly from: Date;
  readonly to?: Date;
  readonly restartOnReturn?: true;
};

// Um período de diária DEVIDO: ordinal (chave de idempotência DST-imune) + legenda de data local + o instante
// representativo p/ resolver a tarifa vigente NAQUELA data (F1 do PR-03: date=asOf da resolução).
export type DuePeriod = {
  readonly periodSeq: number; // 1-based
  readonly refDate: string; // "YYYY-MM-DD" (data-local-do-pátio)
  readonly refInstant: Date; // instante representativo p/ resolveTariff
};

export type AccrualSummary = {
  readonly nDue: number; // devidas pelo tempo decorrido (sem teto)
  readonly capCount: number | null; // teto em diárias (null = ilimitado)
  readonly nCharged: number; // max(0, nDue − F) — depois da franquia da diária (R-6)
  readonly freeAllowanceCount: number; // períodos consumidos pela franquia (nDue − nCharged)
  readonly nAccrue: number; // min(nCharged, C, cap do motor) − legacyCoveredCount — o que o ERP efetivamente acumula
  readonly legacyCoveredCount: number; // diárias devidas que o sistema antigo já cobrou (contam no teto, não no ERP)
  readonly capReached: boolean;
};

// ── Calendário local (DST-safe): as funções moram em utils/local-calendar.ts ──
export { localDateStr, localWallClock, type LocalWallClock };

// Offset do fuso (ms) num instante = (parede-como-UTC) − instante.
function tzOffsetMs(instant: Date, timeZone: string): number {
  const w = localWallClock(instant, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - instant.getTime();
}

// Converte um relógio-de-parede LOCAL (no fuso) para o instante UTC. Passo de correção único (suficiente p/ o
// teto de 6 meses e o meio-dia do CALENDAR — 1h de wobble de DST na fronteira é imaterial p/ contagem de diárias).
function zonedWallToUtc(w: LocalWallClock, timeZone: string): Date {
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  let offset = tzOffsetMs(new Date(asUtc), timeZone);
  let utc = asUtc - offset;
  offset = tzOffsetMs(new Date(utc), timeZone);
  utc = asUtc - offset;
  return new Date(utc);
}

// ── Aritmética de DATA-ONLY (proléptica, TZ-independente — sem DST) ─────────────────────────────────────────
function dateStrToUtcMidnight(dateStr: string): number {
  const [year, month, day] = dateStr.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function utcMidnightToDateStr(ms: number): string {
  const dt = new Date(ms);
  return `${pad4(dt.getUTCFullYear())}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function addDaysToDateStr(dateStr: string, days: number): string {
  return utcMidnightToDateStr(dateStrToUtcMidnight(dateStr) + days * MS_PER_DAY);
}

function daysBetweenDateStr(from: string, to: string): number {
  return Math.round((dateStrToUtcMidnight(to) - dateStrToUtcMidnight(from)) / MS_PER_DAY);
}

// ── Contagem por modelo ─────────────────────────────────────────────────────────────────────────────────────
// Une suspensões sobrepostas sem contar a interseção duas vezes.
function unionOfSuspensions(suspensions: readonly AccrualSuspension[]): AccrualSuspension[] {
  const union: AccrualSuspension[] = [];
  for (const next of [...suspensions].sort((a, b) => +a.from - +b.from)) {
    if (next.to && next.to <= next.from) continue;
    const last = union.at(-1);
    if (!last || (last.to && last.to <= next.from)) {
      union.push({ from: next.from, to: next.to });
    } else if (last.to && (!next.to || next.to > last.to)) {
      union[union.length - 1] = { from: last.from, to: next.to };
    }
  }
  return union;
}

function rollingCustodySegments(params: AccrualParams): AccrualParams[] {
  const interruptions = params.suspensions
    .filter((suspension) => suspension.restartOnReturn && suspension.from <= params.asOf)
    .sort((a, b) => +a.from - +b.from);
  if (interruptions.length === 0) {
    if (params.asOf <= params.t0) return [];
    const union = unionOfSuspensions(params.suspensions);
    return [union.length === params.suspensions.length ? params : { ...params, suspensions: union }];
  }
  const pauses = unionOfSuspensions(params.suspensions.filter((suspension) => !suspension.restartOnReturn));
  const segments: AccrualParams[] = [];
  let start = params.t0;
  for (const interruption of interruptions) {
    if (interruption.from > start) {
      segments.push({ ...params, t0: start, asOf: interruption.from, suspensions: pauses });
    }
    if (!interruption.to || interruption.to > params.asOf) return segments;
    if (interruption.to > start) start = interruption.to;
  }
  if (params.asOf > start) segments.push({ ...params, t0: start, suspensions: pauses });
  return segments;
}

function rollingTime(params: AccrualParams): number {
  const start = params.t0.getTime();
  const end = params.asOf.getTime();
  let effective = end - start;
  for (const suspension of params.suspensions) {
    const from = Math.max(suspension.from.getTime(), start);
    const to = Math.min(suspension.to?.getTime() ?? end, end);
    if (to > from) effective -= to - from;
  }
  return effective;
}

function rollingCount(params: AccrualParams): number {
  return rollingCustodySegments(params).reduce((total, segment) => total + Math.floor(rollingTime(segment) / MS_PER_DAY), 0);
}

// No calendário, a data do retorno também fica suspensa até completar 24 h de custódia.
function dateSuspensionsAfterRepair(params: AccrualParams): AccrualSuspension[] {
  const pauses = unionOfSuspensions(params.suspensions.filter((suspension) => !suspension.restartOnReturn));
  const interruptions = params.suspensions.filter(({ restartOnReturn, from, to }) =>
    restartOnReturn && from <= params.asOf && (!to || to >= from));
  const extended = interruptions.map(({ from, to }) => {
    if (!to || to > params.asOf) return { from };
    let resumesAt = +to + MS_PER_DAY;
    for (const pause of pauses) {
      const pauseStart = Math.max(+pause.from, +to);
      if (pauseStart >= resumesAt) break;
      const pauseEnd = Math.min(+(pause.to ?? params.asOf), +params.asOf);
      if (pauseEnd > pauseStart) resumesAt += pauseEnd - pauseStart;
    }
    return { from, to: new Date(resumesAt) };
  });
  return unionOfSuspensions([...pauses, ...extended]);
}

// Datas locais inteiramente suspensas (fechadas: estritamente entre from e to; abertas: todas depois de from).
function suspendedLocalDates(params: AccrualParams): Set<string> {
  const { suspensions, asOf, timezone } = params;
  const start = localDateStr(params.t0, timezone);
  const end = localDateStr(asOf, timezone);
  const suspended = new Set<string>();
  const hasRepair = suspensions.some((suspension) => suspension.restartOnReturn && suspension.from <= asOf);
  for (const suspension of hasRepair ? dateSuspensionsAfterRepair(params) : suspensions) {
    let fromDate = localDateStr(suspension.from, timezone);
    if (fromDate < start) fromDate = start;
    if (suspension.to && (!hasRepair || suspension.to <= asOf)) {
      let toDate = localDateStr(suspension.to, timezone);
      if (toDate > end) toDate = end;
      const between = daysBetweenDateStr(fromDate, toDate) - 1; // estritamente entre: os dias de ida e volta cobram
      for (let d = 1; d <= between; d += 1) suspended.add(addDaysToDateStr(fromDate, d));
    } else {
      const after = daysBetweenDateStr(fromDate, end); // todas depois do dia de ida (inclusive o fim do período)
      for (let d = 1; d <= after; d += 1) suspended.add(addDaysToDateStr(fromDate, d));
    }
  }
  return suspended;
}

function fullySuspendedDates(params: AccrualParams): number {
  return suspendedLocalDates(params).size;
}

function calendarCount(params: AccrualParams): number {
  if (params.asOf.getTime() <= params.t0.getTime()) return 0;
  const start = localDateStr(params.t0, params.timezone);
  const end = localDateStr(params.asOf, params.timezone);
  const totalDates = daysBetweenDateStr(start, end) + 1; // datas locais distintas em [t0, asOf], inclusivo
  const chargedDates = totalDates - fullySuspendedDates(params);
  return chargedDates;
}

function countDue(params: AccrualParams): number {
  if (params.model === "ROLLING_24H") return rollingCount(params);
  if (params.model === "DATE_BASED") return dateBasedCount(params);
  return calendarCount(params);
}

// B-LEG-M03-03a (R-6) — DATE_BASED: D = diferença em dias entre a data LOCAL de entrada e a data local de
// asOf, menos as datas inteiramente suspensas (mesma conta de suspensão do CALENDAR). asOf <= t0 → 0.
// Contrato (tabela do plano): padrão max(1, D) · meia-noite D + 1 · pernoite D (mesmo dia = 0). A
// combinação das duas regras não chega aqui (o validador do perfil recusa com 422).
function dateBasedCount(params: AccrualParams): number {
  if (params.asOf.getTime() <= params.t0.getTime()) return 0;
  const start = localDateStr(params.t0, params.timezone);
  const end = localDateStr(params.asOf, params.timezone);
  const dayDiff = daysBetweenDateStr(start, end) - fullySuspendedDates(params);
  if (params.dateRules?.midnight) return dayDiff + 1;
  if (params.dateRules?.overnight) return dayDiff;
  return Math.max(1, dayDiff);
}

// Teto em diárias pela DATA DE ENTRADA. 180 para tudo, exceto o legado de 30 (D-DONO-2311-DIARIA-AUDIO, P13 "para tudo").
const DAILY_CAP_DAYS = 180;

function capCountFor(params: AccrualParams): number | null {
  if (params.cap === "THIRTY_DAYS_LEGACY") return 30;
  return DAILY_CAP_DAYS;
}

// Instante real em que o relógio fora-do-leilão marca outOfAuctionMs (soma as suspensões já atravessadas).
function instantForRollingPeriod(outOfAuctionMs: number, params: AccrualParams, boundedByRepair: boolean): Date {
  let instant = params.t0.getTime() + outOfAuctionMs;
  for (const suspension of params.suspensions) {
    const from = boundedByRepair ? Math.max(+suspension.from, +params.t0) : +suspension.from;
    if (from > instant) continue;
    const end = suspension.to?.getTime() ?? +params.asOf;
    const to = boundedByRepair ? Math.min(end, +params.asOf) : end;
    const duration = to - from;
    if (duration > 0) instant += duration;
  }
  return new Date(instant);
}

// Instante/legenda representativos do período N.
function periodFor(n: number, params: AccrualParams): DuePeriod {
  if (params.model === "ROLLING_24H") {
    // O retorno descarta a fração anterior. As diárias completas preservam o ordinal no mesmo processo.
    let ordinal = n;
    for (const segment of rollingCustodySegments(params)) {
      const count = Math.floor(rollingTime(segment) / MS_PER_DAY);
      if (ordinal <= count) {
        const refInstant = instantForRollingPeriod((ordinal - 1) * MS_PER_DAY, segment, segment !== params);
        return { periodSeq: n, refDate: localDateStr(refInstant, params.timezone), refInstant };
      }
      ordinal -= count;
    }
    throw new RangeError("Rolling daily period is outside custody");
  }
  // CALENDAR: N-ésima data local COBRADA (pula as datas inteiramente suspensas); instante = meio-dia local.
  // DATE_BASED (R-6): a legenda do período k é a (k + F)-ésima data local não suspensa a partir da entrada.
  const suspended = suspendedLocalDates(params);
  const startStr = localDateStr(params.t0, params.timezone);
  const target = n + (params.model === "DATE_BASED" ? integerTerm(params.dailyFreeAllowance) : 0);
  let refDate = startStr;
  let charged = 0;
  for (let cursor = startStr; ; cursor = addDaysToDateStr(cursor, 1)) {
    if (!suspended.has(cursor)) {
      charged += 1;
      if (charged === target) {
        refDate = cursor;
        break;
      }
    }
  }
  const [year, month, day] = refDate.split("-").map(Number);
  const refInstant = zonedWallToUtc({ year, month, day, hour: 12, minute: 0, second: 0 }, params.timezone);
  return { periodSeq: n, refDate, refInstant };
}

// ── API do motor ────────────────────────────────────────────────────────────────────────────────────────────
export function summarizeAccrual(params: AccrualParams): AccrualSummary {
  const nDue = countDue(params);
  const capCount = capCountFor(params);
  // R-6: franquia da diária (F) primeiro; depois o teto do ITEM (C); o teto do motor (180/30) por último e
  // nunca afrouxado pelo teto do item. F e C são a parte inteira dos valores congelados no retrato.
  const nCharged = Math.max(0, nDue - integerTerm(params.dailyFreeAllowance));
  const itemCap = integerTerm(params.dailyItemCap);
  const afterItemCap = itemCap > 0 ? Math.min(nCharged, itemCap) : nCharged;
  const grossAccrue = capCount === null ? afterItemCap : Math.min(afterItemCap, capCount);
  // O teto e a franquia contam da entrada original; os dias que o antigo já cobrou saem DEPOIS deles.
  const legacyCoveredCount = countLegacyCovered(params, grossAccrue);
  const nAccrue = grossAccrue - legacyCoveredCount;
  return {
    nDue,
    capCount,
    nCharged,
    freeAllowanceCount: nDue - nCharged,
    nAccrue,
    legacyCoveredCount,
    capReached: capCount !== null && nCharged >= capCount,
  };
}

// B-LEG-M03-CONFERENCIA-PERIODO — quantas das diárias devidas (do primeiro período em diante) o sistema antigo já
// cobrou: as que têm data até o último dia informado. Nos modelos de 24 horas e de calendário a etiqueta da diária não
// pula os dias grátis, então a franquia desloca a busca; no modelo por data o periodFor já desloca.
export function countLegacyCovered(params: AccrualParams, grossAccrue: number): number {
  const through = params.legacyBilledThrough;
  if (!through) return 0;
  const shift = params.model === "DATE_BASED" ? 0 : integerTerm(params.dailyFreeAllowance);
  let covered = 0;
  while (covered < grossAccrue && periodFor(covered + 1 + shift, params).refDate <= through) covered += 1;
  return covered;
}

// Lista ORDENADA dos períodos devidos [1..nAccrue] com legenda de data + instante de resolução de tarifa.
// PURA e determinística: re-run com o mesmo asOf devolve o mesmo conjunto (idempotência à montante do repo).
export function computeDuePeriods(params: AccrualParams): readonly DuePeriod[] {
  const { nAccrue, legacyCoveredCount } = summarizeAccrual(params);
  // Com dias já cobrados no antigo, a etiqueta pula também os dias grátis (a MESMA busca de countLegacyCovered): sem
  // isso uma diária do ERP sairia com a data de um dia que o recibo antigo já traz. Sem data do antigo, nada muda.
  const labelShift = params.legacyBilledThrough && params.model !== "DATE_BASED" ? integerTerm(params.dailyFreeAllowance) : 0;
  const skipped = legacyCoveredCount + labelShift;
  const periods: DuePeriod[] = [];
  for (let n = 1; n <= nAccrue; n += 1) {
    const period = periodFor(n + skipped, params);
    periods.push(skipped === 0 ? period : { ...period, periodSeq: n });
  }
  return periods;
}

// "Parte inteira" dos termos congelados (R-6): DECIMAL(20,6) → nº inteiro de diárias. NULL/0/ausente = sem termo.
function integerTerm(value: number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const asInteger = Math.trunc(Number(value));
  return Number.isFinite(asInteger) && asInteger > 0 ? asInteger : 0;
}

// Contexto mínimo para montar os parâmetros do motor (compatível estruturalmente com o AccrualContext do
// charging — que carrega as quatro colunas do retrato do processo).
export type AccrualParamsSource = {
  readonly enteredAt?: Date; // t0 (entered_at); ausente ⇒ nada acumula
  readonly timezone: string;
  readonly model: DailyModel;
  readonly cap: DailyCap;
  readonly suspensions: readonly AccrualSuspension[];
  readonly dailyDateMidnightRule?: boolean;
  readonly dailyDateOvernightRule?: boolean;
  readonly dailyFreeAllowance?: number | null;
  readonly dailyItemCap?: number | null;
  readonly legacyBilledThrough?: string | null;
  // B-PAGOU-PARA-DIARIA — quitou tudo: nenhuma diária nasce depois deste instante.
  readonly dailyPaidStopAt?: Date;
  // F2 — quem pagou tudo no sistema antigo. Campo separado: estornar uma quitação do ERP apaga só a de cima.
  readonly legacyPaidStopAt?: Date;
};

/** Último instante do dia civil no fuso do pátio. */
export function endOfLocalDay(day: string, timeZone: string): Date {
  const [year, month, date] = addDaysToDateStr(day, 1).split("-").map(Number);
  return new Date(zonedWallToUtc({ year, month, day: date, hour: 0, minute: 0, second: 0 }, timeZone).getTime() - 1);
}

// B-LEG-M03-03a (R-6/A-06) — CONSTRUTOR ÚNICO dos parâmetros do motor: todo ponto que chama o motor monta
// AccrualParams por aqui (guarda de fonte: tests/charging-accrual-params-guard.test.ts).
export function buildAccrualParams(ctx: AccrualParamsSource, asOf: Date): AccrualParams {
  if (!ctx.enteredAt) {
    throw new Error("buildAccrualParams: context without enteredAt (t0)");
  }
  const erpStop = ctx.dailyPaidStopAt;
  const legacyStop = ctx.legacyPaidStopAt; // LEGACY_PAID_STOP_ALONE
  const paidStop = erpStop && legacyStop ? new Date(Math.min(erpStop.getTime(), legacyStop.getTime())) : erpStop ?? legacyStop;
  const effectiveAsOf = paidStop && paidStop.getTime() < asOf.getTime() ? paidStop : asOf; // PAID_STOP_CAPS_AS_OF
  return {
    t0: ctx.enteredAt,
    asOf: effectiveAsOf,
    timezone: ctx.timezone,
    model: ctx.model,
    cap: ctx.cap,
    suspensions: ctx.suspensions,
    dateRules: { midnight: ctx.dailyDateMidnightRule === true, overnight: ctx.dailyDateOvernightRule === true },
    dailyFreeAllowance: integerTerm(ctx.dailyFreeAllowance),
    dailyItemCap: integerTerm(ctx.dailyItemCap),
    ...(ctx.legacyBilledThrough === undefined ? {} : { legacyBilledThrough: ctx.legacyBilledThrough }),
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}
