import assert from "node:assert/strict";
import test from "node:test";

import { Prisma } from "@prisma/client";

import { summarizeFines } from "../src/modules/fines/fine.summary.js";

// A soma das multas saiu do Decimal do Prisma para inteiros exatos. O resultado tem de ser o mesmo do Decimal, com as 6 casas
// da coluna, valor grande, metade de centavo e ordem dos órgãos.
test("a soma das multas é igual à do Decimal do banco, no total, por órgão e na ordem", () => {
  let semente = 20261230;
  const sorteio = (limite: number) => (semente = (semente * 48271) % 2147483647) % limite;
  for (let rodada = 0; rodada < 300; rodada++) {
    const rows = Array.from({ length: 1 + sorteio(8) }, () => ({
      valor: new Prisma.Decimal(`${sorteio(20) === 0 ? "-" : ""}${sorteio(3) === 0 ? "90071992547409" : sorteio(5000)}.${String(sorteio(1_000_000)).padStart(6, "0")}`),
      status: "recebida", orgao: `Órgão ${sorteio(4)}`,
    }));
    const porOrgao = new Map<string, Prisma.Decimal>();
    for (const { orgao, valor } of rows) porOrgao.set(orgao, (porOrgao.get(orgao) ?? new Prisma.Decimal(0)).add(valor));
    const resumo = summarizeFines(rows);
    assert.equal(resumo.totalValor, rows.reduce((soma, { valor }) => soma.add(valor), new Prisma.Decimal(0)).toFixed(2));
    assert.deepEqual(
      resumo.byAgency.map(({ label, amount }) => [label, amount]),
      [...porOrgao].sort((a, b) => b[1].comparedTo(a[1])).map(([label, soma]) => [label, soma.toFixed(2)]),
    );
  }
  assert.equal(summarizeFines([{ valor: "0.005", status: "recebida", orgao: "" }]).totalValor, "0.01");
  assert.equal(summarizeFines([]).totalValor, "0.00");
  assert.throws(() => summarizeFines([{ valor: "abc", status: "recebida", orgao: "" }]));
});
