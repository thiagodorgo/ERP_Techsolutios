import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DELEGATED_ONLY_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import { IMPOUND_PERMISSIONS } from "../src/modules/impound/impound.routes.js";
import {
  entryDraftContentMatches,
  entryDraftRevision,
} from "../src/modules/impound/impound.intake.js";
import type {
  IntakeInspection,
  UpsertIntakeInspectionInput,
} from "../src/modules/impound/impound.intake.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";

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

  it("lista de exclusão nominal contém só a chave da 04b", () => {
    assert.deepEqual([...DELEGATED_ONLY_PERMISSIONS], ["impound:record_entry_inspection"]);
  });
});

describe("entryDraftRevision — digest determinístico do rascunho", () => {
  it("muda quando um campo editável muda", () => {
    const base = entryDraftRevision(inspectionFixture);
    const changed = entryDraftRevision({ ...inspectionFixture, observations: "nova" });
    assert.notEqual(base, changed);
  });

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
