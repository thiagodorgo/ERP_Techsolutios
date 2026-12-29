// B-NFSE-NACIONAL · F2 — T-NAC-02 (-db): a declaração DPS v1.02 nasce da identificação nacional e do
// total PERSISTIDOS pela reserva da F1 (Postgres). O mesmo documento gravado gera a mesma declaração
// antes da assinatura e do envio; replay da reserva devolve os mesmos bytes; identificação adulterada
// contra a linha persistida é recusada. Regimes e código tributário nacional chegam resolvidos do
// servidor (aqui, congelados na semente sintética — o wiring é fatia posterior). Sem dado real.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import type { ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import {
  assertSupportedContractDocument,
  NationalContractError,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import {
  buildNationalDpsXml,
  type NationalDpsBuildInput,
} from "../src/modules/fiscal/providers/national/national-nfse.xml.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const connectionString = process.env.DATABASE_URL;

const now = new Date("2026-12-27T12:00:00Z");
const ISSUER_DOCUMENT = "12345678000190";

async function seed(db: ReturnType<typeof createPrismaClient>, tenants: string[], count: number): Promise<ReserveFiscalDocumentInput[]> {
  const tenant = await db.tenant.create({ data: { name: "Emissor sintético", slug: "dpsxml-" + randomUUID() } });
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
        tenant_id: tenantId, status: "ACTIVE", scope_type: "TENANT", issuer_document: ISSUER_DOCUMENT,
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
        rate_percent: "5", regime: "1", status: "ACTIVE",
        approved_by: actorId, approved_at: now, created_by: actorId,
      },
    });
    const inputs: ReserveFiscalDocumentInput[] = [];
    for (let index = 0; index < count; index++) {
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, yard_id, removal_document_number, custody_seq_head)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade sintética', true, 'Identificação pendente',
          'RELEASED', ${now}, ${yardId}::uuid, ${"DPSXML-" + randomUUID()}, 0)
        RETURNING id
      `;
      assert.ok(process);
      const processId = process.id;
      const { id: chargeId } = await tx.processCharge.create({
        data: {
          tenant_id: tenantId, process_id: processId, kind: "REMOVAL", description: "Remoção",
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

/** Monta a entrada do builder SOMENTE com o que está persistido na linha do documento (+ emissor). */
function declarationOf(document: FiscalDocument): NationalDpsBuildInput {
  const snapshot = document.serviceSnapshot;
  const recipient = document.recipientSnapshot;
  assert.ok(document.dpsId && document.dpsSeries && document.dpsNumber);
  return {
    identification: {
      municipalityCode: snapshot.issuerMunicipalityCode,
      registrationType: ISSUER_DOCUMENT.length === 11 ? "cpf" : "cnpj",
      registration: ISSUER_DOCUMENT,
      series: document.dpsSeries,
      number: document.dpsNumber,
      dpsId: document.dpsId,
    },
    environment: "2",
    emittedAt: document.createdAt,
    applicationVersion: "ERP-FISCAL 1.0",
    competenceDate: snapshot.businessDate,
    issuer: {
      documentType: ISSUER_DOCUMENT.length === 11 ? "CPF" : "CNPJ",
      documentKey: ISSUER_DOCUMENT,
      name: "Pátio Sintético Emissor LTDA",
      address: {
        street: "Rua Teste", number: "1", neighborhood: "Centro",
        municipalityCode: snapshot.issuerMunicipalityCode, postalCode: "01001000",
      },
      taxRegime: { simplesNacional: "1", specialRegime: "0" },
    },
    recipient: {
      documentType: recipient.documentType,
      documentKey: recipient.documentKey,
      name: recipient.displayName,
      address: {
        street: recipient.street, number: recipient.number, neighborhood: recipient.neighborhood,
        municipalityCode: recipient.ibgeCode, postalCode: recipient.postalCode,
      },
    },
    service: {
      provisionMunicipalityCode: snapshot.provisionMunicipalityCode,
      nationalTaxCode: "060400",
      description: snapshot.description,
    },
    amountCents: snapshot.amountCents,
  };
}

test("T-NAC-02 PostgreSQL | a declaração DPS v1.02 reproduz a identificação e o total persistidos", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];

  try {
    const [first, second] = await seed(db, tenants, 2);
    assert.ok(first && second);
    const repository = new PrismaFiscalDocumentRepository(db);

    const reserved = await repository.reserve(first);
    const document = reserved.document;
    const xml = buildNationalDpsXml(declarationOf(document));

    // A declaração carrega a identificação reservada na F1 e o total decimal validado da cobrança.
    assert.ok(xml.includes(`<infDPS Id="${document.dpsId}">`));
    assert.ok(xml.includes("<serie>00023</serie>"));
    assert.ok(xml.includes("<nDPS>1</nDPS>"));
    assert.ok(xml.includes("<vServ>10.01</vServ>"));
    assert.ok(xml.includes("<dhEmi>2026-12-27T12:00:00+00:00</dhEmi>"));
    assert.ok(xml.includes("<dCompet>2026-12-27</dCompet>"));
    // Gate do contrato F0 (versão/namespace/limites/XML proibido) sobre o XML vindo do dado persistido.
    assert.doesNotThrow(() => assertSupportedContractDocument(xml));

    // O mesmo documento gravado gera a mesma declaração: relendo a linha do banco, bytes idênticos.
    const stored = await repository.findById(document.tenantId, document.id);
    assert.ok(stored);
    // G1 (j1dpsxml-2712): o instante da emissão é GRAVADO na reserva — a releitura devolve o MESMO
    // created_at (dhEmi imutável entre a reserva e a releitura do mesmo documento).
    assert.equal(stored.createdAt.getTime(), document.createdAt.getTime());
    assert.equal(buildNationalDpsXml(declarationOf(stored)), xml);

    // Replay da reserva devolve o mesmo documento persistido -> mesmos bytes de declaração.
    const replay = await repository.reserve(first);
    assert.equal(replay.replayed, true);
    assert.equal(replay.document.dpsId, document.dpsId);
    assert.equal(buildNationalDpsXml(declarationOf(replay.document)), xml);

    // Documento seguinte consome o número 2 da sequência e a declaração reflete o novo nDPS/Id.
    const next = await repository.reserve(second);
    assert.equal(next.document.dpsNumber, "2");
    const xmlNext = buildNationalDpsXml(declarationOf(next.document));
    assert.ok(xmlNext.includes("<nDPS>2</nDPS>"));
    assert.ok(xmlNext.includes(`<infDPS Id="${next.document.dpsId}">`));
    assert.notEqual(xmlNext, xml);

    // Identificação divergente da linha persistida é recusada (dpsId de outro documento).
    const tampered = declarationOf(next.document);
    assert.throws(
      () => buildNationalDpsXml({ ...tampered, identification: { ...tampered.identification, dpsId: document.dpsId! } }),
      (error: unknown) => error instanceof NationalContractError && error.kind === "malformed_dps_identifier",
    );
  } finally {
    try {
      for (const tenant of tenants) await sweepTenant(db, tenant, []);
    } finally {
      await db.$disconnect();
    }
  }
});
