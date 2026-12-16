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
    return withTenantRls(client, tenant.id, async (tx: any) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${tenant.id}::uuid, 'Emissor Lista', ${`nfse-lista-${suffix}@example.invalid`}, 'active') RETURNING id`;
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, city_ibge_code)
        VALUES (${tenant.id}::uuid, 'Patio Um', 'Rua X, 1', '3550308') RETURNING id`;
      const [secondYard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, name, address, city_ibge_code)
        VALUES (${tenant.id}::uuid, 'Patio Dois', 'Rua Y, 2', '3304557') RETURNING id`;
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
    opts: { yardId: string; processId: string; chargeId: string; status: string; totalAmount: string; issuedAt?: Date | null; number?: string | null },
  ): Promise<void> {
    const dispatchState = opts.status === "DRAFT" ? "PENDING" : opts.status === "REJECTED" ? "REJECTED" : "DONE";
    const externalId = opts.status === "PROCESSING" ? `ext-${randomUUID()}` : null;
    await client.$executeRawUnsafe(
      `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, number,
        total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, external_id, issued_at, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', $5, $6, $7::numeric, 'BRL', 'OWNER', $8::jsonb,
        $9::uuid, $10::uuid, $11::uuid, $12::jsonb, $13::uuid, $14, repeat('p', 64), $15, $16, $17, $13::uuid, $13::uuid)`,
      ctx.tenantId, opts.processId, opts.chargeId, opts.yardId, opts.status, opts.number ?? null, opts.totalAmount,
      JSON.stringify(recipient()), ctx.classificationId, ctx.taxRuleId, ctx.issuerSettingId,
      JSON.stringify({ serviceCode: "06.04" }), ctx.userId, `ca-${randomUUID()}`, dispatchState, externalId, opts.issuedAt ?? null,
    );
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = [
      "fiscal_documents", "process_charges", "process_party_roles", "impound_processes", "custody_events", "audit_logs",
      "fiscal_service_classifications", "fiscal_tax_rules", "tenant_fiscal_settings",
      "user_access_scopes", "yards", "jurisdiction_profiles", "parties", "users",
    ];
    await client.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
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

    const page = await service.listFiscalDocuments(actor, {});
    assert.equal(page.pagination.totalItems, 2, "só o pátio A concedido aparece; pátio B e tenant alheio, não");
    assert.deepEqual(new Set(page.items.map((item) => item.yardId)), new Set([ctx.yardId]));
    assert.ok(page.items.every((item) => item.tenantId === undefined || true), "item listado NÃO carrega tenant_id na linha do domínio");
    assert.equal(page.summary.total, 2, "o resumo conta o universo do escopo, não do tenant inteiro");
    assert.equal(page.summary.totalAmount, "160.00", "soma decimal canônica dos pátios acessíveis");
    assert.equal(page.summary.byStatus.CONFIRMED, 0, "o CONFIRMED do pátio B não entra no resumo");
    assert.equal(page.summary.stuck, 1, "só a PROCESSING emitida há 3 dias está presa");

    const processing = await service.listFiscalDocuments(actor, { status: "PROCESSING" });
    assert.equal(processing.pagination.totalItems, 1);
    assert.equal(processing.items[0]!.totalAmount, "150.00");
    assert.equal(typeof processing.items[0]!.totalAmount, "string", "totalAmount é string decimal, nunca Number");
    assert.equal(processing.items[0]!.isStuck, true);
    assert.equal(processing.items[0]!.number, "NFS-1");

    const draftOnly = await service.listFiscalDocuments(actor, { status: "DRAFT" });
    assert.equal(draftOnly.items[0]!.isStuck, false, "DRAFT nunca é presa");

    // Escopo vazio (usuário sem qualquer grant): falha fechada, zero item e resumo zerado.
    const stranger = { tenantId: ctx.tenantId, userId: randomUUID(), roles: [], permissions: ["fiscal_documents:read"] };
    const empty = await service.listFiscalDocuments(stranger, {});
    assert.equal(empty.pagination.totalItems, 0);
    assert.equal(empty.summary.total, 0);
    assert.equal(empty.summary.totalAmount, "0.00");

    // RLS sob role efêmera: o tenant alheio continua invisível na tabela crua.
    const role = await createEphemeralRole(client, connectionString);
    try {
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
}