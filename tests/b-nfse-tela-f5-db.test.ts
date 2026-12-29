// B-NFSE-TELA · F5 em PostgreSQL 16 real — o filtro `archived` da lista global de documentos fiscais, sob papel
// NOSUPERUSER NOBYPASSRLS, com dois pátios e duas organizações. T-52 (CA-51): a nota arquivada sai dos itens, da
// contagem e do resumo; `archived=true` mostra só ela; o pátio fora do recorte e a outra organização ficam fora nos dois
// modos. Vermelho-controle: na ref (sem o filtro), a arquivada soma no total. O teste semeia o que precisa dentro dele.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-nfse-tela-f5-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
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
    return withTenantRls(client, tenant.id, async (tx: any) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${tenant.id}::uuid, 'Emissor Lista', ${`nfse-lista-${suffix}@example.invalid`}, 'active') RETURNING id`;
      const fixtureBranchId = await insertFilialSql(tx, tenant.id);
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, city_ibge_code, branch_id)
        VALUES (${tenant.id}::uuid, 'Patio Um', 'Rua X, 1', '3550308', ${fixtureBranchId}::uuid) RETURNING id`;
      const [secondYard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, city_ibge_code, branch_id)
        VALUES (${tenant.id}::uuid, 'Patio Dois', 'Rua Y, 2', '3304557', ${fixtureBranchId}::uuid) RETURNING id`;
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
        INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, dps_series,
          credential_secret_ref, status, approved_by, approved_at, created_by)
        VALUES (${tenant.id}::uuid, 'TENANT', '12345678000190', '3550308', '00001', 'secret://fiscal/ensaio-lista-db', 'ACTIVE',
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
    opts: { yardId: string; processId: string; chargeId: string; status: string; totalAmount: string; issuedAt?: Date | null; number?: string | null; createdAt?: Date | null; archived?: boolean },
  ): Promise<void> {
    const dispatchState = opts.status === "DRAFT" ? "PENDING" : opts.status === "REJECTED" ? "REJECTED" : "DONE";
    const externalId = opts.status === "PROCESSING" ? `ext-${randomUUID()}` : null;
    await client.$executeRawUnsafe(
      `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, number,
        total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, external_id, issued_at, created_by, updated_by, created_at, archived_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', $5, $6, $7::numeric, 'BRL', 'OWNER', $8::jsonb,
        $9::uuid, $10::uuid, $11::uuid, $12::jsonb, $13::uuid, $14, repeat('p', 64), $15, $16, $17, $13::uuid, $13::uuid, COALESCE($18::timestamptz, now()), CASE WHEN $19::boolean THEN now() ELSE NULL END)`,
      ctx.tenantId, opts.processId, opts.chargeId, opts.yardId, opts.status, opts.number ?? null, opts.totalAmount,
      JSON.stringify(recipient()), ctx.classificationId, ctx.taxRuleId, ctx.issuerSettingId,
      JSON.stringify({ serviceCode: "06.04" }), ctx.userId, `ca-${randomUUID()}`, dispatchState, externalId, opts.issuedAt ?? null, opts.createdAt ?? null, opts.archived ?? false,
    );
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = [
      "fiscal_documents", "process_charges", "process_party_roles", "impound_processes", "custody_events", "audit_logs",
      "fiscal_service_classifications", "fiscal_tax_rules", "fiscal_dps_sequences", "tenant_fiscal_settings",
      "user_access_scopes", "yards", "jurisdiction_profiles", "parties", "users",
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

  test("F5 db: arquivada fora dos itens, da contagem e do resumo; archived=true só ela; pátio e organização alheios fora (CA-51)", async () => {
    const ctx = await seed("f5");
    const foreign = await seed("f5-foreign");
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      ctx.tenantId, ctx.userId, ctx.yardId,
    );
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[0]!, status: "REJECTED", totalAmount: "40.00" });
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId: ctx.chargeIds[1]!, status: "REJECTED", totalAmount: "7.00", archived: true });
    await insertDoc(ctx, { yardId: ctx.secondYardId, processId: ctx.secondProcessId, chargeId: ctx.chargeIds[2]!, status: "REJECTED", totalAmount: "300.00", archived: true });
    await insertDoc(foreign, { yardId: foreign.yardId, processId: foreign.processId, chargeId: foreign.chargeIds[0]!, status: "REJECTED", totalAmount: "999.00", archived: true });

    const role = await createEphemeralRole(client, connectionString);
    try {
      const service = new FiscalDocumentService(
        new PrismaFiscalDocumentRepository(role.client),
        new FiscalService(new RlsPrismaFiscalRepository(role.client)),
        new RlsPrismaProcessPartyRoleRepository(role.client),
        new PrismaFiscalYardAuthorizer(role.client),
      );
      const actor = actorOf(ctx);

      const normal = await service.listFiscalDocuments(actor, {});
      assert.equal(normal.pagination.totalItems, 1, "a arquivada não conta");
      assert.equal(normal.items.length, 1);
      assert.equal(normal.items[0]!.totalAmount, "40.00");
      assert.equal(normal.summary.total, 1, "nem no resumo");
      assert.equal(normal.summary.byStatus.REJECTED, 1);
      assert.equal(normal.summary.totalAmount, "40.00");

      const archived = await service.listFiscalDocuments(actor, { archived: "true" });
      assert.equal(archived.pagination.totalItems, 1, "só a arquivada do pátio concedido");
      assert.equal(archived.items[0]!.totalAmount, "7.00");
      assert.equal(archived.summary.total, 1, "o resumo acompanha");
      assert.equal(archived.summary.totalAmount, "7.00", "o pátio B e a organização alheia ficam fora, arquivadas ou não");

      const noScope = await service.listFiscalDocuments({ tenantId: ctx.tenantId, userId: randomUUID(), roles: [], permissions: ["fiscal_documents:read"] }, { archived: "true" });
      assert.equal(noScope.pagination.totalItems, 0, "escopo vazio falha fechado também no filtro de arquivadas");
      await assert.rejects(service.listFiscalDocuments(actor, { archived: "false" }), (error: { reason?: string }) => error.reason === "list_query_invalid");
    } finally {
      await role.drop();
    }
  });

  // T-58 (G-1 da revisão do PR 1083) — a regra da reemissão no Postgres, dentro da transação da reserva.
  const issueInput = (ctx: Ctx, chargeId: string, extra: Record<string, unknown> = {}) =>
    ({
      tenantId: ctx.tenantId, actorId: ctx.userId, clientActionId: `ca-${randomUUID()}`, processId: ctx.processId, chargeId, now: new Date(),
      recipient: recipient(),
      classification: { id: ctx.classificationId, serviceCode: "06.04", description: "Remocao", status: "ACTIVE", effectiveFrom: "2020-01-01" },
      taxRule: { id: ctx.taxRuleId, status: "ACTIVE", approvedBy: ctx.userId, approvedAt: new Date(), regime: "1", ratePercent: "5", taxCode: "ISS" },
      issuerSetting: { id: ctx.issuerSettingId, issuerDocument: "12345678000190", dpsSeries: "00001", issuerMunicipalityCode: "3550308" },
      ...extra,
    }) as never;
  const statuses = async (ctx: Ctx, chargeId: string) =>
    (await client.$queryRawUnsafe<Array<{ status: string }>>("SELECT status FROM fiscal_documents WHERE tenant_id = $1::uuid AND charge_id = $2::uuid ORDER BY created_at, id", ctx.tenantId, chargeId)).map((row) => row.status);
  const reasonOf = (promise: Promise<unknown>) => promise.then(() => "gravou", (error: { reason?: string }) => error.reason ?? String(error));
  const toCancelling = (ctx: Ctx, chargeId: string) =>
    client.$executeRawUnsafe("UPDATE fiscal_documents SET status = 'CANCELLING', cancel_reason = 'Motivo', cancel_requested_at = now() WHERE tenant_id = $1::uuid AND charge_id = $2::uuid", ctx.tenantId, chargeId);

  test("T-58 db: última nota cancelada — sem reissue, 409 reissue_required e nada gravado; com reissue, passa; o outro serviço não muda", async () => {
    const ctx = await seed("f5-reissue");
    const [chargeId, other] = [ctx.chargeIds[0]!, ctx.chargeIds[1]!];
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId, status: "CANCELLED", totalAmount: "150.00", createdAt: new Date(Date.now() - 60_000) });
    const role = await createEphemeralRole(client, connectionString);
    try {
      const repository = new PrismaFiscalDocumentRepository(role.client);
      assert.equal(await reasonOf(repository.reserve(issueInput(ctx, chargeId))), "reissue_required");
      assert.deepEqual(await statuses(ctx, chargeId), ["CANCELLED"], "a recusa não grava");
      assert.equal((await repository.reserve(issueInput(ctx, other))).document.status, "DRAFT", "a primeira nota do outro serviço sai como hoje");
      assert.equal((await repository.reserve(issueInput(ctx, chargeId, { reissue: true }))).document.status, "DRAFT");
      assert.equal(await reasonOf(repository.reserve(issueInput(ctx, chargeId, { reissue: true }))), "document_exists");
      assert.deepEqual(await statuses(ctx, chargeId), ["CANCELLED", "DRAFT"]);
    } finally {
      await role.drop();
    }
  });

  test("T-58 db (corrida): o cancelamento termina enquanto o pedido do lote espera a trava do processo — nenhuma nota nova", async () => {
    const ctx = await seed("f5-corrida");
    const chargeId = ctx.chargeIds[0]!;
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId, status: "CONFIRMED", totalAmount: "150.00", createdAt: new Date(Date.now() - 60_000) });
    await toCancelling(ctx, chargeId);
    const role = await createEphemeralRole(client, connectionString);
    try {
      const repository = new PrismaFiscalDocumentRepository(role.client);
      let batch: Promise<string> | undefined;
      await client.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", ctx.processId);
        batch = reasonOf(repository.reserve(issueInput(ctx, chargeId)));
        // Barreira: só segue quando o pedido está MESMO parado na trava, visto pelo próprio banco.
        const deadline = Date.now() + 20_000;
        for (;;) {
          const [row] = await client.$queryRawUnsafe<Array<{ waiting: number }>>(
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%D7_PROCESS_LOCK%' AND pid <> pg_backend_pid()");
          if (row!.waiting > 0) break;
          assert.ok(Date.now() < deadline, "o pedido não chegou à trava do processo");
          await new Promise((resolve) => setImmediate(resolve));
        }
        await tx.$executeRawUnsafe("UPDATE fiscal_documents SET status = 'CANCELLED', cancelled_at = now() WHERE tenant_id = $1::uuid AND charge_id = $2::uuid", ctx.tenantId, chargeId);
      }, { timeout: 30_000 });
      assert.equal(await batch, "reissue_required");
      assert.deepEqual(await statuses(ctx, chargeId), ["CANCELLED"]);
    } finally {
      await role.drop();
    }
  });

  test("T-58 db (corrida): 25 rodadas de cancelamento e pedido do lote ao mesmo tempo — nunca nasce nota", async () => {
    const ctx = await seed("f5-rodadas");
    const chargeId = ctx.chargeIds[0]!;
    await insertDoc(ctx, { yardId: ctx.yardId, processId: ctx.processId, chargeId, status: "CONFIRMED", totalAmount: "150.00", createdAt: new Date(Date.now() - 60_000) });
    const role = await createEphemeralRole(client, connectionString);
    try {
      const repository = new PrismaFiscalDocumentRepository(role.client);
      for (let round = 0; round < 25; round += 1) {
        await toCancelling(ctx, chargeId);
        const [reason] = await Promise.all([
          reasonOf(repository.reserve(issueInput(ctx, chargeId))),
          client.$executeRawUnsafe("UPDATE fiscal_documents SET status = 'CANCELLED', cancelled_at = now() WHERE tenant_id = $1::uuid AND charge_id = $2::uuid", ctx.tenantId, chargeId),
        ]);
        assert.ok(["document_exists", "reissue_required"].includes(reason), `rodada ${round}: ${reason}`);
        assert.deepEqual(await statuses(ctx, chargeId), ["CANCELLED"], `rodada ${round}`);
      }
    } finally {
      await role.drop();
    }
  });
}
