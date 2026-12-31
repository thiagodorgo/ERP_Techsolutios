// D-DONO-2312-INCOMPLETO-TRATADO-NA-HORA-DA-COPIA: o cadastro incompleto não nasce nem some; a ficha pede o que falta.
// Todos os dados daqui são sintéticos.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main } from "../scripts/legacy-import/registry-sheet.js";
import { legacyPartyRole, measureM04Registry } from "../src/modules/legacy-import/importers/m04-registry-sheet.js";

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const tables = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
type Row = Record<string, string | null>;
const CPF = "529.982.247-25";
const CNPJ = "11.222.333/0001-81";
const conta = (ct_id: string, change: Row = {}): Row => ({
  ct_id, ct_empresa: "1", ct_receber_pagar: "R", ct_cliente_forn: "81", ct_banco: "7", ct_emissao: "2026-01-05", ct_vencto: "2026-01-20", ct_valor: "100.00",
  ct_quitado: "N", ct_canc: "N", ct_apagado: "N", ct_tipdoc: "55", ...change,
});
const banco = (bc_id: string, change: Row = {}): Row => ({ bc_id, bc_empresa: "1", bc_apagado: "N", bc_descricao: `Conta ${bc_id}`, ...change });
const pessoa = (pe_id: string, change: Row = {}): Row => ({ pe_id, pe_empresa: "1", pe_razao: `Pessoa ${pe_id}`, pe_ativo: null, pe_apagado: "N", ...change });
const patio = (pa_id: string, pa_empresa: string | null = "1", pa_apagado = "N") => ({ pa_id, pa_empresa, pa_apagado, pa_descricao: `Pátio ${pa_id}` });
const papel = (pe_id: string, pe_cliente: string | null, pe_fornecedor: string | null) => ({ pe_id, pe_cliente, pe_fornecedor });

const pedido = ({ contas = [conta("1")], bancos = [banco("7")], pessoas = [pessoa("81")], papeis = [papel("81", "S", "N")], patios = [patio("5")] }: {
  contas?: Row[]; bancos?: Row[]; pessoas?: Row[]; papeis?: ReturnType<typeof papel>[]; patios?: ReturnType<typeof patio>[];
} = {}) => {
  const given: Record<string, { sourceKey: string; row: Row }[]> = {
    contas: contas.map((row) => ({ sourceKey: row.ct_id!, row })), bancos: bancos.map((row) => ({ sourceKey: row.bc_id!, row })),
    pessoas: pessoas.map((row) => ({ sourceKey: row.pe_id!, row })),
  };
  const rows = Object.fromEntries(tables.map((table) => [table, given[table] ?? []]));
  return {
    input: {
      tenantId: "00000000-0000-4000-8000-000000000001", sourceSystem: "legado-sintetico", sourceSnapshot: "retrato-1",
      extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance" as const, columns: [], tables: [], manifest: {},
      m04Projection: { financialMoney: true as const, inventory, rows, manifest: Object.fromEntries(tables.map((table) => [table, rows[table]!.length])) },
    },
    documentTypes: { sourceSnapshot: "retrato-1", rows: [{ dc_id: "55", dc_descricao: "PIX", dc_apagado: "N" }] },
    partyRoles: { sourceSnapshot: "retrato-1", rows: papeis }, yards: { sourceSnapshot: "retrato-1", rows: patios },
  };
};
type Pedido = ReturnType<typeof pedido>;
const CONTA_CHEIA = { kind: "bank", bankName: "Banco Sintético", agency: "0001", accountNumber: "12345-6" };
const PESSOA_CHEIA = { document: CPF, phone: "(11) 98765-4321" };
const ficha = (accounts: Record<string, Row>, people: Record<string, Row>, change: object = {}) => {
  const list = (fills: Record<string, Row>) => Object.entries(fills).map(([legacyKey, fill]) => ({ legacyKey, fill }));
  return { version: 1, sourceSnapshot: "retrato-1", accounts: list(accounts), people: list(people), ...change };
};
const destinos = (request: Pedido, sheet?: unknown) =>
  Object.fromEntries(measureM04Registry(request, sheet).destinations.map(({ reason, count, cents }) => [reason, `${count}/${cents}`]));
const entra = (request: Pedido, conta7: Row = CONTA_CHEIA, pessoa81: Row = PESSOA_CHEIA) => destinos(request, ficha({ 7: conta7 }, { 81: pessoa81 }));
const ENTRA = { entra: "1/10000" };

test("a ficha pede só o que falta, e só de quem é citado por conta que entra ou espera", () => {
  const { sheet, destinations } = measureM04Registry(pedido({
    contas: [
      conta("1"), conta("2", { ct_banco: "8", ct_cliente_forn: "82" }),
      conta("3", { ct_canc: "S", ct_banco: "9", ct_cliente_forn: "83" }), conta("4", { ct_status_nome: "?", ct_banco: "11", ct_cliente_forn: "84" }),
    ],
    bancos: ["7", "8", "9", "10", "11"].map((id) => banco(id, id === "8" ? { bc_apagado: "S" } : {})),
    pessoas: [pessoa("81"), pessoa("82", { pe_cpfcnpj: CNPJ, pe_email: "x@example.invalid" }), pessoa("83"), pessoa("84", { pe_fone: "(11) 3333-4444" }), pessoa("85")],
    papeis: [papel("81", "S", "S"), papel("82", "S", "N"), papel("84", "N", "S")],
  }));
  assert.deepEqual(sheet.accounts.map(({ legacyKey }) => legacyKey), ["7", "11"], "a apagada não se completa por ficha; a do histórico não precisa");
  assert.deepEqual(sheet.accounts[0]!.fill, { kind: null, bankName: null, agency: null, accountNumber: null });
  assert.deepEqual(sheet.people.map(({ legacyKey, missing }) => [legacyKey, ...missing]), [["81", "document", "contact", "role"], ["84", "document"]]);
  assert.equal(sheet.sourceSnapshot, "retrato-1");
  assert.deepEqual(destinations, [{ reason: "conta_bancaria_incompleta+pessoa_incompleta", count: 1, cents: "10000" }]);
});

test("ficha vazia deixa tudo na lista; a completa faz a conta entrar", () => {
  assert.deepEqual(destinos(pedido()), { "conta_bancaria_incompleta+pessoa_incompleta": "1/10000" });
  assert.deepEqual(destinos(pedido(), ficha({}, {})), { "conta_bancaria_incompleta+pessoa_incompleta": "1/10000" });
  assert.deepEqual(entra(pedido()), ENTRA);
  const ordem = measureM04Registry(pedido(), ficha({ 7: CONTA_CHEIA }, { 81: PESSOA_CHEIA })).prepared.units.flat().map(({ origin }) => origin.table);
  assert.deepEqual(ordem, ["bancos", "pessoas", "contas"], "quem é citado nasce antes do dinheiro");
  assert.deepEqual(entra(pedido(), { ...CONTA_CHEIA }, {}), { pessoa_incompleta: "1/10000" });
  assert.deepEqual(entra(pedido(), {}), { conta_bancaria_incompleta: "1/10000" });
});

test("o campo que o cadastro normal recusa deixa a conta na lista, com o motivo na conferência", () => {
  for (const change of [{ kind: null }, { kind: "poupanca" }, { bankName: "" }, { agency: null }, { accountNumber: "  " }, { accountNumber: "x".repeat(41) }] as Row[]) {
    assert.deepEqual(entra(pedido(), { ...CONTA_CHEIA, ...change }), { conta_bancaria_incompleta: "1/10000" }, JSON.stringify(change));
  }
  assert.deepEqual(entra(pedido(), { kind: "cash" }), ENTRA, "caixa não tem agência nem número");
  assert.deepEqual(entra(pedido(), { kind: "cash", agency: "x".repeat(41) }), { conta_bancaria_incompleta: "1/10000" }, "o que foi recusado não some calado");
  for (const change of [{ document: "111.111.111-11" }, { document: null }, { phone: "12" }, { phone: null }, { phone: null, email: "sem-arroba" }, { role: "sócio" }] as Row[]) {
    assert.deepEqual(entra(pedido(), CONTA_CHEIA, { ...PESSOA_CHEIA, ...change }), { pessoa_incompleta: "1/10000" }, JSON.stringify(change));
  }
  const { refusals } = measureM04Registry(pedido(), ficha({ 7: { ...CONTA_CHEIA, kind: "poupanca" } }, { 81: { ...PESSOA_CHEIA, document: "1" } }));
  assert.deepEqual(refusals.map(({ table, field, reason }) => [table, field, reason]), [["bancos", "kind", "invalid"], ["pessoas", "document", "invalid"]]);
});

test("o retrato nunca é trocado pela ficha: valor diferente vai à lista como conflito", () => {
  const cheia = { pe_cpfcnpj: CPF, pe_fone: "(11) 98765-4321", pe_email: "a@example.invalid" };
  const request = pedido({ pessoas: [pessoa("81", cheia)] });
  assert.deepEqual(entra(request, CONTA_CHEIA, {}), ENTRA);
  assert.deepEqual(entra(request, CONTA_CHEIA, { document: "52998224725", phone: "11987654321", email: "A@example.invalid", role: "cliente" }), ENTRA, "a mesma resposta não é conflito");
  for (const change of [{ document: CNPJ }, { phone: "(11) 90000-0000" }, { email: "b@example.invalid" }] as Row[]) {
    assert.deepEqual(entra(request, CONTA_CHEIA, change), { pessoa_em_conflito: "1/10000" }, JSON.stringify(change));
  }
  assert.deepEqual(entra(request, CONTA_CHEIA, { role: "fornecedor" }), { pessoa_incompleta: "1/10000" }, "o papel marcado no retrato também não se troca");
  assert.deepEqual(entra(pedido({ pessoas: [pessoa("81", { pe_cpfcnpj: "123" })] })), { pessoa_em_conflito: "1/10000" }, "o ilegível do retrato pede decisão");
});

test("texto do retrato que não cabe no cadastro continua informado: a ficha não passa por cima", () => {
  const cheia = { document: CPF, phone: "(11) 98765-4321", email: "a@example.invalid" };
  const longos: Row = { pe_cpfcnpj: `${CNPJ} e outro`, pe_fone: "(11) 3333-4444 ramal 555", pe_email: `${"b".repeat(150)}@example.invalid` };
  for (const [coluna, valor] of [...Object.entries(longos), ["pe_cpfcnpj", "1\0"], ["pe_fone", "\0"], ["pe_email", "x\0"]] as const) {
    const request = pedido({ pessoas: [pessoa("81", { [coluna]: valor })] });
    assert.deepEqual(entra(request, CONTA_CHEIA, cheia), { pessoa_em_conflito: "1/10000" }, JSON.stringify([coluna, valor]));
    assert.equal(measureM04Registry(request, ficha({}, { 81: cheia })).refusals.filter(({ reason }) => reason === (coluna === "pe_cpfcnpj" && valor !== "1\0" ? "change_not_confirmed" : "differs_from_snapshot")).length, 1, coluna);
  }
  for (const vazio of [null, "", "   "]) {
    assert.deepEqual(entra(pedido({ pessoas: [pessoa("81", { pe_cpfcnpj: vazio, pe_fone: vazio, pe_email: vazio })] }), CONTA_CHEIA, cheia), ENTRA, "em branco é ausente");
  }
  assert.deepEqual(entra(pedido({ pessoas: [pessoa("81", { pe_fone: "(11)   98765   -   4321" })] })), ENTRA, "o mesmo número, só espaçado, não é conflito");
});

test("documento ilegível: a ficha mostra o valor antigo e só troca com confirmação, guardando o que havia", () => {
  const ilegivel = "529.982.247-2X";
  const cheia = { pe_fone: "(11) 98765-4321" };
  const pede = (pe_cpfcnpj: string | null, change: Row = {}, papeis = [papel("81", "S", "N")]) => pedido({ pessoas: [pessoa("81", { ...cheia, pe_cpfcnpj, ...change })], papeis });
  const mede = (request: Pedido, fill: Row) => measureM04Registry(request, ficha({ 7: CONTA_CHEIA }, { 81: fill }));
  const recusas = (request: Pedido, fill: Row) => mede(request, fill).refusals.map(({ field, reason }) => [field, reason]);
  const troca = { document: CPF, confirmDocumentChange: "sim" };

  const [linha] = measureM04Registry(pede(` ${ilegivel} `)).sheet.people;
  assert.deepEqual([linha!.missing, linha!.snapshotDocument, linha!.fill.confirmDocumentChange], [["document"], ilegivel, null]);
  assert.equal("snapshotDocument" in measureM04Registry(pede(null)).sheet.people[0]!, false, "sem valor antigo não há o que trocar");
  assert.deepEqual(measureM04Registry(pede(CPF)).sheet.people, [], "o legível não aparece para ser trocado");
  const [semContato] = measureM04Registry(pede(CPF, { pe_fone: null })).sheet.people;
  assert.deepEqual([semContato!.missing, "snapshotDocument" in semContato!], [["contact"], false], "quem falta outro dado não expõe o documento legível");

  for (const confirmDocumentChange of ["sim", " Sim "]) assert.deepEqual(entra(pede(ilegivel), CONTA_CHEIA, { document: CPF, confirmDocumentChange }), ENTRA);
  const pessoaDe = (request: Pedido, fill: Row) => mede(request, fill).prepared.units.flat().find(({ origin }) => origin.table === "pessoas")!.accountParty as { document?: string; replacedDocument?: string };
  assert.deepEqual([pessoaDe(pede(` ${ilegivel} `), troca).document, pessoaDe(pede(` ${ilegivel} `), troca).replacedDocument], ["52998224725", ilegivel]);
  assert.equal(pessoaDe(pede(null), troca).replacedDocument, undefined, "completar o que faltava não é troca");

  for (const confirmDocumentChange of [null, "", "não", "nao"]) {
    assert.deepEqual(recusas(pede(ilegivel), { document: CPF, confirmDocumentChange }), [["document", "change_not_confirmed"]]);
    assert.deepEqual(entra(pede(ilegivel), CONTA_CHEIA, { document: CPF, confirmDocumentChange }), { pessoa_em_conflito: "1/10000" });
  }
  assert.deepEqual(recusas(pede(ilegivel), { document: CPF, confirmDocumentChange: "talvez" })[0], ["confirmDocumentChange", "invalid"]);
  assert.deepEqual([recusas(pede(ilegivel), { ...troca, document: "111.111.111-11" }), entra(pede(ilegivel), CONTA_CHEIA, { ...troca, document: "111.111.111-11" })],
    [[["document", "invalid"]], { pessoa_incompleta: "1/10000" }], "a troca também passa pelo dígito");
  assert.deepEqual(entra(pede(ilegivel), CONTA_CHEIA, { confirmDocumentChange: "sim" }), { pessoa_incompleta: "1/10000" }, "confirmar sem documento não troca nada");
  assert.deepEqual([recusas(pede(CNPJ), troca), entra(pede(CNPJ), CONTA_CHEIA, troca)], [[["document", "differs_from_snapshot"]], { pessoa_em_conflito: "1/10000" }], "o legível não se troca nem confirmado");
  for (const semGuarda of ["1\0", "9".repeat(513)]) {
    assert.deepEqual([recusas(pede(semGuarda), troca), entra(pede(semGuarda), CONTA_CHEIA, troca)], [[["document", "differs_from_snapshot"]], { pessoa_em_conflito: "1/10000" }], "o valor antigo que não dá para guardar não se troca");
  }
  const apagada = pede(ilegivel, { pe_apagado: "S" });
  assert.deepEqual([measureM04Registry(apagada).sheet.people, entra(apagada, CONTA_CHEIA, troca)], [[], { pessoa_incompleta: "1/10000" }], "pessoa apagada fica de fora");
  const dono = pedido({ pessoas: [pessoa("81", { ...cheia, pe_cpfcnpj: ilegivel }), pessoa("82", { pe_cpfcnpj: CPF, pe_email: "x@example.invalid" })] });
  assert.deepEqual(entra(dono, CONTA_CHEIA, troca), { pessoa_em_conflito: "1/10000" }, "o documento corrigido que já é de outra pessoa não escolhe ninguém");
});

test("fornecedor só nasce com pátio: das contas dele quando o retrato prova, senão da ficha", () => {
  const cheia = { pe_cpfcnpj: CPF, pe_email: "a@example.invalid" };
  const paga = (id: string, change: Row = {}) => conta(id, { ct_receber_pagar: "P", ...change });
  const pede = (contas: Row[], patios: ReturnType<typeof patio>[], papeis = [papel("81", "N", "S")]) => pedido({ contas, patios, papeis, pessoas: [pessoa("81", cheia)] });
  const falta = (request: Pedido) => measureM04Registry(request).sheet.people.map(({ missing }) => missing);
  const provado = pede([paga("1")], [patio("5"), patio("6", "2"), patio("7", "1", "S")]);
  assert.deepEqual(entra(provado, CONTA_CHEIA, {}), ENTRA, "a empresa da conta tem um só pátio vivo");
  assert.deepEqual(falta(provado), []);
  const cinco = [patio("5"), patio("6")];
  for (const [motivo, request] of Object.entries({
    "empresa com dois pátios": pede([paga("1")], cinco), "empresa sem pátio": pede([paga("1")], [patio("5", "2")]),
    "só pátio apagado": pede([paga("1")], [patio("5", "1", "S")]), "conta sem empresa": pede([paga("1", { ct_empresa: null })], [patio("5"), patio("6", null)]),
    "outra conta dele, mesmo no histórico, não prova": pede([paga("1"), paga("2", { ct_empresa: "3", ct_canc: "S" })], [patio("5"), patio("6")].map((row, i) => i ? { ...row, pa_empresa: "2" } : row)),
  })) {
    assert.deepEqual(falta(request), [["yards"]], motivo);
    assert.deepEqual(entra(request, CONTA_CHEIA, {}), { pessoa_incompleta: "1/10000" }, motivo);
  }
  const aberto = pede([paga("1")], cinco);
  for (const yards of ["5", " 5 , 6 ", "6"]) assert.deepEqual(entra(aberto, CONTA_CHEIA, { yards }), ENTRA, yards);
  for (const yards of ["50", "5,50", ",", "Pátio 5"]) {
    const { refusals, destinations } = measureM04Registry(aberto, ficha({ 7: CONTA_CHEIA }, { 81: { yards } }));
    assert.deepEqual(refusals.map(({ field, reason }) => [field, reason]), [["yards", "invalid"]], yards);
    assert.equal(destinations[0]!.reason, "pessoa_incompleta");
  }
  assert.deepEqual(entra(pede([paga("1")], [patio("5"), patio("7", "1", "S"), patio("6", "2")]), CONTA_CHEIA, { yards: "7" }), { pessoa_incompleta: "1/10000" }, "pátio apagado não serve");
  assert.deepEqual(entra(provado, CONTA_CHEIA, { yards: "5,6" }), ENTRA, "a ficha pode somar pátio ao provado");
  assert.deepEqual(entra(provado, CONTA_CHEIA, { yards: "6" }), { pessoa_incompleta: "1/10000" }, "e não pode tirar o provado");
  const yardsDe = (request: Pedido, fill: Row = {}) => measureM04Registry(request, ficha({}, { 81: fill })).prepared.units.flat()
    .map(({ accountParty }) => accountParty).filter((party) => party && "document" in party).map((party) => (party as { yards: readonly string[] }).yards);
  const duas = pede([paga("1"), paga("2", { ct_empresa: "2" })], [patio("5"), patio("6", "2")]);
  assert.deepEqual([yardsDe(provado), yardsDe(duas), yardsDe(aberto, { yards: "6, 5,6" })], [[["5"]], [["5", "6"]], [["6", "5"]]]);
  assert.deepEqual(measureM04Registry(aberto).sheet.yards, [{ legacyKey: "5", name: "Pátio 5" }, { legacyKey: "6", name: "Pátio 6" }]);
  const cliente = pede([conta("1")], cinco, [papel("81", "S", "N")]);
  assert.deepEqual([falta(cliente), entra(cliente, CONTA_CHEIA, {})], [[], ENTRA], "cliente não tem vínculo de pátio");
  assert.deepEqual(entra(cliente, CONTA_CHEIA, { yards: "5" }), { pessoa_incompleta: "1/10000" }, "resposta que não cabe não some calada");
  assert.deepEqual(falta(pede([paga("1")], cinco, [papel("81", "S", "S")])), [["role", "yards"]]);
});

test("sem pátio provado, o fornecedor nasce na filial da empresa antiga: só com o de-para aprovado e todas as contas resolvidas", () => {
  const cheia = { pe_cpfcnpj: CPF, pe_email: "a@example.invalid" };
  const [centro, norte] = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2"];
  const paga = (id: string, change: Row = {}) => conta(id, { ct_receber_pagar: "P", ...change });
  const dois = [patio("5"), patio("6")];
  const pede = (contas: Row[], change: object, patios = dois, papeis = [papel("81", "N", "S")]) => {
    const request = pedido({ contas, patios, papeis, pessoas: [pessoa("81", cheia)] });
    return { ...request, input: { ...request.input, ...change } };
  };
  const aprovado = (sourceOrganizationMap: Record<string, string>) => ({ sourceOrganizationMapVersion: "v1", sourceOrganizationMap });
  const falta = (request: Pedido) => measureM04Registry(request).sheet.people.map(({ missing }) => missing);
  const vinculos = (request: Pedido, fill: Row = {}) => measureM04Registry(request, ficha({}, { 81: fill })).prepared.units.flat()
    .map(({ accountParty }) => accountParty as { yards?: readonly string[]; branches?: readonly string[] } | undefined)
    .filter((party) => party && "document" in party).map((party) => [party!.yards, party!.branches]);

  const resolvido = pede([paga("1")], aprovado({ 1: centro }));
  assert.deepEqual([falta(resolvido), entra(resolvido, CONTA_CHEIA, {}), vinculos(resolvido)], [[], ENTRA, [[[], [centro]]]]);
  const duas = [paga("1"), paga("2", { ct_empresa: "2", ct_canc: "S" })];
  assert.deepEqual(vinculos(pede(duas, aprovado({ 1: norte, 2: centro }))), [[[], [centro, norte]]], "um vínculo para cada filial");
  assert.deepEqual(vinculos(pede(duas, aprovado({ 1: centro, 2: centro }))), [[[], [centro]]], "duas empresas na mesma filial dão um vínculo");
  for (const [motivo, request] of Object.entries({
    "sem de-para": pede([paga("1")], {}),
    "de-para sem versão aprovada": pede([paga("1")], { sourceOrganizationMap: { 1: centro } }),
    "versão em branco": pede([paga("1")], { ...aprovado({ 1: centro }), sourceOrganizationMapVersion: " " }),
    "uma conta de empresa fora do de-para": pede(duas, aprovado({ 1: centro })),
    "uma conta sem empresa": pede([paga("1"), paga("2", { ct_empresa: null, ct_canc: "S" })], aprovado({ 1: centro })),
    "nome herdado do objeto não é empresa": pede([paga("1", { ct_empresa: "constructor" })], aprovado({ 1: centro })),
  })) {
    assert.deepEqual(falta(request), [["yards"]], motivo);
    assert.deepEqual(entra(request, CONTA_CHEIA, {}), { pessoa_incompleta: "1/10000" }, motivo);
  }
  const provado = pede([paga("1")], aprovado({ 1: centro }), [patio("5")]);
  assert.deepEqual(vinculos(provado), [[["5"], []]], "o pátio provado vale antes da filial");
  assert.deepEqual(entra(provado, CONTA_CHEIA, { yards: "6" }), { pessoa_incompleta: "1/10000" }, "resposta recusada não cai na filial");
  const outroVivo = pede([paga("1")], aprovado({ 1: centro }), [patio("5"), patio("6", "2")]);
  assert.deepEqual(entra(outroVivo, CONTA_CHEIA, { yards: "6" }), { pessoa_incompleta: "1/10000" }, "trocar o pátio provado por outro vivo também não cai na filial");
  assert.deepEqual(vinculos(resolvido, { yards: "6" }), [[["6"], []]], "e o pátio escolhido na ficha também");
  assert.deepEqual(vinculos(pede([conta("1")], aprovado({ 1: centro }), dois, [papel("81", "S", "N")])), [[[], []]], "cliente não tem vínculo");
});

test("papel: só a marca clara vale; com as duas ou nenhuma a ficha decide, e o papel tem de servir à conta", () => {
  assert.equal(legacyPartyRole(papel("1", "S", "N")), "Customer");
  assert.equal(legacyPartyRole(papel("1", " n ", "s")), "Supplier");
  for (const [cliente, fornecedor] of [["S", "S"], ["N", "N"], ["S", null], [null, "S"], ["", ""]] as const) {
    assert.equal(legacyPartyRole(papel("1", cliente, fornecedor)), undefined);
    const request = pedido({ papeis: [papel("81", cliente, fornecedor)] });
    assert.deepEqual(entra(request), { pessoa_incompleta: "1/10000" });
    assert.deepEqual(entra(request, CONTA_CHEIA, { ...PESSOA_CHEIA, role: "cliente" }), ENTRA);
  }
  assert.deepEqual(entra(pedido({ papeis: [papel("81", "N", "S")] })), { pessoa_com_outro_papel: "1/10000" });
});

test("pessoa sem a marca de ativa conta como não informada; só N barra", () => {
  for (const pe_ativo of [null, "", " ", "S", "s"]) assert.deepEqual(entra(pedido({ pessoas: [pessoa("81", { pe_ativo })] })), ENTRA, String(pe_ativo));
  for (const pe_ativo of ["N", " n "]) assert.deepEqual(entra(pedido({ pessoas: [pessoa("81", { pe_ativo })] })), { pessoa_incompleta: "1/10000" });
});

test("documento repetido e nome repetido não escolhem ninguém", () => {
  const request = pedido({ pessoas: [pessoa("81"), pessoa("82", { pe_cpfcnpj: CPF, pe_email: "x@example.invalid" })] });
  assert.deepEqual(entra(request), { pessoa_em_conflito: "1/10000" }, "o documento da ficha já é de outra pessoa do retrato");
  assert.deepEqual(entra(pedido({ bancos: [banco("7"), banco("8", { bc_descricao: "CONTA 7" })] })), ENTRA, "a outra conta de mesmo nome não nasce");
  const duas = (change: Row, segunda: Row) => destinos(
    pedido({ contas: [conta("1"), conta("2", { ct_banco: "8", ct_valor: "7.00" })], bancos: [banco("7"), banco("8", change)] }),
    ficha({ 7: CONTA_CHEIA, 8: { ...CONTA_CHEIA, ...segunda } }, { 81: PESSOA_CHEIA }));
  const segundaEspera = { conta_bancaria_repetida: "1/700", ...ENTRA };
  assert.deepEqual(duas({ bc_descricao: "CONTA 7" }, { accountNumber: "9" }), segundaEspera, "mesmo nome");
  assert.deepEqual(duas({}, {}), segundaEspera, "mesmo banco, agência e número");
  assert.deepEqual(duas({}, { accountNumber: "9" }), { entra: "2/10700" });
  const homonimas = (marca: "R" | "P", papeis: [string, string]) => destinos(pedido({
    contas: ["81", "82"].map((id) => conta(id, { ct_cliente_forn: id, ct_receber_pagar: marca })),
    pessoas: ["81", "82"].map((id) => pessoa(id, { pe_razao: "Homônima" })), papeis: ["81", "82"].map((id) => papel(id, ...papeis)),
  }), ficha({ 7: CONTA_CHEIA }, { 81: PESSOA_CHEIA, 82: { ...PESSOA_CHEIA, document: CNPJ } }));
  assert.deepEqual(homonimas("P", ["N", "S"]), { ...ENTRA, pessoa_repetida: "1/10000" }, "fornecedor não repete nome");
  assert.deepEqual(homonimas("R", ["S", "N"]), { entra: "2/20000" }, "cliente pode ter homônimo");
});

test("a ficha é do mesmo retrato e só fala de cadastro que existe nele", () => {
  const recusa = (sheet: unknown, message: string) => assert.throws(() => measureM04Registry(pedido(), sheet), { message });
  recusa(ficha({}, {}, { sourceSnapshot: "retrato-2" }), "legacy_m04_sheet_snapshot_mismatch");
  recusa(ficha({ 70: CONTA_CHEIA }, {}), "legacy_m04_sheet_key_unknown");
  recusa(ficha({}, { 810: PESSOA_CHEIA }), "legacy_m04_sheet_key_unknown");
  recusa(ficha({}, {}, { people: [{ legacyKey: "81", fill: {} }, { legacyKey: "81", fill: {} }] }), "legacy_m04_sheet_key_repeated");
  for (const sheet of [null, [], {}, ficha({}, {}, { version: 2 }), ficha({}, {}, { accounts: {} }), ficha({ 7: { saldo: "1" } }, {}), ficha({}, { 81: { document: 1 } as never })]) {
    recusa(sheet, "legacy_m04_sheet_invalid");
  }
  assert.throws(() => measureM04Registry({ ...pedido(), partyRoles: { sourceSnapshot: "retrato-2", rows: [] } }), { message: "legacy_m04_party_roles_snapshot_mismatch" });
  assert.throws(() => measureM04Registry({ ...pedido(), partyRoles: undefined } as never), { message: "legacy_m04_party_roles_required" });
  assert.throws(() => measureM04Registry({ ...pedido(), yards: { sourceSnapshot: "retrato-2", rows: [] } }), { message: "legacy_m04_yards_snapshot_mismatch" });
  assert.throws(() => measureM04Registry({ ...pedido(), yards: undefined }), { message: "legacy_m04_yards_required" });
});

test("o comando grava a ficha fora do repositório, confere a preenchida e só mostra quantidades", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "ficha-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const request = join(folder, "pedido.json");
  const blank = join(folder, "ficha.json");
  const filled = join(folder, "preenchida.json");
  await writeFile(request, JSON.stringify(pedido()));
  const recorded = await main([request, blank], {});
  assert.deepEqual(recorded, {
    status: "recorded", accounts: 1, people: 1, missing: { accountNumber: 1, agency: 1, bankName: 1, contact: 1, document: 1, kind: 1 }, refused: {},
    destinations: [{ reason: "conta_bancaria_incompleta+pessoa_incompleta", count: 1, cents: "10000" }],
  });
  const sheet = JSON.parse(await readFile(blank, "utf8"));
  assert.equal(sheet.people[0].name, "Pessoa 81");
  Object.assign(sheet.accounts[0].fill, CONTA_CHEIA);
  Object.assign(sheet.people[0].fill, PESSOA_CHEIA);
  await writeFile(filled, JSON.stringify(sheet));
  const checked = await main(["--check", request, filled], {});
  assert.deepEqual([checked.status, checked.accounts, checked.destinations], ["checked", 1, [{ reason: "entra", count: 1, cents: "10000" }]]);
  assert.doesNotMatch(JSON.stringify([recorded, checked]), /Pessoa 81|Conta 7|529|98765/);
  await assert.rejects(main([request, blank], {}), { message: "evidence_destination_exists" });
  await assert.rejects(main([request, new URL("../ficha.json", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")], {}), { message: "evidence_destination_inside_repository" });
  await assert.rejects(main([request], {}), { message: "registry_sheet_usage" });
  await assert.rejects(main([request, join(folder, "x.json")], { NODE_ENV: "production" }), { message: "evidence_production_forbidden" });
});
