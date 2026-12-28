import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trimEnd().split("\n");
const shared = ["veiculos.ve_motivo_chamado", "veiculos.ve_cid_origem", "veiculos.ve_cid_destino", "veiculos.ve_uf_origem", "veiculos.ve_uf_destino", "veiculos_autorizados.va_placa_reboque"];
const expected = [
  "patio-entrada-saida-024 patio-entrada-saida-025 patio-entrada-saida-026 patio-entrada-saida-027 patio-entrada-saida-028 patio-entrada-saida-036 patio-entrada-saida-043 patio-entrada-saida-044 cobranca-pagamento-007 cobranca-pagamento-024 usuarios-acesso-016 usuarios-acesso-018 usuarios-acesso-027 usuarios-acesso-028 usuarios-acesso-029 usuarios-acesso-030 usuarios-acesso-031 usuarios-acesso-046",
  "cadastros-1-003 cadastros-1-016 cadastros-2-005 cadastros-2-010 cadastros-2-011 tela-principal-009 tela-principal-010 tela-principal-011 tela-principal-045 usuarios-fiscal-dash-009",
  "E-006 E-009 E-010 E-011 E-012 E-013 E-029 E-035 E-037 E-044 E-049 E-050 E-057 E-063 E-068 E-069 E-078 E-082 E-088 E-094 E-104 E-108 E-128 E-164 E-204",
].map((s) => s.split(" "));
function rows() {
  const lines = read("docs/migracao-legado/m09/rastreabilidade.csv");
  assert.equal(lines.shift(), "item_id;bloco;como_resolve;evidence_ref;evidence_kind;status");
  return lines.map((line) => { const cells = line.split(";"); assert.equal(cells.length, 6); return cells; });
}
function uniqueExact(actual: string[], wanted: string[]) {
  assert.equal(new Set(actual).size, actual.length, "ids duplicados");
  assert.deepEqual([...actual].sort(), [...wanted].sort(), "conjunto divergente");
}

test("T-07A-01 censo M09 expande 61 linhas-fonte para 151 itens únicos", () => {
  const data = rows(); assert.equal(data.length, 61);
  for (const row of data) {
    assert.ok(row[1] && row[2] && row[3] && row[4] && row[5]);
    assert.ok(["pendente", "comprovado"].includes(row[5]!));
    if (row[5] === "comprovado") {
      for (const ref of row[3]!.split("|")) {
        const match = /^(.*):(\d+)$/.exec(ref);
        assert.ok(match, `${row[0]}: evidência precisa de arquivo:linha`);
        const line = Number(match[2]);
        assert.ok(line > 0 && line <= read(match[1]!).length, `${row[0]}: linha de evidência inválida`);
      }
    }
  }
  const inventory = read("docs/migracao-legado/inventario-esquema-m09.csv").slice(1).map((l) => l.split(";")[0]!);
  assert.equal(inventory.length, 92); uniqueExact(inventory, inventory);
  const markers = data.filter((r) => r[0]!.endsWith(".*")).map((r) => r[0]!);
  uniqueExact(markers, ["atendimento.*", "atendimento_seguradora.*", "autoridades.*", "departamentos.*", "motoristas.*", "reboques.*", "veiculos.*", "veiculos_autorizados.*"]);
  const schema = read("docs/migracao-legado/esquema-esperado.csv").slice(1).map((line) => { const [table, column] = line.split(";"); return `${table}.${column}`; }).filter((id) => shared.includes(id));
  const expanded = data.flatMap((r) => r[0]!.endsWith(".*") ? [...inventory, ...schema].filter((id) => id.startsWith(r[0]!.slice(0, -1))) : [r[0]!]);
  const desired = [...expected.flat(), ...inventory, ...shared];
  assert.equal(expanded.length, 151); uniqueExact(expanded, desired);
  assert.deepEqual(expected.map((x) => x.length), [18, 10, 25]);
});

test("T-07A-02 seis colunas compartilhadas têm projeção e dono do acervo", () => {
  const markers = rows().filter((r) => r[0] === "veiculos.*" || r[0] === "veiculos_autorizados.*");
  assert.equal(markers.length, 2);
  const schema = read("docs/migracao-legado/esquema-esperado.csv").slice(1).map((l) => { const [table, column] = l.split(";"); return `${table}.${column}`; }).filter((id) => shared.includes(id));
  uniqueExact(schema, shared);
  const importer = read("src/modules/legacy-import/importers/m09.ts").join("\n");
  const owner = read("src/modules/legacy-import/importers/m08.ts").join("\n");
  for (const id of shared) { const col = id.split(".")[1]!; assert.ok(importer.includes(`row.${col}`), id); assert.ok(owner.includes(`"${col}"`), id); }
});

test("T-07A-02 rejeita troca de coluna compartilhada por duplicata", () => {
  const changed = [...shared];
  changed[0] = changed[1]!;
  assert.throws(() => uniqueExact(changed, shared), /ids duplicados/);
  assert.throws(() => assert.deepEqual([...new Set(changed)].sort(), [...shared].sort()), /Expected values/);
});
