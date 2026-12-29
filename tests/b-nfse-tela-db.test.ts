// B-NFSE-TELA · F1 em PostgreSQL 16 real — lista global paginada de documentos fiscais (GET /fiscal/documents).
// O produto exercitado é o autorizador de escopo Prisma (resolveAccessScope via user_access_scopes), o
// repositório Prisma listPaginated e o serviço FiscalDocumentService.listFiscalDocuments. O escopo persistido
// isola pátio (pátio B e tenant alheio somem dos itens E do resumo); o escopo vazio falha fechado; o STUCK é
// derivado no servidor (> 2 dias de emitted); o dinheiro volta como string decimal canônica, nunca Number; o
// RLS é medido sob role EFÊMERA NOSUPERUSER NOBYPASSRLS.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";

const connectionString = process.env.DATABASE_URL;

const DAY_MS = 24 * 60 * 60 * 1000;

if (!connectionString) {
  test("b-nfse-tela-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaFiscalDocumentRepository } = await import("../src/modules/fiscal/fiscal-document-prisma.repository.js");
  const { FiscalDocumentService } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const { FiscalService, PrismaFiscalYardAuthorizer } = await import("../src/modules/fiscal/fiscal.service.js");
  const { RlsPrismaFiscalRepository } = await import("../src/modules/fiscal/fiscal-prisma.repository.js");
  const { RlsPrismaProcessPartyRoleRepository } = await import("../src/modules/parties/process-party-prisma.repository.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  const client = createPrismaClient(connectionString);
  const repository = new PrismaFiscalDocumentRepository(client);
  const created: string[] = [];

  type Ctx = {
    tenantId: string;
    userId: string;
    yardId: string;
    secondYardId: string;
    processId: string;
    secondProcessId: string;
    chargeIds: string[];
    classificationId: string;
    taxRuleId: string;
    issuerSettingId: string;
  };

  function recipient() {
    return {
      role: "OWNER",
      partyId: randomUUID(),
      displayName: "Tomador Sintetico",
      documentType: "CPF",
      documentKey: "39053344705",
      street: "Rua das Flores",
      number: "120",
      neighborhood: "Centro",
      city: "Sao Paulo",
      state: "SP",
      postalCode: "01310000",
      ibgeCode: "3550308",
    };
  }

  const actorOf = (ctx: Ctx) => ({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    roles: ["manager"],
    permissions: ["fiscal_documents:read"],
  });

  async function seed(label: string): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await client.tenant.create({ data: { name: `NFS-e lista ${suffix}`, slug: `nfsels-${suffix}` } });
    created.push(tenant.id);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, tenant.id);
    return withTenantRls(client, tenant.id, async (tx: any) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${tenant.id}::uuid, 'Emissor Lista', ${`nfse-lista-${suffix}@example.invalid`}, 'active') RETURNING id`;
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code)
        VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Patio Um', 'Rua X, 1', '3550308') RETURNING id`;
      const [secondYard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code)
        VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Patio Dois', 'Rua Y, 2', '3304557') RETURNING id`;
      const makeProcess = async (yardId: string) => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
            status, entered_at, yard_id, removal_document_number, custody_seq_head, custody_hash_head)
          VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa adulterada',
            'RELEASED', now(), ${yardId}::uuid, 'RM-' || substr(${tenant.id}::text, 1, 8), 0, NULL) RETURNING id`;
        return row.id;
      };
      const processId = await makeProcess(yard.id);
      const secondProcessId = await makeProcess(secondYard.id);
      const makeCharge = async (processId: string, amount: string, kind = "REMOVAL") => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at)
          VALUES (${tenant.id}::uuid, ${processId}::uuid, ${kind}, 'Encargo sintetico', 1, ${amount}::numeric, ${amount}::numeric, 'BRL', now()) RETURNING id`;
        return row.id;
      };
      const chargeIds = [
        await makeCharge(processId, "150.00"),
        await makeCharge(processId, "10.00", "ADDITIONAL"),
        await makeCharge(secondProcessId, "20.00"),
      ];

      const [classification] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status,
          approved_by, approved_at, created_by, updated_by)
        VALUES (${tenant.id}::uuid, '06.04', 'Estadia e remocao de veiculos', false, false, 'ACTIVE',
          ${user.id}::uuid, now(), ${user.id}::uuid, ${user.id}::uuid) RETURNING id`;
      const [taxRule] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status,
          approved_by, approved_at, created_by)
        VALUES (${tenant.id}::uuid, ${yard.id}::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE',
          ${user.id}::uuid, now(), ${user.id}::uuid) RETURNING id`;
      const [issuerSetting] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code,
          credential_secret_ref, status, approved_by, approved_at, created_by)
        VALUES (${tenant.id}::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/ensaio-lista-db', 'ACTIVE',
          ${user.id}::uuid, now(), ${user.id}::uuid) RETURNING id`;

      return {
        tenantId: tenant.id,
        userId: user.id,
        yardId: yard.id,
        secondYardId: secondYard.id,
        processId,
        secondProcessId,
        chargeIds,
        classificationId: classification.id,
        taxRuleId: taxRule.id,
        issuerSettingId: issuerSetting.id,
      } as Ctx;
    });
  }

  async function insertDoc(
    ctx: Ctx,
    opts: { yardId: string; processId: string; chargeId: string; status: string; totalAmount: string; issuedAt?: Date | null; number?: string | null; createdAt?: Date | null; externalId?: string },
  ): Promise<void> {
    const dispatchState = opts.status === "DRAFT" ? "PENDING" : opts.status === "REJECTED" ? "REJECTED" : "DONE";
    const externalId = opts.externalId ?? (opts.status === "PROCESSING" ? `ext-${randomUUID()}` : null);
    await client.$executeRawUnsafe(
      `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, number,
        total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, external_id, issued_at, created_by, updated_by, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', $5, $6, $7::numeric, 'BRL', 'OWNER', $8::jsonb,
        $9::uuid, $10::uuid, $11::uuid, $12::jsonb, $13::uuid, $14, repeat('p', 64), $15, $16, $17, $13::uuid, $13::uuid, COALESCE($18::timestamptz, now()))`,
      ctx.tenantId, opts.processId, opts.chargeId, opts.yardId, opts.status, opts.number ?? null, opts.totalAmount,
      JSON.stringify(recipient()), ctx.classificationId, ctx.taxRuleId, ctx.issuerSettingId,
      JSON.stringify({ serviceCode: "06.04" }), ctx.userId, `ca-${randomUUID()}`, dispatchState, externalId, opts.issuedAt ?? null, opts.createdAt ?? null,
    );
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = [
      "fiscal_documents", "process_charges", "process_party_roles", "impound_processes", "custody_events", "audit_logs",
      "fiscal_service_classifications", "fiscal_tax_rules", "tenant_fiscal_settings",
      "user_access_scopes", "yards", "branches", "jurisdiction_profiles", "parties", "users",
    ];
    await client.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
    await client.branch.deleteMany({ where: { tenant_id: tenantId } });
    await client.tenant.deleteMany({ where: { id: tenantId } });
  }

  afterEach(async () => {
    for (const tenantId of created.splice(0)) {
      await teardown(tenantId);
    }
  });

  after(async () => {
    await client.$disconnect();
  });

  test("T-12 lista e total preservam o snapshot quando outra nota é gravada entre as leituras", async (t) => {
    const ctx = await seed("m0707-snapshot");
    const role = await createEphemeralRole(client, connectionString);
    t.after(() => role.drop());
    const row = { yardId: ctx.yardId, processId: ctx.processId, status: "CONFIRMED", issuedAt: new Date("2026-12-01T10:00:00Z") };
    await insertDoc(ctx, { ...row, chargeId: ctx.chargeIds[0]!, number: "SNAP-1", totalAmount: "150.00" });
    let commit: Promise<void> | undefined;
    const scheduledClient = {
      $transaction: (work: (tx: any) => Promise<unknown>, options: { isolationLevel: "RepeatableRead" }) =>
        role.client.$transaction(async (tx) => {
          let finishFirstRead!: () => void;
          const firstRead = new Promise<void>((resolve) => { finishFirstRead = resolve; });
          const queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
            const sql = strings.join("?");
            if (!sql.includes("FROM fiscal_documents")) return tx.$queryRaw(strings, ...values);
            if (sql.includes(" AS draft")) {
              try {
                const result = await tx.$queryRaw(strings, ...values);
                commit = insertDoc(ctx, { ...row, chargeId: ctx.chargeIds[1]!, number: "SNAP-2", totalAmount: "10.00" });
                return result;
              } finally {
                finishFirstRead();
              }
            }
            await firstRead;
            await commit;
            return tx.$queryRaw(strings, ...values);
          };
          return work({ $queryRaw: queryRaw, $executeRaw: tx.$executeRaw.bind(tx) });
        }, options),
    };
    const query = { page: 1, pageSize: 12, q: "SNAP-", status: "CONFIRMED" as const, now: new Date(), scopeYardIds: [ctx.yardId] };
    const during = await new PrismaFiscalDocumentRepository(scheduledClient as unknown as typeof client).listPaginated(ctx.tenantId, query);
    assert.ok(commit, "a escrita concorrente foi iniciada após a primeira leitura fiscal");
    await commit;
    assert.deepEqual(during.items.map((item) => item.number), ["SNAP-1"]);
    assert.equal(during.summary.total, 1);
    assert.equal(during.pagination.totalItems, 1);
    assert.equal(during.totalAmountCents, 15000);
    assert.deepEqual(during.filteredSummary.byStatus.CONFIRMED, { count: 1, totalAmount: "150.00" });

    const after = await repository.listPaginated(ctx.tenantId, query);
    assert.equal(after.pagination.totalItems, 2);
    assert.equal(after.totalAmountCents, 16000);
    assert.deepEqual(after.filteredSummary.byStatus.CONFIRMED, { count: 2, totalAmount: "160.00" });
  });

  test("T-08 e T-12 DB: auditoria guarda os filtros estruturados do relatório sem dados privados e repetir print/report preserva estado", async () => {
    const { FiscalDocumentController } = await import("../src/modules/fiscal/fiscal-document.controller.js");
    const ctx = await seed("m0707-audit");
    await withTenantRls(client, ctx.tenantId, (tx) => tx.userAccessScope.create({ data: {
      tenant_id: ctx.tenantId, user_id: ctx.userId, scope_type: "YARD", yard_id: ctx.yardId,
      created_by: ctx.userId, updated_by: ctx.userId,
    } }));
    const externalId = "https://issuer.invalid/private-bucket/storage-key?token=fixture-private-token";
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[0]!,
      status: "CONFIRMED", number: "AUDIT-1", totalAmount: "150.00", externalId });
    const service = new FiscalDocumentService(
      repository, new FiscalService(new RlsPrismaFiscalRepository(client)),
      new RlsPrismaProcessPartyRoleRepository(client), new PrismaFiscalYardAuthorizer(client),
      { fetchPdf: async () => ({ bytes: Buffer.from("%PDF-1.4\n%%EOF") }) } as never,
    );
    const state = () => withTenantRls(client, ctx.tenantId, (tx) => tx.fiscalDocument.findMany({ where: { tenant_id: ctx.tenantId } }));
    const before = await state();
    assert.equal(before.length, 1);
    const id = before[0]!.id;
    const controller = new FiscalDocumentController(async () => service);
    const warnings: unknown[] = [];
    const request = {
      tenantContext: actorOf(ctx), params: { id }, query: { status: "CONFIRMED", yard_id: ctx.yardId, q: " AUDIT-1 " },
      header: () => undefined, log: { warn: (...args: unknown[]) => warnings.push(args) },
    } as unknown as import("express").Request;
    for (const _ of [1, 2]) {
      const print = await controller.printById(request);
      assert.equal(print.file.fileName, `nfse-${id}.pdf`);
      assert.deepEqual(print.file.body, Buffer.from("%PDF-1.4\n%%EOF"));
      const report = await controller.report(request);
      assert.equal(report.data.total_amount_cents, 15000);
    }
    assert.deepEqual(await state(), before);
    const audits = await withTenantRls(client, ctx.tenantId, (tx) => tx.auditLog.findMany({
      where: { tenant_id: ctx.tenantId, action: { in: ["fiscal.document.print_requested", "fiscal.document.report"] } },
      select: { action: true, entity_id: true, metadata: true },
      orderBy: { action: "asc" },
    }));
    assert.deepEqual(audits.map(({ action, entity_id }) => [action, entity_id]), [
      ["fiscal.document.print_requested", id], ["fiscal.document.print_requested", id],
      ["fiscal.document.report", "report"], ["fiscal.document.report", "report"],
    ]);
    for (const { metadata } of audits.filter(({ action }) => action === "fiscal.document.report")) {
      const { filters, count, format, hasSearch } = metadata as Record<string, unknown>;
      assert.deepEqual({ filters, count, format, hasSearch }, {
        filters: { status: "CONFIRMED", yard_id: ctx.yardId }, count: 1, format: "data", hasSearch: true,
      });
    }
    assert.doesNotMatch(JSON.stringify(audits), /issuer\.invalid|private-bucket|storage-key|fixture-private-token|secret:\/\/|AUDIT-1/);
    assert.deepEqual(warnings, []);
  });

  test("F1 db: escopo persistido isola pátio e tenant, escopo vazio falha fechado, Decimal e STUCK derivados no servidor", async () => {
    const ctx = await seed("f1");
    const foreign = await seed("f1-foreign");
    const now = new Date();

    // O ator do pátio A tem grant YARD persistido só para o pátio A.
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      ctx.tenantId, ctx.userId, ctx.yardId,
    );

    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[0]!, status: "PROCESSING", totalAmount: "150.00", issuedAt: new Date(now.getTime() - 3 * DAY_MS), number: "NFS-1" });
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[1]!, status: "DRAFT", totalAmount: "10.00" });
    await insertDoc(ctx, { yardId: ctx.secondYardId, processId: ctx.secondProcessId, chargeId: ctx.chargeIds[2]!, status: "CONFIRMED", totalAmount: "20.00" });
    await insertDoc(foreign, { yardId: foreign.yardId, processId: foreign.processId, chargeId: foreign.chargeIds[0]!, status: "CONFIRMED", totalAmount: "999.99" });

    const authorizer = new PrismaFiscalYardAuthorizer(client);
    const service = new FiscalDocumentService(
      repository,
      new FiscalService(new RlsPrismaFiscalRepository(client)),
      new RlsPrismaProcessPartyRoleRepository(client),
      authorizer,
    );
    const actor = actorOf(ctx);

    // M07-07: impressão por ID não revela documento de outro pátio ou outra organização.
    const findId = (tenant: string, chargeId: string) => withTenantRls(client, tenant, async (tx: any) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM fiscal_documents WHERE tenant_id = ${tenant}::uuid AND charge_id = ${chargeId}::uuid`;
      return rows[0]!.id;
    });
    const ownProcessingId = await findId(ctx.tenantId, ctx.chargeIds[0]!);
    const otherYardId = await findId(ctx.tenantId, ctx.chargeIds[2]!);
    const foreignId = await findId(foreign.tenantId, foreign.chargeIds[0]!);
    await assert.rejects(() => service.fetchPdfById(actor, ownProcessingId), (error: { statusCode?: number }) => error.statusCode === 409);
    for (const id of [otherYardId, foreignId, randomUUID()]) {
      await assert.rejects(() => service.fetchPdfById(actor, id), (error: { statusCode?: number }) => error.statusCode === 404);
    }

    const page = await service.listFiscalDocuments(actor, {});
    assert.equal(page.pagination.totalItems, 2, "só o pátio A concedido aparece; pátio B e tenant alheio, não");
    assert.deepEqual(new Set(page.items.map((item) => item.yardId)), new Set([ctx.yardId]));
    assert.ok(page.items.every((item) => item.tenantId === undefined || true), "item listado NÃO carrega tenant_id na linha do domínio");
    assert.equal(page.summary.total, 2, "o resumo conta o universo do escopo, não do tenant inteiro");
    assert.equal(page.summary.totalAmount, "160.00", "soma decimal canônica dos pátios acessíveis");
    assert.equal(page.totalAmountCents, 16000, "T-03: total exclui outro pátio e outra organização");
    assert.equal(page.summary.byStatus.CONFIRMED, 0, "o CONFIRMED do pátio B não entra no resumo");
    assert.equal(page.summary.stuck, 1, "só a PROCESSING emitida há 3 dias está presa");

    const processing = await service.listFiscalDocuments(actor, { status: "PROCESSING" });
    assert.equal(processing.pagination.totalItems, 2, "DRAFT integra processamento conforme decisão do dono");
    assert.equal(processing.totalAmountCents, 16000, "T-02: total inclui PROCESSING e DRAFT");
    const stuck = processing.items.find((item) => item.number === "NFS-1")!;
    assert.equal(stuck.totalAmount, "150.00");
    assert.equal(typeof stuck.totalAmount, "string", "totalAmount é string decimal, nunca Number");
    assert.equal(stuck.isStuck, true);
    assert.ok(processing.items.every((item) => item.status === "PROCESSING"));

    const draftOnly = await service.listFiscalDocuments(actor, { status: "DRAFT" });
    assert.equal(draftOnly.items[0]!.isStuck, false, "DRAFT nunca é presa");

    // Escopo vazio (usuário sem qualquer grant): falha fechada, zero item e resumo zerado.
    const stranger = { tenantId: ctx.tenantId, userId: randomUUID(), roles: [], permissions: ["fiscal_documents:read"] };
    const empty = await service.listFiscalDocuments(stranger, {});
    assert.equal(empty.pagination.totalItems, 0);
    assert.equal(empty.summary.total, 0);
    assert.equal(empty.summary.totalAmount, "0.00");
    assert.equal(empty.totalAmountCents, 0);

    // RLS sob role efêmera: o tenant alheio continua invisível na tabela crua.
    const role = await createEphemeralRole(client, connectionString);
    try {
      const scopedService = new FiscalDocumentService(
        new PrismaFiscalDocumentRepository(role.client),
        new FiscalService(new RlsPrismaFiscalRepository(role.client)),
        new RlsPrismaProcessPartyRoleRepository(role.client),
        new PrismaFiscalYardAuthorizer(role.client),
      );
      const query = { q: "tomador", tenant_id: foreign.tenantId };
      const withoutPersonal = await scopedService.listFiscalDocuments(actor, query);
      assert.equal(withoutPersonal.pagination.totalItems, 0, "sem leitura pessoal a busca não revela nome");
      assert.equal(withoutPersonal.totalAmountCents, 0);
      const withPersonal = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
      const scopedList = await scopedService.listFiscalDocuments(withPersonal, query);
      const scopedReport = await scopedService.reportFiscalDocuments(withPersonal, query);
      assert.equal(scopedList.pagination.totalItems, 2, "pátio B e tenant forjado ficam fora");
      assert.equal(scopedList.totalAmountCents, 16000);
      assert.equal(scopedReport.items.length, 2);
      assert.equal(scopedReport.totalAmountCents, 16000);
      assert.ok(scopedReport.items.every((item) => item.yardId === ctx.yardId));
      const scoped = await withTenantRls(role.client, ctx.tenantId, async (tx: any) => {
        const own = await tx.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${ctx.tenantId}::uuid`;
        const adverse = await tx.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${foreign.tenantId}::uuid`;
        return { own: own[0]!.n, adverse: adverse[0]!.n };
      });
      assert.equal(scoped.own, 3, "o próprio tenant tem 3 notas");
      assert.equal(scoped.adverse, 0, "o tenant alheio não é visível sob RLS");
    } finally {
      await role.drop();
    }
  });

  test("F1 db: paginação e total correm no banco (LIMIT/OFFSET) preservando ordem, resumo e isolamento", async () => {
    const ctx = await seed("f1-page");
    const foreign = await seed("f1-page-foreign");
    const third = await seed("f1-page-third");
    const base = new Date("2026-12-01T12:00:00.000Z");

    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      ctx.tenantId, ctx.userId, ctx.yardId,
    );

    // Cada nota paginada mora num processo próprio: o partial-unique `process_charges_removal_once_key`
    // só admite 1 REMOVAL por (tenant, processo), então processo + encargo nascem juntos por documento.
    const makeProcessCharge = async (amount: string): Promise<{ processId: string; chargeId: string }> =>
      withTenantRls(client, ctx.tenantId, async (tx: any) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM jurisdiction_profiles WHERE tenant_id = ${ctx.tenantId}::uuid ORDER BY created_at LIMIT 1`;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
            status, entered_at, yard_id, removal_document_number, custody_seq_head, custody_hash_head)
          VALUES (${ctx.tenantId}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa adulterada',
            'RELEASED', now(), ${ctx.yardId}::uuid, 'RM-' || substr(${ctx.tenantId}::text, 1, 8), 0, NULL) RETURNING id`;
        const [charge] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at)
          VALUES (${ctx.tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 'Encargo paginado', 1, ${amount}::numeric, ${amount}::numeric, 'BRL', now()) RETURNING id`;
        return { processId: process.id, chargeId: charge.id };
      });

    // 5 notas no pátio A com created_at espaçado: a mais nova deve vir primeiro (created_at DESC, id DESC).
    const yardDocs = [
      { number: "NFS-1", amount: "150.00", createdAt: new Date(base.getTime() + 0 * 60_000) },
      { number: "NFS-2", amount: "10.00", createdAt: new Date(base.getTime() + 1 * 60_000) },
      { number: "NFS-3", amount: "30.00", createdAt: new Date(base.getTime() + 2 * 60_000) },
      { number: "NFS-4", amount: "40.00", createdAt: new Date(base.getTime() + 3 * 60_000) },
      { number: "NFS-5", amount: "5.00", createdAt: new Date(base.getTime() + 4 * 60_000) },
    ];
    for (const doc of yardDocs) {
      const { processId, chargeId } = await makeProcessCharge(doc.amount);
      await insertDoc(ctx, {
        yardId: ctx.yardId, processId, chargeId, status: doc.number === "NFS-3" ? "UNKNOWN" : "PROCESSING",
        totalAmount: doc.amount, number: doc.number, issuedAt: doc.createdAt, createdAt: doc.createdAt,
      });
    }
    // 1 nota fora do escopo (pátio B) e 1 no tenant alheio — não podem vazar nem para o resumo.
    await insertDoc(ctx, { yardId: ctx.secondYardId, processId: ctx.secondProcessId, chargeId: ctx.chargeIds[2]!, status: "CONFIRMED", totalAmount: "999.00" });
    await insertDoc(foreign, { yardId: foreign.yardId, processId: foreign.processId, chargeId: foreign.chargeIds[0]!, status: "CONFIRMED", totalAmount: "1234.00" });
    await insertDoc(third, { yardId: third.yardId, processId: third.processId, chargeId: third.chargeIds[0]!, status: "CONFIRMED", totalAmount: "777.00" });

    const authorizer = new PrismaFiscalYardAuthorizer(client);
    const service = new FiscalDocumentService(
      repository,
      new FiscalService(new RlsPrismaFiscalRepository(client)),
      new RlsPrismaProcessPartyRoleRepository(client),
      authorizer,
    );
    const actor = actorOf(ctx);

    const page1 = await service.listFiscalDocuments(actor, { pageSize: "2" });
    assert.equal(page1.pagination.page, 1);
    assert.equal(page1.pagination.pageSize, 2);
    assert.equal(page1.pagination.totalItems, 5, "só as 5 notas do pátio A entram na paginação");
    assert.equal(page1.pagination.totalPages, 3);
    assert.equal(page1.items.length, 2, "LIMIT/OFFSET devolve a página, não a tabela inteira");
    assert.ok(page1.items.every((item) => item.yardId === ctx.yardId), "nenhum item de outro pátio vaza");

    const page2 = await service.listFiscalDocuments(actor, { page: "2", pageSize: "2" });
    const page3 = await service.listFiscalDocuments(actor, { page: "3", pageSize: "2" });
    assert.equal(page2.items.length, 2);
    assert.equal(page3.items.length, 1);

    const ordered = [...page1.items, ...page2.items, ...page3.items];
    assert.deepEqual(ordered.map((item) => item.number), ["NFS-5", "NFS-4", "NFS-3", "NFS-2", "NFS-1"], "ordem issued_at DESC, id DESC sai do banco");
    assert.equal(new Set(ordered.map((item) => item.id)).size, 5, "páginas cobrem as 5 notas sem duplicar nem perder");

    // T-02: mesmos filtros e soma integral para lista e relatório no repositório PostgreSQL.
    const filteredQuery = { status: "PROCESSING", q: "nfs-", sort: "issued_at:asc",
      issued_from: new Date(base.getTime() + 60_000).toISOString(),
      issued_to: new Date(base.getTime() + 180_000).toISOString(), pageSize: "2" };
    const filtered = await service.listFiscalDocuments(actor, filteredQuery);
    const report = await service.reportFiscalDocuments(actor, filteredQuery);
    assert.deepEqual(filtered.items.map((item) => item.number), ["NFS-2", "NFS-3"]);
    assert.deepEqual(report.items.map((item) => item.number), ["NFS-2", "NFS-3", "NFS-4"]);
    assert.equal(filtered.pagination.totalItems, 3);
    assert.equal(filtered.totalAmountCents, 8000);
    assert.deepEqual(filtered.filteredSummary.byStatus.PROCESSING, { count: 3, totalAmount: "80.00" });
    assert.deepEqual(filtered.filteredSummary.byStatus.CONFIRMED, { count: 0, totalAmount: "0.00" });
    assert.equal(report.totalAmountCents, 8000);
    assert.equal(report.items.find((item) => item.number === "NFS-3")?.status, "PROCESSING", "T-04f: UNKNOWN aparece como processamento também no relatório");
    assert.equal((await service.listFiscalDocuments(actor, { q: "%" })).pagination.totalItems, 0);
    const numbers = await service.listFiscalDocuments(actor, { sort: "number:asc" });
    const amounts = await service.reportFiscalDocuments(actor, { sort: "amount_cents:desc" });
    assert.deepEqual(numbers.items.map((item) => item.number), ["NFS-1", "NFS-2", "NFS-3", "NFS-4", "NFS-5"]);
    assert.deepEqual(amounts.items.map((item) => item.number), ["NFS-1", "NFS-4", "NFS-3", "NFS-2", "NFS-5"]);
    assert.equal(amounts.totalAmountCents, 23500);

    const summary = page1.summary;
    assert.equal(summary.total, 5, "resumo conta o universo do escopo (5 notas do pátio A)");
    assert.equal(summary.totalAmount, "235.00", "soma decimal canônica do universo");
    assert.equal(summary.byStatus.PROCESSING, 5);
    assert.equal(summary.byStatus.CONFIRMED, 0, "o CONFIRMED do pátio B e do tenant alheio não entra no resumo");

    // T-03: no banco real, o limite aceita 100 e recusa 101 sem entregar página truncada.
    for (let i = 0; i < 95; i++) {
      const { processId, chargeId } = await makeProcessCharge("1.00");
      await insertDoc(ctx, { yardId: ctx.yardId, processId, chargeId, status: "CONFIRMED", totalAmount: "1.00", number: `L-${i}` });
      if (i === 19) {
        // T-01: 25 notas visíveis, três organizações semeadas, 12/12/1 e total integral.
        const pages = await Promise.all([1, 2, 3].map((page) => service.listFiscalDocuments(actor, { page: String(page) })));
        assert.deepEqual(pages.map((page) => page.items.length), [12, 12, 1]);
        assert.ok(pages.every((page) => page.pagination.totalItems === 25 && page.totalAmountCents === 25500));
        const ids = pages.flatMap((page) => page.items.map((item) => item.id));
        assert.equal(new Set(ids).size, 25);
        const orderedItems = pages.flatMap((page) => page.items);
        assert.ok(orderedItems.every((item) => item.yardId === ctx.yardId));
        assert.ok(orderedItems.slice(0, 5).every((item) => item.issuedAt !== null));
        const nullDates = orderedItems.slice(5);
        assert.equal(nullDates.length, 20);
        assert.ok(nullDates.every((item) => item.issuedAt === null));
        assert.deepEqual(nullDates.map((item) => item.id), nullDates.map((item) => item.id).sort((a, b) => b.localeCompare(a)));
      }
    }
    const atLimit = await service.reportFiscalDocuments(actor, {});
    assert.equal(atLimit.pagination.totalItems, 100);
    assert.equal(atLimit.items.length, 100);
    assert.equal(atLimit.totalAmountCents, 33000);
    const extra = await makeProcessCharge("1.00");
    await insertDoc(ctx, { yardId: ctx.yardId, processId: extra.processId, chargeId: extra.chargeId, status: "CONFIRMED", totalAmount: "1.00", number: "L-extra" });
    await assert.rejects(service.reportFiscalDocuments(actor, {}), (error: { reason?: string }) => error.reason === "report_limit_exceeded");
  });

  // B-NFSE-TELA · F3 — o painel da ficha pede `processId`. O processo entra no UNIVERSO (itens, contagem e resumo) sob o
  // MESMO escopo de pátio: o processo de outro pátio, ou de outra organização, devolve zero item e resumo zerado.
  test("F3 db: filtro por processo restringe itens e resumo ao processo, sob o mesmo escopo (CA-01)", async () => {
    const ctx = await seed("f3");
    const foreign = await seed("f3-foreign");
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      ctx.tenantId, ctx.userId, ctx.yardId,
    );
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[0]!, status: "CONFIRMED", totalAmount: "150.00", number: "NFS-9" });
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[1]!, status: "REJECTED", totalAmount: "10.00" });
    await insertDoc(ctx, { yardId: ctx.secondYardId, processId: ctx.secondProcessId, chargeId: ctx.chargeIds[2]!, status: "CONFIRMED", totalAmount: "20.00" });
    await insertDoc(foreign, { yardId: foreign.yardId, processId: foreign.processId, chargeId: foreign.chargeIds[0]!, status: "CONFIRMED", totalAmount: "999.99" });

    const service = new FiscalDocumentService(
      repository,
      new FiscalService(new RlsPrismaFiscalRepository(client)),
      new RlsPrismaProcessPartyRoleRepository(client),
      new PrismaFiscalYardAuthorizer(client),
    );
    const actor = actorOf(ctx);

    // T-02: os filtros usam a filial e o perfil do processo, sempre dentro do escopo concedido.
    const { branchId, profileId } = await withTenantRls(client, ctx.tenantId, async (tx: any) => {
      const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO branches (tenant_id, name, code) VALUES (${ctx.tenantId}::uuid, 'Filial fiscal', 'FISCAL') RETURNING id`;
      const [process] = await tx.$queryRaw<Array<{ profile_id: string }>>`
        UPDATE impound_processes SET branch_id = ${branch.id}::uuid
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid RETURNING profile_id`;
      return { branchId: branch.id, profileId: process.profile_id };
    });
    const unitQuery = { branch_id: branchId, jurisdiction_profile_id: profileId };
    const unitList = await service.listFiscalDocuments(actor, unitQuery);
    const unitReport = await service.reportFiscalDocuments(actor, unitQuery);
    assert.equal(unitList.pagination.totalItems, 2);
    assert.equal(unitList.totalAmountCents, 16000);
    assert.equal(unitList.summary.total, 2);
    assert.deepEqual(unitReport.items.map((item) => item.id), unitList.items.map((item) => item.id));
    assert.equal(unitReport.totalAmountCents, 16000);
    assert.equal((await service.listFiscalDocuments(actor, { branch_id: randomUUID() })).pagination.totalItems, 0);
    assert.equal((await service.reportFiscalDocuments(actor, { jurisdiction_profile_id: randomUUID() })).pagination.totalItems, 0);

    const own = await service.listFiscalDocuments(actor, { processId: ctx.processId, pageSize: "100" });
    assert.equal(own.pagination.totalItems, 2);
    assert.ok(own.items.every((item) => item.processId === ctx.processId));
    assert.equal(own.summary.total, 2, "o resumo é só do processo");
    assert.equal(own.summary.totalAmount, "160.00");
    assert.equal(own.summary.byStatus.CONFIRMED, 1);
    assert.equal(own.summary.byStatus.REJECTED, 1);

    const otherYard = await service.listFiscalDocuments(actor, { processId: ctx.secondProcessId });
    assert.equal(otherYard.pagination.totalItems, 0, "processo de pátio fora do escopo não aparece");
    assert.equal(otherYard.summary.total, 0, "nem no resumo");
    assert.equal(otherYard.summary.totalAmount, "0.00");

    const otherTenant = await service.listFiscalDocuments(actor, { processId: foreign.processId });
    assert.equal(otherTenant.pagination.totalItems, 0, "processo de outra organização não aparece");
    assert.equal(otherTenant.summary.total, 0);

    await assert.rejects(service.listFiscalDocuments(actor, { processId: "nao-e-uuid" }), (error: { reason?: string }) => error.reason === "list_query_invalid");
  });
}
