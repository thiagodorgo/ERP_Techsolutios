import assert from "node:assert/strict";
import test from "node:test";

import {
  daysInMonth,
  isLeapYear,
  isValidMonthDay,
  materializeRecurrence,
  materializeYear,
} from "../src/modules/holidays/holidays-calendar.js";

// B-LEG-M12-02 — motor PURO de materialização de feriados (DD/MM → data concreta por ano). Sem I/O.

test("isLeapYear: bissexto pelas regras do calendário gregoriano", () => {
  assert.equal(isLeapYear(2000), true);
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(1900), false);
  assert.equal(isLeapYear(2023), false);
  assert.equal(isLeapYear(2100), false);
});

test("daysInMonth: fevereiro depende do bissexto", () => {
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2023, 2), 28);
  assert.equal(daysInMonth(2024, 4), 30);
  assert.equal(daysInMonth(2024, 1), 31);
});

test("isValidMonthDay: aceita 29/02 e rejeita datas que nunca existem", () => {
  assert.equal(isValidMonthDay(2, 29), true);
  assert.equal(isValidMonthDay(2, 30), false);
  assert.equal(isValidMonthDay(4, 31), false);
  assert.equal(isValidMonthDay(4, 30), true);
  assert.equal(isValidMonthDay(1, 31), true);
  assert.equal(isValidMonthDay(0, 1), false);
  assert.equal(isValidMonthDay(13, 1), false);
  assert.equal(isValidMonthDay(1, 0), false);
});

test("materializeRecurrence: 29/02 só materializa em ano bissexto", () => {
  assert.equal(materializeRecurrence(2024, 2, 29), "2024-02-29");
  assert.equal(materializeRecurrence(2000, 2, 29), "2000-02-29");
  assert.equal(materializeRecurrence(2023, 2, 29), null);
  assert.equal(materializeRecurrence(1900, 2, 29), null);
});

test("materializeRecurrence: data inválida nunca materializa", () => {
  assert.equal(materializeRecurrence(2024, 2, 30), null);
  assert.equal(materializeRecurrence(2024, 4, 31), null);
  assert.equal(materializeRecurrence(2024, 0, 1), null);
  assert.equal(materializeRecurrence(2024, 13, 1), null);
});

test("materializeRecurrence: formata mês e dia com zero à esquerda", () => {
  assert.equal(materializeRecurrence(2024, 1, 1), "2024-01-01");
  assert.equal(materializeRecurrence(2024, 12, 31), "2024-12-31");
});

test("materializeYear: ordena, deduplica e pula 29/02 fora de bissexto", () => {
  assert.deepEqual(
    materializeYear(2023, [
      { month: 2, day: 29 },
      { month: 1, day: 1 },
      { month: 12, day: 25 },
      { month: 1, day: 1 },
    ]),
    ["2023-01-01", "2023-12-25"],
  );

  assert.deepEqual(
    materializeYear(2024, [{ month: 2, day: 29 }, { month: 1, day: 1 }]),
    ["2024-01-01", "2024-02-29"],
  );
});