import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ||= "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-2 PostgreSQL: portas autorizadas, recusa atômica, replay v2, recuperação v1 e vencedor concorrente", async (t) => {
  const h = await montarSessaoReal(url);
  try {
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaFiscalDocumentRepository } = await import("../src/modules/fiscal/fiscal-document-prisma.repository.js");
    const { computePayloadDigest } = await import("../src/modules/fiscal/fiscal-document.repository.js");
    const { resolveStalledNfseDispatch } = await import("../src/modules/fiscal/nfse-dispatch.jobs.js");
    const { buildPrismaFiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
    const org = await novaOrganizacao(h, "f19-emissao", { roleKey: "manager" });
    const { tenantId, userId } = org;
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    const onlyIssue = await novoUsuario(h, tenantId, "so-issue", "manager");
    const onlyScreen = await novoUsuario(h, tenantId, "so-screen", "manager");
    const yardUser = await novoUsuario(h, tenantId, "patio-a", "manager");
    const grant = async (id: string, key: string, effect: "allow" | "deny") => {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: tenantId, user_id: id, effect, permission_id: permission.id, reason: "Prova de acesso fiscal",
          starts_at: new Date("2025-01-01Z"), expires_at: new Date("2099-01-01Z"), created_by: userId, updated_by: userId,
        },
      });
    };
    for (const person of [org, onlyIssue, onlyScreen, yardUser]) {
      await grant(person.userId, "fiscal_documents:issue", person === onlyScreen ? "deny" : "allow");
      await grant(person.userId, "screen:patios:processo:nfse", person === onlyIssue ? "deny" : "allow");
    }
    await grant(userId, "fiscal_config:manage", "allow");
    await grant(yardUser.userId, "fiscal_config:manage", "deny");
    const seed = await withTenantRls(h.admin, tenantId, async (tx) => {
      const fixtureBranchId = await insertFilialSql(tx, tenantId);
      const createYard = (name: string) => tx.yard.create({ data: {
        tenant_id: tenantId, branch_id: fixtureBranchId, name, address: "Rua Sintética", city_ibge_code: "3550308",
      } });
      const yard = await createYard("Fiscal A");
      const otherYard = await createYard("Fiscal B");
      await tx.userAccessScope.createMany({
        data: [userId, onlyIssue.userId, onlyScreen.userId, yardUser.userId].map((id) => ({
          tenant_id: tenantId, user_id: id, created_by: userId, updated_by: userId,
          scope_type: id === yardUser.userId ? "YARD" : "ORGANIZATION",
          yard_id: id === yardUser.userId ? yard.id : null,
        })),
      });
      const profile = await tx.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil fiscal", scope: "PUBLIC_AGREEMENT" },
      });
      const processAt = (yardId: string, plate: string) => tx.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yardId, origin_authority: "Autoridade sintética", status: "RELEASED",
        vehicle_plate: plate, vehicle_model: "Veículo sintético", vehicle_color: "Prata", vehicle_category: "CAR",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [], entered_at: new Date("2025-01-01Z"),
      } });
      const process = await processAt(yard.id, "FIS3A19");
      const otherProcess = await processAt(otherYard.id, "FIS3B19");
      const chargeAt = (processId: string) => tx.processCharge.create({ data: {
        tenant_id: tenantId, process_id: processId, kind: "ADDITIONAL", unit_amount: 150, total_amount: 150, settled_at: new Date(),
      } });
      const charge = await chargeAt(process.id);
      const alternate = await chargeAt(process.id);
      const legacyCharge = await chargeAt(process.id);
      const otherCharge = await chargeAt(otherProcess.id);
      const party = await tx.party.create({ data: {
        tenant_id: tenantId, kind: "PERSON", display_name: "Tomador Fiscal",
        document_type: "CPF", document_key: "39053344705", created_by: userId,
      } });
      const snapshot = {
        displayName: "Tomador Fiscal", documentType: "CPF", documentKey: "39053344705",
        contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Sintética", number: "1",
          neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" }],
      };
      const addRole = (processId: string) => tx.processPartyRole.create({ data: {
        tenant_id: tenantId, process_id: processId, party_id: party.id, role: "OWNER", source: "test", created_by: userId, snapshot,
      } });
      const partyRole = await addRole(process.id);
      await addRole(otherProcess.id);
      const classification = (code: string, municipalCode: string) => tx.fiscalServiceClassification.create({ data: {
        tenant_id: tenantId, created_by: userId, updated_by: userId, service_code: code, description: code,
        status: "ACTIVE", all_branches: true, effective_from: new Date("2020-01-01Z"),
        approved_at: new Date(), approved_by: userId, service_municipality_code: "3550308",
        municipal_service_code: municipalCode, municipal_source_ref: "https://municipio.example/diario/2026-01/lei-1#14.01",
      } });
      const first = await classification("INTERNO", "14.01");
      const second = await classification("ALTERADO", "15.01");
      const tax = (yardId: string) => tx.fiscalTaxRule.create({ data: {
        tenant_id: tenantId, yard_id: yardId, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
        rate_percent: 5, regime: "1", status: "ACTIVE", approved_by: userId, approved_at: new Date(), created_by: userId,
      } });
      const rule = await tax(yard.id);
      await tax(otherYard.id);
      const issuer = await tx.tenantFiscalSetting.create({ data: {
        tenant_id: tenantId, scope_type: "TENANT", issuer_document: "11222333000181", issuer_municipality_code: "3550308", dps_series: "00001",
        credential_secret_ref: "secret://fiscal/teste", status: "ACTIVE", approved_by: userId, approved_at: new Date(), created_by: userId,
      } });
      return { yard, otherYard, process, otherProcess, charge, alternate, legacyCharge, otherCharge, first, second, rule, issuer, partyRole, snapshot };
    });
    const session = async (person: { email: string; password: string }) =>
      portador((await entrar(h, { email: person.email, password: person.password, tenantId })).accessToken);
    const token = await session(org);
    const issueOnlyToken = await session(onlyIssue);
    const screenOnlyToken = await session(onlyScreen);
    const yardToken = await session(yardUser);
    const path = (processId = seed.process.id, chargeId = seed.charge.id) =>
      "/api/v1/impound-processes/" + processId + "/charges/" + chargeId + "/nfse";
    const call = (method: string, resource: string, headers = token, body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, resource, { method, headers, ...(body ? { body } : {}) });
    const lookup = (processId = seed.process.id, chargeId = seed.charge.id, action?: string) => path(processId, chargeId)
      + "/eligibility" + (action ? "?clientActionId=" + action + "&recipientRole=OWNER" : "");
    const attempt = { recipientRole: "OWNER", clientActionId: randomUUID() };
    for (const onlyOne of [issueOnlyToken, screenOnlyToken]) {
      assert.equal((await call("GET", lookup(), onlyOne)).status, 403);
      assert.equal((await call("POST", path(), onlyOne, attempt)).status, 403);
    }
    const denied = await call("GET", lookup(seed.otherProcess.id, seed.otherCharge.id), yardToken);
    assert.equal(denied.status, 404, JSON.stringify(denied.body));
    const deniedPost = await call("POST", path(seed.otherProcess.id, seed.otherCharge.id), yardToken, attempt);
    assert.equal(deniedPost.status, 404, JSON.stringify(deniedPost.body));
    assert.deepEqual(denied.body, deniedPost.body);

    const setLink = (yardId: string, classificationId: string | null) =>
      withTenantRls(h.admin, tenantId, async (tx) => {
        await tx.fiscalChargeServiceLink.deleteMany({ where: { tenant_id: tenantId, yard_id: yardId, kind: "ADDITIONAL" } });
        if (classificationId) await tx.fiscalChargeServiceLink.create({
          data: { tenant_id: tenantId, yard_id: yardId, kind: "ADDITIONAL", classification_id: classificationId },
        });
      });
    const documents = () => withTenantRls(h.admin, tenantId, (tx) =>
      tx.fiscalDocument.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }));

    const sequence = () => withTenantRls(h.admin, tenantId, async (tx) => {
      const rows = await tx.fiscalDpsSequence.findMany({ where: { tenant_id: tenantId } });
      return rows.map((row) => row.last_number);
    });

    const missing = await call("GET", lookup());
    assert.equal(missing.status, 422, JSON.stringify(missing.body));
    assert.equal(missing.body?.error.reason, "fiscal_charge_service_required");
    assert.equal(missing.body?.data.canManageSelectedYard, true);
    const noShortcut = await call("GET", lookup(), yardToken);
    assert.equal(noShortcut.status, 422);
    assert.equal(noShortcut.body?.data.canManageSelectedYard, false);
    await setLink(seed.yard.id, seed.first.id);
    assert.deepEqual((await call("GET", lookup())).body?.data, { status: "ready", canManageSelectedYard: true });
    await setLink(seed.yard.id, null);
    const before = await documents();
    const rejected = await call("POST", path(), token, attempt);
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body?.error.reason, "fiscal_charge_service_required");
    assert.deepEqual(await documents(), before);
    assert.deepEqual(await sequence(), []);

    await setLink(seed.yard.id, seed.first.id);
    const [issued, duplicate] = await Promise.all([call("POST", path(), token, attempt), call("POST", path(), token, attempt)]);
    assert.equal(issued.status, 202, JSON.stringify(issued.body));
    assert.equal(duplicate.status, 202, JSON.stringify(duplicate.body));
    const documentId = issued.body?.data.id;
    assert.equal(duplicate.body?.data.id, documentId);
    assert.equal(issued.body?.data.municipalServiceCode, "14.01");
    assert.equal(issued.body?.data.serviceCode, "INTERNO");
    let saved = await documents();
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.issue_identity_version, 2);
    assert.equal(saved[0]!.dps_number, 1n);
    assert.ok(saved[0]!.dps_id);
    assert.deepEqual(await sequence(), [1n]);
    assert.equal(saved[0]!.issue_reissue, false);
    assert.equal(saved[0]!.number, null);
    assert.equal(saved[0]!.dispatch_state, "PENDING");
    for (const changed of [seed.second.id, null]) {
      await setLink(seed.yard.id, changed);
      assert.deepEqual((await call("POST", path(), token, attempt)).body?.data, issued.body?.data);
      assert.equal((await call("GET", lookup(seed.process.id, seed.charge.id, attempt.clientActionId))).body?.data.status, "reserved");
    }
    assert.equal((await call("POST", path(), token, { ...attempt, reissue: true })).body?.error.reason, "idempotency_conflict");
    assert.equal((await call("POST", path(seed.process.id, seed.alternate.id), token, attempt)).body?.error.reason, "idempotency_conflict");

    assert.deepEqual(await sequence(), [1n]);
    const beforeLegacy = saved[0]!;
    await withTenantRls(h.admin, tenantId, async (tx) => {
      await tx.fiscalDocument.update({ where: { id: beforeLegacy.id }, data: {
        issue_identity_version: null, issue_reissue: null,
        payload_digest: computePayloadDigest({
          processId: seed.process.id, chargeId: seed.charge.id,
          recipient: { role: "OWNER", partyId: seed.partyRole.party_id },
          classification: seed.first, taxRule: seed.rule, issuerSetting: seed.issuer,
        }),
      } });
    });
    const numberedLegacy = await call("POST", path(), token, attempt);
    assert.equal(numberedLegacy.status, 202, JSON.stringify(numberedLegacy.body));
    assert.deepEqual(numberedLegacy.body?.data, issued.body?.data);
    assert.deepEqual(await sequence(), [1n]);

    await t.test("P-NFSE-REPETICAO-ANTIGA PostgreSQL: replay nacional pelo bruto preserva nota e sequência", async () => {
      const discountId = randomUUID();
      const paidAt = new Date();
      const chargeBefore = await h.admin.processCharge.findUniqueOrThrow({ where: { id: seed.charge.id } });
      await withTenantRls(h.admin, tenantId, async (tx) => {
        await tx.processCharge.create({ data: {
          id: discountId, tenant_id: tenantId, process_id: seed.process.id,
          kind: "ADJUSTMENT", adjustment_of_charge_id: seed.charge.id,
          unit_amount: 30, total_amount: -30, created_at: new Date(paidAt.getTime() - 1),
        } });
        await tx.processCharge.update({ where: { id: seed.charge.id }, data: { updated_at: paidAt } });
        await tx.fiscalDocument.update({ where: { id: documentId }, data: { status: "CONFIRMED", dispatch_state: "DONE" } });
      });
      try {
        const beforeReplay = await documents();
        const replay = await call("POST", path(), token, attempt);
        assert.equal(replay.status, 202, JSON.stringify(replay.body));
        assert.equal(replay.body?.data.id, documentId);
        assert.equal(replay.body?.data.totalAmount, "150.00");
        const preview = await call("GET", lookup(seed.process.id, seed.charge.id, attempt.clientActionId));
        assert.equal(preview.body?.data.status, "reserved");
        assert.deepEqual(await documents(), beforeReplay);
        assert.deepEqual(await sequence(), [1n]);
      } finally {
        await withTenantRls(h.admin, tenantId, async (tx) => {
          await tx.processCharge.delete({ where: { id: discountId } });
          await tx.processCharge.update({ where: { id: seed.charge.id }, data: { updated_at: chargeBefore.updated_at } });
          await tx.fiscalDocument.update({ where: { id: documentId }, data: {
            status: beforeLegacy.status, dispatch_state: beforeLegacy.dispatch_state, updated_at: beforeLegacy.updated_at,
          } });
        });
      }
    });

    const legacyAction = randomUUID();
    await withTenantRls(h.admin, tenantId, (tx) => tx.fiscalDocument.create({ data: {
      tenant_id: tenantId, process_id: seed.process.id, charge_id: seed.legacyCharge.id, yard_id: seed.yard.id,
      document_type: "NFSE", status: "DRAFT", total_amount: 150, currency: "BRL",
      recipient_role: "OWNER", recipient_snapshot: { ...seed.snapshot, role: "OWNER", partyId: seed.partyRole.party_id },
      classification_id: seed.first.id, tax_rule_id: seed.rule.id, issuer_setting_id: seed.issuer.id,
      service_snapshot: { serviceCode: "INTERNO", provisionMunicipalityCode: "3550308" },
      actor_id: userId, client_action_id: legacyAction, created_by: userId, updated_by: userId, dispatch_state: "PENDING",
      payload_digest: computePayloadDigest({
        processId: seed.process.id, chargeId: seed.legacyCharge.id,
        recipient: { role: "OWNER", partyId: seed.partyRole.party_id },
        classification: seed.first, taxRule: seed.rule, issuerSetting: seed.issuer,
      }),
    } }));
    const legacy = await call("POST", path(seed.process.id, seed.legacyCharge.id), token, { ...attempt, clientActionId: legacyAction });
    assert.equal(legacy.status, 409);
    assert.equal(legacy.body?.error.reason, "legacy_issue_intent_unknown");
    const recovered = await call("GET", lookup(seed.process.id, seed.legacyCharge.id, legacyAction));
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body?.data.status, "reserved");
    assert.equal(recovered.body?.data.document.municipalServiceCode, null);
    saved = await documents();
    assert.equal(saved.length, 2);
    await withTenantRls(h.admin, tenantId, async (tx) => {
      await tx.processPartyRole.updateMany({ where: { tenant_id: tenantId, id: seed.partyRole.id }, data: { ended_at: new Date() } });
      const newParty = await tx.party.create({
        data: {
          tenant_id: tenantId, kind: "PERSON", display_name: "Novo tomador", created_by: userId,
          document_type: "CPF", document_key: "52998224725",
        },
      });
      await tx.processPartyRole.create({ data: {
        tenant_id: tenantId, process_id: seed.process.id, party_id: newParty.id, role: "OWNER", source: "test",
        created_by: userId, snapshot: { ...seed.snapshot, displayName: "Novo tomador", documentKey: "52998224725" },
      } });
    });
    assert.equal((await call("POST", path(), token, attempt)).body?.error.reason, "idempotency_conflict");
    assert.equal((await call("GET", lookup(seed.process.id, seed.legacyCharge.id, legacyAction))).body?.error.reason, "idempotency_conflict");

    await setLink(seed.yard.id, seed.first.id);
    await setLink(seed.otherYard.id, seed.second.id);
    const repository = new PrismaFiscalDocumentRepository(h.client);
    const fiscal = buildPrismaFiscalService(h.client);
    const actor = { tenantId, userId, roles: ["manager"], permissions: ["fiscal_documents:issue", "screen:patios:processo:nfse"] };
    const commonAction = { recipientRole: "OWNER" as const, reissue: false, clientActionId: randomUUID() };
    const configuration = await fiscal.list(actor);
    let ready = 0;
    let release = () => {};
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const resolveSettings = async (yardId: string) => {
      ready++;
      if (ready === 2) release();
      await barrier;
      return { taxRule: configuration.taxRules.find((rule) => rule.yardId === yardId)!, issuerSetting: configuration.issuerSettings[0]! };
    };
    const tryIssue = (processId: string, chargeId: string) => repository.executeIssue({
      actor, processId, chargeId, attempt: commonAction,
      assertYard: async (id) => assert.ok(id === seed.yard.id || id === seed.otherYard.id),
      findRecipient: async () => undefined,
      resolveSettings,
    }, true).catch((error) => { release(); throw error; });
    const contenders = await Promise.allSettled([
      tryIssue(seed.process.id, seed.alternate.id),
      tryIssue(seed.otherProcess.id, seed.otherCharge.id),
    ]);
    const outcomes = contenders.map((result) => result.status === "fulfilled" ? result.status :
      result.reason?.reason ?? result.reason?.code ?? result.reason?.name ?? result.status);
    assert.equal(ready, 2, JSON.stringify(outcomes));
    const failures = contenders.filter((result) => result.status === "rejected");
    assert.equal(failures.length, 1);
    assert.equal(failures[0]!.reason.reason, "idempotency_conflict");
    assert.equal((await documents()).filter((doc) => doc.client_action_id === commonAction.clientActionId).length, 1);
    const winner = (await documents()).find((doc) => doc.client_action_id === commonAction.clientActionId);
    assert.equal(winner?.dps_number, 2n);
    assert.deepEqual(await sequence(), [2n]);
    const firstLease = await repository.leaseNextPending(tenantId, new Date(), 30_000);
    assert.equal(firstLease?.id, documentId);
    const secondLease = await repository.leaseNextPending(tenantId, new Date(), 30_000);
    assert.equal(secondLease?.clientActionId, commonAction.clientActionId);
    assert.equal((await documents()).find((doc) => doc.client_action_id === legacyAction)?.dispatch_state, "PENDING");

    await t.test("G2 PostgreSQL consulta a outra nota incerta após resposta negativa", async () => {
      // As duas notas já foram reservadas. A mais antiga é legada e não pode ser reenviada.
      const oldest = (await documents()).find((doc) => doc.client_action_id === legacyAction)!;
      const dpsId = beforeLegacy.dps_id;
      assert.ok(dpsId);
      const accessKey = "1".repeat(50);
      const number = "123";
      const xml = "<NFSe>confirmação sintética</NFSe>";
      await withTenantRls(h.admin, tenantId, async (tx) => {
        for (const [id, date] of [[oldest.id, "2025-01-01Z"], [documentId, "2025-01-02Z"]] as const) {
          await tx.fiscalDocument.update({
            where: { id },
            data: {
              status: "UNKNOWN", dispatch_state: "UNKNOWN", dispatch_lease_until: null,
              created_at: new Date(date), updated_at: new Date(date),
            },
          });
        }
      });
      const lookups: string[] = [];
      const deps: Parameters<typeof resolveStalledNfseDispatch>[1] = {
        repository,
        issuer: {
          lookup: async (key) => {
            lookups.push(key);
            return { found: false };
          },
          lookupNationalDps: async (id) => {
            lookups.push(id);
            if (id !== dpsId) return { kind: "not_found", dpsId: id };
            return { kind: "confirmed", dpsId, accessKey, number, xml };
          },
          issue: async () => { throw new Error("a resolução não deveria emitir"); },
          fetchPdf: async () => { throw new Error("a resolução não deveria buscar PDF"); },
        },
        buildRequest: async () => { throw new Error("a resolução não deveria montar emissão"); },
      };
      assert.deepEqual(await resolveStalledNfseDispatch(tenantId, deps), { documentId: oldest.id, outcome: "closed" });
      assert.deepEqual(await resolveStalledNfseDispatch(tenantId, deps), { documentId, outcome: "confirmed" });
      // Sem o carimbo da conexão que a emitiu, a nota legada não é consultada nem reenviada por outra conta.
      assert.deepEqual(lookups, [dpsId]);
      assert.equal((await repository.findById(tenantId, oldest.id))?.dispatchState, "UNKNOWN");
      const resolved = await repository.findById(tenantId, documentId);
      assert.equal(resolved?.dispatchState, "DONE");
      assert.equal(resolved?.status, "CONFIRMED");
      assert.equal(resolved?.accessKey, accessKey);
      assert.equal(resolved?.number, number);
      const stored = await withTenantRls(h.admin, tenantId, (tx) => tx.fiscalDocument.findUniqueOrThrow({
        where: { id: documentId },
        select: { provider_xml: true },
      }));
      assert.equal(Buffer.from(stored.provider_xml ?? []).toString("utf8"), xml);
    });
  } finally {
    await desmontarSessaoReal(h);
  }
});
