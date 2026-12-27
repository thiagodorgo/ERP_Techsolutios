import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M01-02 (conserto da conferência do PR #670) — a consulta PRISMA nova de listagem (busca multi-campo,
// fila, período e paginação) só tinha cobertura EM MEMÓRIA. O verificador (conf-pr670-cl-7) mediu duas mutações
// VIVAS na consulta de produção: remover `tenant_id` do `buildWhere` passava 9/9 (inclusive o teste de isolamento
// em memória, que não exercita o Prisma) e remover o RENAVAM do OR também passava 9/9. Este teste DB-gated fixa a
// query real como regressão, no mesmo padrão de tests/impound-custody-history-db.test.ts (skip sem DATABASE_URL).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("impound-list DB-gated requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  test("listProcesses (prisma): busca por RENAVAM acha processo e não vaza outro tenant", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "AAA1B22", renavam: "0043211122", authority: "Autoridade A" });
      await seedProcess(client, b, { plate: "BBB2C33", renavam: "0055556677", authority: "Autoridade B" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "432111", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "busca por RENAVAM acha o processo do tenant A");
      assert.equal(found.items[0].vehicleRenavam, "0043211122");

      const cross = await repo.listProcesses({ tenantId: b.tenantId, search: "432111", limit: 20, offset: 0 });
      assert.equal(cross.total, 0, "a busca sob o tenant B não vaza o processo do tenant A");
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca por placa normaliza hífen (ZZZ-9Z99 acha ZZZ9Z99)", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "ZZZ9Z99", authority: "Autoridade A" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "ZZZ-9Z99", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "placa com hífen na busca acha a placa normalizada gravada");
      assert.equal(found.items[0].vehiclePlate, "ZZZ9Z99");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca sem hífen acha placa gravada com hífen", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "ABC-1D23", authority: "Autoridade A" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "ABC1D23", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "busca pela grafia normalizada acha a placa gravada com hífen");
      assert.equal(found.items[0].vehiclePlate, "ABC-1D23");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca global casa autoridade solicitante", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "XXX0001", authority: "Autoridade de Trânsito Municipal" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "municipal", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "a busca global casa a autoridade solicitante");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  // ── VOLTA cl-14 (P5/P6/P7) e triagem do orquestrador: fila+situação, período de saída, fim do dia de negócio,
  // ordenação, "Saída" e "Ent." na consulta PRISMA de produção (o serviço real sobre o repositório Prisma).
  test("listProcesses (prisma): fila + situação filtra pelo conjunto de estados (P6)", async () => {
    const { client, service, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "STC0001", authority: "A", status: "ACTIVE_CUSTODY" });
      await seedProcess(client, a, { plate: "STC0002", authority: "A", status: "JUDICIAL_HOLD" });
      await seedProcess(client, a, { plate: "STC0003", authority: "A", status: "IN_REMOVAL" });

      const inYard = await service.list(actorOf(a), { queue: "in_yard" });
      assert.deepEqual(inYard.items.map((p) => p.vehiclePlate).sort(), ["STC0001", "STC0002"], "em remoção não é 'em pátio'");
      const hold = await service.list(actorOf(a), { queue: "in_yard", status: "JUDICIAL_HOLD" });
      assert.equal(hold.total, 1, "fila E situação: só o bloqueio judicial");
      assert.equal(hold.items[0].vehiclePlate, "STC0002");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): período de saída usa a data de saída, não a de entrada (P5)", async () => {
    const { client, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      const old = await seedProcess(client, a, { plate: "EXT0001", authority: "A", status: "RELEASED", enteredAt: new Date("2020-03-01T12:00:00Z") });
      await seedRelease(client, a, old, new Date("2026-01-10T15:00:00Z"));
      // Entrou em janeiro, saiu em março: não é saída de janeiro.
      const late = await seedProcess(client, a, { plate: "EXT0002", authority: "A", status: "RELEASED", enteredAt: new Date("2026-01-05T12:00:00Z") });
      await seedRelease(client, a, late, new Date("2026-03-02T15:00:00Z"));

      const result = await service.list(actorOf(a), { queue: "released", period_start: "2026-01-01", period_end: "2026-01-31" });
      assert.deepEqual(result.items.map((p) => p.vehiclePlate), ["EXT0001"]);
      assert.equal(result.total, 1);
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): fim do dia de negócio de SP — 22:30 de 15/01 entra, 22:00 de 31/12 fica fora (P7)", async () => {
    const { client, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      const inside = await seedProcess(client, a, { plate: "TZS1501", authority: "A", status: "RELEASED" });
      await seedRelease(client, a, inside, new Date("2026-01-16T01:30:00Z")); // 15/01 22:30 em São Paulo
      const before = await seedProcess(client, a, { plate: "TZS3112", authority: "A", status: "RELEASED" });
      await seedRelease(client, a, before, new Date("2026-01-01T01:00:00Z")); // 31/12 22:00 em São Paulo

      const result = await service.list(actorOf(a), { queue: "released", period_start: "2026-01-01", period_end: "2026-01-15" });
      assert.deepEqual(result.items.map((p) => p.vehiclePlate), ["TZS1501"], "dias de negócio de São Paulo, nunca o dia UTC");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): ordenação de servidor atravessa páginas, vazios no fim", async () => {
    const { client, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      for (let i = 0; i < 3; i += 1) await seedProcess(client, a, { plate: `ZET000${i}`, authority: "A", brand: "ZETA" });
      await seedProcess(client, a, { plate: "NUL0001", authority: "A" });
      for (let i = 0; i < 2; i += 1) await seedProcess(client, a, { plate: `ALF000${i}`, authority: "A", brand: "ALFA" });

      const first = await service.list(actorOf(a), { sort_by: "vehicle_brand", sort_dir: "asc", limit: 2, offset: 0 });
      assert.equal(first.total, 6);
      assert.deepEqual(first.items.map((p) => p.vehicleBrand), ["ALFA", "ALFA"], "a página 1 traz os primeiros do estoque inteiro");
      const last = await service.list(actorOf(a), { sort_by: "vehicle_brand", sort_dir: "asc", limit: 2, offset: 4 });
      assert.deepEqual(last.items.map((p) => p.vehicleBrand ?? null), ["ZETA", null], "vazio no fim");
      const desc = await service.list(actorOf(a), { sort_by: "vehicle_brand", sort_dir: "desc", limit: 1, offset: 0 });
      assert.equal(desc.items[0].vehicleBrand, "ZETA");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): colunas Saída e Ent. (3 passagens anteriores = 4, o mesmo número do dossiê)", async () => {
    const { client, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    try {
      const identityA = await seedIdentity(client, a, "ENT1A23");
      const identityB = await seedIdentity(client, b, "ENT1A23");
      for (let i = 0; i < 3; i += 1) {
        const previous = await seedProcess(client, a, { plate: "ENT1A23", authority: "A", status: "RELEASED", identityId: identityA });
        await seedRelease(client, a, previous, new Date("2025-06-01T15:00:00Z"));
      }
      const currentId = await seedProcess(client, a, { plate: "ENT1A23", authority: "A", status: "ACTIVE_CUSTODY", identityId: identityA });
      await seedProcess(client, b, { plate: "ENT1A23", authority: "B", status: "ACTIVE_CUSTODY", identityId: identityB });
      await seedProcess(client, a, { plate: "SID0001", authority: "A", status: "ACTIVE_CUSTODY" });

      const inYard = await service.list(actorOf(a), { queue: "in_yard" });
      const current = inYard.items.find((p) => p.vehiclePlate === "ENT1A23");
      assert.equal(current?.entryCount, 4, "3 passagens anteriores + a atual, só da organização A");
      assert.equal(current?.releasedAt, undefined, "em pátio não tem saída");
      assert.equal(inYard.items.find((p) => p.vehiclePlate === "SID0001")?.entryCount, 1, "sem identidade conta só a própria");

      // O dossiê (Histórico de Custódias) lista as MESMAS 4 passagens ligadas.
      const { RlsPrismaImpoundCustodyHistoryRepository } = await import("../src/modules/impound/impound.custody-history-prisma.repository.js");
      const history = await new RlsPrismaImpoundCustodyHistoryRepository(client).listCustodyHistory(a.tenantId, currentId);
      assert.equal(history.length, current?.entryCount, "a linha e o dossiê dizem o mesmo número");

      const released = await service.list(actorOf(a), { queue: "released", period_start: "2025-06-01", period_end: "2025-06-01" });
      assert.equal(released.total, 3);
      assert.ok(released.items.every((p) => p.releasedAt?.toISOString() === "2025-06-01T15:00:00.000Z"));
      assert.ok(released.items.every((p) => p.entryCount === 4));
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): person_gap filtra antes do total e não vaza outro tenant (T-12)", async () => {
    const { client, service, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    const c = await seedTenant(client, uniq());
    try {
      const missingOwner = await seedProcess(client, a, { plate: "GAP0001", authority: "A" });
      const ownerWithAddress = await seedProcess(client, a, { plate: "GAP0002", authority: "A" });
      const ownerMissingAddress = await seedProcess(client, a, { plate: "GAP0003", authority: "A" });
      const partyAddress = await seedParty(client, a, "Pessoa Com Endereço");
      const partyNoAddress = await seedParty(client, a, "Pessoa Sem Endereço");
      await seedProcessPartyRole(client, a, ownerWithAddress, partyAddress, "OWNER");
      await seedPartyContactAddress(client, a, partyAddress);
      await seedProcessPartyRole(client, a, ownerMissingAddress, partyNoAddress, "OWNER");
      // Outros tenants: mesmos padrões, para provar o isolamento por tenant na MESMA consulta.
      await seedProcess(client, b, { plate: "GAP0004", authority: "B" });
      const bOwner = await seedProcess(client, b, { plate: "GAP0005", authority: "B" });
      const bParty = await seedParty(client, b, "Pessoa B");
      await seedProcessPartyRole(client, b, bOwner, bParty, "OWNER");
      await seedPartyContactAddress(client, b, bParty);
      await seedProcess(client, c, { plate: "GAP0006", authority: "C" });
      const { withTenantRls } = await import("../src/database/rls.js");
      const [profileTwo] = await withTenantRls(client, a.tenantId, (tx) => tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${a.tenantId}::uuid, 'Perfil Dois', 'PUBLIC_AGREEMENT') RETURNING id
      `);
      await seedProcess(client, a, { plate: "GAP0007", authority: "A", profileId: profileTwo.id });

      const missing = await service.list(actorOf(a), { person_gap: "missing_owner" });
      assert.equal(missing.total, 2, "só os processos sem OWNER ativo do tenant A (B e C não vazam)");
      assert.deepEqual(missing.items.map((p) => p.vehiclePlate).sort(), ["GAP0001", "GAP0007"]);

      const addressGap = await service.list(actorOf(a), { person_gap: "owner_missing_address" });
      assert.equal(addressGap.total, 1, "só o OWNER sem endereço do tenant A");
      assert.deepEqual(addressGap.items.map((p) => p.vehiclePlate), ["GAP0003"]);

      // Escopo do ator: o filtro de lacuna entra no MESMO recorte de filial/pátio/perfil.
      const scoped = await repo.listProcesses({ tenantId: a.tenantId, personGap: "missing_owner", allowedYardIds: [], allowedProfileIds: [a.profileId], allowedBranchIds: [], limit: 20, offset: 0 });
      assert.equal(scoped.total, 1, "person_gap respeita o escopo de perfil do ator");
      assert.deepEqual(scoped.items.map((p) => p.vehiclePlate), ["GAP0001"]);

      // Paginação coerente: o total é de servidor; a página respeita o filtro.
      const paged = await service.list(actorOf(a), { person_gap: "missing_owner", limit: 10, offset: 0 });
      assert.equal(paged.total, 2);
      assert.deepEqual(paged.items.map((p) => p.vehiclePlate).sort(), ["GAP0001", "GAP0007"]);
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await teardown(client, c.tenantId);
      await client.$disconnect();
    }
  });

  // B-LEG-M01-11 R3-01 (VOLTA-848) — a busca textual NÃO pode soltar o recorte do ator. No head defeituoso o
  // `OR` da busca sobrescrevia o `OR` do recorte no nível de cima do `where`, e YARD/AUTHORITY passavam a ver a
  // organização inteira ao digitar uma busca. Leitura sob papel NOSUPERUSER NOBYPASSRLS (ERRATA C4).
  test("T-V848-14 · volta848_text_search_preserves_yard_and_authority_scope_db", async () => {
    const { client } = await bootstrap(connectionString);
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const a = await seedScopedTenant(client, uniq());
    const role = await createEphemeralRole(client, connectionString);
    const scopedRepo = new RlsPrismaImpoundRepository(role.client);
    try {
      const [roleAttrs] = await client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.equal(roleAttrs.rolsuper, false, "o papel de leitura não é superusuário");
      assert.equal(roleAttrs.rolbypassrls, false, "o papel de leitura não faz bypass de RLS");

      await seedProcess(client, a, { plate: "QQA1A11", authority: "Autoridade A", yardId: a.yardIds[0], branchId: a.branchIds[0], profileId: a.profileIds[0] });
      await seedProcess(client, a, { plate: "QQA2A22", authority: "Autoridade A", yardId: a.yardIds[1], branchId: a.branchIds[1], profileId: a.profileIds[1] });

      // Controle: o recorte YARD Y1 sem busca já estreita para o pátio Y1.
      const yardPlain = await scopedRepo.listProcesses({ tenantId: a.tenantId, allowedYardIds: [a.yardIds[0]], allowedBranchIds: [], allowedProfileIds: [], limit: 20, offset: 0 });
      assert.equal(yardPlain.total, 1, "YARD Y1 sem busca vê só o processo de Y1");
      assert.deepEqual(yardPlain.items.map((p) => p.vehiclePlate), ["QQA1A11"]);

      // R3-01: a busca "QQA" casa as duas placas, mas o recorte YARD Y1 tem de permanecer.
      const yardSearch = await scopedRepo.listProcesses({ tenantId: a.tenantId, allowedYardIds: [a.yardIds[0]], allowedBranchIds: [], allowedProfileIds: [], search: "QQA", limit: 20, offset: 0 });
      assert.equal(yardSearch.total, 1, "YARD Y1 com busca QQA continua só em Y1 (não vaza o pátio Y2)");
      assert.deepEqual(yardSearch.items.map((p) => p.vehiclePlate), ["QQA1A11"]);

      // AUTHORITY P1 com a mesma busca: idem, só o processo do perfil P1.
      const authoritySearch = await scopedRepo.listProcesses({ tenantId: a.tenantId, allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [a.profileIds[0]], search: "QQA", limit: 20, offset: 0 });
      assert.equal(authoritySearch.total, 1, "AUTHORITY P1 com busca QQA continua só no perfil P1");
      assert.deepEqual(authoritySearch.items.map((p) => p.vehiclePlate), ["QQA1A11"]);
    } finally {
      await role.drop();
      await teardownScoped(client, a.tenantId);
      await client.$disconnect();
    }
  });

  // B-PATIO-FILA-SAIDA-COLUNAS · ERRATA E2 (conf988-cx7-0330, "FALTA ISOLAMENTO") — T-04. A lista que agora leva o
  // proprietário atravessa o ROTEADOR REAL (`createImpoundRouter`) e o `ImpoundService.list`/`getDetail` reais, com
  // o repositório Prisma ligado a um papel NOSUPERUSER NOBYPASSRLS. O escopo do ator (YARD Y1 da organização A) vem
  // de um leitor de escopo em memória — o que se prova aqui é o recorte do SERVIÇO + RLS do banco, não o cadastro
  // de escopos. M-04: retirar `allowedYardIds` da chamada de `list` (impound.service.ts) deixa este teste vermelho.
  test("T-04 · lista com proprietário mantém recorte de organização e pátio sob papel NOSUPERUSER NOBYPASSRLS", async (t) => {
    process.env.LOG_LEVEL ??= "silent";
    const { client } = await bootstrap(connectionString);
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
    const express = (await import("express")).default;
    const a = await seedScopedTenant(client, uniq());
    const b = await seedScopedTenant(client, uniq());
    const role = await createEphemeralRole(client, connectionString);
    const userId = "00000000-0000-4000-8000-0000000000a4";
    const ownerY1 = "Ana Visível Pátio Um";
    const ownerY2 = "Bruno Oculto Pátio Dois";
    const ownerB = "Carla Outra Organização";
    try {
      const [roleAttrs] = await client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.equal(roleAttrs.rolsuper, false, "o papel de leitura não é superusuário");
      assert.equal(roleAttrs.rolbypassrls, false, "o papel de leitura não faz bypass de RLS");

      const y1 = await seedProcess(client, a, { plate: "QFA1A11", authority: "Autoridade A", yardId: a.yardIds[0], branchId: a.branchIds[0], profileId: a.profileIds[0], ownerName: ownerY1 });
      const y2 = await seedProcess(client, a, { plate: "QFA2A22", authority: "Autoridade A", yardId: a.yardIds[1], branchId: a.branchIds[1], profileId: a.profileIds[1], ownerName: ownerY2 });
      const other = await seedProcess(client, b, { plate: "QFB1B11", authority: "Autoridade B", yardId: b.yardIds[0], branchId: b.branchIds[0], profileId: b.profileIds[0], ownerName: ownerB });

      const scopeReader = {
        listByUserForTenant: async (user: string, tenantId: string) =>
          user === userId && tenantId === a.tenantId ? [{ scope_type: "YARD", yard_id: a.yardIds[0] }] : [],
      };
      const service = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, scopeReader);
      const app = express();
      app.use("/api/v1", createImpoundRouter(async () => service));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const { port } = server.address() as import("node:net").AddressInfo;
      const base = `http://127.0.0.1:${port}/api/v1/impound-processes`;
      // `parties:read_personal` faz o DTO mostrar o nome INTEIRO: se o recorte vazar, o nome vaza junto.
      const headers = {
        "x-tenant-id": a.tenantId,
        "x-user-id": userId,
        "x-role": "manager",
        "x-permissions": "impound:read,parties:read_personal",
      };

      for (const query of ["", "?search=QF", "?search=Oculto", "?search=Carla"]) {
        const response = await fetch(`${base}${query}`, { headers });
        assert.equal(response.status, 200, `lista ${query || "sem busca"} responde 200`);
        const raw = await response.text();
        const body = JSON.parse(raw) as { items: Array<{ id: string; ownerDisplayName: string | null }> };
        const expected = query === "" || query === "?search=QF" ? [y1] : [];
        assert.deepEqual(body.items.map((item) => item.id), expected, `lista ${query || "sem busca"}: só o pátio Y1 da organização A`);
        assert.ok(!raw.includes(y2) && !raw.includes(other), `lista ${query || "sem busca"}: nenhum id de Y2/A nem da organização B`);
        assert.ok(!raw.includes("Bruno") && !raw.includes("Oculto"), `lista ${query || "sem busca"}: o proprietário de Y2/A não aparece`);
        assert.ok(!raw.includes("Carla") && !raw.includes("Outra Organiza"), `lista ${query || "sem busca"}: o proprietário da organização B não aparece`);
        assert.ok(!raw.includes(b.tenantId), `lista ${query || "sem busca"}: a organização B não aparece`);
        if (expected.length === 1) assert.equal(body.items[0].ownerDisplayName, ownerY1, "controle: o proprietário de Y1 aparece inteiro");
      }

      // Controle positivo do detalhe: o processo de Y1 abre.
      const own = await fetch(`${base}/${y1}`, { headers });
      assert.equal(own.status, 200, "o dossiê de Y1 abre para o ator de Y1");
      await own.text();

      // 404 uniforme: Y2 da mesma organização, processo da organização B e um id que não existe respondem IGUAL.
      const missing = "00000000-0000-4000-8000-00000000dead";
      const answers = [];
      for (const id of [y2, other, missing]) {
        const response = await fetch(`${base}/${id}`, { headers });
        const raw = await response.text();
        assert.equal(response.status, 404, `GET /impound-processes/${id === y2 ? "Y2" : id === other ? "B" : "inexistente"} responde 404`);
        assert.ok(!raw.includes("Bruno") && !raw.includes("Carla"), "o corpo do 404 não leva proprietário");
        answers.push(raw.replaceAll(id, "<id>"));
      }
      assert.equal(answers[0], answers[2], "404 de Y2/A é byte a byte igual ao de um id inexistente");
      assert.equal(answers[1], answers[2], "404 da organização B é byte a byte igual ao de um id inexistente");
    } finally {
      await role.drop();
      await teardownScoped(client, a.tenantId);
      await teardownScoped(client, b.tenantId);
      await client.$disconnect();
    }
  });
}

// ── infra (mesmo padrão de tests/impound-custody-history-db.test.ts) ─────────────────────────────────────────────
function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { RlsPrismaImpoundRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/impound/impound-prisma.repository.js"),
  ]);
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const client = createPrismaClient(connection);
  const repo = new RlsPrismaImpoundRepository(client);
  return { client, repo, service: new ImpoundService(repo) };
}

function actorOf(ctx: TenantCtx) {
  return { tenantId: ctx.tenantId, userId: "00000000-0000-4000-8000-000000000001", roles: ["manager"], permissions: ["impound:read"] };
}

type TenantCtx = { tenantId: string; profileId: string };
type BootstrapClient = Awaited<ReturnType<typeof bootstrap>>["client"];

async function seedTenant(client: BootstrapClient, suffix: string): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Impound List ${suffix}`, slug: `impound-list-${suffix}` } });
  const profileId = await withTenantRls(client, tenant.id, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    return rows[0].id;
  });
  return { tenantId: tenant.id, profileId };
}

async function seedProcess(
  client: BootstrapClient,
  ctx: TenantCtx,
  input: { plate?: string; chassis?: string; renavam?: string; brand?: string; authority: string; status?: string; enteredAt?: Date; identityId?: string; profileId?: string; yardId?: string; branchId?: string; ownerName?: string },
): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_chassis, vehicle_renavam, vehicle_brand, vehicle_unidentified, status, entered_at, identity_id, yard_id, branch_id, owner_name)
      VALUES
        (${ctx.tenantId}::uuid, ${input.profileId ?? ctx.profileId}::uuid, ${input.authority}, ${input.plate ?? null}, ${input.chassis ?? null}, ${input.renavam ?? null}, ${input.brand ?? null}, false, ${input.status ?? "ACTIVE_CUSTODY"}, ${input.enteredAt ?? null}, ${input.identityId ?? null}::uuid, ${input.yardId ?? null}::uuid, ${input.branchId ?? null}::uuid, ${input.ownerName ?? null})
      RETURNING id
    `;
    return rows[0].id;
  });
}

// B-LEG-M01-11 R3 (T-V848-14) — tenant com 2 perfis, 2 filiais e 2 pátios (Y1 em B1, Y2 em B2), para o recorte
// YARD/AUTHORITY da lista. Dado sintético; teardown escopado em teardownScoped.
type ScopedTenantCtx = TenantCtx & { profileIds: string[]; branchIds: string[]; yardIds: string[] };

async function seedScopedTenant(client: BootstrapClient, suffix: string): Promise<ScopedTenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Impound Scope ${suffix}`, slug: `impound-scope-${suffix}` } });
  const ids = await withTenantRls(client, tenant.id, async (tx) => {
    const [p1] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil 1 ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id`;
    const [p2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil 2 ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id`;
    const [b1] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, ${`Filial 1 ${suffix}`}, ${`F1-${suffix}`}) RETURNING id`;
    const [b2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, ${`Filial 2 ${suffix}`}, ${`F2-${suffix}`}) RETURNING id`;
    const [y1] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${b1.id}::uuid, ${`Pátio 1 ${suffix}`}, 'Rua A, 1') RETURNING id`;
    const [y2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${b2.id}::uuid, ${`Pátio 2 ${suffix}`}, 'Rua B, 2') RETURNING id`;
    return { profileIds: [p1.id, p2.id] as string[], branchIds: [b1.id, b2.id] as string[], yardIds: [y1.id, y2.id] as string[] };
  });
  return { tenantId: tenant.id, profileId: ids.profileIds[0], ...ids };
}

async function teardownScoped(client: BootstrapClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
  });
}

// Identidade de veículo (a ligação das passagens) — dado sintético.
async function seedIdentity(client: BootstrapClient, ctx: TenantCtx, plateKey: string): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO third_party_vehicle_identities (tenant_id, plate_raw, plate_key) VALUES (${ctx.tenantId}::uuid, ${plateKey}, ${plateKey}) RETURNING id
    `;
    return rows[0].id;
  });
}

// Saída consumada (impound_releases.released_at) de um processo semeado — dado sintético.
async function seedRelease(client: BootstrapClient, ctx: TenantCtx, processId: string, releasedAt: Date): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO impound_releases (tenant_id, process_id, status, released_at, settled_total)
      VALUES (${ctx.tenantId}::uuid, ${processId}::uuid, 'COMPLETED', ${releasedAt}, 0)
    `;
  });
}

async function seedParty(client: BootstrapClient, ctx: TenantCtx, displayName: string): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
      VALUES (${ctx.tenantId}::uuid, 'PERSON', ${displayName}, 'NONE', 'PROVISIONAL')
      RETURNING id
    `;
    return rows[0].id;
  });
}

async function seedProcessPartyRole(client: BootstrapClient, ctx: TenantCtx, processId: string, partyId: string, role: string): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
      VALUES (${ctx.tenantId}::uuid, ${processId}::uuid, ${partyId}::uuid, ${role}, '{}'::json, 'test')
    `;
  });
}

async function seedPartyContactAddress(client: BootstrapClient, ctx: TenantCtx, partyId: string): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current)
      VALUES (${ctx.tenantId}::uuid, ${partyId}::uuid, 'ADDRESS', 'test', 'Rua Sintética', 'Cidade Sintética', 'SP', true)
    `;
  });
}

// Teardown escopado por tenant que ESTE teste criou (FK-safe, triggers desligados via session_replication_role).
// NUNCA mass-delete por wildcard — só as linhas do tenant semeado.
async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM process_party_roles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM party_contacts WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM parties WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM third_party_vehicle_identities WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
  });
}

if (connectionString) test("PATCH: tipo existente não pode ser apagado no repositório Prisma", async () => {
  const { client, service } = await bootstrap(connectionString);
  const ctx = await seedTenant(client, uniq());
  const { withTenantRls } = await import("../src/database/rls.js");
  try {
    const processId = await seedProcess(client, ctx, { plate: "ZZZ9Z99", authority: "A", brand: "Original" });
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const type = await tx.vehicleType.create({ data: { tenant_id: ctx.tenantId, name: "Tipo teste", category: "CAR" } });
      await tx.impoundProcess.update({ where: { id: processId }, data: { vehicle_type_id: type.id } });
    });
    const before = await service.get(actorOf(ctx), processId);
    await assert.rejects(() => service.update(actorOf(ctx), processId, { vehicle_type_id: null, vehicle_brand: "Alterada" }),
      (error: unknown) => error instanceof Error && "reason" in error && error.reason === "vehicle_type_required");
    const after = await service.get(actorOf(ctx), processId);
    assert.equal(after.vehicleTypeId, before.vehicleTypeId);
    assert.equal(after.vehicleBrand, before.vehicleBrand);
    assert.equal(after.custodySeqHead, before.custodySeqHead);
  } finally {
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRaw`DELETE FROM vehicle_types WHERE tenant_id = ${ctx.tenantId}::uuid`;
    });
    await teardown(client, ctx.tenantId);
    await client.$disconnect();
  }
});
