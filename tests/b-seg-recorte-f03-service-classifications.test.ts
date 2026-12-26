// B-SEG-RECORTE-PATIO (F03) — classificação de serviço fiscal por filial, em memória.
// Regra do dono (PP-SEG-FILIAL-RECURSO, 12/12, "Vê, mas não edita"): quem só tem o pátio A da filial X LÊ as
// classificações de X e as gerais (sem filial); CRIAR em X exige a filial X; criar a geral exige a organização
// inteira; a filial Y nunca aparece. Sem concessão: nada aparece e nada se cria. Sem leitor de alcance: 503
// antes de qualquer consulta ou escrita. O list() interno — usado pela emissão de nota — segue sem recorte.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { YardBranch, YardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import type { PersistedUserAccessScope, UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryFiscalRepository, type FiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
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
      ...parseServiceClassification({ service_code: serviceCode, description: `Serviço ${serviceCode}`, ...(branchId ? { branch_id: branchId } : {}) }),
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

test("T-F03-SVC/sem-leitor: sem leitor de alcance (ou sem leitor de pátio), a configuração responde 503 antes de qualquer consulta", async () => {
  const { repository, calls } = spiedRepository();
  await assert.rejects(serviceFor(repository, undefined).listConfigurationForActor(actor), rejectsWith(503, "scope_reader_unavailable"), "sem leitor de escopo");
  // Construção direta com o 6º parâmetro omitido (como o semPatio da F02): leitor de escopo presente, de pátio ausente.
  const semPatio = new FiscalService(repository, undefined, undefined, undefined, yardOnlyScope);
  await assert.rejects(semPatio.listConfigurationForActor(actor), rejectsWith(503, "scope_reader_unavailable"), "restrito sem leitor de pátio");
  assert.deepEqual(calls, [], "o 503 vem antes de qualquer consulta ao repositório");
});
