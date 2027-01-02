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
  // Fora da varredura: este arquivo e o helper compartilhado — a ÚNICA remoção de papel global permitida, que EXCLUI
  // as chaves provisionadas (`NOT (r.key = ANY(...))`) em vez de apagar por elas.
  const foraDaVarredura = new Set([path.basename(fileURLToPath(import.meta.url)), "shared-global-roles.ts"]);
  const arquivos = arquivosDeTeste(TESTS_DIR).filter((file) => !foraDaVarredura.has(path.basename(file)));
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

// -----------------------------------------------------------------------------------------------
// RATCHET (13/12, 2ª causa da mesma main vermelha) — apagar "pelo id o papel que EU criei" também derruba a
// vizinha: `scripts/provision-rbac.ts` REAPROVEITA a linha global que encontrar e pendura nela as concessões; o
// teardown de quem criou a linha leva tudo junto (medido: `bapporg2s_barreira-isolada-db` criou o
// `field_technician` global, o provisionamento da S2a o reaproveitou, o teardown o apagou). A propriedade é
// provada por EXECUÇÃO em `tests/shared-global-role-teardown-db.test.ts`; este ratchet só detecta ESCRITOR NOVO:
// toda criação/remoção de `roles` sem escopo de organização em `tests/**` passa por
// `tests/helpers/shared-global-roles.ts` (`ensureSharedGlobalRole` / `dropDisposableGlobalRoles`) ou está
// congelada abaixo, por arquivo e por contagem, com o motivo. Ratchet LEXICAL, declarado: ele reconhece forma, não
// prova nada sobre o banco.
// -----------------------------------------------------------------------------------------------

const HELPER_DE_PAPEL_GLOBAL = "helpers/shared-global-roles.ts";
const DRILL_EXPORTACAO_LEILAO = "b-leg-m06-06-pickup-export-migration-drill-db.test.ts";

const PAPEL_DE_ORGANIZACAO_PELO_ID = "apaga pelo id papéis que o próprio arquivo criou COM tenant_id (papel da organização)";
const DRILL_INSERE_SE_FALTAR = "drill de migração: INSERT ... WHERE NOT EXISTS do papel global, nunca apagado";
const DRILL_EM_BASE_PROPRIA = "drill de migração: semeia o papel global numa base/esquema PRÓPRIO do drill, fora do banco compartilhado";

const ESCRITAS_CONGELADAS: ReadonlyMap<string, { readonly count: number; readonly reason: string }> = new Map([
  ["auth-login.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["auth-session.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["b-leg-m08-06-exit-documents-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["b-san3-12-ce4-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["b-san3-24-fechamento-forcado-auditoria-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["persistent-rbac-middleware.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["san3-05-leituras-de-plataforma-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["san3-04a-menu-com-permissoes-do-banco-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["checklist-collection-web-migration-drill-db.test.ts", { count: 2, reason: "dois INSERTs em roles temporária da própria sessão, criada com LIKE public.roles; não semeiam papéis globais compartilhados" }],
  ["migration-own-rows-db.test.ts", { count: 1, reason: "INSERT de chave descartável na prova de ordem de trava, dentro de BEGIN com ROLLBACK no finally; nunca é confirmado no banco compartilhado" }],
  ["auction-reclaim-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["auction-return-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["auction-return-migration-drill-db.test.ts", { count: 1, reason: "drill da migração real sobre TEMP TABLE roles própria da sessão, criada com LIKE public.roles e descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["b-grv-migracao-midia-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-frota-dano-aprovacao-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-caixa-saidas-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-j4-financeiro-dia-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["b-j4-financeiro-dia-migration-drill-db.test.ts", { count: 2, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-j5-perm-operador-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-leg-m13-07-financial-audit-db.test.ts", { count: 1, reason: PAPEL_DE_ORGANIZACAO_PELO_ID }],
  ["b-leg-m05-07-notice-edict-permission-migration-drill-db.test.ts", { count: 1, reason: "drill da migração real sobre TEMP TABLE roles própria da sessão (ON COMMIT DROP), nunca o roles compartilhado" }],
  [DRILL_EXPORTACAO_LEILAO, { count: 1, reason: "drill da migração de exportação: semeia roles em uma tabela temporária da própria conexão" }],
  ["b-leg-m02-06b-permissions-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["b-leg-m02-13-ficha-permission-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-leg-m07-04-permissions-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["b-leg-m08-05p-permissions-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["b-leg-m10-01a-mobile-access-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["b-leg-m10-05p-legacy-import-write-permission-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["leg-m09-04c-work-orders-claim-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["leg-m01-01b-grants-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["leg-m04-07-screen-permissions-migration-drill-db.test.ts", { count: 1, reason: "drill M04-07: roles temporária local à sessão, criada antes do INSERT, com FKs em pg_temp" }],
  ["leg-m04-02a-permission-keys-migration-drill-db.test.ts", { count: 1, reason: DRILL_INSERE_SE_FALTAR }],
  ["b-leg-m03-01-migration-drill-db.test.ts", { count: 1, reason: "drill em esquema descartável próprio (id fixo), fora do banco compartilhado" }],
  ["leg-m05-01-permissions-migration-drill-db.test.ts", { count: 2, reason: "drill da migração real em esquema próprio (roles criada nele, search_path local), numa transação sempre desfeita; nunca escreve no roles compartilhado" }],
  ["leg-m05-05-payouts-permission-migration-drill-db.test.ts", { count: 1, reason: "drill da migração real em esquema próprio (roles criada nele, search_path local), numa transação sempre desfeita; nunca escreve no roles compartilhado" }],
  ["b-leg-m05-08a-migration-drill-db.test.ts", { count: 2, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-leg-m07-02-nfse-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["ass-02-plans-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["ass-04-billing-permissions-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["ass-05-providers-permission-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-leg-m10-03-impound-receive-permission-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-leg-m02-04-exit-grants-migration-drill-db.test.ts", { count: 1, reason: "drill da migração real sobre TEMP TABLE roles própria da sessão (pg_temp), descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["trem-ab-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["trem-aj-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["provider-vehicles-screen-migration-drill-db.test.ts", { count: 1, reason: "D-DONO-0101: drill histórico cria TEMP TABLE roles, permissions e role_permissions antes do INSERT; descartadas ao fechar a conexão, sem escrever no catálogo compartilhado" }],
  ["d01-caixaop-migration-drill-db.test.ts", { count: 1, reason: "D-DONO-0101: migração real sobre TEMP TABLE roles própria da sessão, descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["d01-pessoa-db.test.ts", { count: 1, reason: "D-DONO-0101: papéis da organização criada pelo próprio teste (tenant_id presente), apagados com ela; nenhum papel global" }],
  ["d01-finficha-migration-db.test.ts", { count: 1, reason: "migração real sobre TEMP TABLE roles própria da sessão (search_path só pg_temp), descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["d01-patsrv-access-db.test.ts", { count: 1, reason: "D-DONO-0101: garante os dois papéis canônicos dentro de uma transação que sempre termina em rollback; nenhuma linha de roles é gravada" }],
  ["trem-ae-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["b-prov-f1-migration-drill-db.test.ts", { count: 1, reason: "B-PROV-F1: drill da migração real sobre a tabela roles de um esquema próprio, criado e desfeito na mesma transação, nunca o roles compartilhado" }],
  ["b-san3-12a-permissions-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["legacy-archive-screens-migration-drill-db.test.ts", { count: 1, reason: "B-LEG-M14-14 (P-730-JUNTA C3-6): drill da migração real sobre TEMP TABLE roles própria da sessão (pg_temp), nunca o roles compartilhado" }],
  ["helpers/entry-inspection-migration-drill.ts", { count: 1, reason: "drill da migração real sobre TEMP TABLE roles própria da sessão (pg_temp precede public), descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["legacy-import-issues-migration-drill-db.test.ts", { count: 2, reason: DRILL_EM_BASE_PROPRIA }],
  ["legacy-reconcile-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["n9-purchase-quote-share-permission-migration-drill-db.test.ts", { count: 1, reason: "drill da migração real sobre TEMP TABLE roles própria da sessão (pg_temp), descartada com a conexão; nunca escreve no roles compartilhado" }],
  ["plat-perm-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["rec-01-migration-drill-db.test.ts", { count: 1, reason: DRILL_EM_BASE_PROPRIA }],
  ["wo-leitura-scope-db.test.ts", { count: 1, reason: "cria o papel global sob a MESMA trava do provisionamento (pg_advisory_xact_lock 20260863) e não o apaga" }],
  [
    "helpers/mobile-gate-chave-platform-admin.ts",
    { count: 1, reason: "arnês da base de DEMONSTRAÇÃO (exige a organização `demo` do seed); `platform_admin` não é chave provisionada" },
  ],
  [
    "core-saas-prisma.test.ts",
    {
      count: 9,
      reason:
        "PENDÊNCIA P-TESTES-PAPEL-GLOBAL-DUPLICADO: cria uma linha global PRÓPRIA (chave única ou uma 2ª linha `tenant_admin`) e a apaga pelo id. " +
        "Anterior à regra; fora do raio da S2a (roda muito depois de `bapporg2s_*`), mas é a mesma classe e sai num bloco próprio",
    },
  ],
  [
    "persistent-rbac-authorization.test.ts",
    {
      count: 2,
      reason: "PENDÊNCIA P-TESTES-PAPEL-GLOBAL-DUPLICADO: 2ª linha global `auditor` com concessões próprias, apagada pelo id (idem core-saas-prisma)",
    },
  ],
]);

/** O 1º `{ ... }` balanceado a partir de `from` (o argumento da chamada do Prisma). */
function objetoBalanceado(texto: string, from: number): string {
  const inicio = texto.indexOf("{", from);
  if (inicio < 0) return "";
  let profundidade = 0;
  for (let i = inicio; i < texto.length; i += 1) {
    if (texto[i] === "{") profundidade += 1;
    else if (texto[i] === "}") {
      profundidade -= 1;
      if (profundidade === 0) return texto.slice(inicio, i + 1);
    }
  }
  return texto.slice(inicio);
}

/** Quantas escritas de `roles` SEM escopo de organização o texto tem (as quatro formas). */
function escritasDePapelSemOrganizacao(texto: string): number {
  let total = 0;

  // (a)(b) Prisma: `role.create|createMany|delete|deleteMany(...)` cujo argumento não fixa `tenant_id` num valor.
  for (const chamada of texto.matchAll(/\brole\.(?:create|createMany|delete|deleteMany)\(/g)) {
    const argumento = objetoBalanceado(texto, chamada.index);
    const comOrganizacao = /tenant_id\s*:(?!\s*null)/.test(argumento) || /\btenant_id\b\s*[,}]/.test(argumento);
    if (!comOrganizacao) total += 1;
  }

  // (c) SQL cru: `DELETE FROM roles` sem filtro `tenant_id = ...` / `tenant_id IN ...`.
  for (const sql of texto.matchAll(/DELETE\s+FROM\s+"?roles"?\b[^`"']*/gi)) {
    if (!/tenant_id\s*(?:=|IN\b)/i.test(sql[0])) total += 1;
  }

  // (d) SQL cru: `INSERT INTO roles` sem a coluna `tenant_id`, ou com NULL nela.
  for (const sql of texto.matchAll(/INSERT\s+INTO\s+"?roles"?\s*\(([^)]*)\)([^`]{0,200})/gi)) {
    if (!/tenant_id/.test(sql[1]) || /\bNULL\b/i.test(sql[2])) total += 1;
  }

  return total;
}

test("papel global só nasce e só morre pelo helper compartilhado (ratchet de escritor novo, por arquivo e por contagem)", () => {
  const eu = path.basename(fileURLToPath(import.meta.url));
  const medido = new Map<string, number>();

  for (const file of arquivosDeTeste(TESTS_DIR)) {
    const rel = path.relative(TESTS_DIR, file).replaceAll("\\", "/");
    if (rel === eu || rel === HELPER_DE_PAPEL_GLOBAL) continue;
    const fonte = readFileSync(file, "utf8");
    if (rel === DRILL_EXPORTACAO_LEILAO) {
      const lotes = [...fonte.matchAll(/\bawait db\.query\(\x60([^\x60]*)\x60\);/g)];
      const sementes = lotes.filter(([, sql]) => /\bINSERT INTO roles\b/i.test(sql!));
      assert.equal(sementes.length, 1, "o drill semeia roles em um único lote de SQL");
      const comandos = sementes[0]![1]!.trim().split(";").map((sql) => sql.trim()).filter(Boolean);
      assert.deepEqual(
        comandos.map((sql) => sql.match(/^(?:CREATE TEMP TABLE|INSERT INTO)\s+\w+/i)?.[0]),
        ["CREATE TEMP TABLE roles", "CREATE TEMP TABLE permissions", "CREATE TEMP TABLE role_permissions", "INSERT INTO roles"],
        "o mesmo lote cria as três tabelas temporárias antes de inserir qualquer papel",
      );
    }
    const n = escritasDePapelSemOrganizacao(fonte);
    if (n > 0) medido.set(rel, n);
  }

  const esperado = Object.fromEntries([...ESCRITAS_CONGELADAS].map(([file, { count }]) => [file, count]).sort());
  assert.deepEqual(
    Object.fromEntries([...medido].sort()),
    esperado,
    "escrita de `roles` sem escopo de organização fora do helper: use ensureSharedGlobalRole/dropDisposableGlobalRoles " +
      "(tests/helpers/shared-global-roles.ts). Se a contagem CAIU, abaixe o número congelado; se é escritor novo e legítimo, " +
      "congele-o aqui COM o motivo",
  );

  // O helper é o único lugar onde a linha global nasce e morre — e ele precisa existir com as duas portas.
  const helper = readFileSync(path.join(TESTS_DIR, HELPER_DE_PAPEL_GLOBAL), "utf8");
  assert.equal(escritasDePapelSemOrganizacao(helper), 2, "o helper tem exatamente a criação e a remoção");
  assert.match(helper, /pg_advisory_xact_lock\(\$\{RBAC_PROVISION_ADVISORY_LOCK\}::bigint\)/, "criação e remoção sob a trava do provisionamento");
  const provision = readFileSync(path.join(TESTS_DIR, "..", "scripts", "provision-rbac.ts"), "utf8");
  assert.match(provision, /const PROVISION_ADVISORY_LOCK = 20260863n;/, "a trava do helper é a do provisionamento");
  assert.match(helper, /export const RBAC_PROVISION_ADVISORY_LOCK = 20260863n;/, "a trava do helper é a do provisionamento");
});

test("o ratchet reconhece as quatro formas de escrita sem organização e ignora as escopadas (controle)", () => {
  const semOrganizacao = [
    "await admin.role.create({ data: { key, name: key, scope: \"system\" } });",
    "await admin.role.create({ data: { tenant_id: null, key, name, scope } });",
    "await client.role.deleteMany({ where: { id: { in: createdGlobalRoleIds } } });",
    "await h.admin.role.delete({ where: { id: platform.id } });",
    "await admin.$executeRaw`DELETE FROM roles r WHERE r.id = ANY(${ids}::uuid[])`;",
    "await tx.$queryRawUnsafe(\"INSERT INTO roles (key, name, scope) SELECT $1, $1, 'system'\");",
    "await tx.$queryRawUnsafe(`INSERT INTO roles (tenant_id, key, name, scope) VALUES (NULL, $1, $2, 'system')`);",
  ];
  for (const texto of semOrganizacao) {
    assert.equal(escritasDePapelSemOrganizacao(texto), 1, texto);
  }

  const comOrganizacao = [
    "await admin.role.create({ data: { tenant_id: tenant.id, key, name, scope: \"tenant\" } });",
    "await admin.role.create({ data: { tenant_id, key, name, scope: \"tenant\" } });",
    "await admin.role.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });",
    "await tx.$executeRawUnsafe(\"DELETE FROM roles WHERE tenant_id = $1::uuid\", tenantId);",
    "await tx.$executeRawUnsafe(`INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Administrador', 'tenant')`);",
    "await admin.userRoleAssignment.create({ data: { tenant_id: t, user_id: u, role_id: role.id } });",
  ];
  for (const texto of comOrganizacao) {
    assert.equal(escritasDePapelSemOrganizacao(texto), 0, texto);
  }
});
