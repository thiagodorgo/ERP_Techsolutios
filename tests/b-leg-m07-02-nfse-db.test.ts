// B-LEG-M07-02a · T-02/T-04/T-05/T-06/T-07/T-09 em PostgreSQL 16 real.
// O produto exercitado é o repositório Prisma do documento fiscal (reserva numa transação só, com FOR UPDATE
// SKIP LOCKED no lease), o autorizador de escopo de pátio e o catálogo do banco. Dinheiro vem do ledger
// persistido; o CHECK de valor positivo é atacado DIRETO no banco (mutação M1). O RLS é medido sob role
// EFÊMERA NOSUPERUSER NOBYPASSRLS — sob a conexão `postgres` toda política ficaria verde para sempre.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-leg-m07-02-nfse-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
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
  const { sealProviderCredential } = await import("../src/modules/provider-connections/provider-connections.vault.js");
  const created: string[] = [];

  type Ctx = {
    tenantId: string;
    userId: string;
    yardId: string;
    secondYardId: string;
    processId: string;
    secondProcessId: string;
    chargeIds: string[];
    zeroChargeId: string;
    unsettledChargeId: string;
    classificationId: string;
    taxRuleId: string;
    issuerSettingId: string;
  };

  const SECRET_REF = "secret://fiscal/ensaio-m0702a-db";

  function recipient(role: "OWNER" | "ATTORNEY" | "DRIVER" = "OWNER") {
    return {
      role,
      partyId: randomUUID(),
      displayName: "Tomador Sintetico",
      documentType: "CPF" as const,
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

  async function attachFiscalRecipient(ctx: Ctx) {
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      const person = await tx.party.create({
        data: {
          tenant_id: ctx.tenantId, kind: "PERSON", display_name: "Tomador Fiscal",
          document_type: "CPF", document_key: "39053344705", created_by: ctx.userId,
        },
      });
      const { displayName, documentType, documentKey, street, number, neighborhood, city, state, postalCode, ibgeCode } = recipient();
      await tx.processPartyRole.create({
        data: {
          tenant_id: ctx.tenantId, process_id: ctx.processId, party_id: person.id, role: "OWNER",
          source: "test", created_by: ctx.userId,
          snapshot: {
            displayName, documentType, documentKey,
            contacts: [{ kind: "ADDRESS", source: "test", street, number, neighborhood, city, state, postalCode, ibgeCode }],
          },
        },
      });
    });
  }

  function fiscalConfiguration(ctx: Ctx) {
    return {
      classification: {
        id: ctx.classificationId, serviceCode: "06.04", municipalServiceCode: "14.01", description: "Estadia e remocao de veiculos",
        isWithheld: false, isCte: false, status: "ACTIVE",
      },
      taxRule: {
        id: ctx.taxRuleId, scopeType: "YARD", yardId: ctx.yardId, taxLevel: "MUNICIPAL", taxCode: "ISS",
        ratePercent: "5", regime: "1", status: "ACTIVE", approvedBy: ctx.userId, approvedAt: new Date(),
      },
      issuerSetting: {
        id: ctx.issuerSettingId, scopeType: "TENANT", issuerDocument: "12345678000190", dpsSeries: "00001",
        issuerMunicipalityCode: "3550308", credentialSecretRef: SECRET_REF, status: "ACTIVE",
      },
    } as any;
  }

  function reserveInput(ctx: Ctx, overrides: Record<string, unknown> = {}) {
    const configuration = fiscalConfiguration(ctx);
    return {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      clientActionId: `ca-${randomUUID()}`,
      processId: ctx.processId,
      chargeId: ctx.chargeIds[0]!,
      recipient: recipient(),
      classification: configuration.classification,
      taxRule: configuration.taxRule,
      issuerSetting: configuration.issuerSetting,
      now: new Date(),
      ...overrides,
    } as any;
  }

  const actorOf = (ctx: Ctx) => ({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    roles: ["manager"],
    permissions: ["fiscal_documents:issue", "fiscal_documents:read"],
  });

  async function countDocuments(tenantId: string): Promise<number> {
    const rows = await withTenantRls(client, tenantId, (tx: any) =>
      tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${tenantId}::uuid`,
    );
    return rows[0]!.n;
  }

  async function seed(label: string, firstChargeKind: "REMOVAL" | "ADDITIONAL" = "REMOVAL"): Promise<Ctx> {
    const suffix = `${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`.toLowerCase();
    const tenant = await client.tenant.create({ data: { name: `NFS-e ${suffix}`, slug: `nfse-${suffix}` } });
    created.push(tenant.id);
    return withTenantRls(client, tenant.id, async (tx: any) => {
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
      const [user] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email, status)
        VALUES (${tenant.id}::uuid, 'Emissor', ${`nfse-${suffix}@example.invalid`}, 'active') RETURNING id`;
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
      const makeCharge = async (processId: string, kind: string, amount: string, settled: boolean) => {
        const [row] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, currency, settled_at)
          VALUES (${tenant.id}::uuid, ${processId}::uuid, ${kind}, 'Encargo sintetico', 1, ${amount}::numeric, ${amount}::numeric, 'BRL',
            ${settled ? new Date() : null}) RETURNING id`;
        return row.id;
      };
      const chargeIds = [
        await makeCharge(processId, firstChargeKind, "150.00", true),
        await makeCharge(processId, "ADDITIONAL", "50.00", true),
      ];
      const zeroChargeId = await makeCharge(processId, "ADJUSTMENT", "0.00", true);
      const unsettledChargeId = await makeCharge(processId, "ADDITIONAL", "70.00", false);
      const secondChargeId = await makeCharge(secondProcessId, "REMOVAL", "200.00", true);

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
        VALUES (${tenant.id}::uuid, 'TENANT', '12345678000190', '3550308', '00001', ${SECRET_REF}, 'ACTIVE',
          ${user.id}::uuid, now(), ${user.id}::uuid) RETURNING id`;

      return {
        tenantId: tenant.id,
        userId: user.id,
        yardId: yard.id,
        secondYardId: secondYard.id,
        processId,
        secondProcessId,
        chargeIds: [...chargeIds, secondChargeId],
        zeroChargeId,
        unsettledChargeId,
        classificationId: classification.id,
        taxRuleId: taxRule.id,
        issuerSettingId: issuerSetting.id,
      } as Ctx;
    });
  }

  async function teardown(tenantId: string): Promise<void> {
    const tables = [
      "impound_releases", "fiscal_documents", "yard_provider_assignments", "provider_connection_credentials", "provider_connections", "process_charges", "process_party_roles", "impound_processes", "custody_events", "audit_logs",
      "fiscal_charge_service_links", "fiscal_service_classifications", "fiscal_tax_rules", "fiscal_dps_sequences", "tenant_fiscal_settings",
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

  test("T-83 emissão recusa configuração futura, tomador ausente e valor zero sem persistir", async () => {
    const ctx = await seed("f19-nascimento", "ADDITIONAL");
    const fiscal = new FiscalService(new RlsPrismaFiscalRepository(client));
    const parties = new RlsPrismaProcessPartyRoleRepository(client);
    const service = new FiscalDocumentService(repository, fiscal, parties, {
      async assertAccess(_actor, yardId) { assert.equal(yardId, ctx.yardId); },
      async resolveAccessScope() {
        return { organizationWide: false, branchIds: new Set(), yardIds: new Set([ctx.yardId]), teamIds: new Set(), authorityIds: new Set() };
      },
    });
    const issue = (chargeId: string) => service.issue(
      actorOf(ctx), { processId: ctx.processId, chargeId },
      { recipientRole: "OWNER", client_action_id: randomUUID() },
    );
    const assertNoDocument = async (reason: string, chargeId = ctx.chargeIds[0]!) => {
      await assert.rejects(issue(chargeId), { statusCode: 422, reason });
      assert.equal(await countDocuments(ctx.tenantId), 0);
    };
    const effectiveFrom = new Date("2020-01-01T00:00:00Z");
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      await tx.fiscalServiceClassification.update({
        where: { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.classificationId } },
        data: {
          all_branches: true, effective_from: effectiveFrom, service_municipality_code: "3550308",
          municipal_service_code: "14.01", municipal_source_ref: "https://municipio.example/diario/2026-01/lei-1#14.01",
        },
      });
      await tx.fiscalChargeServiceLink.create({
        data: {
          tenant_id: ctx.tenantId, yard_id: ctx.yardId, kind: "ADDITIONAL", classification_id: ctx.classificationId,
        },
      });
    });
    await assertNoDocument("recipient_missing");
    await attachFiscalRecipient(ctx);
    const future = new Date("9999-01-01T00:00:00Z");
    const classification = { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.classificationId } };
    const rule = { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.taxRuleId } };
    const issuer = { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.issuerSettingId } };
    await withTenantRls(client, ctx.tenantId, (tx) => tx.fiscalServiceClassification.update({
      where: classification, data: { effective_from: future },
    }));
    await assertNoDocument("fiscal_classification_missing");
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      await tx.fiscalServiceClassification.update({ where: classification, data: { effective_from: effectiveFrom } });
      await tx.fiscalTaxRule.update({ where: rule, data: { effective_from: future } });
    });
    await assertNoDocument("approved_rule_required");
    await withTenantRls(client, ctx.tenantId, async (tx) => {
      await tx.fiscalTaxRule.update({ where: rule, data: { effective_from: null } });
      await tx.tenantFiscalSetting.update({ where: issuer, data: { effective_from: future } });
    });
    await assertNoDocument("issuer_setting_not_active");
    await withTenantRls(client, ctx.tenantId, (tx) => tx.tenantFiscalSetting.update({
      where: issuer, data: { effective_from: null },
    }));
    await assertNoDocument("non_positive_amount", ctx.zeroChargeId);
    const result = await issue(ctx.chargeIds[0]!);
    assert.equal(result.document.status, "DRAFT");
    assert.equal(await countDocuments(ctx.tenantId), 1);
  });

  test("T-F4B-02-db reserva grava vínculo fiscal e recusa atribuição de nota sem o canal aberto", async () => {
    const ctx = await seed("f4b-vinculo", "ADDITIONAL");
    const key = { version: 1, key: Buffer.alloc(32, 6) };
    const { id: connectionId } = await withTenantRls(client, ctx.tenantId, async tx => {
      const connection = await tx.providerConnection.create({ data: {
        tenant_id: ctx.tenantId, kind: "invoice", provider: "focusnfe", environment: "sandbox",
        label: "Nota de teste", status: "active", created_by: ctx.userId, activated_by: ctx.userId, activated_at: new Date(),
      } });
      const rowId = randomUUID();
      const sealed = sealProviderCredential("credencial-sintetica-de-teste", key, {
        tenantId: ctx.tenantId, connectionId: connection.id, kind: "api_token", rowId,
      });
      await tx.providerConnectionCredential.create({ data: {
        id: rowId, tenant_id: ctx.tenantId, connection_id: connection.id, kind: "api_token",
        ciphertext: sealed.ciphertext, iv: sealed.iv, auth_tag: sealed.authTag, key_version: sealed.keyVersion, created_by: ctx.userId,
      } });
      await tx.yardProviderAssignment.create({ data: {
        tenant_id: ctx.tenantId, yard_id: ctx.yardId, kind: "invoice", environment: "sandbox",
        connection_id: connection.id, assigned_by: ctx.userId,
      } });
      return connection;
    });

    await withTenantRls(client, ctx.tenantId, async tx => {
      await tx.fiscalServiceClassification.update({
        where: { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.classificationId } },
        data: {
          all_branches: true, effective_from: new Date("2020-01-01T00:00:00Z"), service_municipality_code: "3550308",
          municipal_service_code: "14.01", municipal_source_ref: "https://municipio.example/diario/2026-01/lei-1#14.01",
        },
      });
      await tx.fiscalChargeServiceLink.create({ data: {
        tenant_id: ctx.tenantId, yard_id: ctx.yardId, kind: "ADDITIONAL", classification_id: ctx.classificationId,
      } });
    });
    await attachFiscalRecipient(ctx);
    const input: import("../src/modules/fiscal/fiscal-nfse-issue.js").ScopedNfseIssue = {
      actor: actorOf(ctx),
      processId: ctx.processId,
      chargeId: ctx.chargeIds[0]!,
      attempt: { recipientRole: "OWNER", clientActionId: randomUUID(), reissue: false },
      nationalMunicipality: null,
      async assertYard(yardId) { assert.equal(yardId, ctx.yardId); },
      async findRecipient() { return undefined; },
      async resolveSettings() { return fiscalConfiguration(ctx); },
    };
    await assert.rejects(repository.executeIssue(input, true), { statusCode: 422, reason: "adapter_unavailable" });
    assert.equal(await countDocuments(ctx.tenantId), 0);
    const stub = new PrismaFiscalDocumentRepository(client, {
      hasAdapter: provider => provider === "focusnfe",
      isEnabled: (provider, environment) => provider === "focusnfe" && environment === "sandbox",
      keys: { current: () => key, previous: () => null },
    });
    assert.equal(await stub.executeIssue(input, false), undefined);
    assert.equal(await countDocuments(ctx.tenantId), 0);
    const result = await stub.executeIssue(input, true);
    assert.ok(result);
    const { document } = result;
    assert.equal(document.providerConnectionId, connectionId);
    const saved = await stub.findById(ctx.tenantId, document.id);
    assert.ok(saved);
    assert.deepEqual([saved.providerConnectionId, saved.provider, saved.providerSource, saved.dpsId],
      [connectionId, "focusnfe", "yard", null]);
    assert.deepEqual(await stub.readProviderStamp(saved), { connectionId, provider: "focusnfe", environment: "sandbox" });
    assert.equal(await countDocuments(ctx.tenantId), 1);
    assert.equal(await withTenantRls(client, ctx.tenantId, tx =>
      tx.fiscalDpsSequence.count({ where: { tenant_id: ctx.tenantId } })), 0);
  });

  test("T-02 db: o CHECK de valor positivo recusa zero DIRETO no banco e o repositorio recusa o encargo zerado", async () => {
    const ctx = await seed("t02");
    // (a) ataque DIRETO ao predicado: nada no repositório valida antes, é o CHECK da migração que segura.
    const rawError = await client.$executeRawUnsafe(
      `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount,
        currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'NFSE','DRAFT',0.00,'BRL','OWNER',$5::jsonb,$6::uuid,$7::uuid,$8::uuid,
        $9::jsonb,$10::uuid,'ca-direto',repeat('d',64),'PENDING',$10::uuid,$10::uuid)`,
      ctx.tenantId, ctx.processId, ctx.chargeIds[0], ctx.yardId,
      JSON.stringify(recipient()), ctx.classificationId, ctx.taxRuleId, ctx.issuerSettingId,
      JSON.stringify({ serviceCode: "06.04" }), ctx.userId,
    ).then(() => undefined, (error: unknown) => error as { code?: string; message?: string });
    assert.ok(rawError, "o INSERT com total_amount = 0 deve ser recusado pelo banco");
    assert.equal(rawError.code, "P2010", "Prisma embrulha a falha da sentença crua; o código PG 23514 vem no texto");
    assert.match(String(rawError.message), /23514/, "o texto traz o código do CHECK violado");
    assert.match(String(rawError.message), /fiscal_documents_amount_chk/, "o texto nomeia a restrição violada");
    assert.equal(await countDocuments(ctx.tenantId), 0);

    // (b) pela rota de reserva do produto: encargo liquidado e ZERADO não emite.
    const zero = await repository.reserve(reserveInput(ctx, { chargeId: ctx.zeroChargeId })).then(
      () => undefined,
      (error: unknown) => error as { reason?: string },
    );
    assert.equal(zero?.reason, "non_positive_amount");
    assert.equal(await countDocuments(ctx.tenantId), 0, "erro pré-reserva deixa o banco igual");

    // (c) encargo não liquidado também não emite.
    const unsettled = await repository.reserve(reserveInput(ctx, { chargeId: ctx.unsettledChargeId })).then(
      () => undefined,
      (error: unknown) => error as { reason?: string },
    );
    assert.equal(unsettled?.reason, "charge_not_settled");
    assert.equal(await countDocuments(ctx.tenantId), 0);
  });

  test("T-04 db: replay devolve a mesma nota, chave com payload diferente dá 409 e a corrida grava uma linha só", async () => {
    const ctx = await seed("t04");
    const input = reserveInput(ctx);
    const first = await repository.reserve(input);
    assert.equal(first.replayed, false);
    assert.equal(await countDocuments(ctx.tenantId), 1);

    const replay = await repository.reserve(input);
    assert.equal(replay.replayed, true);
    assert.equal(replay.document.id, first.document.id);
    assert.equal(await countDocuments(ctx.tenantId), 1, "replay não cria segunda nota");

    const conflicting = await repository
      .reserve(reserveInput(ctx, { clientActionId: input.clientActionId, chargeId: ctx.chargeIds[1] }))
      .then(() => undefined, (error: unknown) => error as { reason?: string });
    assert.equal(conflicting?.reason, "idempotency_conflict");

    const duplicated = await repository
      .reserve(reserveInput(ctx, { chargeId: ctx.chargeIds[0] }))
      .then(() => undefined, (error: unknown) => error as { reason?: string });
    assert.equal(duplicated?.reason, "document_exists");
    assert.equal(await countDocuments(ctx.tenantId), 1);

    // Corrida real: duas reservas concorrentes com a MESMA chave terminam no índice único e são reconciliadas.
    const raceInput = reserveInput(ctx, { chargeId: ctx.chargeIds[1] });
    const racers = await Promise.allSettled([repository.reserve(raceInput), repository.reserve(raceInput)]);
    const fulfilled = racers.filter((r) => r.status === "fulfilled") as Array<PromiseFulfilledResult<{ document: { id: string }; replayed: boolean }>>;
    const rejected = racers.filter((r) => r.status === "rejected") as Array<PromiseRejectedResult>;
    // A5/T-04: a corrida de duas pontas com a MESMA chave produz UM despacho só. O desfecho de cada ponta
    // depende do entrelaçamento (a perdedora converge em replay OU recebe 409 controlado); NENHUMA ponta
    // estoura com 5xx e o encargo não ganha segunda nota. Mede-se o invariante, não o número de verdes.
    assert.ok(fulfilled.length >= 1, `ao menos uma ponta reserva: ${JSON.stringify(racers.map((r) => r.status))}`);
    for (const rejection of rejected) {
      const failure = rejection.reason as { statusCode?: number; reason?: string };
      assert.equal(failure?.statusCode, 409, `nenhuma ponta falha com 5xx: ${String(rejection.reason)}`);
      assert.ok(
        failure?.reason === "document_exists" || failure?.reason === "idempotency_conflict",
        `409 controlado na corrida, não ${failure?.reason}`,
      );
    }
    const fulfilledIds = fulfilled.map((r) => r.value.document.id);
    assert.ok(new Set(fulfilledIds).size <= 1, `todas as pontas que reservam apontam a mesma nota: ${fulfilledIds.join(",")}`);
    assert.equal(await countDocuments(ctx.tenantId), 2, "uma nota por encargo: a corrida cria exatamente uma linha para chargeIds[1]");
    // Convergência idempotente: reenvio posterior com a mesma chave devolve a ÚNICA nota (replayed), nunca duplica.
    const converged = await repository.reserve(raceInput);
    assert.equal(converged.replayed, true, "o reenvio converge para replay");
    assert.equal(converged.document.id, fulfilledIds[0], "o reenvio devolve a mesma nota gravada pela corrida");

    // O índice único que garante a exclusividade existe, pelo nome.
    const uniqueIndex = await client.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'fiscal_documents' AND indexname = $1`,
      "fiscal_documents_live_charge_type_key",
    ) as Array<{ indexdef: string }>;
    assert.equal(uniqueIndex.length, 1);
    assert.equal(
      uniqueIndex[0]!.indexdef.trim(),
      "CREATE UNIQUE INDEX fiscal_documents_live_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type) WHERE (status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'CANCELLING'::text]))",
    );
  });

  test("T-05 db: os estados do despacho ficam no banco — PROCESSING com externo e data, REJECTED com código, UNKNOWN sem perda", async () => {
    const ctx = await seed("t05");
    const { readNfseReleasePending } = await import("../src/modules/fiscal/nfse-release-pending.js");
    const queue = () => withTenantRls(client, ctx.tenantId, (tx: any) =>
      readNfseReleasePending(tx, { tenantId: ctx.tenantId, yardIds: [ctx.yardId] }, new Date()));
    await withTenantRls(client, ctx.tenantId, async (tx: any) => {
      const release = await tx.impoundRelease.create({
        data: {
          tenant_id: ctx.tenantId, process_id: ctx.processId, kind: "STANDARD",
          status: "COMPLETED", released_at: new Date(), settled_total: "200.00",
        },
      });
      await tx.custodyEvent.create({
        data: {
          tenant_id: ctx.tenantId, process_id: ctx.processId, seq: 1, type: "RELEASE",
          payload: { releaseId: release.id }, occurred_at: new Date(),
          prev_hash: "0".repeat(64), hash: "1".repeat(64),
        },
      });
    });
    for (let cycle = 0; cycle < 2; cycle++) {
      assert.deepEqual((await queue()).pending.map((line) => line.chargeId).sort(), ctx.chargeIds.slice(0, 2).sort());
      assert.equal(await repository.leaseNextPending(ctx.tenantId, new Date(), 30_000), undefined);
      assert.equal(await repository.leaseForResolution(ctx.tenantId, new Date(), 30_000), undefined);
      assert.equal(await countDocuments(ctx.tenantId), 0);
    }
    const reserved = await repository.reserve(reserveInput(ctx));
    const id = reserved.document.id;
    assert.deepEqual((await queue()).pending.map((line) => line.chargeId), [ctx.chargeIds[1]]);
    const readState = async () => {
      const rows = await withTenantRls(client, ctx.tenantId, (tx: any) =>
        tx.$queryRaw<Array<{ status: string; dispatch_state: string; external_id: string | null; issued_at: Date | null; failure_code: string | null }>>`
          SELECT status, dispatch_state, external_id, issued_at, failure_code FROM fiscal_documents
          WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${id}::uuid`,
      );
      assert.equal(rows.length, 1);
      return rows[0]!;
    };

    assert.deepEqual(await readState(), { status: "DRAFT", dispatch_state: "PENDING", external_id: null, issued_at: null, failure_code: null });

    const leased = await repository.leaseNextPending(ctx.tenantId, new Date(), 30_000);
    assert.equal(leased?.id, id);
    assert.equal((await readState()).dispatch_state, "LEASED");
    assert.equal(await repository.leaseNextPending(ctx.tenantId, new Date(), 30_000), undefined, "lease tomado não é entregue de novo");

    assert.equal(await repository.markSent(ctx.tenantId, id, new Date(), 30_000, leased!.dispatchGeneration!), true);
    assert.equal((await readState()).dispatch_state, "SENT");

    // Timeout depois do envio: UNKNOWN, sem apagar a nota e sem virar erro definitivo.
    const unknown = await repository.markUnknown(ctx.tenantId, id, new Date(), leased!.dispatchGeneration!);
    assert.equal(unknown?.status, "UNKNOWN");
    const unknownRow = await readState();
    assert.equal(unknownRow.status, "UNKNOWN");
    assert.equal(unknownRow.dispatch_state, "UNKNOWN");

    // A resolução só pega SENT/UNKNOWN — nunca PENDING/DONE.
    const forResolution = await repository.leaseForResolution(ctx.tenantId, new Date(), 30_000);
    assert.equal(forResolution?.id, id);

    const processing = await repository.markProcessing(ctx.tenantId, id, "ext-do-provedor", new Date(), forResolution!.dispatchGeneration!);
    assert.equal(processing?.status, "PROCESSING");
    const processingRow = await readState();
    assert.equal(processingRow.status, "PROCESSING");
    assert.equal(processingRow.dispatch_state, "DONE");
    assert.equal(processingRow.external_id, "ext-do-provedor");
    assert.ok(processingRow.issued_at, "issued_at carimbado no aceite");

    // Segunda nota: rejeição inequívoca guarda o código do provedor.
    const second = await repository.reserve(reserveInput(ctx, { chargeId: ctx.chargeIds[1] }));
    const secondLease = await repository.leaseNextPending(ctx.tenantId, new Date(), 30_000);
    const rejected = await repository.markRejected(ctx.tenantId, second.document.id, "provider_schema_invalid", new Date(), secondLease!.dispatchGeneration!);
    assert.equal(rejected?.status, "REJECTED");
    assert.equal(rejected?.failureCode, "provider_schema_invalid");
    assert.equal(await countDocuments(ctx.tenantId), 2, "a nota rejeitada permanece — exclusividade preservada");
  });

  test("T-06 db: três organizações isoladas; objeto alheio não aparece; dois pátios do mesmo tenant coexistem", async () => {
    const ctxA = await seed("t06a");
    const ctxB = await seed("t06b");
    const ctxC = await seed("t06c");
    const inA = await repository.reserve(reserveInput(ctxA));
    assert.equal(inA.document.tenantId, ctxA.tenantId);

    assert.equal(await repository.findByCharge(ctxA.tenantId, ctxA.processId, ctxA.chargeIds[0]!) !== undefined, true);
    assert.equal(await repository.findByCharge(ctxB.tenantId, ctxA.processId, ctxA.chargeIds[0]!), undefined, "B não vê a nota de A");
    assert.equal(await repository.findByCharge(ctxC.tenantId, ctxA.processId, ctxA.chargeIds[0]!), undefined, "C não vê a nota de A");
    assert.equal(await repository.loadProcessContext(ctxB.tenantId, ctxA.processId), undefined, "processo alheio não existe para B");
    assert.equal(await repository.loadProcessContext(ctxC.tenantId, ctxA.processId), undefined);

    const crossReserve = await repository
      .reserve(reserveInput(ctxA, { tenantId: ctxB.tenantId }))
      .then(() => undefined, (error: unknown) => error as { reason?: string });
    assert.equal(crossReserve?.reason, "process_not_found");
    assert.equal(await countDocuments(ctxB.tenantId), 0);

    // Dois pátios do MESMO tenant: processos e notas distintos, cada um com o seu município de prestação.
    const second = await repository.reserve(reserveInput(ctxA, {
      processId: ctxA.secondProcessId,
      chargeId: ctxA.chargeIds[2]!,
      taxRule: { ...fiscalConfiguration(ctxA).taxRule, yardId: ctxA.secondYardId },
    }));
    assert.notEqual(second.document.id, inA.document.id);
    assert.equal(second.document.yardId, ctxA.secondYardId);
    assert.equal(await countDocuments(ctxA.tenantId), 2);
  });

  test("T-07 db: RLS ENABLE+FORCE sob role EFÊMERA NOSUPERUSER NOBYPASSRLS — leitura e escrita adversas são recusadas", async () => {
    const ctxA = await seed("t07a");
    const ctxB = await seed("t07b");
    await repository.reserve(reserveInput(ctxA));
    const role = await createEphemeralRole(client, connectionString);
    try {
      const flags = (await role.client.$queryRawUnsafe(
        `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName,
      )) as Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>;
      assert.equal(flags.length, 1, "a role efêmera existe");
      assert.equal(flags[0]!.rolsuper, false, "NOSUPERUSER");
      assert.equal(flags[0]!.rolbypassrls, false, "NOBYPASSRLS");

      const scoped = await withTenantRls(role.client, ctxA.tenantId, async (tx: any) => {
        const own = await tx.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${ctxA.tenantId}::uuid`;
        const adverse = await tx.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id = ${ctxB.tenantId}::uuid`;
        const unfiltered = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM fiscal_documents`;
        return { own: own[0]!.n, adverse: adverse[0]!.n, unfiltered: unfiltered[0]!.n };
      });
      assert.equal(scoped.own, 1, "a própria organização é visível");
      assert.equal(scoped.adverse, 0, "a organização alheia não é visível");
      assert.equal(scoped.unfiltered, 1, "sem filtro o RLS ainda reduz ao tenant da sessão");

      // WITH CHECK adverso: inserir linha de OUTRO tenant dentro da sessão do tenant A é recusado.
      const insertError = await withTenantRls(role.client, ctxA.tenantId, (tx: any) =>
        tx.$executeRawUnsafe(
          `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount,
            currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
            service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
           VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'NFSE','DRAFT',10.00,'BRL','OWNER',$5::jsonb,$6::uuid,$7::uuid,$8::uuid,
            $9::jsonb,$10::uuid,'ca-adverso',repeat('a',64),'PENDING',$10::uuid,$10::uuid)`,
          ctxB.tenantId, ctxB.processId, ctxB.chargeIds[0], ctxB.yardId,
          JSON.stringify(recipient()), ctxB.classificationId, ctxB.taxRuleId, ctxB.issuerSettingId,
          JSON.stringify({ serviceCode: "06.04" }), ctxB.userId,
        ),
      ).then(() => undefined, (error: unknown) => error as { code?: string; message?: string });
      assert.ok(insertError, "a escrita de outro tenant deve ser recusada");
      assert.equal(insertError.code, "P2010", "Prisma embrulha a falha de RLS; o código PG 42501 vem no texto");
      assert.match(String(insertError.message), /42501|row-level security/i, "row-level security recusou a escrita alheia");
      assert.equal(await countDocuments(ctxB.tenantId), 0, "nada foi gravado no tenant alheio");

      // Sessão SEM GUC: nada é visível (fail-closed).
      const withoutGuc = (await role.client.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM fiscal_documents`,
      )) as Array<{ n: number }>;
      assert.equal(withoutGuc[0]!.n, 0, "sem contexto de organização a tabela é vazia");

      const catalog = (await role.client.$queryRawUnsafe(
        `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'fiscal_documents'`,
      )) as Array<{ enabled: boolean; forced: boolean }>;
      assert.deepEqual(catalog[0], { enabled: true, forced: true }, "RLS ENABLE e FORCE");
    } finally {
      await role.drop();
    }
  });

  // A asserção de conjunto exato dos grants de `fiscal_documents:issue` lê a TABELA de papéis canônicos
  // (finance/manager/tenant_admin/super_admin), que só existe em banco PROVISIONADO (migrate + seed). O job
  // `backend` roda só migrado, em paralelo e sem seed — ali só há papéis `legacy_*` e o conjunto é
  // não-determinístico. Este caso corre no job `backend-postgres` (RBAC_DB_PARITY=1, que roda todo `*-db` e falha
  // em qualquer pulo). Forma das irmãs (`b-leg-m07-07-screen-migration-drill-db`): registro CONDICIONAL, não `skip`,
  // porque o job `backend` tem orçamento de 2 pulos (scripts/run-backend-tests.mjs) e o arquivo segue registrando T-02..T-07.
  if (process.env.RBAC_DB_PARITY === "1") test("T-09-P2-Y grant válido no pátio A não alcança pátio B do mesmo tenant; outro tenant também 404; zero reserva/despacho", async () => {
    const ctx = await seed("t09");
    const foreign = await seed("t09-foreign");
    const permissionRows = (await client.$queryRawUnsafe(
      `SELECT key FROM permissions WHERE key = 'fiscal_documents:issue'`,
    )) as Array<{ key: string }>;
    assert.equal(permissionRows.length, 1, "a permissão de emitir está no catálogo persistido");

    const granted = (await client.$queryRawUnsafe(
      `SELECT r.key FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = 'fiscal_documents:issue' AND r.tenant_id IS NULL ORDER BY r.key`,
    )) as Array<{ key: string }>;
    // Só corre sob RBAC_DB_PARITY=1 (banco semeado): a migração 02a-2 reconcilia tenant_admin/manager/finance,
    // o seed acrescenta a herança global de `super_admin`, e os três `legacy_*` vêm da concessão legada anterior.
    assert.deepEqual(
      granted.map((row) => row.key),
      [
        "finance",
        "legacy_complement_issue_fiscal_document",
        "legacy_unit_authority_manager",
        "legacy_unit_manager",
        "manager",
        "super_admin",
        "tenant_admin",
      ],
    );
    const CANONICAL = ["operator", "inventory", "field_technician", "auditor", "support"];
    for (const role of CANONICAL) {
      const rows = (await client.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
          WHERE p.key = 'fiscal_documents:issue' AND r.tenant_id IS NULL AND r.key = $1`,
        role,
      )) as Array<{ n: number }>;
      assert.equal(rows[0]!.n, 0, `o papel canônico ${role} não recebe issue no seed`);
    }

    // Escopo de pátio persistido (user_access_scopes) é o portão adicional da rota: sem ele, o autorizador nega
    // e o serviço converte em 404 uniforme (medido no ensaio de rota).
    const authorizer = new PrismaFiscalYardAuthorizer(client);
    const actor = actorOf(ctx);
    const denied = await authorizer.assertAccess(actor, ctx.yardId).then(
      () => undefined,
      (error: unknown) => error as { reason?: string },
    );
    assert.equal(denied?.reason, "yard_scope_forbidden", "sem escopo persistido o pátio é negado (fail-closed)");

    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      ctx.tenantId, ctx.userId, ctx.yardId,
    );
    await authorizer.assertAccess(actor, ctx.yardId);
    const otherYard = await authorizer.assertAccess(actor, ctx.secondYardId).then(
      () => undefined,
      (error: unknown) => error as { reason?: string },
    );
    assert.equal(otherYard?.reason, "yard_scope_forbidden", "o escopo é por pátio: o segundo pátio continua negado");

    // O segundo pátio recebe configuração e tomador válidos para que M16 chegue até a reserva:
    // se somente a guarda geográfica for retirada, nenhuma validação posterior mascara a propriedade.
    await withTenantRls(client, ctx.tenantId, async (tx: any) => {
      await tx.fiscalTaxRule.create({
        data: {
          tenant_id: ctx.tenantId,
          yard_id: ctx.secondYardId,
          scope_type: "YARD",
          tax_level: "MUNICIPAL",
          tax_code: "ISS",
          rate_percent: "5",
          regime: "1",
          status: "ACTIVE",
          approved_by: ctx.userId,
          approved_at: new Date(),
          created_by: ctx.userId,
        },
      });
      const party = await tx.party.create({
        data: {
          tenant_id: ctx.tenantId,
          kind: "PERSON",
          display_name: "Tomador Sintetico",
          document_type: "CPF",
          document_key: "39053344705",
          created_by: ctx.userId,
        },
      });
      await tx.processPartyRole.create({
        data: {
          tenant_id: ctx.tenantId,
          process_id: ctx.secondProcessId,
          party_id: party.id,
          role: "OWNER",
          source: "test",
          snapshot: recipient(),
          created_by: ctx.userId,
        },
      });
    });
    const service = new FiscalDocumentService(
      repository,
      new FiscalService(new RlsPrismaFiscalRepository(client)),
      new RlsPrismaProcessPartyRoleRepository(client),
      authorizer,
    );
    const before = await countDocuments(ctx.tenantId);
    const deniedByService = await service.issue(
      actor,
      { processId: ctx.secondProcessId, chargeId: ctx.chargeIds[2]! },
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    ).then(
      () => undefined,
      (error: unknown) => error as { statusCode?: number; reason?: string },
    );
    assert.equal(deniedByService?.statusCode, 404, "o serviço converte o pátio fora do escopo em 404 uniforme");
    assert.equal(await countDocuments(ctx.tenantId), before, "pátio alheio não reserva nem agenda documento");

    const foreignDenied = await service.issue(
      actor,
      { processId: foreign.processId, chargeId: foreign.chargeIds[0]! },
      { recipientRole: "OWNER", client_action_id: `ca-${randomUUID()}` },
    ).then(
      () => undefined,
      (error: unknown) => error as { statusCode?: number; reason?: string },
    );
    assert.equal(foreignDenied?.statusCode, 404, "outro tenant recebe o mesmo 404 uniforme");
    assert.equal(await countDocuments(foreign.tenantId), 0, "outro tenant permanece sem reserva ou despacho");
  });
}
