import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Guard de arnês (main vermelha de 13/12, run 49168367902): o job `backend` roda as suítes `-db` em paralelo
// no MESMO banco e não executa seed. Papéis de SISTEMA (`roles.tenant_id IS NULL`, ex.: `field_technician`) são
// estado compartilhado do catálogo: uma suíte que os cria "se faltarem" e os APAGA no fim derruba, no meio da
// execução, outra suíte que acabou de provisioná-los (B-APP-ORG-2S S2a: "papel de sistema ... provisionado").
// A regra: teste nenhum apaga um papel de sistema pela CHAVE. Papel descartável de teste usa chave única e é
// apagado pelo `id` ou pela organização.

const TESTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

// `deleteMany({ where: { key..., tenant_id: null } })` e `DELETE FROM roles WHERE key ... tenant_id IS NULL`.
const APAGA_PAPEL_DE_SISTEMA_PELA_CHAVE = [
  /role\.deleteMany\(\s*\{\s*where:\s*\{[^}]*\bkey\b[^}]*tenant_id:\s*null/,
  /DELETE\s+FROM\s+roles\b[^;`]*\bkey\b[^;`]*tenant_id\s+IS\s+NULL/i,
  /DELETE\s+FROM\s+roles\b[^;`]*tenant_id\s+IS\s+NULL[^;`]*\bkey\b/i,
];

function arquivosDeTeste(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return arquivosDeTeste(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

test("nenhum teste apaga papel de sistema pela chave (estado compartilhado entre suítes -db paralelas)", () => {
  const arquivos = arquivosDeTeste(TESTS_DIR).filter((file) => path.basename(file) !== path.basename(fileURLToPath(import.meta.url)));
  assert.ok(arquivos.length > 500, `varredura cobre a suíte inteira (N=${arquivos.length})`);
  const infratores = arquivos
    .filter((file) => {
      const texto = readFileSync(file, "utf8");
      return APAGA_PAPEL_DE_SISTEMA_PELA_CHAVE.some((padrao) => padrao.test(texto));
    })
    .map((file) => path.relative(TESTS_DIR, file).replaceAll("\\", "/"));
  assert.deepEqual(infratores, [], "papel de sistema é compartilhado: não apague pela chave; deixe-o provisionado");
});

test("o detector reconhece as duas formas que causaram a main vermelha (controle positivo)", () => {
  const formaPrisma = "await admin.role.deleteMany({ where: { key: ROLE_KEY, tenant_id: null } });";
  const formaAtalho = "await admin.role.deleteMany({ where: { key, tenant_id: null } });";
  const formaSql = "DELETE FROM roles WHERE key = 'field_technician' AND tenant_id IS NULL";
  const semelhante = "await client.role.deleteMany({ where: { id: roleId, tenant_id: null } });";
  for (const texto of [formaPrisma, formaAtalho, formaSql]) {
    assert.ok(APAGA_PAPEL_DE_SISTEMA_PELA_CHAVE.some((p) => p.test(texto)), texto);
  }
  assert.ok(!APAGA_PAPEL_DE_SISTEMA_PELA_CHAVE.some((p) => p.test(semelhante)), "apagar por id (papel descartável) é permitido");
});
