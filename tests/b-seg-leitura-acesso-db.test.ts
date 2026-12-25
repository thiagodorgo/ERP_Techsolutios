// B-SEG-LEITURA-ACESSO (DB) — prova no PostgreSQL 16, sob papel efêmero NOSUPERUSER NOBYPASSRLS, de que o
// resumo de pessoas do acervo recorta PELO ALCANCE também nos acessos mensais (Q-08B-2) e no nome do perfil:
//   · a unicidade da chave de login é medida na organização INTEIRA (nunca depois do recorte): chave usada por
//     duas pessoas em filiais diferentes é acesso NÃO identificado para todos, mesmo dentro de uma filial;
//   · a linha de acesso (log) conta só nas filiais alcançadas — os acessos (e o mês do último) de outra filial
//     não aparecem, e a linha sem filial nem pátio só aparece a quem alcança a organização inteira;
//   · o nome do perfil repetido entre filiais fica nulo no resumo restrito, como na régua da lista (contextFor).
// O caso roda com includeAccessByMonth E includeDestination ligados, por filial e por pátio; a limpeza apaga
// a organização semeada ANTES de desconectar (ordem segura de FK), sem linha órfã.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { PrismaLegacyArchivePeopleRepository } from "../src/modules/legacy-archive/legacy-archive-people-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

if (!connectionString) {
  test("B-SEG-LEITURA-ACESSO · requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  const tenants: string[] = [];

  before(async () => {
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    const [posture] = (await role.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{
      rolsuper: boolean; rolbypassrls: boolean;
    }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");
  });

  // Limpeza ANTES de desconectar: apaga a organização semeada na conexão privilegiada e só então derruba a role.
  after(async () => {
    for (const tenantId of tenants) {
      try {
        await admin.$executeRawUnsafe(`DELETE FROM legacy_user_reconciliations WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM historical_records WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM legacy_import_batches WHERE tenant_id = $1::uuid`, tenantId);
        await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
        await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
        await admin.tenant.deleteMany({ where: { id: tenantId } });
      } catch {
        // teardown best-effort; o banco descartável do CI não fica com a organização órfã
      }
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);

  test("peopleSummary recorta acessos mensais e nome do perfil pelo alcance, por filial e por pátio", async () => {
    const tenantId = (await admin.tenant.create({ data: { name: "leitura-acesso", slug: `lac-${suffix()}` } })).id;
    tenants.push(tenantId);
    const branchX = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial X", code: `x-${suffix()}` } })).id;
    const branchY = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial Y", code: `y-${suffix()}` } })).id;
    const yardX = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchX, name: "Pátio X", address: "Rua X" } })).id;
    const yardY = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchY, name: "Pátio Y", address: "Rua Y" } })).id;

    const user = (branch: string | null, key: string, empresa: string, cod: string, nome: string, nivel: string) =>
      admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "usuarios", source_key: key,
        record_class: "historical", period_state: "closed", branch_id: branch,
        payload: { us_empresa: empresa, us_cod: cod, us_nome: nome, us_nivel: nivel }, payload_schema_version: "usuarios@1",
      } });
    const perfil = (branch: string | null, key: string, empresa: string, id: string, desc: string) =>
      admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "perfil", source_key: key,
        record_class: "historical", period_state: "closed", branch_id: branch,
        payload: { pe_empresa: empresa, pe_id: id, pe_descricao: desc }, payload_schema_version: "perfil@1",
      } });
    const logRow = (branch: string | null, key: string, empresa: string, cod: string, nome: string, data: string) =>
      admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "log", source_key: key,
        record_class: "historical", period_state: "closed", branch_id: branch,
        payload: { lg_empresa: empresa, lg_func_cod: cod, lg_func_nome: nome, lg_hist: "Efetuado Login No Sistema", lg_data: data },
        payload_schema_version: "log@1",
      } });

    // Chave de login AMBÍGUA na organização inteira (mesma em X e Y), para o J-01.
    const uX = await user(branchX, "u-x", "1", "100", "Pessoa Duplicada", "9");
    const uY = await user(branchY, "u-y", "1", "100", "Pessoa Duplicada", "9");
    // Chaves únicas por filial.
    const uX2 = await user(branchX, "u-x2", "1", "200", "Pessoa Unica X", "9");
    const uY2 = await user(branchY, "u-y2", "1", "300", "Pessoa Unica Y", "9");
    const uX3 = await user(branchX, "u-x3", "2", "400", "Pessoa Perfil Unico", "8");
    // Perfil (1,9) repetido entre filiais; (2,8) único na organização (mora em Y).
    await perfil(branchX, "p-x", "1", "9", "Perfil Duplicado");
    await perfil(branchY, "p-y", "1", "9", "Perfil Duplicado B");
    await perfil(branchY, "p-u", "2", "8", "Perfil Unico");
    // Acessos: o ambíguo em X (nov) e em Y (dez), os únicos em suas filiais, e o SEM filial (ago).
    await logRow(branchX, "l-xa", "1", "100", "Pessoa Duplicada", "2026-11-05");
    await logRow(branchY, "l-ya", "1", "100", "Pessoa Duplicada", "2026-12-07");
    await logRow(branchX, "l-xu", "1", "200", "Pessoa Unica X", "2026-12-10");
    await logRow(branchY, "l-yu", "1", "300", "Pessoa Unica Y", "2026-12-03");
    await logRow(null, "l-null", "1", "200", "Pessoa Unica X", "2026-08-20");

    // Destino de migração: um por filial, para provar o recorte de includeDestination.
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "snap", extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "people", state: "planned",
    } });
    const reconc = (recordId: string, key: string, status: string) =>
      admin.legacyUserReconciliation.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "usuarios", source_key: key,
        status, reason: "motivo", next_action: "proxima", cutoff_at: new Date(), business_timezone: "America/Sao_Paulo",
        historical_record_id: recordId, import_batch_id: batch.id,
      } });
    await reconc(uX.id, "u-x", "blocked_historical");
    await reconc(uY.id, "u-y", "scope_pending");

    // Por PÁTIO: o pátio de X resolve para a filial X — o alcance chega ao resumo como branchIds.
    const archiveRepo = new PrismaLegacyArchiveReadRepository(role!.client);
    const filialViaPatio = await archiveRepo.findBranchIdsForYards!(tenantId, [yardX]);
    assert.deepEqual([...filialViaPatio], [branchX], "o pátio de X resolve para a filial X");

    const repo = new PrismaLegacyArchivePeopleRepository(role!.client);
    const scoped = (branchIds: readonly string[]) => repo.peopleSummary(tenantId, {
      includeAccessByMonth: true, includeDestination: true, scope: { organizationWide: false, branchIds },
    });
    const full = () => repo.peopleSummary(tenantId, { includeAccessByMonth: true, includeDestination: true, scope: { organizationWide: true, branchIds: [] } });
    const month = (summary: Awaited<ReturnType<PrismaLegacyArchivePeopleRepository["peopleSummary"]>>, m: string) =>
      summary.accessByMonth?.find((x) => x.month === m);
    const group = (summary: Awaited<ReturnType<PrismaLegacyArchivePeopleRepository["peopleSummary"]>>, company: string) =>
      summary.byProfile.find((x) => x.company === company && x.level === "9");

    const porFilialX = await scoped([branchX]);
    const porPatioX = await scoped(filialViaPatio); // alcance do pátio de X = {X}
    const porFilialY = await scoped([branchY]);
    const organizacao = await full();

    // Por filial e por pátio dão o MESMO resumo (o pátio chega como filial; a regra é a mesma).
    assert.deepEqual(porPatioX, porFilialX, "o resumo pelo pátio de X é idêntico ao da filial X");

    // J-01: a chave ambígua na organização NÃO é atribuída ao usuário visível de X — vira acesso não identificado.
    assert.deepEqual(month(porFilialX, "2026-11"), { month: "2026-11", users: 0, unidentifiedAccesses: 1 }, "acesso de chave duplicada fica não identificado também em X");
    assert.deepEqual(month(organizacao, "2026-11"), { month: "2026-11", users: 0, unidentifiedAccesses: 1 }, "e na organização inteira");

    // Vazamento de outra filial: o mês de Y (dez) não entra nos números de X, nem o não-identificado de Y.
    assert.deepEqual(month(porFilialX, "2026-12"), { month: "2026-12", users: 1, unidentifiedAccesses: 0 }, "X vê só o acesso único de X em dezembro, sem o não-identificado de Y");
    assert.deepEqual(month(porFilialY, "2026-12"), { month: "2026-12", users: 1, unidentifiedAccesses: 1 }, "Y vê o próprio acesso único e o próprio não-identificado");
    assert.deepEqual(month(organizacao, "2026-12"), { month: "2026-12", users: 2, unidentifiedAccesses: 1 }, "a organização vê os dois únicos e o não-identificado");

    // Linha de acesso SEM filial nem pátio (ago, chave do usuário de X) só aparece a quem alcança a organização inteira.
    assert.deepEqual(month(organizacao, "2026-08"), { month: "2026-08", users: 1, unidentifiedAccesses: 0 }, "a organização conta o acesso sem filial");
    assert.deepEqual(month(porFilialX, "2026-08"), { month: "2026-08", users: 0, unidentifiedAccesses: 0 }, "X não vê o acesso sem filial");

    // Nome do perfil: o par (1,9) repetido entre filiais fica nulo no resumo restrito, como na régua da lista.
    assert.equal(group(porFilialX, "1")?.name, null, "perfil repetido entre filiais é nulo no recorte");
    assert.equal(group(organizacao, "1")?.name, null, "e nulo na organização inteira");
    assert.equal(porFilialX.byProfile.find((g) => g.company === "2")?.name, "Perfil Unico", "perfil único na organização mostra o nome");
    assert.equal(group(porFilialX, "1")?.users, 2, "o grupo (1,9) de X tem os 2 usuários de X");

    // Destino: cada status conta só na filial alcançada; a soma fecha com o total de usuários do recorte.
    assert.equal(porFilialX.destination?.blocked_historical, 1, "só o destino de X");
    assert.equal(porFilialX.destination?.scope_pending, 0, "o destino de Y não vaza para X");
    assert.equal(porFilialX.destination?.without_decision, 2, "uX2 e uX3 sem decisão");
    assert.equal(porFilialY.destination?.scope_pending, 1, "só o destino de Y");
    assert.equal(porFilialY.destination?.blocked_historical, 0, "o destino de X não vaza para Y");
    assert.equal(organizacao.destination?.blocked_historical, 1);
    assert.equal(organizacao.destination?.scope_pending, 1);
    assert.equal(organizacao.destination?.without_decision, 3);

    // Totais de pessoas por recorte (controle da régua do resumo).
    assert.equal(porFilialX.users.total, 3, "X: uX, uX2, uX3");
    assert.equal(porFilialY.users.total, 2, "Y: uY, uY2");
    assert.equal(organizacao.users.total, 5);
    assert.equal(porFilialX.profiles.total, 1, "só o perfil de X");
    assert.equal(porFilialY.profiles.total, 2, "os dois perfis de Y");
    assert.equal(organizacao.profiles.total, 3);
  });
}