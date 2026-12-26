import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidCpf } from "../src/modules/parties/party.validators.js";
import { normalizePersonalCpf } from "../src/modules/core-saas/services/personal-data.js";

test("CPF pessoal é normalizado e validado pelos dígitos", () => {
  assert.equal(normalizePersonalCpf("529.982.247-25"), "52998224725");
  assert.equal(isValidCpf("52998224725"), true);
  assert.throws(() => normalizePersonalCpf("529.982.247-24"), /cpf_invalido/);
});

test("CPF pessoal com dígitos repetidos é recusado", () => {
  assert.throws(() => normalizePersonalCpf("111.111.111-11"), /cpf_invalido/);
});

test("CPF pessoal vazio é recusado", () => {
  assert.throws(() => normalizePersonalCpf(""), /cpf_invalido/);
});

test("CPF pessoal com tamanho incorreto é recusado", () => {
  assert.throws(() => normalizePersonalCpf("5299822472"), /cpf_invalido/);
});

test("CPF com dígito verificador final errado é recusado", () => {
  assert.throws(() => normalizePersonalCpf("52998224726"), /cpf_invalido/);
});

test('CPF pessoal com letras e pontuação é recusado', () => {
  assert.throws(() => normalizePersonalCpf('52998224725abc'), /cpf_invalido/);
});

test('CPF pessoal com símbolos estranhos é recusado', () => {
  assert.throws(() => normalizePersonalCpf('52998224725!'), /cpf_invalido/);
});

test('prazo legado bloqueia exatamente após 48 horas', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  const start = new Date('2026-01-01T00:00:00Z');
  assert.deepEqual(personalDataDeadline(start, new Date('2026-01-02T23:59:59Z')), { prazoEm: '2026-01-03T00:00:00.000Z', bloqueado: false });
  assert.equal(personalDataDeadline(start, new Date('2026-01-03T00:00:00Z')).bloqueado, true);
});

test('prazo de 48 horas conserva o instante inicial', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  assert.equal(personalDataDeadline(new Date('2026-05-01T13:14:15Z'), new Date('2026-05-01T13:14:15Z')).prazoEm, '2026-05-03T13:14:15.000Z');
});

test('prazo trata milissegundo imediatamente anterior ao vencimento', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  assert.equal(personalDataDeadline(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-02T23:59:59.999Z')).bloqueado, false);
});

test('prazo bloqueia após o vencimento', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  assert.equal(personalDataDeadline(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-03T00:00:01Z')).bloqueado, true);
});

test('pessoa sem relógio ainda não está bloqueada', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  assert.deepEqual(personalDataDeadline(null, new Date('2026-01-03T00:00:00Z')), { prazoEm: null, bloqueado: false });
});

test('prazo sem início permanece ausente em qualquer data', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  assert.deepEqual(personalDataDeadline(null, new Date('2030-01-01T00:00:00Z')), { prazoEm: null, bloqueado: false });
});

test('CPF válido sem máscara permanece normalizado', () => {
  assert.equal(normalizePersonalCpf('52998224725'), '52998224725');
});

test('prazo legado cruza a virada do ano sem antecipar o bloqueio', async () => {
  const { personalDataDeadline } = await import('../src/modules/core-saas/services/personal-data.js');
  const start = new Date('2026-12-31T23:00:00Z');
  assert.deepEqual(personalDataDeadline(start, new Date('2027-01-02T22:59:59.999Z')), { prazoEm: '2027-01-02T23:00:00.000Z', bloqueado: false });
  assert.equal(personalDataDeadline(start, new Date('2027-01-02T23:00:00Z')).bloqueado, true);
});

test('CPF pessoal não aceita separadores não previstos', () => {
  assert.throws(() => normalizePersonalCpf('529/982/247-25'), /cpf_invalido/);
});

test('CPF pessoal rejeita entrada com quebra de linha', () => {
  assert.throws(() => normalizePersonalCpf('52998224725\n'), /cpf_invalido/);
});
