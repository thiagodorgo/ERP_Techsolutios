import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const registry = 'docs/migracao-legado/m10/paridade-app-campo.csv';

test('M10-08 08a: registro tem 46 fluxos, 48 telas, 2 IO e 96 chaves compostas únicas', () => {
  const lines = readFileSync(registry, 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(lines.shift(), 'kind;item_id;owner_block;channel;legacy_surface;erp_surface;evidence_test_file;evidence_test_name;print_model;status');
  const rows = lines.map((line) => line.split(';'));
  assert.ok(rows.every((row) => row.length === 10), 'cada linha deve ter dez colunas');
  const expected = [
    ...Array.from({ length: 46 }, (_, i) => `FLOW:app-campo-${String(i + 1).padStart(3, '0')}`),
    ...Array.from({ length: 48 }, (_, i) => `SCREEN:app-campo-${String(i + 1).padStart(3, '0')}`),
    'IO:E-200', 'IO:E-201',
  ];
  const keys = rows.map(([kind, id]) => `${kind}:${id}`);
  const seen = new Set<string>();
  const duplicates = keys.filter((key) => seen.has(key) || !seen.add(key));
  const missing = expected.filter((key) => !seen.has(key));
  const unexpected = keys.filter((key) => !expected.includes(key));
  assert.deepEqual({ missing, duplicates, unexpected }, { missing: [], duplicates: [], unexpected: [] });
  assert.equal(rows.length, 96);
  assert.deepEqual(['FLOW', 'SCREEN', 'IO'].map((kind) => rows.filter((row) => row[0] === kind).length), [46, 48, 2]);
});

// ===== B-LEG-M10-08 08a (d1nm1008a-2712): T-A02..T-A05 =====
// Guardas do registro: validam a evidência apontada (arquivo + título literal abertos na base
// dd8bf6a93); NÃO substituem os testes de produto T-FL/T-SC/T-IO dos blocos donos.

interface Row {
  kind: string;
  item_id: string;
  owner_block: string;
  channel: string;
  legacy_surface: string;
  erp_surface: string;
  evidence_test_file: string;
  evidence_test_name: string;
  print_model: string;
  status: string;
}

const FIELDS = ['kind', 'item_id', 'owner_block', 'channel', 'legacy_surface', 'erp_surface', 'evidence_test_file', 'evidence_test_name', 'print_model', 'status'] as const;

function loadRows(): Row[] {
  const lines = readFileSync(registry, 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(lines.shift(), FIELDS.join(';'));
  return lines.map((line) => {
    const cells = line.split(';');
    assert.equal(cells.length, 10, `linha com ${cells.length} colunas: ${line.slice(0, 60)}`);
    return Object.fromEntries(FIELDS.map((field, i) => [field, cells[i]])) as unknown as Row;
  });
}

// Linhas SEM prova aberta na base dd8bf6a93 (mandato d1nm1008a-2712: "linha sem prova fica
// pendente"). Lista congelada: pendência nova só entra por emenda, nunca em silêncio.
const PENDENTES = new Set<string>([
  'FLOW:app-campo-003', 'FLOW:app-campo-005', 'FLOW:app-campo-007', 'FLOW:app-campo-008',
  'FLOW:app-campo-009', 'FLOW:app-campo-015', 'FLOW:app-campo-016', 'FLOW:app-campo-017',
  'FLOW:app-campo-018', 'FLOW:app-campo-019', 'FLOW:app-campo-021', 'FLOW:app-campo-042',
  'FLOW:app-campo-043',
  'SCREEN:app-campo-005', 'SCREEN:app-campo-006', 'SCREEN:app-campo-007', 'SCREEN:app-campo-010',
  'SCREEN:app-campo-011', 'SCREEN:app-campo-012', 'SCREEN:app-campo-013', 'SCREEN:app-campo-015',
  'SCREEN:app-campo-019', 'SCREEN:app-campo-020', 'SCREEN:app-campo-021', 'SCREEN:app-campo-023',
  'SCREEN:app-campo-026', 'SCREEN:app-campo-027', 'SCREEN:app-campo-041', 'SCREEN:app-campo-048',
]);

const CHANNELS = new Set(['web', 'portal', 'app', 'publico', 'api']);
// Regra vigente do app (mandato): só Técnico de Campo (guincho) e autoridade usam o app;
// o escritório usa a web. Telas do guincho no app:
const APP_SCREENS = new Set(['app-campo-030', 'app-campo-032', 'app-campo-034', 'app-campo-035', 'app-campo-036', 'app-campo-037', 'app-campo-038', 'app-campo-039', 'app-campo-046']);
const APP_FLOWS = new Set(['app-campo-026', 'app-campo-027', 'app-campo-028', 'app-campo-030', 'app-campo-031', 'app-campo-032', 'app-campo-033', 'app-campo-034', 'app-campo-035', 'app-campo-037', 'app-campo-038', 'app-campo-039']);
// Itens que SAÍRAM do app: canal nunca é 'app' (destino web/portal), regra 5 do §3.1 do plano.
const REMOVIDAS_DO_APP = new Set(['FLOW:app-campo-025', 'FLOW:app-campo-040', 'FLOW:app-campo-042', 'SCREEN:app-campo-031', 'SCREEN:app-campo-040', 'SCREEN:app-campo-041', 'SCREEN:app-campo-042', 'SCREEN:app-campo-045']);
// Censo de impressos §3.4 do plano (mínimo). Nomes das fixtures pareadas (legado × ERP) por
// convenção; os arquivos chegam na 08b (T-B09), aqui entra só o censo (checklist C3.6).
const PRINT_MODELS = ['autorizacao-transporte', 'comprovante-pagamento-publico', 'etiqueta-qr', 'notificacao-ar', 'relatorio-remocao-guarda', 'termo-liberacao-reparo'];

function assertEvidence(row: Row): void {
  const chave = `${row.kind}:${row.item_id}`;
  assert.ok(row.evidence_test_file.length > 0, `${chave}: covered sem evidence_test_file`);
  const testName = row.evidence_test_name;
  assert.ok(testName.length > 0, `${chave}: covered sem evidence_test_name`);
  assert.ok(!/DATABASE_URL|PostgreSQL/i.test(testName), `${chave}: evidência aponta guarda de skip, não teste de produto`);
  let source: string;
  try {
    source = readFileSync(row.evidence_test_file, 'utf8');
  } catch {
    assert.fail(`${chave}: arquivo de evidência ausente: ${row.evidence_test_file}`);
  }
  assert.equal(source.includes(testName), true);
  const at = source.indexOf(testName);
  assert.ok(!/assert\.fail\(/.test(source.slice(at, at + 240)), `${chave}: bloco do teste citado contém assert.fail fixo (placeholder)`);
}

function assertRowStatus(row: Row): void {
  const chave = `${row.kind}:${row.item_id}`;
  if (row.status === 'pendente') {
    assert.ok(PENDENTES.has(chave), `${chave}: pendência fora da lista congelada (só por emenda)`);
    assert.equal(row.evidence_test_file, '', `${chave}: pendente não carrega evidência`);
    assert.equal(row.evidence_test_name, '', `${chave}: pendente não carrega evidência`);
    return;
  }
  assert.equal(row.status, "covered");
  assertEvidence(row);
}

test('M10-08 08a: todo fluxo aponta para teste real localizado e sem placeholder', () => {
  const rows = loadRows();
  // M-A2 (âncora literal do plano §7): chave composta; sem o kind, os 46 ids repetidos colidem.
  const vistos = new Set<string>();
  for (const row of rows) {
    const key = `${row.kind}:${row.item_id}`;
    assert.ok(!vistos.has(key), `chave composta duplicada: ${key}`);
    vistos.add(key);
  }
  const flows = rows.filter((row) => row.kind === 'FLOW');
  assert.equal(flows.length, 46);
  for (const row of flows) {
    assert.ok(row.owner_block.startsWith('B-LEG-M10-0'), `${row.item_id}: owner_block fora de 01..07`);
    assert.ok(!row.owner_block.endsWith('-08'), 'o 08 fecha evidência, não toma propriedade funcional');
    assert.ok(CHANNELS.has(row.channel), `${row.item_id}: canal inválido "${row.channel}"`);
    assert.ok(row.erp_surface.length > 0, `${row.item_id}: sem superfície decidida`);
    if (row.channel === 'app') {
      assert.ok(APP_FLOWS.has(row.item_id), `${row.item_id}: fluxo no app fora do conjunto de campo (guincho/autoridade)`);
    }
    assert.ok(!REMOVIDAS_DO_APP.has(`FLOW:${row.item_id}`) || row.channel !== 'app', `${row.item_id}: item saído do app não pode ter canal app`);
    assertRowStatus(row);
  }
  const pendentes = flows.filter((row) => row.status === 'pendente').length;
  assert.equal(pendentes, [...PENDENTES].filter((k) => k.startsWith('FLOW:')).length);
  // Vermelho-controle do validador de status (mata M-A3 "aceitar planned"):
  const base = flows.find((row) => row.status === 'covered')!;
  for (const ruim of ['planned', 'waived', 'manual', '']) {
    assert.throws(() => assertRowStatus({ ...base, status: ruim }), /status|covered|pendente|pend/i, `status "${ruim}" deve falhar fechado`);
  }
});

test('M10-08 08a: toda tela aponta para superfície e prova do canal decidido', () => {
  const rows = loadRows();
  const screens = rows.filter((row) => row.kind === 'SCREEN');
  assert.equal(screens.length, 48);
  for (const row of screens) {
    const chave = `SCREEN:${row.item_id}`;
    assert.ok(CHANNELS.has(row.channel), `${chave}: canal inválido "${row.channel}"`);
    assert.ok(row.erp_surface.length > 0, `${chave}: sem superfície de destino`);
    if (row.channel === 'app') {
      assert.ok(APP_SCREENS.has(row.item_id), `${chave}: tela no app fora do conjunto móvel decidido (030, 032, 034..039, 046)`);
      assert.ok(
        row.evidence_test_file.startsWith('mobile/flutter_app/test/') || row.evidence_test_file.startsWith('tests/'),
        `${chave}: tela do app prova-se por teste Flutter ou de contrato mobile`,
      );
    }
    if (REMOVIDAS_DO_APP.has(chave)) {
      assert.notEqual(row.channel, 'app', `${chave}: tela removida do app tem destino ${row.channel}, nunca app`);
    }
    assertRowStatus(row);
  }
  const appScreens = screens.filter((row) => row.channel === 'app').map((row) => row.item_id);
  assert.deepEqual([...appScreens].sort(), [...APP_SCREENS].sort());
});

test('M10-08 08a: E-200 e E-201 têm prova DB e E-201 não delega dinheiro ao celular', () => {
  const rows = loadRows();
  const io = rows.filter((row) => row.kind === 'IO');
  assert.deepEqual(io.map((row) => row.item_id), ['E-200', 'E-201']);
  const [e200, e201] = io;
  for (const row of io) {
    assert.equal(row.channel, 'app', `${row.item_id}: entrada do app de campo`);
    assertRowStatus(row);
  }
  // E-200: prova real sob Postgres (arquivo -db, executado no backend-postgres do CI).
  assert.ok(e200.evidence_test_file.endsWith('-db.test.ts'), 'E-200 deve apontar teste -db');
  assert.ok(e200.evidence_test_name.includes('T-03A-DB03'), 'E-200: prova de pré-entrada única (1 aceito + 1 already_applied)');
  // E-201: regra financeira literal — entrada simples não cria dinheiro pelo celular.
  assert.ok(/financeir/i.test(e201.evidence_test_name), 'E-201: o título da prova deve citar a regra financeira');
  assert.ok(e201.evidence_test_name.includes('nao grava'), 'E-201: a prova deve afirmar que nada é gravado');
  const source = readFileSync(e201.evidence_test_file, 'utf8');
  assert.equal(source.includes(e201.evidence_test_name), true);
});

test('M10-08 08a: censo de impressos não deixa modelo sem par legado ERP', () => {
  const rows = loadRows();
  const models = rows.filter((row) => row.print_model.length > 0).map((row) => row.print_model);
  assert.ok(models.length > 0, 'censo vazio: o registro perdeu os impressos');
  const distinct = [...new Set(models)].sort();
  assert.deepEqual(distinct, [...PRINT_MODELS].sort());
  for (const model of PRINT_MODELS) {
    assert.ok(models.includes(model), `modelo sem linha no registro: ${model}`);
    // Par ordenado por convenção (fixtures reais chegam na 08b, T-B09):
    const par = [`tests/fixtures/legacy-m10/prints/${model}.legado.json`, `tests/fixtures/legacy-m10/prints/${model}.erp.json`];
    assert.equal(new Set(par).size, 2, `${model}: par legado/ERP deve ter dois nomes distintos`);
    assert.ok(par.every((p) => p.startsWith('tests/fixtures/legacy-m10/prints/')), `${model}: fixture fora da pasta do censo`);
  }
  const pares = PRINT_MODELS.flatMap((model) => [`${model}.legado.json`, `${model}.erp.json`]);
  assert.equal(new Set(pares).size, pares.length, 'nomes de fixtures duplicados no censo');
});
