import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JPEG_BYTES, PDF_BYTES } from "./helpers/upload-fixtures.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { diaryApi, diaryApprover, diaryTestOrg } from "./helpers/diaria-perfil-db.js";
import { desmontarSessaoReal, montarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

type Call = Awaited<ReturnType<typeof diaryApi>>;
type Reply = Awaited<ReturnType<Call>>;
const DAY = 86_400_000;

function accepted(reply: Reply, status: number) {
  assert.equal(reply.status, status, JSON.stringify(reply.json));
  return reply.json.data ?? reply.json;
}

async function receive(call: Call, process: string, occurredAt: Date) {
  accepted(await call("POST", `${process}/transitions`, { to: "RECEPTION" }), 200);
  accepted(await call("PUT", `${process}/inspection`, {
    inspected_at: occurredAt.toISOString(), expected_draft_revision: "vistoria-nova",
  }), 200);
  const draft = accepted(await call("GET", `${process}/inspection`), 200);
  let revision = draft.draftRevision;
  for (const field of [
    { bodywork_state: "Sem avarias" }, { paint_state: "Sem riscos" }, { tires_state: "Em bom estado" },
    { internal_objects: "Nenhum" }, { missing_equipment: "Nenhum" },
  ]) {
    const saved = accepted(await call("PUT", `${process}/inspection`, { ...field, expected_draft_revision: revision }), 200);
    revision = saved.draftRevision;
  }
  assert.ok(draft.requiredSets.length > 0);
  for (const position of draft.requiredSets as string[]) {
    const photo = new FormData();
    photo.set("stage", "ENTRY");
    photo.set("position", position);
    photo.set("client_action_id", randomUUID());
    photo.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "vistoria.jpg");
    accepted(await call("POST", `${process}/inspection/photos`, photo), 201);
  }
  accepted(await call("POST", `${process}/inspection/complete`, {}), 200);
  accepted(await call("POST", `${process}/reception-documents/confirm`, { paper: ["trv"], version: 0 }), 200);
  const active = accepted(await call("POST", `${process}/transitions`, { to: "ACTIVE_CUSTODY" }), 200);
  assert.equal(active.status, "ACTIVE_CUSTODY");
}

test("organização nova só por rotas: três diárias, recebimento e saída", { timeout: 90_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "o job postgres deve fornecer DATABASE_URL");
  const source = readFileSync(new URL(import.meta.url), "utf8");
  assert.doesNotMatch(source, /\.(?:jurisdictionProfile|serviceCatalog|tariff)\b|(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+["']?(?:jurisdiction_profiles|service_catalog|tariffs)\b/i);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), "diaria-perfil-e2e-"));
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
    const [{ configureAttachmentScannerForTests }, { FakeEvidenceScanner }] = await Promise.all([
      import("../src/modules/attachments/attachment.storage.js"),
      import("../src/modules/evidence/evidence-storage.js"),
    ]);
    const scanner = new FakeEvidenceScanner({ status: "clean" });
    configureAttachmentScannerForTests(scanner);
    const org = await diaryTestOrg(h, "diaria-ponta-a-ponta", "tenant_admin");
    const operator = await diaryApi(h, org);
    const second = await diaryApprover(h, org.tenantId);
    const approver = await diaryApi(h, { ...second, tenantId: org.tenantId });
    const minute = 60_000;
    const now = new Date(Math.floor(Date.now() / minute) * minute + 30_000);
    t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
    const enteredAt = new Date(now.getTime() - 3 * DAY - 90_000);
    const branch = accepted(await operator("POST", "/branches", {
      name: "Filial de teste", code: "DIARIA", kind: "FILIAL", cnpj: "11222333000181",
      postalCode: "01000000", street: "Rua Um", city: "São Paulo", state: "SP",
    }), 201);
    const group = accepted(await operator("POST", "/yard-groups", { name: "Grupo de teste" }), 201);
    const account = accepted(await operator("POST", "/financial-accounts", {
      name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: "0.00",
      bank_name: "Banco de teste", agency: "0001", account_number: "10001",
    }), 201);
    const yard = accepted(await operator("POST", "/yards", {
      name: "Pátio de teste", address: "Rua Um, 15, São Paulo", timezone: "America/Sao_Paulo",
      branch_id: branch.id, yard_group_id: group.id, financial_account_id: account.id,
      city_ibge_code: "3550308", zip_code: "01000000",
    }), 201);
    const vehicleType = accepted(await operator("POST", "/vehicle-types", { name: "Automóvel", category: "CAR" }), 201);
    const tariffService = (name: string, base_price: string, service_type: string) => operator("POST", "/service-catalog", {
      name, category: "custodia", service_type, is_vehicle_service: true, pricing_mode: "fixed", base_price,
    });
    const removal = accepted(await tariffService("Remoção de teste", "210.00", "reboque"), 201);
    const daily = accepted(await tariffService("Guarda de teste", "40.00", "outro"), 201);
    const validFrom = new Date(enteredAt.getTime() - DAY).toISOString();
    const table = accepted(await operator("POST", "/price-tables", {
      name: "Tabela de teste", currency: "BRL", valid_from: validFrom, scope: "PUBLIC_AGREEMENT",
    }), 201);
    const registerPrice = (service_catalog_id: string, billing_mode: "UNIT" | "DAILY", unit_price: string) => operator("POST", "/tariffs", {
      price_table_id: table.id, service_catalog_id, billing_mode, unit_price, valid_from: validFrom, currency: "BRL", origin: "test",
    });
    const removalPrice = accepted(await registerPrice(removal.id, "UNIT", "210.00"), 201);
    accepted(await registerPrice(daily.id, "DAILY", "40.00"), 201);
    accepted(await operator("PATCH", `/price-tables/${table.id}`, { status: "published" }), 200);

    // A ausência no pedido exercita a escolha automática da única diária elegível.
    const profile = accepted(await operator("POST", "/jurisdiction-profiles", {
      name: "Convênio de teste", scope: "PUBLIC_AGREEMENT", applies_to_all_yards: true, daily_model: "ROLLING_24H", release_requirements: [],
    }), 201);
    accepted(await approver("POST", "/impound-late-entry-grants", {
      requester_user_id: org.userId, scope: "impound_entry", reason: "Conferência da entrada registrada com atraso",
    }), 201);
    const opened = accepted(await operator("POST", "/impound-processes", {
      profile_id: profile.id, yard_id: yard.id, vehicle_type_id: vehicleType.id, origin_authority: "Autoridade de teste",
      vehicle_plate: "DIA1A23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Prata",
      owner_name: "Proprietário de teste", removal_document_number: "ENTRADA-1", entered_at: enteredAt.toISOString(),
      entry_date_reason: "Entrada conferida pelo supervisor",
      charge_items: [{ tariff_id: removalPrice.id, service_catalog_id: removal.id, kind: "REMOVAL", quantity: "1" }],
    }), 201);
    const processId = opened.process?.id ?? opened.id;
    assert.ok(processId);
    const process = `/impound-processes/${processId}`;
    await receive(operator, process, now);

    const saved = await h.admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId } });
    const started = await operator("POST", `${process}/release/start`, { ...recipientForStart });
    if (saved.regime_daily_service_catalog_id === null) {
      assert.deepEqual([started.status, started.json.error?.reason], [409, "release_daily_charges_unpostable"]);
      const projected = accepted(await operator("GET", `${process}/charges/statement?asOf=${new Date(now.getTime() + DAY).toISOString().slice(0, 10)}`), 200);
      assert.equal(projected.projectionBlockedBy, "no_daily_service");
    }
    assert.equal(saved.regime_daily_service_catalog_id, daily.id, "o serviço deve estar congelado na abertura");
    accepted(started, 201);
    const { items: ledger } = accepted(await operator("GET", `${process}/charges`), 200) as {
      items: Array<{ kind: string; totalAmount: string }>;
    };
    assert.deepEqual(ledger.filter((line) => line.kind === "REMOVAL").map((line) => line.totalAmount), ["210.00"]);
    assert.deepEqual(ledger.filter((line) => line.kind === "DAILY").map((line) => line.totalAmount), ["40.00", "40.00", "40.00"]);
    assert.equal(ledger.reduce((total, line) => total + Math.round(Number(line.totalAmount) * 100), 0), 33_000);
    const statement = accepted(await operator("GET", `${process}/charges/statement`), 200);
    assert.equal(statement.balance, "330.00");
    accepted(await operator("POST", `${process}/charges/settle`, {
      client_action_id: randomUUID(), amount: "330.00", payment_method: "pix", account_id: account.id,
    }), 200);
    const document = new FormData();
    document.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "oficio.pdf");
    document.set("entity_type", "custody_document");
    document.set("entity_id", processId);
    document.set("document_type", "oficio");
    const attachment = accepted(await approver("POST", "/attachments", document), 201);
    accepted(await approver("POST", `${process}/release/approve`, { authority_reference: "OF-1", document_id: attachment.id }), 200);
    const latest = accepted(await operator("GET", `${process}/release`), 200);
    assert.equal(typeof latest.version, "string");
    accepted(await operator("POST", `${process}/release/consume`, { expected_version: latest.version }), 200);
    assert.equal(accepted(await operator("GET", process), 200).status, "RELEASED");
  } finally {
    t.mock.timers.reset();
    await desmontarSessaoReal(h);
  }
});
