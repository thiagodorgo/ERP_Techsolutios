// B-SEG-FINANCEIRO-PATIO (§4.7) — a guarda permanente do recorte por pátio do Financeiro.
// O censo geral aceita rota nova como "da organização" com qualquer frase. Esta é mais dura: toda rota do módulo
// Financeiro diz em tests/fixtures/seg-financeiro-patio.json o que é, e todo arquivo que lê título, lançamento ou cheque
// está numa lista fechada. A rota PATIO ainda precisa de sonda no banco: tests/b-seg-financeiro-patio-db.test.ts, T-FP-19.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

type Rota = { readonly classe: string; readonly decisao?: string; readonly semLinha?: string; readonly bloco?: string };
type Leitor = { readonly alcance: "recorta" | "recebe" | "organizacao" | "aberta"; readonly motivo: string };
type Declaracao = { readonly rotas: Record<string, Rota>; readonly leitores: Record<string, Leitor> };

// Rotas que ainda não recortam: as cinco da F5 (valores e faturamento da OS). Só desce, e zera quando ela entrar.
const TETO_ABERTAS = 5;
// Rota da organização sem decisão do dono só quando a resposta não traz linha nenhuma. Lista fechada.
const SEM_LINHA = ["GET /api/v1/financial-titles/next-document"];

const declaracao = JSON.parse(readFileSync("tests/fixtures/seg-financeiro-patio.json", "utf8")) as Declaracao;
const modulos = JSON.parse(readFileSync("tests/fixtures/san3-18-route-modules.json", "utf8")) as Record<string, string>;
const doFinanceiro = Object.keys(modulos).filter((rota) => /[{,]finance[},]/.test(modulos[rota]!));

function conferirRotas(vivas: readonly string[], rotas: Record<string, Rota>, teto: number): string[] {
  const falhas = [
    ...vivas.filter((rota) => !Object.hasOwn(rotas, rota)).map((rota) => `sem-declaracao ${rota}`),
    ...Object.keys(rotas).filter((rota) => !vivas.includes(rota)).map((rota) => `declaracao-morta ${rota}`),
  ];
  for (const [rota, { classe, decisao, semLinha, bloco }] of Object.entries(rotas)) {
    if (!["PATIO", "ORGANIZACAO", "OUTRO_DONO", "ABERTA"].includes(classe)) falhas.push(`classe-desconhecida ${rota}`);
    const provada = /^D-DONO/.test(decisao ?? "") || (SEM_LINHA.includes(rota) && (semLinha ?? "").length >= 20);
    if (classe === "ORGANIZACAO" && !provada) falhas.push(`organizacao-sem-decisao ${rota}`);
    if (classe === "OUTRO_DONO" && !bloco) falhas.push(`outro-dono-sem-bloco ${rota}`);
  }
  const abertas = Object.values(rotas).filter((rota) => rota.classe === "ABERTA").length;
  if (abertas > teto) falhas.push(`abertas-acima-do-teto ${abertas}`);
  return falhas;
}

const LE_AS_TABELAS =
  /\b(financialTitle|financialEntry|cheque)\.(find|count|aggregate|groupBy)|\b(FROM|JOIN)\s+(financial_titles|financial_entries|cheques)\b/;
const CHAMA_LEITURA_PRONTA =
  /\b(createPrisma|RlsPrisma|Prisma)(FinancialSummary|FinancialSettlement|FinancialTitle|Cheque|FinancialCategory|CostCenter)Repository\b/;

function conferirLeitores(fontes: ReadonlyMap<string, string>, leitores: Record<string, Leitor>): string[] {
  const achados = [...fontes].filter(([, texto]) => LE_AS_TABELAS.test(texto) || CHAMA_LEITURA_PRONTA.test(texto)).map(([nome]) => nome);
  return [
    ...achados.filter((nome) => !Object.hasOwn(leitores, nome)).map((nome) => `leitor-sem-declaracao ${nome}`),
    ...Object.keys(leitores).filter((nome) => !achados.includes(nome)).map((nome) => `leitor-morto ${nome}`),
    ...Object.entries(leitores)
      .filter(([, leitor]) => !["recorta", "recebe", "organizacao", "aberta"].includes(leitor.alcance) || leitor.motivo.length < 20)
      .map(([nome]) => `leitor-sem-motivo ${nome}`),
  ];
}

const fontes = new Map(
  (readdirSync("src", { recursive: true }) as string[])
    .filter((nome) => nome.endsWith(".ts"))
    .map((nome) => `src/${nome.replaceAll("\\", "/")}`)
    .map((nome) => [nome, readFileSync(nome, "utf8")] as const),
);

test("T-FP-21 rota nova ou leitor novo do Financeiro sem declaração reprova", async (t) => {
  await t.test("a declaração cobre todas as rotas do módulo e todos os leitores", () => {
    assert.ok(doFinanceiro.length >= 125, `rotas do Financeiro: ${doFinanceiro.length}`);
    assert.deepEqual(conferirRotas(doFinanceiro, declaracao.rotas, TETO_ABERTAS), []);
    assert.deepEqual(conferirLeitores(fontes, declaracao.leitores), []);
    const abertas = Object.values(declaracao.rotas).filter((rota) => rota.classe === "ABERTA").length;
    assert.equal(abertas, TETO_ABERTAS, "rota separada baixa o teto no mesmo PR");
  });

  await t.test("cada desvio reprova pelo motivo certo", () => {
    const falsa = "GET /api/v1/financial-zz-falsa";
    assert.deepEqual(conferirRotas([...doFinanceiro, falsa], declaracao.rotas, TETO_ABERTAS), [`sem-declaracao ${falsa}`]);
    const com = (rota: Rota) => conferirRotas([...doFinanceiro, falsa], { ...declaracao.rotas, [falsa]: rota }, TETO_ABERTAS);
    assert.deepEqual(com({ classe: "ORGANIZACAO", decisao: "é da organização inteira, confie" }), [`organizacao-sem-decisao ${falsa}`]);
    assert.deepEqual(com({ classe: "ORGANIZACAO", semLinha: "não devolve nenhuma linha, confie" }), [`organizacao-sem-decisao ${falsa}`]);
    assert.deepEqual(com({ classe: "OUTRO_DONO" }), [`outro-dono-sem-bloco ${falsa}`]);
    assert.deepEqual(com({ classe: "ABERTA" }), [`abertas-acima-do-teto ${TETO_ABERTAS + 1}`]);
    assert.deepEqual(com({ classe: "PATIO" }), [], "a sonda dela é cobrada no banco (T-FP-19)");

    const { ["POST /api/v1/cheques/:chequeId/clear"]: _clear, ...semClear } = declaracao.rotas;
    assert.deepEqual(conferirRotas(doFinanceiro, semClear, TETO_ABERTAS), ["sem-declaracao POST /api/v1/cheques/:chequeId/clear"]);

    const novo = "src/modules/zz/zz-falso.ts";
    for (const texto of ["await tx.financialTitle.findMany({})", "SELECT 1 FROM  cheques c", "new RlsPrismaFinancialSummaryRepository(prisma)"]) {
      assert.deepEqual(conferirLeitores(new Map([...fontes, [novo, texto]]), declaracao.leitores), [`leitor-sem-declaracao ${novo}`], texto);
    }
  });
});
