// B-LEG-M08-08 F2 — planner puro das pessoas (T-P1..T-P18, C4 l.1093–1110).
// Somente os 18 testes T-P; I/D/S/archive-schema ficam nos próprios arquivos (EMENDA-F2-P (i)).
// Vermelho real antes do código: cada teste exercita o produto (funções de m08.ts), sem assert.fail fixo.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LEGACY_VE_PROC_CIDADE_REMEDIADA,
  legacyAddress,
  legacyBankAccountRead,
  legacyDocument,
  legacyEmail,
  legacyPartyKinds,
  legacyPersonName,
  legacyPhone,
  planLegacyDocumentParties,
  planLegacyEntryParties,
  planLegacyRegistryPeople,
  planLegacySplitPersonTypes,
  planLegacyYardParties,
  summarizePartyDeduplication,
  type LegacyM08Row,
} from "../src/modules/legacy-import/importers/m08.js";
import { addressKey, nameKey, phoneKey } from "../src/modules/parties/merge/party-dedup.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// CPF/CNPJ sintéticos VÁLIDOS (dígito verificador correto), gerados só para o ensaio.
const CPF_VALID = "52998224725";
const CPF_VALID_2 = "11144477735";
const CNPJ_VALID = "11222333000181";

function entryRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM08Row {
  return {
    ve_id: "1",
    ve_empresa: "EMP1",
    ve_data_entrada: "2024-03-10",
    ve_prop_nome: "João Da Silva",
    ve_prop_cpfcnpj: CPF_VALID,
    ve_prop_end: "Rua A",
    ve_prop_end_num: "100",
    ve_prop_bairro: "Centro",
    ve_prop_cidade: "São Paulo",
    ve_prop_uf: "SP",
    ve_prop_cep: "01001000",
    ve_prop_fone: "1133334444",
    ve_prop_email: "joao@example.com",
    ...overrides,
  };
}

test("T-P1 documento valido por digito verificador", () => {
  const cpf = legacyDocument(CPF_VALID, "N", "");
  assert.equal(cpf.documentType, "CPF");
  assert.equal(cpf.documentKey, CPF_VALID);
  assert.equal(cpf.confidence, "CONFIRMED");
  assert.equal(cpf.hold, null);
  const cnpj = legacyDocument(CNPJ_VALID, "N", "");
  assert.equal(cnpj.documentType, "CNPJ");
  assert.equal(cnpj.documentKey, CNPJ_VALID);
  assert.equal(cnpj.confidence, "CONFIRMED");
  // só dígitos: a máscara não entra na chave
  const masked = legacyDocument("529.982.247-25", "N", "");
  assert.equal(masked.documentKey, CPF_VALID);
  assert.equal(masked.confidence, "CONFIRMED");
});

test("T-P2 documento invalido fica provisional e em espera", () => {
  const allEqual = legacyDocument("11111111111", "N", "");
  assert.notEqual(allEqual.confidence, "CONFIRMED");
  assert.equal(allEqual.documentKey, null);
  assert.equal(allEqual.hold, "DOCUMENTO_INVALIDO");
  const zero = legacyDocument("00000000000", "N", "");
  assert.equal(zero.hold, "DOCUMENTO_INVALIDO");
  assert.equal(zero.documentKey, null);
  const cep = legacyDocument("01001000", "N", ""); // 8 dígitos = CEP
  assert.equal(cep.hold, "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO");
  assert.equal(cep.documentKey, null);
  const phone = legacyDocument("01133334444", "N", ""); // 11 começando por 0 = fone
  assert.equal(phone.hold, "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO");
  assert.equal(phone.documentKey, null);
  const badDigit = legacyDocument("52998224724", "N", ""); // 11 dígitos, verificador errado
  assert.equal(badDigit.hold, "DOCUMENTO_INVALIDO");
  assert.notEqual(badDigit.confidence, "CONFIRMED");
  // o valor original permanece para o retrato/acervo
  assert.equal(badDigit.rawValue, "52998224724");
});

test("T-P3 estrangeiro nunca vira CPF", () => {
  // código que seria CPF inválido: mesmo assim NÃO passa por isValidCpf
  const foreign = legacyDocument("12345678901", "S", "EXT-99");
  assert.equal(foreign.documentType, "FOREIGN");
  assert.equal(foreign.documentKey, "EXT-99");
  assert.equal(foreign.documentCountry, null);
  assert.equal(foreign.hold, null);
  const noCode = legacyDocument("", "S", "");
  assert.equal(noCode.documentType, "FOREIGN");
  assert.equal(noCode.documentKey, null);
});

test("T-P4 nome preserva grafia do retrato", () => {
  assert.equal(legacyPersonName("João Da Silva"), "João Da Silva");
  assert.equal(legacyPersonName("  MARIA de Souza  "), "  MARIA de Souza  ");
  assert.equal(legacyPersonName(""), null);
  assert.equal(legacyPersonName(null), null);
  // display_name = entrada mais recente com documento válido
  const plan = planLegacyEntryParties([
    entryRow({ ve_id: "1", ve_data_entrada: "2024-01-01", ve_prop_nome: "Nome Antigo", ve_prop_cpfcnpj: CPF_VALID }),
    entryRow({ ve_id: "2", ve_data_entrada: "2024-06-01", ve_prop_nome: "Nome Recente", ve_prop_cpfcnpj: CPF_VALID }),
  ]);
  assert.equal(plan.parties.length, 1);
  assert.equal(plan.parties[0]!.displayName, "Nome Recente");
});

test("T-P5 endereco por entrada usa chave normalizada", () => {
  const a = legacyAddress(entryRow({ ve_data_entrada: "2024-03-10" }), "ve_prop");
  assert.ok(a);
  assert.equal(a!.kind, "ADDRESS");
  assert.equal(a!.source, "legacy_import");
  assert.deepEqual(a!.validFrom, new Date("2024-03-10T12:00:00.000Z"));
  assert.equal(a!.normalizedKey, addressKey("01001000", "100"));
  const b = legacyAddress(entryRow({ ve_id: "2", ve_data_entrada: "2024-05-01" }), "ve_prop");
  assert.equal(b!.normalizedKey, a!.normalizedKey); // mesmo CEP+número → uma chave
});

test("T-P6 fone e email invalidos vao a espera", () => {
  const phone = legacyPhone("11abc3333");
  assert.equal(phone.hold, "FONE_COM_TEXTO");
  assert.equal(phone.contact, null);
  const okPhone = legacyPhone("1133334444");
  assert.equal(okPhone.hold, null);
  assert.ok(okPhone.contact);
  assert.equal(okPhone.contact!.kind, "PHONE");
  const email = legacyEmail("sem-arroba");
  assert.equal(email.hold, "EMAIL_INVALIDO");
  assert.equal(email.contact, null);
  const okEmail = legacyEmail("joao@example.com");
  assert.equal(okEmail.hold, null);
  assert.ok(okEmail.contact);
  assert.equal(okEmail.contact!.kind, "EMAIL");
});

test("T-P7 documento igual reaproveita pessoa com dois retratos", () => {
  const plan = planLegacyEntryParties([
    entryRow({ ve_id: "1", ve_prop_nome: "Nome Um", ve_prop_cpfcnpj: CPF_VALID }),
    entryRow({ ve_id: "2", ve_prop_nome: "Nome Dois", ve_prop_cpfcnpj: CPF_VALID }),
  ]);
  assert.equal(plan.parties.length, 1);
  assert.equal(plan.parties[0]!.snapshots.length, 2);
  assert.equal(plan.parties[0]!.document.documentKey, CPF_VALID);
});

test("T-P8 homonimos sem documento nao fundem", () => {
  const plan = planLegacyEntryParties([
    entryRow({ ve_id: "1", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" }),
    entryRow({ ve_id: "2", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" }),
  ]);
  assert.equal(plan.parties.length, 2);
});

test("T-P9 mesmo nome documentos distintos nao fundem", () => {
  const plan = planLegacyEntryParties([
    entryRow({ ve_id: "1", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: CPF_VALID }),
    entryRow({ ve_id: "2", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: CPF_VALID_2 }),
  ]);
  assert.equal(plan.parties.length, 2);
  const metrics = summarizePartyDeduplication(plan.parties);
  assert.equal(metrics.autoMerges, 0);
});

test("T-P10 proximidade sem documento gera sugestao sem fusao", () => {
  const plan = planLegacyEntryParties([
    entryRow({ ve_id: "1", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" }),
    entryRow({ ve_id: "2", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "", ve_prop_fone: "1133334444" }),
  ]);
  assert.equal(plan.parties.length, 2); // nunca funde
  const metrics = summarizePartyDeduplication(plan.parties);
  assert.ok(metrics.suggestions >= 1);
  assert.equal(metrics.autoMerges, 0);
  assert.equal(nameKey("Mesmo Nome"), nameKey("mesmo nome"));
  assert.equal(phoneKey("1133334444"), phoneKey("1133334444"));
  const executor = readFileSync(path.join(ROOT, "src/modules/legacy-import/importers/m08.import.ts"), "utf8");
  assert.match(executor, /result\.autoMerges \+= metrics\.autoMerges;/);
});

test("T-P11 procurador sem nome fica em espera", () => {
  const withName = planLegacyEntryParties([
    entryRow({ ve_tem_procurador: "S", ve_proc_nome: "Procurador Nome", ve_proc_cpfcnpj: CPF_VALID_2 }),
  ]);
  const attorneyRoles = withName.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(attorneyRoles.includes("ATTORNEY"));
  const withoutName = planLegacyEntryParties([
    entryRow({ ve_tem_procurador: "S", ve_proc_nome: "" }),
  ]);
  const roles2 = withoutName.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(!roles2.includes("ATTORNEY"));
  assert.ok(withoutName.holds.some((h) => h.code === "PROCURADOR_SEM_DADOS"));
});

test("T-P12 condutor e destinatario tem provas separadas", () => {
  const entry = planLegacyEntryParties([
    entryRow({ ve_condutor_nome: "Condutor Nome", ve_condutor_cpf: CPF_VALID_2 }),
  ]);
  const entryRoles = entry.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(entryRoles.includes("DRIVER"));
  assert.ok(!entryRoles.includes("RECIPIENT")); // RECIPIENT não nasce do condutor
  const doc = planLegacyDocumentParties([
    {
      vd_id: "10", vd_empresa: "EMP1", vd_data: "2024-03-10", vd_tipo_documento: "Liberação",
      vd_lib_nome: "Destinatario Nome", vd_lib_cpfcnpj: CPF_VALID_2, vd_lib_cnh: "123",
      vd_lib_cep: "01001000", vd_lib_end: "Rua B", vd_lib_end_num: "200", vd_lib_cidade: "São Paulo", vd_lib_uf: "SP",
    },
  ]);
  const docRoles = doc.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(docRoles.includes("RECIPIENT"));
  // divergência condutor × liberação → ambíguo, só DRIVER
  const ambiguous = planLegacyDocumentParties([
    {
      vd_id: "11", vd_empresa: "EMP1", vd_data: "2024-03-10", vd_tipo_documento: "Liberação",
      vd_lib_nome: "Destinatario Nome", vd_lib_cpfcnpj: CPF_VALID_2,
      ve_condutor_nome: "Outro Condutor", ve_condutor_cpf: CPF_VALID,
    },
  ]);
  assert.ok(ambiguous.holds.some((h) => h.code === "CONDUTOR_PAPEL_AMBIGUO"));
  const ambRoles = ambiguous.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(!ambRoles.includes("RECIPIENT"));
});

test("T-P13 observacao de entrada nao gera espera nem contamina a cidade do procurador", () => {
  assert.equal(LEGACY_VE_PROC_CIDADE_REMEDIADA, false);
  const mixed = planLegacyEntryParties([
    entryRow({
      ve_tem_procurador: "S", ve_proc_nome: "Procurador", ve_proc_cpfcnpj: CPF_VALID_2,
      ve_proc_cidade: "Cidade Medida", ve_proc_cep: "01001000", ve_proc_end_num: "5",
      ve_obs_entrada: "observação que desloca o leitor",
    }),
  ]);
  assert.ok(!mixed.holds.some((h) => h.code === "MEDICAO_MISTURADA"));
  const attorney = mixed.parties.find((party) => party.roles.some((role) => role.role === "ATTORNEY"));
  assert.ok(attorney);
  assert.equal(attorney.document.documentKey, CPF_VALID_2);
  assert.equal(attorney.contacts.find((c) => c.kind === "ADDRESS"), undefined);
  const procAddress = attorney.snapshots[0]?.contacts.find((c) => c.kind === "ADDRESS");
  assert.ok(procAddress);
  assert.equal(procAddress.city, undefined);
  assert.equal(procAddress.postalCode, "01001000");
  assert.equal(procAddress.number, "5");
  const clean = planLegacyEntryParties([
    entryRow({
      ve_tem_procurador: "S", ve_proc_nome: "Procurador", ve_proc_cpfcnpj: CPF_VALID_2,
      ve_proc_cidade: "Cidade Boa", ve_proc_end: "Rua Sintética", ve_proc_cep: "01001000", ve_proc_end_num: "5", ve_obs_entrada: "",
    }),
  ]);
  assert.ok(!clean.holds.some((h) => h.code === "MEDICAO_MISTURADA"));
  const cleanAddress = clean.parties.flatMap((p) => p.contacts).find((c) => c.kind === "ADDRESS" && c.normalizedKey === addressKey("01001000", "5"));
  assert.equal(cleanAddress!.city, "Cidade Boa");
});

test("T-P14 arrematante nao altera proprietario", () => {
  const plan = planLegacyDocumentParties([
    {
      vd_id: "20", vd_empresa: "EMP1", vd_data: "2024-03-10",
      vd_tipo_documento: "Liberação de Veículo Leiloado",
      vd_prop_nome: "Arrematante Nome", vd_prop_cpfcnpj: CPF_VALID_2,
    },
  ]);
  const roles = plan.parties.flatMap((p) => p.roles.map((r) => r.role));
  assert.ok(roles.includes("AUCTION_WINNER"));
  assert.ok(!roles.includes("OWNER")); // o OWNER histórico não é tocado pelo arrematante
});

test("T-P15 especies S geram PartyKind e N nao", () => {
  const kinds = legacyPartyKinds({ pe_cliente: "S", pe_fornecedor: "N", pe_auto_socorro: "S", pe_patio: "N", pe_financeira: "N" });
  assert.equal(kinds.length, 2);
  const plan = planLegacyRegistryPeople([
    { pe_id: "1", pe_empresa: "EMP1", pe_razao: "Pessoa Um", pe_cpfcnpj: CPF_VALID, pe_cadastro: "2024-01-01", pe_cliente: "S", pe_fornecedor: "N", pe_auto_socorro: "S", pe_patio: "N", pe_financeira: "N" },
  ]);
  assert.equal(plan.parties.length, 1);
  assert.equal(plan.parties[0]!.kinds.length, 2);
  const noClient = planLegacyRegistryPeople([
    { pe_id: "2", pe_empresa: "EMP1", pe_razao: "Pessoa Dois", pe_cpfcnpj: CPF_VALID_2, pe_cadastro: "2024-01-01", pe_cliente: "N", pe_fornecedor: "N", pe_auto_socorro: "N", pe_patio: "N", pe_financeira: "N" },
  ]);
  assert.deepEqual(noClient.parties[0]!.kinds, []);
});

test("T-P16 conta preenchida so vira espera", () => {
  const row: LegacyM08Row = {
    pa_id: "1", pa_empresa: "EMP1", pa_razao: "Patio Um", pa_cpfcnpj: CNPJ_VALID,
    pa_conta_num: "1234", pa_conta_num_dig: "5", pa_conta_agencia: "6789",
    pa_conta_agengia_dig: "0", pa_conta_cod_banco: "001", pa_conta_tipo: "CC",
  };
  const hold = legacyBankAccountRead(row);
  assert.ok(hold);
  assert.equal(hold!.code, "CONTA_BANCARIA_A_CONFIRMAR");
  assert.equal(hold!.severity, "blocking");
  // a leitura proposta NÃO contém o valor dos campos
  const reading = JSON.stringify(hold!.proposedReading);
  assert.ok(!reading.includes("1234"));
  assert.ok(!reading.includes("6789"));
  const plan = planLegacyYardParties([row]);
  assert.equal(plan.bankAccountHolds.length, 1);
  const empty = legacyBankAccountRead({ pa_id: "2", pa_empresa: "EMP1" });
  assert.equal(empty, null);
});

test("T-P17 texto de split fica integro sem virar papel", () => {
  const plan = planLegacySplitPersonTypes([
    { cc_id: "1", cc_empresa: "EMP1", cc_tipo_pessoa: "beneficiario do repasse" },
    { ps_id: "2", ps_empresa: "EMP1", ps_tipo_pessoa: "texto livre ps" },
    { ips_id: "3", ips_empresa: "EMP1", ips_tipo_pessoa: "texto livre ips" },
    { pp_id: "4", pp_empresa: "EMP1", pp_tipo_pessoa: "texto livre pp" },
  ]);
  assert.equal(plan.parties.length, 0); // nenhum papel ou espécie
  const texts = plan.splitTexts.map((t) => t.value);
  assert.ok(texts.includes("beneficiario do repasse"));
  assert.ok(texts.includes("texto livre ps"));
  assert.ok(texts.includes("texto livre ips"));
  assert.ok(texts.includes("texto livre pp"));
});

test("T-P18 planner nao importa efeito externo", () => {
  const FORBIDDEN_MODULE = /(gateway|asaas|payment|billing|charg|invoice|fiscal|nfse|nfe|notification|notify|mail|sms|whatsapp|push|outbox|queue|jobs?\b|\.jobs|scheduler|cron|webhook)/i;
  const FORBIDDEN_CALL = /(?<![.\w])(fetch|XMLHttpRequest|axios|got|undici|spawn|exec|execFile)\s*\(|\b(?:http|https|net|dgram|child_process)\.\w+\s*\(/;
  const ALLOWED_PACKAGES = new Set(["@prisma/client", "node:crypto", "node:util"]);
  const files = new Set<string>();
  const packages = new Set<string>();
  const pending = ["src/modules/legacy-import/importers/m08.ts"];
  const pattern = /^\s*(import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm;
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    const source = readFileSync(path.join(ROOT, file), "utf8");
    assert.equal(FORBIDDEN_CALL.test(source), false, `chamada de rede/processo em ${file}`);
    for (const match of source.matchAll(pattern)) {
      if (match[2]) continue; // type-only não entra no grafo de execução
      const specifier = match[3]!;
      if (specifier.startsWith(".")) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).replace(/\.js$/, ".ts");
        assert.ok(existsSync(path.join(ROOT, base)), `import não resolvido: ${specifier}`);
        pending.push(base);
      } else {
        packages.add(specifier);
      }
    }
  }
  assert.deepEqual([...files].filter((f) => FORBIDDEN_MODULE.test(f)), [], "módulo proibido no grafo do planner");
  assert.deepEqual([...packages].filter((p) => !ALLOWED_PACKAGES.has(p)).sort(), [], "pacote fora da lista fechada");
});

test("T-46-COMPRADOR-PLANO tres destinos do comprador em branco e vinculo entre empresas", async () => {
  // Import dinâmico: na base de hoje as funções não existem e só este teste fica vermelho.
  const { planLegacyBuyers, indexLegacyM08Vehicles, LEGACY_M08_BUYER_AUCTION_EXITED_REPORT } =
    await import("../src/modules/legacy-import/importers/m08.js");
  assert.equal(LEGACY_M08_BUYER_AUCTION_EXITED_REPORT, "COMPRADOR_LEILAO_COM_SAIDA");
  const vehicles: readonly LegacyM08Row[] = [
    { ve_id: "1", ve_empresa: "A", ve_status: "1" },                               // nunca foi a leilão
    { ve_id: "2", ve_empresa: "B", ve_status: "21", ve_data_saida: "2024-01-01" }, // leilão (situação 21) + saída
    { ve_id: "3", ve_empresa: "A", ve_leilao_num: "9" },                           // leilão pelo número, sem saída
    { ve_id: "4", ve_empresa: "A", ve_status: "8", ve_data_saida: "01/02/2024" },  // situação 8 + saída inválida p/ o leitor vigente
  ];
  const index = indexLegacyM08Vehicles(vehicles);
  const ficha = (vea_id: string, vea_empresa: string, vea_id_veic: string, extra: Readonly<Record<string, unknown>> = {}): LegacyM08Row =>
    ({ vea_id, vea_empresa, vea_id_veic, ...extra });
  const plan = planLegacyBuyers([
    ficha("11", "A", "1"),                                       // sem leilão → nenhuma pendência
    ficha("12", "B", "2"),                                       // leilão + saída → só relatório
    ficha("13", "A", "3"),                                       // leilão + sem saída → a conferir
    ficha("14", "B", "1"),                                       // empresa B não resolve o veículo da empresa A
    ficha("15", "A", "4"),                                       // saída inválida não deduz saída → a conferir
    ficha("16", "A", "1", { vea_comprador_cpfcnpj: CPF_VALID }), // dado sem nome → caso preservado
  ], index);
  assert.deepEqual(plan.holds.map((hold) => [hold.sourceKey, hold.code, hold.severity]), [
    ["13", "NO_EXIT_DATE", "review"],
    ["14", "ORPHAN_PARENT", "review"],
    ["15", "NO_EXIT_DATE", "review"],
    ["16", "PESSOA_SEM_NOME", "blocking"],
  ]);
  // Evidência do vínculo não resolvido: a coluna do vínculo da ficha, sem valor na razão.
  assert.equal(plan.holds.find((hold) => hold.code === "ORPHAN_PARENT")!.column, "vea_id_veic");
  assert.deepEqual(plan.reports.map((report) => [report.sourceKey, report.reason]), [["12", LEGACY_M08_BUYER_AUCTION_EXITED_REPORT]]);
  // Comprador em branco nunca cria pessoa; dado sem nome também não.
  assert.equal(plan.parties.length, 0);
});

test("J1-G6 documento contaminado preserva o original e não funde fichas", () => {
  for (const valid of [CPF_VALID, CNPJ_VALID]) {
    const masked = valid === CPF_VALID ? "529.982.247-25" : "11.222.333/0001-81";
    assert.equal(legacyDocument(" " + masked + " ", "N", "").documentKey, valid);
    for (const extra of ["X", "１", " ", "..", "--", "//"]) {
      for (const position of [0, 3, valid.length]) {
        if (extra === " " && position !== 3) continue;
        const raw = valid.slice(0, position) + extra + valid.slice(position);
        const plan = planLegacyEntryParties([entryRow({ ve_prop_cpfcnpj: valid }),
          entryRow({ ve_id: "2", ve_prop_cpfcnpj: raw })]);
        assert.equal(plan.parties.length, 2, raw);
        const invalid = plan.parties.find(party => party.document.rawValue === raw);
        assert.equal(invalid?.document.documentKey, null);
        assert.equal(invalid?.document.confidence, "PROVISIONAL");
        assert.ok(plan.holds.some(h => h.code === "DOCUMENTO_INVALIDO" &&
          h.column === "ve_prop_cpfcnpj" && h.sourceKey === "2"), raw);
      }
    }
  }
});

test("J1-G6 separador isolado em posição arbitrária não cria identidade", () => {
  for (const valid of [CPF_VALID, CNPJ_VALID]) {
    for (const separator of [".", "-", "/"]) {
      const raw = valid.slice(0, 1) + separator + valid.slice(1);
      const doc = legacyDocument(raw, "N", "");
      assert.equal(doc.documentKey, null, raw);
      assert.equal(doc.hold, "DOCUMENTO_INVALIDO");
      assert.equal(doc.rawValue, raw);
    }
  }
});
