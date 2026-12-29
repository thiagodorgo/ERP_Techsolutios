import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa } from "./helpers/work-order-yard.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

test("T-12 T-12b T-12c: prévia retrata a fonte e PDF recusa a linha incompleta", { timeout: 120_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
    const { tenantId } = await novaOrganizacao(h, "edital-previa-incompleta");
    await h.admin.$executeRaw`UPDATE tenants SET modules = ${[...TODOS_OS_MODULOS]}::text[] WHERE id = ${tenantId}::uuid`;
    const manager = await novaPessoa(h, tenantId, "manager", "empresa");
    const [profile] = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenantId}::uuid, 'Perfil mensal', 'PUBLIC_AGREEMENT') RETURNING id::text
    `;
    for (const row of [
      { plate: "AAA0001", drv: "DRV-100", chassis: "CHASSI-100" },
      { plate: "AAA0002", drv: "DRV-200", chassis: null },
    ]) {
      const [process] = await h.admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
          unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head,
          removal_document_number, owner_name, vehicle_plate, vehicle_chassis, vehicle_brand, vehicle_model, vehicle_color)
        VALUES (${tenantId}::uuid, ${profile!.id}::uuid, 'Autoridade', false, NULL,
          'ACTIVE_CUSTODY', now(), 1, ${"a".repeat(64)}, ${row.drv}, 'Proprietário',
          ${row.plate}, ${row.chassis}, 'Marca', 'Modelo', 'Azul') RETURNING id::text
      `;
      await h.admin.$executeRaw`
        INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
        VALUES (${tenantId}::uuid, ${process!.id}::uuid, 'COMPLEMENTARY_EDICT', 'DUE', '2026-11-15T12:00:00Z'::timestamptz)
      `;
    }
    const snapshot = () => h.admin.$queryRaw<Array<Record<string, unknown>>>`
      SELECT ip.removal_document_number AS "occurrenceNumber", ip.owner_name AS owner,
        ip.vehicle_plate AS plate, ip.vehicle_chassis AS chassis, ip.vehicle_brand AS brand,
        ip.vehicle_model AS model, ip.vehicle_color AS color, ip.financial_institution_id AS institution,
        n.kind, n.status, n.due_at AS "dueAt"
      FROM impound_processes ip JOIN process_notifications n ON n.tenant_id = ip.tenant_id AND n.process_id = ip.id
      WHERE ip.tenant_id = ${tenantId}::uuid ORDER BY ip.vehicle_plate
    `;
    const source = await snapshot();
    assert.deepEqual(source.map(({ occurrenceNumber, plate, chassis, institution }) => ({ occurrenceNumber, plate, chassis, institution })), [
      { occurrenceNumber: "DRV-100", plate: "AAA0001", chassis: "CHASSI-100", institution: null },
      { occurrenceNumber: "DRV-200", plate: "AAA0002", chassis: null, institution: null },
    ]);
    const response = await requestJson(h.baseUrl, "/api/v1/reports/notification-edicts/monthly?month=2026-11", { headers: manager.headers });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { conferenceMark, ...data } = response.body.data as { conferenceMark: string };
    assert.match(conferenceMark, /^[0-9a-f]{64}$/);
    assert.deepEqual(data, {
      month: "2026-11", totalRecords: 2, incompleteRows: 1, hasIncompleteRequiredFields: true,
      previousMonthTotal: 0,
      items: source.map((row) => ({
        occurrenceNumber: row.occurrenceNumber, owner: row.owner, creditor: "não se aplica",
        plate: row.plate, chassis: row.chassis, brand: row.brand, model: row.model, color: row.color,
        missingFields: row.chassis === null ? ["chassi"] : [],
      })),
    });
    const pdf = await fetch(`${h.baseUrl}/api/v1/reports/notification-edicts/monthly/pdf?month=2026-11&conference_mark=${conferenceMark}`, { headers: manager.headers });
    assert.equal(pdf.status, 422);
    assert.match(pdf.headers.get("content-type") ?? "", /^application\/json\b/);
    assert.equal(pdf.headers.get("content-disposition"), null);
    const body = await pdf.text();
    assert.doesNotMatch(body, /%PDF-|AAA000[12]|DRV-[12]00|Proprietário/);
    assert.deepEqual(JSON.parse(body), {
      error: {
        code: "NOTICE_EDICT_INCOMPLETE", reason: "incomplete_rows",
        message: "Complete os campos obrigatórios antes de baixar o edital.", incompleteRows: 1,
      },
    });
    assert.deepEqual(await snapshot(), source);
  } finally {
    await desmontarSessaoReal(h);
  }
});
