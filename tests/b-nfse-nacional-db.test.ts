import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import express from "express";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { resolveStalledNfseCancel } from "../src/modules/fiscal/fiscal-cancel.jobs.js";
import { PrismaFiscalDocumentActionRepository } from "../src/modules/fiscal/fiscal-document-action-prisma.repository.js";
import { NationalNfseIssuer } from "../src/modules/fiscal/providers/national/national-nfse.issuer.js";
import { createMemoryFiscalService, type FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { NfsePdfRequest } from "../src/modules/fiscal/nfse-issuer.port.js";
import { RlsPrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import { fiscalAccessKey, fiscalXml } from "./fixtures/national-danfse-xml.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import type { ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  type NfseDispatchDependencies,
} from "../src/modules/fiscal/nfse-dispatch.jobs.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { startNfseNationalFake } from "./helpers/fake-providers/nfse-national.js";

import { EVENTO_ACCESS_KEY, eventoIssuer } from "./fixtures/national-nfse-eventos-v102.js";
import { assertCancellationConnection, cancellationConnections } from "./helpers/national-nfse-cancel-connection.js";

const connectionString = process.env.DATABASE_URL;

const now = new Date("2026-12-27T12:00:00Z");


async function seed(db: ReturnType<typeof createPrismaClient>, tenants: string[], count: number, kind: "REMOVAL" | "ADDITIONAL" = "REMOVAL"): Promise<ReserveFiscalDocumentInput[]> {
  const tenant = await db.tenant.create({ data: { name: "Emissor sintético", slug: "dps-" + randomUUID() } });
  const tenantId = tenant.id;
  tenants.push(tenantId);
  return withTenantRls(db, tenantId, async (tx) => {
    const { id: actorId } = await tx.user.create({
      data: { tenant_id: tenantId, name: "Operador sintético", email: randomUUID() + "@example.invalid", status: "active" },
    });
    const { id: yardId } = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio sintético", address: "Rua Teste 1", city_ibge_code: "3550308" },
    });
    const profile = await tx.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil DPS", scope: "PUBLIC_AGREEMENT" },
    });
    const issuerSetting = await tx.tenantFiscalSetting.create({
      data: {
        tenant_id: tenantId, status: "ACTIVE", scope_type: "TENANT", issuer_document: "12345678000190",
        issuer_municipality_code: "3550308", credential_secret_ref: "secret://fiscal/teste",
        dps_series: "00023", created_by: actorId, approved_by: actorId, approved_at: now,
      },
    });
    const classification = await tx.fiscalServiceClassification.create({
      data: {
        tenant_id: tenantId, description: "Remoção", service_code: "06.04", status: "ACTIVE",
        is_withheld: false, is_cte: false, approved_by: actorId, approved_at: now, created_by: actorId, updated_by: actorId,
      },
    });
    const rule = await tx.fiscalTaxRule.create({
      data: {
        tenant_id: tenantId, yard_id: yardId, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
        rate_percent: new Prisma.Decimal(5), regime: "1", status: "ACTIVE",
        approved_by: actorId, approved_at: now, created_by: actorId,
      },
    });
    const inputs: ReserveFiscalDocumentInput[] = [];
    for (let index = 0; index < count; index++) {
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, yard_id, removal_document_number, custody_seq_head)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade sintética', true, 'Identificação pendente',
          'RELEASED', ${now}, ${yardId}::uuid, ${"DPS-" + randomUUID()}, 0)
        RETURNING id
      `;
      assert.ok(process);
      const processId = process.id;
      const { id: chargeId } = await tx.processCharge.create({
        data: {
          tenant_id: tenantId, process_id: processId, kind, description: "Remoção",
          quantity: 1, unit_amount: "10.01", total_amount: "10.01", currency: "BRL", settled_at: now,
        },
      });
      inputs.push({
        tenantId, actorId, processId, chargeId, now, clientActionId: randomUUID(),
        recipient: {
          role: "OWNER", partyId: randomUUID(), displayName: "Tomador sintético", documentType: "CPF", documentKey: "39053344705",
          street: "Rua Teste", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP", postalCode: "01001000", ibgeCode: "3550308",
        },
        classification: {
          id: classification.id, tenantId, serviceCode: "06.04", description: "Remoção",
          isWithheld: false, isCte: false, status: "ACTIVE", createdBy: actorId, createdAt: now,
        },
        taxRule: {
          id: rule.id, tenantId, yardId, scopeType: "YARD", taxLevel: "MUNICIPAL", taxCode: "ISS",
          ratePercent: "5", regime: "1", status: "ACTIVE", approvedBy: actorId, approvedAt: now, createdBy: actorId, createdAt: now,
        },
        issuerSetting: {
          id: issuerSetting.id, tenantId, scopeType: "TENANT", issuerDocument: issuerSetting.issuer_document,
          issuerMunicipalityCode: issuerSetting.issuer_municipality_code, credentialSecretRef: "secret://fiscal/teste",
          dpsSeries: "00023", status: "ACTIVE", createdBy: actorId, createdAt: now,
        },
      });
    }
    return inputs;
  });
}

test("T-NAC-05 PostgreSQL | seleção nacional não adquire o lease de documentos preexistentes", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  try {
    const inputs = await seed(db, tenants, 6);
    const repository = new PrismaFiscalDocumentRepository(db);
    const rows = [];
    for (const input of inputs) {
      const { document } = await repository.reserve({
        ...input, classification: { ...input.classification, municipalServiceCode: "0604" },
      });
      rows.push(document);
    }
    const tenantId = rows[0]!.tenantId;
    const cases = [
      { legacy: rows[0]!, national: rows[1]!, status: "DRAFT", dispatch: "PENDING", claim: repository.leaseNextPending.bind(repository) },
      { legacy: rows[2]!, national: rows[3]!, status: "DRAFT", dispatch: "UNKNOWN", claim: repository.leaseForResolution.bind(repository) },
      { legacy: rows[4]!, national: rows[5]!, status: "PROCESSING", dispatch: "DONE", claim: repository.claimNextDueRefresh.bind(repository) },
    ] as const;
    await withTenantRls(db, tenantId, async (tx) => {
      for (const { legacy, national, status, dispatch } of cases) {
        await tx.fiscalDocument.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: legacy.id } },
          data: {
            provider_code: null, provider_contract_version: null, dps_id: null, dps_series: null, dps_number: null,
            status, dispatch_state: dispatch, updated_at: new Date(now.getTime() - 1_000),
            created_at: new Date(now.getTime() - 1_000),
          },
        });
        await tx.fiscalDocument.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: national.id } },
          data: { status, dispatch_state: dispatch, created_at: now, updated_at: now },
        });
      }
    });
    for (const { legacy, national, claim } of cases) {
      const before = await repository.findById(tenantId, legacy.id);
      assert.ok(before);
      assert.equal((await claim(tenantId, now, 30_000, "NATIONAL"))?.id, national.id);
      assert.deepEqual(await repository.findById(tenantId, legacy.id), before);
      assert.equal((await claim(tenantId, now, 30_000))?.id, legacy.id);
    }
  } finally {
    try {
      for (const tenant of tenants) await sweepTenant(db, tenant, []);
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-NAC-02/07 PostgreSQL | vinte reservas simultâneas, replay, rollback e contadores por organização", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  let role: EphemeralRole | undefined;

  try {
    const inputs = await seed(db, tenants, 21);
    const firstBatch = inputs.slice(0, 20);
    const [other] = await seed(db, tenants, 1);
    assert.ok(other);
    role = await createEphemeralRole(db, connectionString);
    const repository = new PrismaFiscalDocumentRepository(role.client);
    const results = await Promise.all(firstBatch.map((input) => repository.reserve(input)));
    assert.equal(new Set(results.map(({ document }) => document.dpsId)).size, 20);
    assert.deepEqual(results.map(({ document }) => Number(document.dpsNumber)).sort((a, b) => a - b),
      Array.from({ length: 20 }, (_, index) => index + 1));
    assert.ok(results.every(({ document, replayed }) => document.serviceSnapshot.amountCents === "1001" && !replayed));
    assert.equal((await repository.reserve(other)).document.dpsNumber, "1");

    const original = results[0]!;
    const replay = await repository.reserve(firstBatch[0]!);
    assert.equal(replay.replayed, true);
    assert.equal(replay.document.dpsId, original.document.dpsId);
    assert.equal(replay.document.dpsNumber, original.document.dpsNumber);
    assert.equal((await repository.findById(original.document.tenantId, original.document.id))?.dpsNumber, original.document.dpsNumber);
    assert.equal(await repository.findById(other.tenantId, original.document.id), undefined);

    const pending = inputs[20]!;
    await assert.rejects(repository.reserve({
      ...pending, classification: { ...pending.classification, id: randomUUID() },
    }), { code: "P2003" });
    assert.equal(await repository.findByCharge(pending.tenantId, pending.processId, pending.chargeId), undefined);
    assert.equal((await repository.reserve(pending)).document.dpsNumber, "21");
  } finally {
    try {
      await role?.drop();
    } finally {
      try {
        for (const tenant of tenants) await sweepTenant(db, tenant, []);
      } finally {
        await db.$disconnect();
      }
    }
  }
});

test("T-NAC-02 PostgreSQL | versão nova do emissor conserva a sequência fiscal 1, 2, 3", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];

  try {
    const [first, second, third, newSeries, newMunicipality, newIssuer] = await seed(db, tenants, 6);
    assert.ok(first && second && third && newSeries && newMunicipality && newIssuer);
    const { tenantId, actorId } = first;
    const repository = new PrismaFiscalDocumentRepository(db);
    let issuerSetting = first.issuerSetting;

    async function replaceSetting(changes: Partial<Pick<typeof issuerSetting, "issuerDocument" | "issuerMunicipalityCode" | "dpsSeries">>) {
      const next = { ...issuerSetting, ...changes };
      const replacement = await withTenantRls(db, tenantId, async (tx) => {
        await tx.tenantFiscalSetting.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: issuerSetting.id } },
          data: { status: "RETIRED" },
        });
        return tx.tenantFiscalSetting.create({
          data: {
            tenant_id: tenantId, status: "ACTIVE", scope_type: "TENANT", supersedes_setting_id: issuerSetting.id,
            issuer_document: next.issuerDocument, issuer_municipality_code: next.issuerMunicipalityCode,
            dps_series: next.dpsSeries, credential_secret_ref: next.credentialSecretRef,
            created_by: actorId, approved_by: actorId, approved_at: now,
          },
        });
      });
      issuerSetting = { ...next, id: replacement.id };
      return issuerSetting;
    }

    const initial = await Promise.all([repository.reserve(first), repository.reserve(second)]);
    assert.deepEqual(initial.map(({ document }) => document.dpsNumber).sort(), ["1", "2"]);
    const replacement = await replaceSetting({});
    const { document: continued } = await repository.reserve({ ...third, issuerSetting: replacement });
    assert.equal(continued.dpsNumber, "3");
    assert.equal(continued.issuerSettingId, replacement.id);
    assert.equal(new Set([...initial.map(({ document }) => document.dpsId), continued.dpsId]).size, 3);

    await assert.rejects(withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: continued.id } },
      data: { dps_id: initial[0]!.document.dpsId },
    })), { code: "P2002" });

    assert.equal((await repository.reserve({
      ...newSeries, issuerSetting: await replaceSetting({ dpsSeries: "24" }),
    })).document.dpsNumber, "1");
    assert.equal((await repository.reserve({
      ...newMunicipality, issuerSetting: await replaceSetting({ issuerMunicipalityCode: "3304557" }),
    })).document.dpsNumber, "1");
    assert.equal((await repository.reserve({
      ...newIssuer, issuerSetting: await replaceSetting({ issuerDocument: "12345678000270" }),
    })).document.dpsNumber, "1");

    for (const { document } of initial) {
      const stored = await repository.findById(tenantId, document.id);
      assert.equal(stored?.dpsNumber, document.dpsNumber);
      assert.equal(stored?.dpsId, document.dpsId);
    }
  } finally {
    try {
      for (const tenant of tenants) await sweepTenant(db, tenant, []);
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-NAC-05 PostgreSQL | seleção NATIONAL precede a aquisição do lease", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  try {
    const [older, newer] = await seed(db, tenants, 2);
    assert.ok(older && newer);
    const { tenantId } = older;
    const repository = new PrismaFiscalDocumentRepository(db);
    const reserve = (input: ReserveFiscalDocumentInput) => repository.reserve({
      ...input, classification: { ...input.classification, municipalServiceCode: "0604" },
    });
    const { document: municipal } = await reserve(older);
    const { document: national } = await reserve(newer);
    await withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.update({
      where: { id: municipal.id }, data: {
        provider_code: null, provider_contract_version: null, dps_id: null, dps_series: null, dps_number: null,
        created_at: new Date(now.getTime() - 1_000),
      },
    }));
    for (const mode of ["pendente", "recuperação", "consulta"] as const) {
      await withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.updateMany({
        where: { tenant_id: tenantId, id: { in: [municipal.id, national.id] } },
        data: {
          status: mode === "consulta" ? "PROCESSING" : "DRAFT",
          dispatch_state: mode === "pendente" ? "PENDING" : mode === "recuperação" ? "UNKNOWN" : "DONE",
          dispatch_lease_until: null, refresh_lease_until: null,
        },
      }));
      const select = mode === "pendente" ? repository.leaseNextPending
        : mode === "recuperação" ? repository.leaseForResolution : repository.claimNextDueRefresh;
      const selected = await select.call(repository, tenantId, now, 30_000, "NATIONAL");
      assert.equal(selected?.id, national.id, mode);
      const untouched = await repository.findById(tenantId, municipal.id);
      assert.ok(untouched);
      assert.equal(untouched.dispatchLeaseUntil, null, mode);
      assert.equal(untouched.refreshLeaseUntil, null, mode);
    }
  } finally {
    try {
      for (const tenant of tenants) await sweepTenant(db, tenant, []);
    } finally {
      await db.$disconnect();
    }
  }
});

test("J1-F4B-01 PostgreSQL | DPS reservada sem código entra no worker e confirma na mesma geração", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  try {
    const [withoutDps, withDps] = await seed(db, tenants, 2);
    assert.ok(withoutDps && withDps);
    const repository = new PrismaFiscalDocumentRepository(db);
    const reserve = (input: typeof withDps) => repository.reserve({
      ...input, classification: { ...input.classification, municipalServiceCode: "0604" },
    });
    const { document: held } = await reserve(withoutDps);
    const { document } = await reserve(withDps);
    const { tenantId, dpsId } = document;
    assert.ok(dpsId);
    await withTenantRls(db, tenantId, async (tx) => {
      await tx.fiscalDocument.update({
        where: { id: held.id }, data: {
          provider_code: null, provider_contract_version: null, dps_id: null, dps_series: null, dps_number: null,
          created_at: new Date(now.getTime() - 1_000),
        },
      });
      await tx.fiscalDocument.update({ where: { id: document.id }, data: { provider_code: null } });
    });
    const leased = await repository.leaseNextPending(tenantId, now, 30_000, "NATIONAL");
    assert.equal(leased?.id, document.id);
    assert.equal(leased.providerCode, null);
    assert.ok(leased.dispatchGeneration);
    assert.equal(await repository.markSent(tenantId, document.id, now, 30_000, leased.dispatchGeneration), true);
    const later = new Date(now.getTime() + 30_001);
    const recovered = await repository.leaseForResolution(tenantId, later, 30_000, "NATIONAL");
    assert.equal(recovered?.id, document.id);
    assert.ok(recovered.dispatchGeneration);
    const confirmed = await repository.markNationalConfirmed(tenantId, document.id, {
      expectedGeneration: recovered.dispatchGeneration, expectedDpsId: dpsId,
      accessKey: fiscalAccessKey, number: "42", xml: fiscalXml, at: later,
    });
    assert.equal(confirmed?.status, "CONFIRMED");
    assert.equal(confirmed.providerCode, "NATIONAL");
    const untouched = await repository.findById(tenantId, held.id);
    assert.equal(untouched?.dispatchState, "PENDING");
    assert.equal(untouched.dispatchLeaseUntil, null);
  } finally {
    try {
      for (const tenant of tenants) {
        // A nota confirmada deixa trilha e uso imutáveis: a limpeza da organização sintética os tira primeiro.
        // A ocupação fica: o gatilho das regras e classificações dá baixa nela quando a varredura as apaga e, sem ela, falha (P0002).
        await db.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          for (const table of ["fiscal_document_events", "fiscal_charge_uses"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant);
          }
        });
        await sweepTenant(db, tenant, []);
      }
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-NAC-02 PostgreSQL | consulta a DPS persistida após resposta de emissão incerta", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  const calls: Array<{ method: string; path: string }> = [];
  const client = new NationalNfseHttpClient(async ({ method, url }) => {
    calls.push({ method, path: new URL(url).pathname });
    return method === "POST"
      ? new Response(null, { status: 503 })
      : new Response("resposta de consulta", { status: 200 });
  });

  try {
    const [input] = await seed(db, tenants, 1);
    assert.ok(input);
    const repository = new PrismaFiscalDocumentRepository(db);
    const { document } = await repository.reserve(input);
    assert.equal((await client.issue("corpo opaco de teste")).kind, "unknown");

    const stored = await repository.findById(input.tenantId, document.id);
    assert.ok(stored?.dpsId);
    assert.equal(stored.dpsId, document.dpsId);
    assert.deepEqual(await client.lookup(stored.dpsId), {
      kind: "response", status: 200, body: "resposta de consulta",
    });
    assert.deepEqual(calls, [
      { method: "POST", path: "/v2/nfse" },
      { method: "GET", path: "/v2/dps/" + stored.dpsId },
    ]);
  } finally {
    try {
      for (const tenant of tenants) await sweepTenant(db, tenant, []);
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-NAC-02 PostgreSQL | confirmação nacional guarda XML e protege a transição", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async (t) => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  let role: EphemeralRole | undefined;

  try {
    const [input] = await seed(db, tenants, 1);
    assert.ok(input);
    const { tenantId } = input;
    role = await createEphemeralRole(db, connectionString);
    const repository = new PrismaFiscalDocumentRepository(role.client);
    const { document } = await repository.reserve({
      ...input,
      classification: { ...input.classification, municipalServiceCode: "0604" },
    });
    assert.ok(document.dpsId);
    const staleLease = await repository.leaseNextPending(tenantId, now, 30_000);
    assert.equal(staleLease?.id, document.id);
    assert.ok(staleLease?.dispatchGeneration);
    await repository.releaseLease(tenantId, document.id, staleLease.dispatchGeneration);
    const lease = await repository.leaseNextPending(tenantId, now, 30_000);
    assert.equal(lease?.id, document.id);
    assert.ok(lease?.dispatchGeneration);
    assert.notEqual(lease.dispatchGeneration, staleLease.dispatchGeneration);
    assert.equal(await repository.markSent(tenantId, document.id, now, 30_000, lease.dispatchGeneration), true);

    const readConfirmation = () => withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.findFirstOrThrow({
      where: { tenant_id: tenantId, id: document.id },
      select: {
        status: true, dispatch_state: true, dispatch_generation: true, dispatch_lease_until: true,
        dps_id: true, access_key: true, number: true, provider_xml: true, provider_xml_sha256: true,
        confirmed_at: true, updated_at: true,
        events: { select: {
          action: true, from_status: true, to_status: true, occurred_at: true,
          provider_reference: true, reason_code: true,
        } },
      },
    }));

    const confirmation = {
      expectedGeneration: lease.dispatchGeneration,
      expectedDpsId: document.dpsId,
      accessKey: fiscalAccessKey,
      number: "42",
      xml: fiscalXml,
      at: new Date(now.getTime() + 1_000),
    };

    const previous = await readConfirmation();
    assert.equal(previous.status, "DRAFT");
    assert.equal(previous.dispatch_state, "SENT");
    assert.equal(previous.provider_xml, null);
    assert.equal(previous.provider_xml_sha256, null);
    assert.deepEqual(previous.events, []);

    const staleResult = await repository.markNationalConfirmed(tenantId, document.id, {
      ...confirmation, expectedGeneration: staleLease.dispatchGeneration,
    });
    assert.equal(staleResult?.status, undefined, "uma geração obsoleta não pode confirmar");
    assert.deepEqual(await readConfirmation(), previous);

    const mismatchedDps = document.dpsId.slice(0, -1) + (document.dpsId.endsWith("9") ? "8" : "9");
    assert.equal(await repository.markNationalConfirmed(tenantId, document.id, {
      ...confirmation, expectedDpsId: mismatchedDps,
    }), undefined);
    assert.deepEqual(await readConfirmation(), previous);

    const confirmed = await repository.markNationalConfirmed(tenantId, document.id, confirmation);
    assert.ok(confirmed);
    assert.equal(confirmed.status, "CONFIRMED");
    assert.equal(confirmed.accessKey, confirmation.accessKey);
    assert.equal(confirmed.number, confirmation.number);
    assert.equal(confirmed.dispatchState, "DONE");
    assert.equal(Object.hasOwn(confirmed, "providerXml"), false);
    assert.equal(Object.hasOwn(confirmed, "provider_xml"), false);
    assert.equal(JSON.stringify(confirmed).includes("metadata-ignorada"), false);

    const stored = await readConfirmation();
    const bytes = new TextEncoder().encode(confirmation.xml);
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.deepEqual(stored, {
      status: "CONFIRMED",
      dispatch_state: "DONE",
      dispatch_generation: lease.dispatchGeneration + 1,
      dispatch_lease_until: null,
      dps_id: document.dpsId,
      access_key: confirmation.accessKey,
      number: confirmation.number,
      provider_xml: bytes,
      provider_xml_sha256: digest,
      confirmed_at: confirmation.at,
      updated_at: confirmation.at,
      events: [{
        action: "national_confirmation", from_status: "DRAFT", to_status: "CONFIRMED", occurred_at: confirmation.at,
        provider_reference: null, reason_code: null,
      }],
    });

    assert.equal(await repository.markNationalConfirmed(tenantId, document.id, confirmation), undefined);
    assert.equal(await repository.markNationalConfirmed(tenantId, document.id, {
      ...confirmation,
      expectedGeneration: stored.dispatch_generation,
      number: "43",
      xml: confirmation.xml.replace("metadata-ignorada", "repeticao"),
      at: new Date(confirmation.at.getTime() + 1_000),
    }), undefined);
    assert.deepEqual(await readConfirmation(), stored);

    await t.test("[CA-04] T-NAC-04 | GET de PDF usa o XML autorizado persistido no Prisma", async () => {
      assert.equal(confirmed.externalId, null, "a referência de emissor não é necessária para o DANFSe");
      const issuerCalls: NfsePdfRequest[] = [];
      const service = new FiscalDocumentService(
        repository, createMemoryFiscalService(), getMemoryProcessPartyRoleRepositoryForTests(),
        {
          async assertAccess(actor, yardId) {
            assert.equal(actor.tenantId, tenantId);
            assert.equal(yardId, document.yardId);
          },
        },
        {
          async issue() { throw new Error("Impressão não emite NFS-e"); },
          async lookup() { throw new Error("Impressão não consulta NFS-e"); },
          async fetchPdf(request) {
            issuerCalls.push(request);
            return { bytes: Buffer.from("%PDF-1.7\n%%EOF\n") };
          },
        },
      );
      const app = express();
      const permissions = ["fiscal_documents:read"];
      app.use((request, _response, next) => {
        request.actor = {
          tenantId, userId: input.actorId, email: "fiscal@example.invalid", authType: "jwt",
          roles: ["finance"], permissions,
        };
        next();
      });
      app.use("/api/v1", createFiscalRouter(undefined, async () => service, async () => ({
        roles: ["finance"], permissions, source: "persistent_rbac",
      })));
      const server = app.listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const { port } = server.address() as AddressInfo;
        const url = `http://127.0.0.1:${port}/api/v1/impound-processes/${input.processId}/charges/${input.chargeId}/nfse/pdf`;
        const response = await fetch(url);
        const pdf = Buffer.from(await response.arrayBuffer());
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), "application/pdf");
        assert.ok(response.headers.get("content-disposition")?.startsWith(`attachment; filename="nfse-${document.id}.pdf"`));
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        assert.equal(response.headers.get("x-content-type-options"), "nosniff");
        assert.ok(response.headers.get("content-security-policy"));
        assert.equal(Number(response.headers.get("content-length")), pdf.byteLength);
        assert.ok(pdf.byteLength <= 10_485_760);
        const rawPdf = pdf.toString("latin1");
        assert.match(rawPdf, /^%PDF-/);
        for (const text of [`Chave de acesso: ${fiscalAccessKey}`, "Número da NFS-e: 42", "Situação: Confirmada"]) {
          assert.ok(rawPdf.includes(`<${Buffer.from(text, "latin1").toString("hex")}> Tj`), text);
        }
        assert.doesNotMatch(rawPdf, /<\?xml|<NFSe|metadata-ignorada/);
        assert.ok(!rawPdf.includes(tenantId));
        assert.ok(!rawPdf.includes(digest));

        const setDigest = (provider_xml_sha256: string) => withTenantRls(db, tenantId, (tx) =>
          tx.fiscalDocument.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: document.id } },
            data: { provider_xml_sha256 },
            select: { id: true },
          }),
        );
        try {
          await setDigest("0".repeat(64));
          const refused = await fetch(url);
          const body = await refused.json();
          assert.equal(refused.status, 503);
          assert.equal(refused.headers.get("content-disposition"), null);
          assert.equal(body.error.reason, "issuer_unavailable");
        } finally {
          await setDigest(digest);
        }
        assert.deepEqual(issuerCalls, []);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });

    await t.test("T-NAC-04 | leitura privada do XML nacional v1.02 e projeção pública", async () => {
      const inputForPrint = await repository.findById(tenantId, document.id);
      assert.ok(inputForPrint);
      const publicDocument = JSON.stringify(inputForPrint);
      for (const field of ["providerXml", "provider_xml", "xmlBytes", "providerXmlSha256", "provider_xml_sha256", "persistedSha256"]) {
        assert.equal(Object.hasOwn(inputForPrint, field), false, field);
      }
      assert.equal(publicDocument.includes("metadata-ignorada"), false);
      assert.equal(publicDocument.includes(digest), false);

      const readPrivate = () => repository.readNationalDanfseSource(inputForPrint);
      const expectStoredSource = async (status: "CONFIRMED" | "CANCELLED") => {
        const source = await readPrivate();
        assert.ok(source !== undefined, "documento nacional imprimível deve ter fonte");
        assert.deepEqual(Object.keys(source).sort(), ["persistedSha256", "status", "xmlBytes"]);
        assert.equal(source.status, status);
        assert.equal(Buffer.from(source.xmlBytes).equals(Buffer.from(bytes)), true);
        assert.equal(source.persistedSha256 === digest, true);
      };
      const updateDocument = (data: Prisma.FiscalDocumentUpdateInput) => withTenantRls(db, tenantId, (tx) =>
        tx.fiscalDocument.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: document.id } },
          data,
          select: { id: true },
        }),
      );

      await expectStoredSource("CONFIRMED");

      // O XML e o digest continuam completos enquanto o cancelamento está em curso.
      const cancelAt = new Date(confirmation.at.getTime() + 1_000);
      await updateDocument({ status: "CANCELLING", cancel_reason: "Cancelamento de teste", cancel_requested_at: cancelAt });
      assert.equal(await readPrivate() === undefined, true, "CANCELLING com XML e digest deve ficar indisponível");

      await updateDocument({ status: "CANCELLED", cancelled_at: cancelAt });
      await expectStoredSource("CANCELLED");

      await updateDocument({ provider_xml_sha256: null });
      assert.equal(await readPrivate() === undefined, true, "XML sem digest deve ficar indisponível");
      await updateDocument({ provider_xml_sha256: digest, provider_xml: null });
      assert.equal(await readPrivate() === undefined, true, "digest sem XML deve ficar indisponível");
      await updateDocument({ provider_xml: bytes, provider_code: null });
      assert.equal(await readPrivate() === undefined, true, "documento de outro emissor deve ficar indisponível");
      await updateDocument({ provider_code: "NATIONAL", provider_contract_version: "1.01" });
      assert.equal(await readPrivate() === undefined, true, "versão nacional fora de 1.02 deve ficar indisponível");
    });
  } finally {
    try {
      // A fixture inclui um evento fiscal imutável e é descartada com o banco do job.
      await role?.drop();
    } finally {
      await db.$disconnect();
    }
  }
});

test("[CA-02] DPS atômica emite uma vez e recupera ambiguidade sem duplicar", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async (t) => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  let role: EphemeralRole | undefined;
  const scenarios = [
    "confirma no POST",
    "confirma no GET após POST incerto",
    "ignora POST de geração obsoleta e confirma no GET",
  ] as const;

  try {
    role = await createEphemeralRole(db, connectionString);
    const repository = new PrismaFiscalDocumentRepository(role.client);
    for (const scenario of scenarios) {
      await t.test(scenario, async () => {
        const [input] = await seed(db, tenants, 1);
        assert.ok(input);
        const { tenantId } = input;
        const { document } = await repository.reserve({
          ...input,
          classification: { ...input.classification, municipalServiceCode: "0604" },
        });
        const dpsId = document.dpsId;
        assert.ok(dpsId);
        const confirmation = {
          kind: "confirmed",
          dpsId,
          accessKey: "1".repeat(50),
          number: "42",
          xml: '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infNFSe>Confirmação do worker</infNFSe></NFSe>',
        } as const;
        const readStored = () => withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.findFirstOrThrow({
          where: { tenant_id: tenantId, id: document.id },
          select: {
            status: true, dispatch_state: true, dispatch_generation: true, dispatch_lease_until: true,
            dps_id: true, access_key: true, number: true, provider_xml: true, provider_xml_sha256: true,
            events: { select: { action: true, to_status: true } },
          },
        }));
        const calls: string[] = [];
        const lookupAt = new Date(now.getTime() + 30_000);
        let beforeStaleReturn: Awaited<ReturnType<typeof readStored>> | undefined;
        const dependencies: NfseDispatchDependencies = {
          repository,
          issuer: {
            async issue() {
              calls.push("POST");
              const sent = await readStored();
              assert.equal(sent.dispatch_state, "SENT");
              assert.equal(sent.dps_id, dpsId);
              assert.equal(sent.provider_xml, null);
              if (scenario === "confirma no GET após POST incerto") return { kind: "unknown" };
              if (scenario === "ignora POST de geração obsoleta e confirma no GET") {
                assert.deepEqual(await resolveStalledNfseDispatch(tenantId, dependencies, { now: lookupAt }), {
                  documentId: document.id, outcome: "unknown",
                });
                beforeStaleReturn = await readStored();
                assert.ok(beforeStaleReturn.dispatch_generation > sent.dispatch_generation);
              }
              return confirmation;
            },
            async lookup() {
              calls.push("legacy lookup");
              return { found: false };
            },
            async lookupNationalDps(id) {
              calls.push(`GET:${id}`);
              const leased = await readStored();
              assert.equal(leased.dispatch_state, "LEASED");
              assert.equal(leased.dps_id, id);
              assert.equal(leased.provider_xml, null);
              if (scenario === "ignora POST de geração obsoleta e confirma no GET" && !beforeStaleReturn) {
                return { found: false };
              }
              return confirmation;
            },
            async fetchPdf() {
              return { bytes: new Uint8Array() };
            },
          },
          async buildRequest(leased) {
            assert.equal(leased.dpsId, dpsId);
            return {
              stableKey: `nfse-${leased.id}`,
              issuer: {
                document: input.issuerSetting.issuerDocument,
                municipalityCode: input.issuerSetting.issuerMunicipalityCode,
                credentialSecretRef: input.issuerSetting.credentialSecretRef,
              },
              recipient: input.recipient,
              service: { ...leased.serviceSnapshot, municipalServiceCode: "0604" },
            };
          },
        };

        const dispatched = await dispatchNextPendingNfse(tenantId, dependencies, { now });
        let result = dispatched;
        if (scenario === "confirma no GET após POST incerto") {
          assert.deepEqual(dispatched, { documentId: document.id, outcome: "unknown" });
          result = await resolveStalledNfseDispatch(tenantId, dependencies, { now: lookupAt });
        }
        if (scenario === "ignora POST de geração obsoleta e confirma no GET") {
          assert.deepEqual(dispatched, { documentId: document.id, outcome: "already_resolved" });
          assert.ok(beforeStaleReturn);
          assert.equal(beforeStaleReturn.status, "UNKNOWN");
          assert.equal(beforeStaleReturn.provider_xml, null);
          assert.equal(beforeStaleReturn.provider_xml_sha256, null);
          assert.deepEqual(beforeStaleReturn.events, []);
          assert.deepEqual(await readStored(), beforeStaleReturn);
          result = await resolveStalledNfseDispatch(tenantId, dependencies, { now: lookupAt });
        }

        const stored = await readStored();
        assert.equal(stored.status, "CONFIRMED");
        assert.equal(stored.dispatch_state, "DONE");
        assert.equal(stored.dispatch_lease_until, null);
        assert.equal(stored.dps_id, dpsId);
        assert.equal(stored.access_key, confirmation.accessKey);
        assert.equal(stored.number, confirmation.number);
        const bytes = new TextEncoder().encode(confirmation.xml);
        const digest = createHash("sha256").update(bytes).digest("hex");
        assert.deepEqual(stored.provider_xml, bytes);
        assert.equal(stored.provider_xml_sha256, digest);
        assert.deepEqual(stored.events, [{ action: "national_confirmation", to_status: "CONFIRMED" }]);
        assert.deepEqual(result, { documentId: document.id, outcome: "confirmed" });
        const found = await repository.findById(tenantId, document.id);
        assert.ok(found);
        for (const projected of [result, found]) {
          for (const key of ["xml", "providerXml", "provider_xml", "providerXmlSha256", "provider_xml_sha256"]) {
            assert.equal(Object.hasOwn(projected, key), false);
          }
          const json = JSON.stringify(projected);
          assert.equal(json.includes("Confirmação do worker"), false);
          assert.equal(json.includes(digest), false);
        }
        const expectedCalls = ["POST"];
        if (scenario !== "confirma no POST") expectedCalls.push(`GET:${dpsId}`);
        if (scenario === "ignora POST de geração obsoleta e confirma no GET") expectedCalls.push(`GET:${dpsId}`);
        assert.deepEqual(calls, expectedCalls);
        assert.deepEqual(await resolveStalledNfseDispatch(tenantId, dependencies, { now: lookupAt }), { outcome: "idle" });
        assert.deepEqual(calls, expectedCalls);
      });
    }
  } finally {
    try {
      // Os eventos fiscais imutáveis ficam no banco descartável do job.
      await role?.drop();
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-NAC-08 servidor [CA-02/CA-03/CA-08] recupera DPS, consulta, imprime, cancela e lê o estado final", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async (t) => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  try {
    const [input] = await seed(db, tenants, 1, "ADDITIONAL");
    assert.ok(input);
    const { tenantId, actorId, issuerSetting } = input;
    const repository = new PrismaFiscalDocumentRepository(db);
    const actions = new PrismaFiscalDocumentActionRepository(db);
    const yardId = input.taxRule.yardId;
    assert.ok(yardId);
    const { displayName, documentType, documentKey, street, number, neighborhood, city, state, postalCode, ibgeCode } = input.recipient;
    await withTenantRls(db, tenantId, async (tx) => {
      await tx.fiscalServiceClassification.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: input.classification.id } },
        data: {
          all_branches: true, service_municipality_code: "3550308", municipal_service_code: "06.04", national_service_code: "060401",
          effective_from: new Date("2026-01-01T00:00:00Z"),
          municipal_source_ref: "https://municipio.example/diario/2026-01/lei-1#06.04",
        },
      });
      await tx.fiscalChargeServiceLink.create({
        data: { tenant_id: tenantId, yard_id: yardId, kind: "ADDITIONAL", classification_id: input.classification.id },
      });
      const party = await tx.party.create({
        data: { tenant_id: tenantId, kind: "PERSON", display_name: displayName,
          document_type: documentType, document_key: documentKey, created_by: actorId },
      });
      await tx.processPartyRole.create({
        data: { tenant_id: tenantId, process_id: input.processId, party_id: party.id, role: "OWNER",
          source: "test", created_by: actorId, snapshot: { displayName, documentType, documentKey,
            contacts: [{ kind: "ADDRESS", source: "test", street, number, neighborhood, city, state, postalCode, ibgeCode }],
          },
        },
      });
    });
    let reservedDpsId: string | undefined;
    const issuerDocument = issuerSetting.issuerDocument;
    const processedAt = new Date(Date.now() + 900_000).toISOString();
    const metadata = { tipoAmbiente: 2, versaoAplicativo: "fiscal-fixture", dataHoraProcessamento: processedAt };
    const namespace = "http://www.sped.fazenda.gov.br/nfse";
    const signature = '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo><Reference><DigestValue>AA==</DigestValue></Reference></SignedInfo><SignatureValue>AA==</SignatureValue></Signature>';
    const issuedMonth = processedAt.slice(2, 7).replace("-", "");
    const unsignedKey = "355030822" + issuerDocument + "0000000000042" + issuedMonth + "000230000";
    const weightedSum = Array.from(unsignedKey).reverse()
      .reduce((sum, digit, index) => sum + Number(digit) * (2 + index % 8), 0);
    const remainder = weightedSum % 11;
    const accessKey = unsignedKey + (remainder < 2 ? "0" : String(11 - remainder));
    const eventId = "EVT" + accessKey + "101101001";
    const notePath = "/v2/nfse/" + accessKey;
    const eventsPath = notePath + "/eventos";
    let noteXml = "";
    let eventXml = "";
    let refuseCancel = true;
    function providerResponse(method: string, path: string, body: string): Response {
      if (method === "POST" && path === "/v2/nfse") {
        const { dpsXmlGZipB64 } = JSON.parse(body ?? "{}");
        const sent = gunzipSync(Buffer.from(dpsXmlGZipB64, "base64")).toString("utf8");
        assert.ok(sent.includes(signature));
        assert.ok(sent.includes('<infDPS Id="' + reservedDpsId + '">'));
        assert.match(sent, /<vServ>10.01<\/vServ>/);
        assert.ok(sent.includes(`<CPF>${input.recipient.documentKey}</CPF>`));
        noteXml = '<NFSe xmlns="' + namespace + '" versao="1.02"><infNFSe Id="NFS' + accessKey + '">' +
          '<xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao><nNFSe>42</nNFSe>' +
          '<xTribNac>Serviço fiscal</xTribNac><verAplic>fiscal-fixture</verAplic><ambGer>2</ambGer>' +
          '<tpEmis>1</tpEmis><cStat>100</cStat><dhProc>' + processedAt + '</dhProc><nDFSe>99</nDFSe>' +
          '<emit><CNPJ>' + issuerDocument + '</CNPJ><xNome>Emissor sintético</xNome><enderNac>' +
          '<xLgr>Rua Teste</xLgr><nro>1</nro><xBairro>Centro</xBairro><cMun>3550308</cMun>' +
          '<UF>SP</UF><CEP>01001000</CEP></enderNac></emit>' +
          '<valores><vBC>10.01</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>0.50</vISSQN>' +
          '<vLiq>10.01</vLiq></valores>' + sent.replace(/^<\?xml[^?]*\?>\s*/, "") + '</infNFSe>' + signature + '</NFSe>';
        return new Response(null, { status: 503 });
      }
      if (method === "GET" && path === "/v2/dps/" + reservedDpsId) {
        return Response.json({ ...metadata, idDps: document.dpsId, chaveAcesso: accessKey });
      }
      if (method === "GET" && path === notePath) {
        return Response.json({ ...metadata, chaveAcesso: accessKey, nfseXmlGZipB64: gzipSync(noteXml).toString("base64") });
      }
      if (method === "POST" && path === eventsPath) {
        if (refuseCancel) return Response.json({ ...metadata, erro: { codigo: "E0844", descricao: "texto fiscal" } }, { status: 400 });
        const { pedidoRegistroEventoXmlGZipB64 } = JSON.parse(body ?? "{}");
        const sent = gunzipSync(Buffer.from(pedidoRegistroEventoXmlGZipB64, "base64")).toString("utf8");
        eventXml = '<evento xmlns="' + namespace + '" versao="1.02"><infEvento Id="' + eventId + '">' +
          '<verAplic>fiscal-fixture</verAplic><ambGer>2</ambGer><nSeqEvento>001</nSeqEvento>' +
          '<dhProc>' + processedAt + '</dhProc><nDFSe>99</nDFSe>' + sent + '</infEvento>' + signature + '</evento>';
        return new Response(null, { status: 503 });
      }
      assert.equal(method + " " + path, "GET " + eventsPath + "/101101/1");
      if (!eventXml) return Response.json({ ...metadata, erro: { codigo: "E1831" } }, { status: 404 });
      return Response.json({ ...metadata, eventoXmlGZipB64: gzipSync(eventXml).toString("base64") });
    }
    const fakeErrors: unknown[] = [];
    const fake = await startNfseNationalFake(async (request, response, body) => {
      try {
        const result = providerResponse(request.method ?? "", request.url ?? "", body);
        response.statusCode = result.status;
        result.headers.forEach((value, name) => response.setHeader(name, value));
        response.end(Buffer.from(await result.arrayBuffer()));
      } catch (error) {
        fakeErrors.push(error);
        response.writeHead(500).end();
      }
    });
    t.after(async () => {
      await fake.close();
      assert.deepEqual(fakeErrors, []);
    });
    const client = new NationalNfseHttpClient(({ method, url, body, signal, redirect }) => {
      const requested = new URL(url);
      assert.equal(requested.origin, "https://sefin.nfse.gov.br");
      assert.equal(requested.search, "");
      const local = new URL(fake.baseUrl);
      local.pathname = requested.pathname;
      return fetch(local, { method, body, signal, redirect });
    });
    const originalIssuer = {
      tenantId, issuerSettingId: issuerSetting.id, document: issuerDocument,
      municipalityCode: "3550308", credentialSecretRef: "opaque",
    };
    const issuer = new NationalNfseIssuer({
      async resolveDps(leased) {
        assert.equal(leased.tenantId, tenantId);
        assert.equal(leased.issuerSettingId, issuerSetting.id);
        return {
          client, environment: "2", applicationVersion: "fiscal-fixture", nationalTaxCode: "060401",
          issuer: { documentType: "CNPJ", documentKey: issuerDocument, taxRegime: { simplesNacional: "1", specialRegime: "0" } },
          signer: { async signDps({ xml }) { return xml.replace("</DPS>", signature + "</DPS>"); } },
        };
      },
      async resolveAction(context) {
        assert.deepEqual(context, originalIssuer);
        return {
          client, environment: "2", documentType: "CNPJ", documentKey: issuerDocument, applicationVersion: "fiscal-fixture",
          async signCancellation({ xml }) { return xml.replace("</pedRegEvento>", signature + "</pedRegEvento>"); },
        };
      },
    }, () => now);
    const fiscal = {
      async resolveDocumentIssuer(resolvedTenant: string, issuerId: string) {
        assert.equal(resolvedTenant, tenantId);
        assert.equal(issuerId, issuerSetting.id);
        return originalIssuer;
      },
    } as FiscalService;
    let municipalityAdhered = false;
    const service = new FiscalDocumentService(
      repository, fiscal, new RlsPrismaProcessPartyRoleRepository(db),
      {
        async assertAccess(actor, requestedYardId) {
          assert.equal(actor.tenantId, tenantId);
          assert.equal(requestedYardId, yardId);
        },
        async resolveAccessScope() {
          return { organizationWide: false, yardIds: new Set([yardId]), branchIds: new Set<string>(),
            teamIds: new Set<string>(), authorityIds: new Set<string>() };
        },
      }, issuer, actions, undefined, undefined, undefined,
      {
        requiredParameterNames: ["issRate"],
        port: {
          async lookup({ municipalityCode, nationalTaxCode }) {
            assert.deepEqual({ municipalityCode, nationalTaxCode }, { municipalityCode: "3550308", nationalTaxCode: "060401" });
            return {
              municipalityCode,
              adhesion: municipalityAdhered ? "confirmed" : "not_adhered",
              service: { nationalTaxCode, parameters: { issRate: "5.00" } },
            };
          },
        },
      },
    );
    const app = express();
    const permissions = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse",
      "fiscal_documents:refresh", "fiscal_documents:cancel", "screen:finance.fiscalDocuments"];
    app.use(express.json());
    app.use((request, _response, next) => {
      request.actor = { tenantId, userId: actorId, email: "fiscal@example.invalid", authType: "jwt", roles: ["finance"], permissions };
      next();
    });
    app.use("/api/v1", createFiscalRouter(undefined, async () => service, async () => ({
      roles: ["finance"], permissions, source: "persistent_rbac",
    })));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const apiUrl = "http://127.0.0.1:" + port + "/api/v1";
    async function readData(url: string, status = 200, init?: RequestInit) {
      const response = await fetch(url, init);
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      return body.data;
    }
    const issueUrl = apiUrl + "/impound-processes/" + input.processId + "/charges/" + input.chargeId + "/nfse";
    const issueBody = { recipientRole: "OWNER", client_action_id: input.clientActionId };
    const issue = (status = 202) => readData(issueUrl, status, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(issueBody),
    });
    await issue(422);
    assert.equal(await repository.findByCharge(tenantId, input.processId, input.chargeId), undefined);
    assert.deepEqual(fake.recorded, []);
    municipalityAdhered = true;
    const issued = await issue();
    assert.equal(issued.status, "DRAFT");
    assert.equal(issued.totalAmount, "10.01");
    const document = await repository.findById(tenantId, issued.id);
    assert.ok(document?.dpsId);
    assert.equal(document.dpsNumber, "1");
    reservedDpsId = document.dpsId;
    assert.equal((await issue()).id, document.id);
    assert.deepEqual(fake.recorded, []);

    // T-04f: a nota ainda sem emissão entra em Todos e Em Processamento.
    const documentsUrl = apiUrl + "/fiscal/documents";
    async function assertPendingInFiscalList() {
      for (const query of ["", "?status=PROCESSING"]) {
        const list = await readData(documentsUrl + query);
        assert.deepEqual(list.items.map(({ id, status }: { id: string; status: string }) => [id, status]),
          [[document.id, "PROCESSING"]]);
        assert.equal(list.pagination.totalItems, 1);
        assert.equal(list.summary.byStatus.PROCESSING, 1);
        assert.equal(list.total_amount_cents, 1001);
      }
    }
    await assertPendingInFiscalList();

    const lookupAt = new Date(document.createdAt.getTime() + 120_000);
    assert.deepEqual(await service.dispatchNextPending(tenantId, { now: document.createdAt, providerCode: "NATIONAL" }),
      { documentId: document.id, outcome: "unknown" });
    await assertPendingInFiscalList();
    assert.deepEqual(await service.resolveStalledDispatch(tenantId, { now: lookupAt, providerCode: "NATIONAL" }),
      { documentId: document.id, outcome: "confirmed" });
    assert.equal((await repository.findById(tenantId, document.id))?.accessKey, accessKey);

    const documentUrl = documentsUrl + "/" + document.id;
    async function assertDanfse(text: string) {
      const response = await fetch(documentUrl + "/print");
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/pdf");
      const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
      assert.match(pdf, /^%PDF-/);
      for (const line of ["Número da NFS-e: 42", "Valor do serviço (R$): 10.01", text]) {
        assert.ok(pdf.includes("<" + Buffer.from(line, "latin1").toString("hex") + "> Tj"), line);
      }
    }

    const page = await readData(documentsUrl + "?processId=" + document.processId);
    assert.deepEqual(page.items.map(({ id, status, number, totalAmount }: { id: string; status: string; number: string; totalAmount: string }) => [id, status, number, totalAmount]),
      [[document.id, "CONFIRMED", "42", "10.01"]]);
    const refreshed = await readData(documentUrl + "/refresh", 200, { method: "POST" });
    assert.equal(refreshed.status, "CONFIRMED");
    await assertDanfse("Situação: Confirmada");

    const reason = "Justificativa sintética de cancelamento";
    for (const refusal of [true, false]) {
      refuseCancel = refusal;
      const changed = await readData(documentUrl + "/cancel", 202, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_action_id: randomUUID(), reason }),
      });
      assert.equal(changed.status, refusal ? "CONFIRMED" : "CANCELLING");
      assert.equal((await repository.findById(tenantId, document.id))?.cancelFailureCode, refusal ? "E0844" : null);
    }

    const afterLease = new Date(Date.now() + 61_000);
    assert.deepEqual(await resolveStalledNfseCancel(tenantId, { actions, fiscal, issuer }, { now: afterLease, providerCode: "NATIONAL" }),
      { documentId: document.id, outcome: "resolved" });
    const record = await withTenantRls(db, tenantId, (tx) => tx.fiscalDocument.findFirstOrThrow({
      where: { tenant_id: tenantId, id: document.id },
      include: { events: { where: { action: "cancel" } } },
    }));
    assert.equal(record.status, "CANCELLED");
    assert.equal((await readData(documentUrl)).status, "CANCELLED");
    await assertDanfse("CANCELADA");
    assert.equal(record.cancelled_at?.getTime(), afterLease.getTime());
    assert.equal(record.provider_xml_sha256, createHash("sha256").update(noteXml).digest("hex"));
    assert.deepEqual(record.events.map((event) => [event.to_status, event.provider_reference]), [["CANCELLED", eventId]]);
    assert.deepEqual(fake.recorded.map(({ method, path }) => method + " " + path), [
      "POST /v2/nfse", "GET /v2/dps/" + document.dpsId, "GET " + notePath,
      "GET " + notePath, "GET " + eventsPath + "/101101/1",
      "POST " + eventsPath, "POST " + eventsPath, "GET " + eventsPath + "/101101/1",
    ]);
  } finally {
    try {
      await cleanNationalCancellationFixtures(db, tenants);
    } finally {
      await db.$disconnect();
    }
  }
});

async function cleanNationalCancellationFixtures(db: ReturnType<typeof createPrismaClient>, tenants: string[]) {
  for (const tenant of tenants) {
    // As duas FKs RESTRICT exigem soltar a referência da nota antes da varredura da semente.
    await withTenantRls(db, tenant, (tx) => tx.fiscalDocument.updateMany({
      where: { tenant_id: tenant, cancel_action_id: { not: null } },
      data: { cancel_action_id: null },
    }));
    // A imutabilidade das evidências fiscais vale durante a prova. Só a limpeza da semente usa o administrador.
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRaw`DELETE FROM fiscal_document_events WHERE tenant_id = ${tenant}::uuid`;
      await tx.$executeRaw`DELETE FROM fiscal_charge_uses WHERE tenant_id = ${tenant}::uuid`;
      await tx.$executeRaw`DELETE FROM fiscal_open_occupancy WHERE tenant_id = ${tenant}::uuid`;
      await tx.$executeRaw`DELETE FROM fiscal_documents WHERE tenant_id = ${tenant}::uuid`;
      await tx.$executeRaw`DELETE FROM fiscal_tax_rules WHERE tenant_id = ${tenant}::uuid`;
      // A ocupação já saiu acima: a classificação sai aqui também, senão o gatilho dela procura uma linha que não existe.
      await tx.$executeRaw`DELETE FROM fiscal_service_classifications WHERE tenant_id = ${tenant}::uuid`;
    });
    await sweepTenant(db, tenant, []);
  }
}

for (const { name, scenario } of cancellationConnections) {
  test("G-01 [CA-Y5-NAC-3/5] PostgreSQL | " + name, {
    skip: !connectionString && "Roda no job backend-postgres.",
  }, async (t) => {
    assert.ok(connectionString);
    const db = createPrismaClient(connectionString);
    const tenants: string[] = [];
    try {
      const [input] = await seed(db, tenants, 1);
      assert.ok(input);
      const { tenantId } = input;
      const repository = new PrismaFiscalDocumentRepository(db);
      const actions = new PrismaFiscalDocumentActionRepository(db);
      const { document } = await repository.reserve({
        ...input,
        classification: { ...input.classification, municipalServiceCode: "0604" },
      });
      assert.ok(document.dpsId);
      const lease = await repository.leaseNextPending(tenantId, now, 30_000, "NATIONAL");
      assert.equal(lease?.id, document.id);
      assert.ok(lease?.dispatchGeneration);
      assert.equal(await repository.markSent(tenantId, document.id, now, 30_000, lease.dispatchGeneration), true);
      const confirmed = await repository.markNationalConfirmed(tenantId, document.id, {
        expectedGeneration: lease.dispatchGeneration, expectedDpsId: document.dpsId,
        accessKey: EVENTO_ACCESS_KEY, number: "42", at: now,
        xml: '<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infNFSe>Nota sintética</infNFSe></NFSe>',
      });
      assert.ok(confirmed);
      const fiscal = {
        async resolveDocumentIssuer() {
          return { tenantId, issuerSettingId: input.issuerSetting.id, document: eventoIssuer.documentKey,
            municipalityCode: "3550308", credentialSecretRef: "fake-ref" };
        },
      } as FiscalService;
      await assertCancellationConnection(t, scenario, confirmed, repository, (issuer) =>
        new FiscalDocumentService(repository, fiscal, getMemoryProcessPartyRoleRepositoryForTests(),
          { assertAccess: async () => {} }, issuer, actions),
      () => withTenantRls(db, tenantId, (tx) => tx.fiscalDocumentAction.count({
        where: { tenant_id: tenantId, document_id: document.id, action: "cancel" },
      })));
    } finally {
      try {
        await cleanNationalCancellationFixtures(db, tenants);
      } finally {
        await db.$disconnect();
      }
    }
  });
}
