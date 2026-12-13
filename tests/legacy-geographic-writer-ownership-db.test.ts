import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

// R-1854.3 · G3 — posse dos artefatos entre o acervo fiscal (M07) e o escritor geográfico (M12).
//
// Esqueleto da fatia 01a: os testes T-DB-OWN-01/02 nascem vermelhos enquanto o escritor M12
// (`projectGeographicCatalog` em `PrismaLegacyImportRepository`, fatia 01b) não existir. Na 01a
// ficam pulados para manter o CI verde; a 01b remove o `skip`, implementa o escritor e mede
// as mutações M-R1854-G3-01 e M-R1854-N3-01 sobre estes mesmos testes.
//
// Invariante de posse (matriz R-1854.3):
//   - `unid_fed` é histórica somente do M07; o M12 lê `unid_fed` só para projetar a UF global.
//   - `tabela_servicos.ts_cidade` é `structure_only` somente do M07; o M12 referencia a evidência
//     estrutural existente sem criar descritor novo.
//   - `cidades`, `cidades_ibge` e `uf_atendida` são do M12.

const connectionString = process.env.DATABASE_URL;

const SKIP_REASON = connectionString
  ? "01b — escritor geográfico M12 (projectGeographicCatalog) ainda não entregue"
  : "Executado no backend-postgres do CI.";

test("T-DB-OWN-01 · M07 segue dono do histórico de unid_fed e do descritor de tabela_servicos após o M12", { skip: SKIP_REASON }, async () => {
  // 01b: executar primeiro LegacyFiscalArchiveRunner (M07) e depois o runner M12, na mesma
  // organização e com as mesmas chaves de origem. Provar que a segunda execução:
  //   1. não cria outro LegacyHistoricalRecordInput para unid_fed (uma linha por chave natural,
  //      pertencente ao lote fiscal, antes e depois do M12);
  //   2. não duplica o descritor structure_only de tabela_servicos.ts_cidade.
  assert.fail("01b — implementar: rodar M07 e M12 reais e comparar o acervo/descritor por chave de origem.");
});

test("T-DB-OWN-02 · escrita do M12 não duplica histórico nem dobra contadores fiscais do M07", { skip: SKIP_REASON }, async () => {
  // 01b: após a segunda execução (runner M12), provar que:
  //   1. os contadores fiscais (rows_read/rows_written fiscais) não dobram;
  //   2. o projetor M12 só devolve o delta {total, projected, held, structureOnly} e o runner
  //      soma uma única vez (mutação M-R1854-N3-01 morre aqui).
  assert.fail("01b — implementar: fotografar contadores fiscais e histórico antes/depois do runner M12.");
});