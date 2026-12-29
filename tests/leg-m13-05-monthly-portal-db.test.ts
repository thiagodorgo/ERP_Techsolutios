import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { PrismaClient, type Prisma } from "@prisma/client";

import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { hashPassword } from "../src/modules/authority/authority-password.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityReportService } from "../src/modules/authority/authority-report.service.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource, type MonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createMemoryNotificationEdictService } from "../src/modules/reports/notification-edict.service.js";
import { createPortalApp } from "../src/portal-app.js";

test("T-MO-08/09-db portal entrega só a unidade do órgão no mesmo pátio e entre organizações", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const db = createPrismaClient(url);
  const reader = new PrismaClient({ adapter: createPgAdapter(url), log: [{ level: "query", emit: "event" }] });
  t.after(async () => { await Promise.all([db.$disconnect(), reader.$disconnect()]); });

  async function seedOrganization(prefix: string) {
    const tenantId = randomUUID();
    await db.tenant.create({ data: { id: tenantId, slug: "monthly-portal-" + tenantId, name: "Órgão sintético" } });
    return withTenantRls(db, tenantId, async (tx) => {
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, code: "F1", name: "Filial" } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Rua A" } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
      const type = await tx.vehicleType.create({ data: { tenant_id: tenantId, name: "Passeio", category: "CAR" } });
      const root = await tx.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Órgão A" } });
      const child = await tx.authorityUnit.create({
        data: { tenant_id: tenantId, kind: "DELEGACIA", parent_unit_id: root.id, name: "Unidade A" },
      });
      const sibling = await tx.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Órgão B" } });
      const processData = {
        tenant_id: tenantId, branch_id: branch.id, yard_id: yard.id, profile_id: profile.id,
        vehicle_type_id: type.id, status: "ACTIVE_CUSTODY", origin_authority: "Órgão sintético",
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
      };
      const processes: string[] = [];
      for (const [unit, suffix] of [[child, "1"], [sibling, "2"]] as const) {
        const work = await tx.workOrder.create({
          data: { tenant_id: tenantId, code: prefix + suffix, title: "OS sintética", authority_unit_id: unit.id, yard_id: yard.id },
        });
        const process = await tx.impoundProcess.create({ data: {
          ...processData, service_order_id: work.id, entered_at: new Date("2026-11-04T12:00:00Z"),
          vehicle_plate: prefix + "1A0" + suffix, owner_name: "Proprietário sintético", driver_name: "Condutor sintético",
          vehicle_model: "MODELO-INICIAL",
        } });
        processes.push(process.id);
      }
      return { tenantId, root, child, sibling, yard, type, processData, processId: processes[0]! };
    });
  }

  const a = await seedOrganization("AAA");
  const b = await seedOrganization("BBB");
  await seedOrganization("CCC");

  const credentials = new PrismaAuthorityCredentialRepository(db);
  const units = new PrismaAuthorityUnitRepository(db);
  const credential = await credentials.create({
    tenantId: a.tenantId, authorityName: a.root.name, authorityUnitId: a.root.id, username: "leitor-" + randomUUID().slice(0, 8),
    passwordHash: await hashPassword("fixture-password", { N: 2 ** 10, r: 8, p: 1, keylen: 32 }), createdBy: null,
  });
  const secret = "monthly-portal-db-test-only-session-secret";
  const token = await signAuthoritySession({ credentialId: credential.id }, { secret });
  let afterFirstPage: (() => Promise<void>) | undefined;
  let count = 0;
  let pages: number[] = [];
  const generations: { queries: number; pages: number[] }[] = [];
  reader.$on("query", ({ query }) => {
    if (/^\s*(SELECT|INSERT|WITH)\b/i.test(query) && !query.includes("set_config(")) count++;
  });
  const observed = reader.$extends({
    query: {
      impoundProcess: {
        async findMany({ args, query }) {
          if (args.select?.removal_document_number) {
            const ids = args.where?.id;
            assert.ok(ids && typeof ids === "object" && Array.isArray(ids.in));
            pages.push(ids.in.length);
            if (pages.length === 2 && afterFirstPage) {
              const write = afterFirstPage;
              afterFirstPage = undefined;
              await write();
            }
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
  const dbSource = new PrismaMonthlyAuthoritySource(observed);
  const source: MonthlyAuthoritySource = {
    scopeKey: dbSource.scopeKey.bind(dbSource),
    async read(access, filters, selection) {
      count = 0;
      pages = [];
      const snapshot = await dbSource.read(access, filters, selection);
      if (selection === undefined || "syncLimit" in selection) {
        generations.push({ queries: count, pages });
      }
      return snapshot;
    },
  };
  const jobs: (() => Promise<void>)[] = [];
  const monthly = new MonthlyAuthorityService(source, async () => null, undefined, {
    schedule(task) { jobs.push(task); },
  });
  const reports = new AuthorityReportService({
    tenantId: a.tenantId, units, credentials, accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS), logSecret: "monthly-portal-db-test-only-log-secret",
    sessionSecret: secret, minLatencyMs: 0, edicts: createMemoryNotificationEdictService(), monthlyInformation: async () => monthly,
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, undefined, async () => reports);
  const server = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const report = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/portal/v1/authority/reports/monthly-information";
  const headers = { authorization: "Bearer " + token };
  const filters = "?month=2026-11&yardId=" + a.yard.id + "&vehicleTypeId=" + a.type.id;
  const listed = await fetch(report + filters, { headers });
  assert.equal(listed.status, 200);
  const { data } = await listed.json();
  assert.equal(data.total, 1);
  assert.deepEqual(data.totals, { collected: 1, released: 0, inYard: 1, receivedAmount: "0,00" });
  assert.deepEqual(data.items.map(({ plate, ownerName, driverName }: { plate: string; ownerName: string | null; driverName: string | null }) =>
    [plate, ownerName, driverName]), [["AAA1A01", null, null]]);
  for (const unit of [a.sibling.id, b.root.id, randomUUID()]) {
    const filtered = await fetch(report + filters + "&authorityUnitId=" + unit, { headers });
    assert.equal(filtered.status, 200);
    assert.deepEqual((await filtered.json()).data.items, []);
  }
  const exported = await fetch(report + "/export" + filters, { headers });
  assert.equal(exported.status, 200);
  const rows = readXlsx(Buffer.from(await exported.arrayBuffer())).rows;
  assert.equal(rows[4]?.cells[0]?.text, "AAA1A01");
  assert.equal(rows[5]?.cells.find(({ column }) => column === "E")?.text, "1");
  assert.equal(rows[4]?.cells.find(({ column }) => column === "K")?.text ?? "", "");
  const readFilters = { month: "2026-11", dateMode: "entry" } as const;
  const tenant_id = a.tenantId;
  const process_id = a.processId;
  const yard_id = a.yard.id;
  const paidAt = new Date("2026-11-05T12:00:00Z");
  const syntheticFiscalKey = "3".repeat(44);
  const syntheticNotes = "Observação fiscal sintética";
  const syntheticLink = "https://dfe.gov.br/fixture";
  const people = [
    { role: "OWNER", displayName: "Pessoa Proprietária", documentType: "CPF", documentKey: "12345678909" },
    { role: "DRIVER", displayName: "Pessoa Condutora", documentType: "CNPJ", documentKey: "11222333000181" },
  ] as const;
  const fixture = await withTenantRls(db, tenant_id, async (tx) => {
    const actor = await tx.user.create({ data: {
      tenant_id, name: "Operador sintético", email: randomUUID() + "@example.test", status: "active",
    } });
    await tx.userAccessScope.create({ data: {
      tenant_id, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id,
    } });
    for (const { role, displayName, documentType, documentKey } of people) {
      const party = await tx.party.create({ data: {
        tenant_id, kind: documentType === "CPF" ? "PERSON" : "COMPANY",
        display_name: displayName, document_type: documentType, document_key: documentKey,
      } });
      await tx.processPartyRole.create({ data: {
        tenant_id, process_id, party_id: party.id, role, source: "MANUAL",
        snapshot: { displayName, documentType, documentKey, documents: [], contacts: [] },
      } });
    }
    const manual = {
      tenant_id, process_id, yard_id, issue_date: new Date("2026-11-05"), notes: syntheticNotes,
      justification: "Documento fiscal sintético", actor_id: actor.id, created_by: actor.id, updated_by: actor.id,
      payload_digest: "e".repeat(64),
    };
    await tx.fiscalManualDocument.createMany({ data: [
      { ...manual, document_type: "NFSE", document_number: "000077", access_key: syntheticFiscalKey, client_action_id: "nfse" },
      { ...manual, document_type: "CTE", document_number: "9001", document_url: syntheticLink, client_action_id: "cte" },
    ] });
    const account = await tx.financialAccount.create({ data: { tenant_id, name: "Conta sintética" } });
    return { actor, account };
  });

  async function postPayment(tx: Prisma.TransactionClient, amount: string, clientActionId: string) {
    const title = await tx.financialTitle.create({ data: {
      tenant_id, yard_id, direction: "receivable", party_type: "other", party_name: "Pagador sintético",
      amount, currency: "BRL", issue_date: paidAt, due_date: paidAt, status: "paid", competencia: "2026-11",
    } });
    const entry = await tx.financialEntry.create({ data: {
      tenant_id, yard_id, title_id: title.id, account_id: fixture.account.id, direction: "in",
      amount, currency: "BRL", payment_method: "pix", occurred_at: paidAt, competencia: "2026-11",
    } });
    await tx.impoundManualSettlement.create({ data: {
      tenant_id, process_id, actor_user_id: fixture.actor.id, created_by: fixture.actor.id,
      client_action_id: clientActionId, request_fingerprint: "e".repeat(64),
      title_id: title.id, entry_id: entry.id, account_id: fixture.account.id, payment_method: "pix",
      amount, paid_at: paidAt, receipt_snapshot: {}, origin: "counter",
    } });
  }
  await withTenantRls(db, tenant_id, async (tx) => {
    await postPayment(tx, "125.07", "initial");
    await tx.processCharge.create({ data: {
      tenant_id, process_id, kind: "REMOVAL", quantity: "1", unit_amount: "8.00", total_amount: "8.00",
    } });
  });

  const portalBlankFields = [
    "ownerName", "ownerDocument", "driverName", "driverDocument", "notes", "fiscalNotes",
    "fiscalLink1", "fiscalLink2", "fiscalLink3", "fiscalLink4",
  ] as const;
  type WorkbookRow = ReturnType<typeof readXlsx>["rows"][number];
  const at = (row: WorkbookRow | undefined, column: string) =>
    row?.cells.find((cell) => cell.column === column)?.text ?? "";

  function assertPortalWorkbookRow(row: WorkbookRow | undefined) {
    for (const column of ["K", "L", "M", "N", "AC", "AH", "AM", "AN", "AO", "AP"]) {
      assert.equal(at(row, column), "", column);
    }
    assert.ok(at(row, "AE") === syntheticFiscalKey, "chave fiscal na posição AE");
    assert.deepEqual(["AF", "AG", "AI"].map((column) => at(row, column)), ["000077", "05/11/2026", "9001"]);
  }

  await t.test("T-MO-11-db · portal com nomes e documentos reais na fonte mantém projeção própria", async () => {
    const actor: ReportActor = {
      tenantId: tenant_id, userId: fixture.actor.id, roles: ["manager"], explicitPermissions: true,
      permissions: ["reports:read", "reports:money:read"],
    };
    for (const erpGates of [[], ["parties:read_personal", "fiscal_documents:read"]]) {
      const consoleReport = await monthly.list({
        kind: "console", actor: { ...actor, permissions: [...actor.permissions, ...erpGates] },
      }, readFilters, { limit: 10, offset: 0 });
      const consoleRow = consoleReport.items.find(({ plate }) => plate === "AAA1A01");
      assert.ok(consoleRow);
      if (erpGates.length) {
        assert.equal(consoleRow.ownerName, people[0].displayName);
        assert.equal(consoleRow.driverName, people[1].displayName);
        assert.ok(consoleRow.ownerDocument === people[0].documentKey, "CPF presente na fonte");
        assert.ok(consoleRow.driverDocument === people[1].documentKey, "CNPJ presente na fonte");
        assert.equal(consoleRow.fiscalNotes, syntheticNotes);
        assert.ok(consoleRow.fiscalLink1 === syntheticFiscalKey, "link/chave disponível no console");
      } else {
        assert.equal(consoleRow.ownerDocument, null);
        assert.equal(consoleRow.fiscalNumber, null);
      }
      const response = await fetch(report + filters, { headers });
      assert.equal(response.status, 200);
      const value = (await response.json()).data;
      const item = value.items[0];
      assert.equal(item.plate, "AAA1A01");
      for (const field of portalBlankFields) assert.equal(item[field], null, field);
      assert.ok(item.fiscalKey === syntheticFiscalKey, "chave fiscal permitida no JSON");
      assert.deepEqual([item.fiscalNumber, item.fiscalIssueDate, item.transportDocumentNumber], ["000077", "05/11/2026", "9001"]);
      assert.equal(item.receivedAmount, "125,07");
      assert.equal(value.totals.receivedAmount, "125,07");
    }
  });

  await t.test("T-MO-12-db · portal 10.000/10.001 com snapshot, soma, páginas e orçamento", async () => {
    function plate(index: number) {
      return "MS" + String.fromCharCode(65 + Math.floor(index / 1000)) +
        Math.floor(index / 100) % 10 + "A" + String(index % 100).padStart(2, "0");
    }

    async function grow(from: number, to: number) {
      const options = { isolationLevel: "ReadCommitted", timeout: 30_000 } as const;
      for (let start = from; start < to; start += 500) {
        const batch = Array.from({ length: Math.min(500, to - start) }, (_, offset) => ({
          id: randomUUID(), orderId: randomUUID(), index: start + offset,
        }));
        await withTenantRls(db, tenant_id, async (tx) => {
          await tx.workOrder.createMany({ data: batch.map(({ orderId, index }) => ({
            id: orderId, tenant_id, code: "VOLUME-" + index, title: "OS sintética",
            authority_unit_id: a.child.id, yard_id,
          })) });
          await tx.impoundProcess.createMany({ data: batch.map(({ id, orderId, index }) => ({
            ...a.processData, id, service_order_id: orderId, vehicle_plate: plate(index),
            entered_at: new Date(Date.UTC(2026, 10, 3, 12, 0, 0, index)),
          })) });
          const first = batch[0]!;
          await tx.processCharge.create({ data: {
            tenant_id, process_id: first.id, kind: "REMOVAL", quantity: "1", unit_amount: "8.00", total_amount: "8.00",
          } });
        }, options);
      }
    }

    async function assertExport(response: Response, lineCount: number, model: string, amount: string) {
      assert.equal(response.status, 200);
      const rows = readXlsx(Buffer.from(await response.arrayBuffer()), {
        maxFileBytes: 48 * 1024 * 1024, maxInflatedBytes: 48 * 1024 * 1024,
        maxRows: 10_020, maxCells: 450_000, maxMarks: 3_000_000, maxAttributes: 1_200_000,
      }).rows;
      assert.equal(rows[3]?.cells.length, 42);
      const entries = rows.slice(4, 4 + lineCount);
      assert.deepEqual(entries.map((row) => at(row, "A")),
        [...Array.from({ length: lineCount - 1 }, (_, index) => plate(index)), "AAA1A01"]);
      const last = entries.at(-1);
      assert.equal(at(last, "C"), model);
      assert.equal(at(last, "AD"), amount);
      assertPortalWorkbookRow(last);
      assert.deepEqual(rows.slice(4 + lineCount, 8 + lineCount).map((row) => [at(row, "A"), at(row, "E")]), [
        ["Quantidade de Veículos Recolhidos no Período", String(lineCount)],
        ["Quantidade de Veículos Liberados no Período", "0"],
        ["Veículos em Pátio", String(lineCount)],
        ["Valores Recebidos", amount],
      ]);
    }

    function changeSource(model: string, nextPayment: string) {
      return withTenantRls(db, tenant_id, async (tx) => {
        const updated = await tx.impoundProcess.updateMany({ where: { tenant_id, id: process_id }, data: { vehicle_model: model } });
        assert.equal(updated.count, 1);
        await postPayment(tx, nextPayment, model);
      });
    }

    const exportUrl = report + "/export" + filters;
    await grow(0, 8000);
    const small = await fetch(exportUrl, { headers });
    assert.equal(small.status, 200);
    await small.arrayBuffer();
    const smallGeneration = generations.at(-1);
    assert.ok(smallGeneration);
    assert.deepEqual(smallGeneration.pages, [2000, 2000, 2000, 2000, 1]);

    await grow(8000, 9999);
    // Intercepta a primeira leitura da próxima página, após a projeção das primeiras 2.000 linhas.
    afterFirstPage = () => changeSource("MODELO-JOB", "10.00");
    await assertExport(await fetch(exportUrl, { headers }), 10_000, "MODELO-INICIAL", "125,07");
    assert.equal(afterFirstPage, undefined, "barreira executada no síncrono");
    const syncGeneration = generations.at(-1);
    assert.ok(syncGeneration);
    assert.deepEqual(syncGeneration.pages, [2000, 2000, 2000, 2000, 2000]);
    assert.equal(syncGeneration.queries, smallGeneration.queries, "mesmas páginas, mais fichas e filhos");
    assert.ok(syncGeneration.queries <= 20 + 12 * 5, "consultas síncronas: " + syncGeneration.queries);

    await grow(9999, 10_000);
    const queued = await fetch(exportUrl, { headers });
    assert.equal(queued.status, 202);
    const jobId = (await queued.json()).data.export_job_id;
    assert.deepEqual(generations.at(-1)?.pages, [], "a solicitação grande só conta as fichas");
    const run = jobs.shift();
    assert.ok(run);
    afterFirstPage = () => changeSource("MODELO-POSTERIOR", "1.00");
    await run();
    assert.equal(afterFirstPage, undefined, "barreira executada no job");
    const jobGeneration = generations.at(-1);
    assert.ok(jobGeneration);
    assert.deepEqual(jobGeneration.pages, [2000, 2000, 2000, 2000, 2000, 1]);
    assert.ok(jobGeneration.queries <= 20 + 12 * 6, "consultas do job: " + jobGeneration.queries);
    await assertExport(await fetch(report + "/exports/" + jobId, { headers }), 10_001, "MODELO-JOB", "135,07");
    await credentials.updateStatus(a.tenantId, credential.id, "SUSPENDED");
    assert.equal((await fetch(report + "/exports/" + jobId, { headers })).status, 401);
  });

  await credentials.updateStatus(a.tenantId, credential.id, "SUSPENDED");
  assert.equal((await fetch(report + filters, { headers })).status, 401);
});
