import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DELEGATED_ONLY_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import { IMPOUND_PERMISSIONS } from "../src/modules/impound/impound.routes.js";
import {
  buildYardPhotoRequirements,
  entryDraftContentMatches,
  entryDraftRevision,
} from "../src/modules/impound/impound.intake.js";
import type {
  IntakeInspection,
  UpsertIntakeInspectionInput,
} from "../src/modules/impound/impound.intake.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { toYardChecklistAvailabilityDto } from "../src/modules/impound/impound.checklist-link.controller.js";
import type { ChecklistTemplate } from "../src/modules/checklists/checklist.types.js";

const inspectionFixture: IntakeInspection = {
  id: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-000000000002",
  processId: "00000000-0000-4000-8000-000000000003",
  inspectedAt: new Date("2026-12-13T12:00:00.000Z"),
  agentName: "Agente",
  bodyworkState: "ok",
  paintState: "ok",
  tiresState: "ok",
  internalObjects: "nenhum",
  missingEquipment: "nenhum",
  odometerKm: "10.0",
  observations: undefined,
  signerName: undefined,
  signatureStatus: "ABSENT",
  signedAt: undefined,
  completedAt: undefined,
  createdBy: "00000000-0000-4000-8000-000000000004",
  updatedBy: "00000000-0000-4000-8000-000000000004",
  createdAt: new Date("2026-12-13T12:00:00.000Z"),
  updatedAt: new Date("2026-12-13T12:00:00.000Z"),
};

describe("T04B-26 — permissão nova bloqueada por padrão", () => {
  it("registra a chave no catálogo e no IMPOUND_PERMISSIONS", () => {
    assert.equal(IMPOUND_PERMISSIONS.recordEntryInspection, "impound:record_entry_inspection");
    assert.ok(PERMISSION_CATALOG.includes("impound:record_entry_inspection"));
  });

  it("nenhum dos três admins herda a chave", () => {
    for (const role of ["super_admin", "platform_admin", "tenant_admin"] as const) {
      assert.ok(
        !(ROLE_PERMISSIONS[role] as readonly string[]).includes("impound:record_entry_inspection"),
        `${role} não deve herdar impound:record_entry_inspection`,
      );
    }
  });

  it("lista de exclusão nominal contém as oito chaves delegated-only", () => {
    assert.deepEqual([...DELEGATED_ONLY_PERMISSIONS], [
      "impound:record_entry_inspection",
      "screen:patios:termos:imprimir",
      "fiscal_documents:refresh",
      "fiscal_documents:cancel",
      "fiscal_documents:archive_rejected",
      "fiscal_documents:manual_entry", // B-LEG-M07-05 (05a-2)
      "screen:reports.vehicleMargin", // tela do núcleo; a chave serve para negar
      "screen:reports.paymentReceipts", // B-LEG-M13-05: idem
    ]);
  });
});

describe("entryDraftRevision — digest determinístico do rascunho", () => {
  it("muda quando um campo editável muda", () => {
    const base = entryDraftRevision(inspectionFixture);
    const changed = entryDraftRevision({ ...inspectionFixture, observations: "nova" });
    assert.notEqual(base, changed);
  });

  const assessmentChanges = {
    doorCount: 4,
    manufactureYear: 2018,
    plateCondition: "Placa legível",
    fuelType: "Gasolina comum",
    fuelQuantity: "12.5",
    hasKey: false,
  } satisfies Partial<IntakeInspection>;

  for (const [field, value] of Object.entries(assessmentChanges)) {
    it(`P-PR886-DELTA P1 — inclui ${field} na revisão sem alterar data ou autor`, () => {
      const revision = entryDraftRevision(inspectionFixture);
      const edited = { ...inspectionFixture, [field]: value };
      assert.notEqual(entryDraftRevision(edited), revision);
    });
  }

  it("é estável para o mesmo estado", () => {
    assert.equal(entryDraftRevision(inspectionFixture), entryDraftRevision({ ...inspectionFixture }));
  });
});

describe("entryDraftContentMatches — curto-circuito do replay", () => {
  it("reconhece igualdade dos campos enviados", () => {
    const input: UpsertIntakeInspectionInput = {
      tenantId: inspectionFixture.tenantId,
      processId: inspectionFixture.processId,
      inspectedAt: inspectionFixture.inspectedAt,
      agentName: "Agente",
      bodyworkState: "ok",
      paintState: "ok",
      tiresState: "ok",
      internalObjects: "nenhum",
      missingEquipment: "nenhum",
      odometerKm: "10.0",
      signatureStatus: "ABSENT",
    };
    assert.equal(entryDraftContentMatches(inspectionFixture, input), true);
  });

  it("detecta campo divergente", () => {
    const input: UpsertIntakeInspectionInput = {
      tenantId: inspectionFixture.tenantId,
      processId: inspectionFixture.processId,
      observations: "outra",
    };
    assert.equal(entryDraftContentMatches(inspectionFixture, input), false);
  });
});

describe("validador de dois passos do ramo estreito", () => {
  const plateAliases = ["confirmed_plate", "confirmedPlate", "vehicle_plate", "vehiclePlate", "plate"];
  const allowedFields = new Set(["inspected_at", "inspectedAt", "agent_name", "agentName", "bodywork_state", "bodyworkState", "paint_state", "paintState", "tires_state", "tiresState", "internal_objects", "internalObjects", "missing_equipment", "missingEquipment", "odometer_km", "odometerKm", "observations", "signer_name", "signerName", "signature_status", "signatureStatus", "signed_at", "signedAt", "expected_draft_revision", "expectedDraftRevision", "stage", "phase"]);

  function assertBody(body: Record<string, unknown>): void {
    for (const alias of plateAliases) {
      if (Object.hasOwn(body, alias)) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "entry_plate_not_allowed", `placa: ${alias}`);
      }
    }
    for (const key of Object.keys(body)) {
      if (!allowedFields.has(key)) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "entry_field_not_allowed", `campo: ${key}`);
      }
    }
  }

  it("recusa presença de placa antes de campo estranho", () => {
    assert.throws(() => assertBody({ plate: "", completed_at: "x" }), (error: Error) => {
      assert.ok(error instanceof ImpoundError);
      assert.equal((error as ImpoundError).reason, "entry_plate_not_allowed");
      return true;
    });
  });

  it("recusa campo fora da lista fechada com motivo próprio", () => {
    assert.throws(() => assertBody({ completed_at: "2026-12-13T12:00:00.000Z" }), (error: Error) => {
      assert.ok(error instanceof ImpoundError);
      assert.equal((error as ImpoundError).reason, "entry_field_not_allowed");
      return true;
    });
  });

  it("aceita os campos autorizados do rascunho", () => {
    assert.doesNotThrow(() => assertBody({
      agent_name: "Guincho",
      odometer_km: "10.0",
      signature_status: "SIGNED",
      expected_draft_revision: "abc",
      stage: "ENTRY",
    }));
  });
});

describe("T04B-01 — photo_requirements na disponibilidade", () => {
  const allSetCodes = ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL", "ENGINE", "CHASSIS_ID", "ODOMETER", "INNER_OBJECTS", "DAMAGES"];

  it("perfil null cai no default federal (11 conjuntos exigidos, adicionais não-obrigatórios)", () => {
    const requirements = buildYardPhotoRequirements(null);
    assert.equal(requirements.length, allSetCodes.length + 7);
    for (const code of allSetCodes) {
      const item = requirements.find((requirement) => requirement.position === code);
      assert.ok(item, `posição ${code} presente`);
      assert.equal(item?.required, true, `${code} é exigida no default federal`);
    }
    const adicional = requirements.find((requirement) => requirement.position === "ADDITIONAL_01");
    assert.ok(adicional);
    assert.equal(adicional?.required, false);
    assert.equal(adicional?.recommended, false);
  });

  it("perfil restrito reflete o subconjunto e não expõe id/tenant/storage", () => {
    const requirements = buildYardPhotoRequirements(["front", "REAR"]);
    assert.equal(requirements.find((requirement) => requirement.position === "FRONT")?.required, true);
    assert.equal(requirements.find((requirement) => requirement.position === "REAR")?.required, true);
    assert.equal(requirements.find((requirement) => requirement.position === "LEFT")?.required, false);
    for (const item of requirements) {
      assert.ok(!("id" in item), "requisito público não expõe id");
      assert.ok(!("tenantId" in item), "requisito público não expõe tenantId");
      assert.ok(!("storageKey" in item), "requisito público não expõe storageKey");
    }
  });

  it("DTO de disponibilidade publica photo_requirements sem tenant_id", () => {
    const template: ChecklistTemplate = {
      id: "template-1",
      tenantId: "tenant-secreto",
      name: "Vistoria de pátio",
      type: "custom",
      status: "published",
      version: 1,
      schema: {},
      createdAt: new Date("2026-12-13T12:00:00.000Z"),
      updatedAt: new Date("2026-12-13T12:00:00.000Z"),
      components: [],
    };
    const dto = toYardChecklistAvailabilityDto({
      processId: "processo-1",
      phase: "entry",
      role: "custody_yard",
      vehicleInspectionType: "CAR",
      template,
      photoRequirements: buildYardPhotoRequirements(["FRONT"]),
    });
    assert.ok(Array.isArray(dto.photo_requirements), "photo_requirements é array");
    assert.equal(dto.photo_requirements[0].position, "FRONT");
    assert.equal(dto.photo_requirements[0].required, true);
    assert.equal(dto.photo_requirements.filter((item: { required: boolean }) => item.required).length, 1);
    const serialized = JSON.stringify(dto);
    assert.ok(!serialized.includes("tenant-secreto"), "não vaza tenant no DTO");
    assert.ok(!serialized.includes("tenant_id"), "não vaza tenant_id no DTO");
  });
});
