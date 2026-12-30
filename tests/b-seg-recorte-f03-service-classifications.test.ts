// B-SEG-RECORTE-PATIO (F03) — classificação de serviço fiscal por filial, em memória.
// Regra do dono (PP-SEG-FILIAL-RECURSO, 12/12, "Vê, mas não edita"): quem só tem o pátio A da filial X LÊ as
// classificações de X e as gerais (sem filial); CRIAR em X exige a filial X; criar a geral exige a organização
// inteira; a filial Y nunca aparece. Sem concessão: nada aparece e nada se cria. Sem leitor de alcance: 503
// antes de qualquer consulta ou escrita. O list() interno — usado pela emissão de nota — segue sem recorte.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { YardBranch, YardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import type { PersistedUserAccessScope, UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryFiscalRepository, type FiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { createMemoryFiscalService, FiscalService, resetFiscalRuntimeForTests } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor, FiscalConfiguration } from "../src/modules/fiscal/fiscal.types.js";
import { parseServiceClassification } from "../src/modules/fiscal/fiscal.validators.js";

const tenantId = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const yardA = randomUUID(); // pátio A, dentro da filial X
const yardNoBranch = randomUUID(); // pátio sem filial
const userId = randomUUID();

const actorWith = (permissions: readonly string[]): FiscalActor => ({ tenantId, userId, roles: ["manager"], permissions });
const actor = actorWith(["fiscal_documents:read", "fiscal_config:manage"]);

const YARDS: readonly YardBranch[] = [
  { yardId: yardA, branchId: branchX },
  { yardId: yardNoBranch, branchId: null },
];
const yards: YardBranchReader = { listYardBranches: async (ids) => YARDS.filter((yard) => ids.includes(yard.yardId)) };
const scopes = (rows: readonly PersistedUserAccessScope[]): UserAccessScopeReader => ({ listByUserForTenant: async () => rows });
const yardOnlyScope = scopes([{ scope_type: "YARD", yard_id: yardA }]);
const yardNoBranchScope = scopes([{ scope_type: "YARD", yard_id: yardNoBranch }]);
const branchXScope = scopes([{ scope_type: "BRANCH", branch_id: branchX }]);
const orgScope = scopes([{ scope_type: "ORGANIZATION" }]);
const noScope = scopes([]);

const rejectsWith = (statusCode: number, reason: string) => (error: unknown) =>
  (error as { statusCode?: number }).statusCode === statusCode && (error as { reason?: string }).reason === reason;

/** Repositório em memória que anota cada porta chamada: a recusa tem de vir antes de qualquer toque. */
function spiedRepository() {
  const memory = new InMemoryFiscalRepository();
  const calls: string[] = [];
  const repository: FiscalRepository = {
    list: async (tenant) => (calls.push("list"), memory.list(tenant)),
    findIssuerSettingById: async (tenant, settingId) => (calls.push("findIssuerSettingById"), memory.findIssuerSettingById(tenant, settingId)),
    createServiceClassification: async (input) => (calls.push("createServiceClassification"), memory.createServiceClassification(input)),
    createTaxRule: async (input) => (calls.push("createTaxRule"), memory.createTaxRule(input)),
    createIssuerSetting: async (input) => (calls.push("createIssuerSetting"), memory.createIssuerSetting(input)),
  };
  const seedClassification = (serviceCode: string, branchId?: string) =>
    memory.createServiceClassification({
      tenantId,
      createdBy: userId,
      ...parseServiceClassification({
        service_code: serviceCode, description: `Serviço ${serviceCode}`, effective_from: "2026-01-01",
        ...(branchId ? { branch_id: branchId } : { all_branches: true }),
      }),
    });
  return { repository, memory, calls, seedClassification };
}

/** Serviço do recorte: repositório espião + leitores falsos (o espião NÃO é InMemoryFiscalRepository → sem fallback). */
const serviceFor = (repository: FiscalRepository, reader: UserAccessScopeReader | undefined, yardBranches: YardBranchReader | undefined = yards) =>
  new FiscalService(repository, undefined, undefined, undefined, reader, yardBranches);

const codes = (configuration: FiscalConfiguration) => configuration.serviceClassifications.map((item) => item.serviceCode).sort();

test("T-F03-SVC/config: só-pátio vê a filial X e as gerais, nunca Y; filial X não ganha as gerais; organização vê tudo; sem concessão não vê nada", async () => {
  const { repository, seedClassification } = spiedRepository();
  await seedClassification("X", branchX);
  await seedClassification("Y", branchY);
  await seedClassification("GERAL");

  assert.deepEqual(codes(await serviceFor(repository, yardOnlyScope).listConfigurationForActor(actor)), ["GERAL", "X"], "pátio A (filial X) lê X e gerais");
  assert.deepEqual(codes(await serviceFor(repository, yardNoBranchScope).listConfigurationForActor(actor)), ["GERAL"], "pátio sem filial lê só as gerais");
  assert.deepEqual(codes(await serviceFor(repository, branchXScope).listConfigurationForActor(actor)), ["X"], "filial sem pátio não ganha as gerais");
  assert.deepEqual(codes(await serviceFor(repository, orgScope).listConfigurationForActor(actor)), ["GERAL", "X", "Y"], "organização inteira vê tudo");
  assert.deepEqual(codes(await serviceFor(repository, noScope).listConfigurationForActor(actor)), [], "sem concessão: filtro impossível");
});

test("T-F03-SVC/config-sem-leitura: quem não lê documentos segue com a lista vazia, igual à main", async () => {
  const { repository, seedClassification } = spiedRepository();
  await seedClassification("X", branchX);
  const semLeitura = actorWith(["fiscal_config:manage"]);
  const configuration = await serviceFor(repository, yardOnlyScope).listConfigurationForActor(semLeitura);
  assert.deepEqual(configuration.serviceClassifications, [], "classificações vazias para quem não lê documentos");
  assert.deepEqual(configuration.issuerSettings, [], "emissores vazios para quem não lê documentos");
});

test("T-F03-SVC/sem-leitor: sem leitor de alcance (ou sem leitor de pátio), as duas portas respondem 503 antes de qualquer consulta", async () => {
  const { repository, calls } = spiedRepository();
  await assert.rejects(serviceFor(repository, undefined).listConfigurationForActor(actor), rejectsWith(503, "scope_reader_unavailable"), "configuração sem leitor de escopo");
  await assert.rejects(serviceFor(repository, undefined).createServiceClassification(actor, classification(branchX)), rejectsWith(503, "scope_reader_unavailable"), "criação sem leitor de escopo");
  // Construção direta com o 6º parâmetro omitido (como o semPatio da F02): leitor de escopo presente, de pátio ausente.
  const semPatio = new FiscalService(repository, undefined, undefined, undefined, yardOnlyScope);
  await assert.rejects(semPatio.listConfigurationForActor(actor), rejectsWith(503, "scope_reader_unavailable"), "configuração de restrito sem leitor de pátio");
  await assert.rejects(semPatio.createServiceClassification(actor, classification(branchX)), rejectsWith(503, "scope_reader_unavailable"), "criação de restrito sem leitor de pátio");
  assert.deepEqual(calls, [], "o 503 vem antes de qualquer consulta ao repositório");
});

const classification = (branchId?: string) => ({
  service_code: `NOVO-${randomUUID().slice(0, 8)}`,
  description: "Classificação F03",
  effective_from: "2026-01-01",
  ...(branchId ? { branch_id: branchId } : { all_branches: true }),
});

test("T-F03-SVC/create: só-pátio vê mas não cria; filial X cria só em X; a geral exige organização; recusa não grava", async () => {
  const { repository, memory, calls } = spiedRepository();
  const forma = (error: unknown) => {
    const e = error as { statusCode?: number; code?: string; reason?: string; message?: string };
    return { statusCode: e?.statusCode, code: e?.code, reason: e?.reason, message: e?.message };
  };
  const capturar = async (run: () => Promise<unknown>) => {
    try { await run(); return undefined; } catch (error) { return error; }
  };

  const byYard = serviceFor(repository, yardOnlyScope);
  await assert.rejects(byYard.createServiceClassification(actor, classification(branchX)), rejectsWith(403, "branch_scope_forbidden"), "pátio A não cria na filial X (vê, mas não edita)");
  await assert.rejects(byYard.createServiceClassification(actor, classification(branchY)), rejectsWith(403, "branch_scope_forbidden"), "pátio A não cria em Y");
  await assert.rejects(byYard.createServiceClassification(actor, classification()), rejectsWith(403, "branch_scope_forbidden"), "pátio A não cria a geral");
  await assert.rejects(
    serviceFor(repository, yardNoBranchScope).createServiceClassification(actor, classification()),
    rejectsWith(403, "branch_scope_forbidden"),
    "pátio sem filial não cria a geral",
  );

  const byBranch = serviceFor(repository, branchXScope);
  const erroY = await capturar(() => byBranch.createServiceClassification(actor, classification(branchY)));
  const erroInexistente = await capturar(() => byBranch.createServiceClassification(actor, classification(randomUUID())));
  assert.ok(erroY && erroInexistente, "as duas recusas aconteceram");
  assert.deepEqual(forma(erroInexistente), forma(erroY), "filial inexistente: a MESMA resposta da filial alheia para o restrito");
  assert.equal(forma(erroY).statusCode, 403);
  assert.equal(forma(erroY).reason, "branch_scope_forbidden");
  await assert.rejects(byBranch.createServiceClassification(actor, classification()), rejectsWith(403, "branch_scope_forbidden"), "filial X não cria a geral");
  const criadaX = await byBranch.createServiceClassification(actor, classification(branchX));
  assert.equal(criadaX.branchId, branchX, "filial X cria na própria filial");

  const byNone = serviceFor(repository, noScope);
  await assert.rejects(byNone.createServiceClassification(actor, classification(branchX)), rejectsWith(403, "branch_scope_forbidden"), "sem concessão não cria em X");
  await assert.rejects(byNone.createServiceClassification(actor, classification()), rejectsWith(403, "branch_scope_forbidden"), "sem concessão não cria a geral");

  const byOrg = serviceFor(repository, orgScope);
  assert.equal((await byOrg.createServiceClassification(actor, classification(branchY))).branchId, branchY, "organização cria em qualquer filial");
  assert.equal((await byOrg.createServiceClassification(actor, classification())).branchId, undefined, "organização cria a geral");

  assert.equal(calls.filter((call) => call === "createServiceClassification").length, 3, "só as 3 criações autorizadas chegam ao repositório");
  assert.equal((await memory.list(tenantId)).serviceClassifications.length, 3, "criação recusada não grava nada");
});

test("T-F03-SVC/memory: a fábrica em memória liga o leitor de organização inteira, na convenção da F02", async () => {
  resetFiscalRuntimeForTests();
  const service = createMemoryFiscalService();
  const criada = await service.createServiceClassification(actor, classification(branchY));
  assert.equal(criada.branchId, branchY, "a organização em memória cria em qualquer filial");
  assert.equal((await service.listConfigurationForActor(actor)).serviceClassifications.length, 1, "a configuração em memória segue visível");
  resetFiscalRuntimeForTests();
});

test("T-F03-SVC/REG: list() interno — o caminho da emissão de nota — segue sem recorte para qualquer ator", async () => {
  const { repository, seedClassification } = spiedRepository();
  await seedClassification("X", branchX);
  await seedClassification("Y", branchY);
  await seedClassification("GERAL");
  const inteira = await serviceFor(repository, yardOnlyScope).list(actor);
  assert.deepEqual(
    inteira.serviceClassifications.map((item) => item.serviceCode).sort(),
    ["GERAL", "X", "Y"],
    "o ator só do pátio A recebe Y pelo list() que a emissão usa (fiscal-document.service.ts:399)",
  );
  const semLeitor = new FiscalService(repository);
  assert.equal((await semLeitor.list(actor)).serviceClassifications.length, 3, "list() não depende do leitor de alcance");
});

test("T-F03-COMPOSE: app, router, default e builder ligam repositório e leitores no mesmo client", () => {
  type Found = { readonly text: string; readonly owner: string };
  function expressions(file: string): readonly Found[] {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const found: Found[] = [];
    const visit = (node: ts.Node, owner: string): void => {
      const here = ts.isFunctionDeclaration(node) && node.name ? node.name.text : owner;
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const kind = ts.isNewExpression(node) ? "new " : "";
        found.push({ text: `${kind}${node.expression.getText(source)}(${(node.arguments ?? []).map((argument) => argument.getText(source)).join(", ")})`, owner: here });
      }
      if (ts.isParameter(node) && node.initializer) found.push({ text: `default ${node.name.getText(source)} = ${node.initializer.getText(source)}`, owner: here });
      ts.forEachChild(node, (child) => visit(child, here));
    };
    visit(source, "");
    return found;
  }
  const has = (found: readonly Found[], text: string, owner?: string) =>
    assert.ok(found.some((item) => item.text === text && (owner === undefined || item.owner === owner)), `esperava "${text}"${owner ? ` em ${owner}` : ""}`);

  has(expressions("src/app.ts"), "createFiscalRouter(undefined, options.resolveFiscalDocumentService)");
  const routes = expressions("src/modules/fiscal/fiscal.routes.ts");
  has(routes, "default resolveService = createDefaultFiscalService", "createFiscalRouter");
  has(routes, "new FiscalController(resolveService)", "createFiscalRouter");
  const service = expressions("src/modules/fiscal/fiscal.service.ts");
  has(service, "createMemoryFiscalService()", "createDefaultFiscalService");
  has(service, "buildPrismaFiscalService(prisma)", "createDefaultFiscalService");
  for (const text of [
    "new RlsPrismaFiscalRepository(client)",
    "new PrismaFiscalYardAuthorizer(client)",
    "new PrismaFiscalOrgAuthorizer(client)",
    "new RlsUserAccessScopeRepository(client)",
    "new RlsYardBranchReader(client)",
  ]) has(service, text, "buildPrismaFiscalService");
});

test("T-F03-COMPOSE/âncoras: cada âncora do recorte aparece exatamente uma vez no serviço", () => {
  const source = readFileSync("src/modules/fiscal/fiscal.service.ts", "utf8");
  for (const anchor of [
    "// segrecorte:F03:create predicate",
    "// segrecorte:F03:null predicate",
    "// segrecorte:F03:config predicate",
    "// segrecorte:F03 wire",
  ]) {
    assert.equal(source.split(anchor).length - 1, 1, `contagem da âncora ${anchor}`);
  }
});
