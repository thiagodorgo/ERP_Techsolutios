import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_INSTALLMENTS,
  adaptPreview,
  adaptSchedule,
  validatePlan,
} from "../src/modules/fleet/insurance/insurance-schedule.service";
import { emptyInsuranceSchedule } from "../src/modules/fleet/insurance/insurance-schedule.types";

// clseguro-2812 · B-FROTA-INTERLIGADA F4-SEGURO (CA-F4-SEGURO, D-DONO-3012-SEGURO-PARCELAS) — lógica PURA
// do service da agenda de parcelas: validação do plano (1ª data + quantidade), normalização DEFENSIVA da
// agenda gravada (D-007: sem identidade honesta a parcela é descartada, NUNCA fabricada) e da sugestão do
// servidor (resíduo de centavos nas primeiras, soma exata ao centavo). O backend é a autoridade; aqui vale
// o espelho do contrato para o feedback imediato da tela.

const emCentavos = (amount: number) => Math.round(amount * 100);

test("T-F4-SEGURO-FE-1 · validatePlan aceita 1ª data válida e quantidade 1..99 (fronteiras)", () => {
  assert.deepEqual(validatePlan("2027-02-05", "3"), []);
  assert.deepEqual(validatePlan("2027-01-31", "1"), []);
  assert.deepEqual(validatePlan("2027-12-29", String(MAX_INSTALLMENTS)), []);
  assert.equal(MAX_INSTALLMENTS, 99);
});

test("T-F4-SEGURO-FE-2 · validatePlan recusa data vazia/inválida e quantidade fora de 1..99 ou não inteira", () => {
  const erroData = "Informe a data do 1º vencimento.";
  const erroQtd = `Informe uma quantidade de parcelas entre 1 e ${MAX_INSTALLMENTS}.`;

  assert.deepEqual(validatePlan("", "3"), [erroData]);
  assert.deepEqual(validatePlan("   ", "3"), [erroData]);
  assert.deepEqual(validatePlan("não-é-data", "3"), [erroData]);

  assert.deepEqual(validatePlan("2027-02-05", ""), [erroQtd]);
  assert.deepEqual(validatePlan("2027-02-05", "0"), [erroQtd]);
  assert.deepEqual(validatePlan("2027-02-05", "100"), [erroQtd]);
  assert.deepEqual(validatePlan("2027-02-05", "2,5"), [erroQtd]);
  assert.deepEqual(validatePlan("2027-02-05", "abc"), [erroQtd]);

  // Os dois problemas de uma vez, na ordem data → quantidade.
  assert.deepEqual(validatePlan("", "0"), [erroData, erroQtd]);
});

test("T-F4-SEGURO-FE-3 · adaptSchedule mapeia a agenda gravada no contrato do GET (R$ 1.000,00 em 3)", () => {
  const view = adaptSchedule({
    totalAmountCents: 100000,
    installments: [
      { titleId: "ft-1", number: 1, label: "01/03", dueDate: "2027-02-05T00:00:00.000Z", amount: 333.34, paidAmount: 0, status: "open", competencia: "2027-02" },
      { titleId: "ft-2", number: 2, label: "02/03", dueDate: "2027-03-05T00:00:00.000Z", amount: 333.33, paidAmount: 333.33, status: "paid", competencia: "2027-03" },
      { titleId: "ft-3", number: 3, label: "03/03", dueDate: "2027-04-05T00:00:00.000Z", amount: 333.33, paidAmount: 0, status: "open", competencia: "2027-04" },
    ],
  });

  assert.equal(view.totalAmountCents, 100000);
  assert.equal(view.installments.length, 3);
  assert.deepEqual(
    view.installments.map((parcela) => parcela.titleId),
    ["ft-1", "ft-2", "ft-3"],
  );
  assert.deepEqual(
    view.installments.map((parcela) => parcela.label),
    ["01/03", "02/03", "03/03"],
  );
  // Parcela paga não muda: o estado pago vem completo (paidAmount + status).
  assert.equal(view.installments[1].paidAmount, 333.33);
  assert.equal(view.installments[1].status, "paid");
  // A soma das parcelas é o valor total, em centavos.
  const soma = view.installments.reduce((total, parcela) => total + emCentavos(parcela.amount), 0);
  assert.equal(soma, view.totalAmountCents);
});

test("T-F4-SEGURO-FE-4 · adaptSchedule DEFENSIVO (D-007): parcela sem titleId honesto é descartada, nunca fabricada", () => {
  const view = adaptSchedule({
    totalAmountCents: 66667,
    installments: [
      { titleId: "ft-1", number: 1, label: "01/02", dueDate: "2027-02-05T00:00:00.000Z", amount: 333.34, paidAmount: 0, status: "open", competencia: "2027-02" },
      { number: 2, label: "02/02", dueDate: "2027-03-05T00:00:00.000Z", amount: 333.33 }, // sem titleId
      { titleId: "   ", number: 3, label: "03/03", amount: 333.33 }, // titleId em branco
    ],
  });
  assert.equal(view.installments.length, 1);
  assert.equal(view.installments[0].titleId, "ft-1");

  // Resposta degenerada → agenda vazia honesta (a UI deriva "sem agenda" daqui, nunca de flag local).
  assert.deepEqual(adaptSchedule(null), { totalAmountCents: 0, installments: [] });
  assert.deepEqual(adaptSchedule({ installments: "não-é-lista" }), { totalAmountCents: 0, installments: [] });
  assert.equal(adaptSchedule({ totalAmountCents: "abc", installments: [] }).totalAmountCents, 0);

  // status ausente → "open" (enum de negócio humanizado na UI).
  const semStatus = adaptSchedule({ installments: [{ titleId: "ft-9", amount: 10 }] });
  assert.equal(semStatus.installments[0].status, "open");
  assert.equal(semStatus.installments[0].number, null);
  assert.equal(semStatus.installments[0].label, null);
});

test("T-F4-SEGURO-FE-5 · adaptPreview mapeia a sugestão do servidor com resíduo nas primeiras (R$ 1.000,00 em 3)", () => {
  const preview = adaptPreview({
    totalAmount: 1000,
    installments: [
      { number: 1, label: "01/03", dueDate: "2027-02-05T00:00:00.000Z", amount: 333.34 },
      { number: 2, label: "02/03", dueDate: "2027-03-05T00:00:00.000Z", amount: 333.33 },
      { number: 3, label: "03/03", dueDate: "2027-04-05T00:00:00.000Z", amount: 333.33 },
    ],
  });

  assert.equal(preview.totalAmount, 1000);
  assert.deepEqual(
    preview.installments.map((parcela) => emCentavos(parcela.amount)),
    [33334, 33333, 33333],
  );
  const soma = preview.installments.reduce((total, parcela) => total + emCentavos(parcela.amount), 0);
  assert.equal(soma, emCentavos(preview.totalAmount)); // soma exata ao centavo = prêmio
});

test("T-F4-SEGURO-FE-6 · adaptPreview defensivo: número/rótulo ausentes caem no índice, valor inválido em 0", () => {
  const preview = adaptPreview({ installments: [{ dueDate: "2027-02-05T00:00:00.000Z" }, { amount: "abc" }] });
  assert.equal(preview.totalAmount, 0);
  assert.deepEqual(
    preview.installments.map((parcela) => parcela.number),
    [1, 2],
  );
  assert.deepEqual(
    preview.installments.map((parcela) => parcela.label),
    ["1", "2"],
  );
  assert.equal(preview.installments[1].amount, 0);
  assert.deepEqual(adaptPreview(undefined), { totalAmount: 0, installments: [] });
});

test("T-F4-SEGURO-FE-7 · emptyInsuranceSchedule: estado 'sem agenda' honesto por origem (api/mock/fallback + 403)", () => {
  assert.deepEqual(emptyInsuranceSchedule("api"), { totalAmountCents: 0, installments: [], source: "api", forbidden: false });
  assert.deepEqual(emptyInsuranceSchedule("mock"), { totalAmountCents: 0, installments: [], source: "mock", forbidden: false });
  assert.equal(emptyInsuranceSchedule("fallback", true).forbidden, true);
});
