import assert from "node:assert/strict";
import test from "node:test";

import {
  canAuthorizeLegacyArchiveInclusionApproval,
  type LegacyArchiveInclusionApprovalFacts,
} from "../src/modules/legacy-archive/legacy-archive-inclusion-approval.js";

const soleAdminApproval = {
  mode: "include_in_yard",
  requesterUserId: "admin-a",
  approverUserId: "admin-a",
  activeOrganizationAdminIds: new Set(["admin-a"]),
  requesterEligible: true,
  approverInScope: true,
  reason: "Veículo confirmado no pátio",
  approvalWithinDeadline: true,
  approvalIntegrityVerified: true,
  approvalUnused: true,
  photoInspectionRequiredBeforeCustody: true,
  auditTrailRequired: true,
} satisfies LegacyArchiveInclusionApprovalFacts;

const twoAdminApproval = {
  ...soleAdminApproval,
  activeOrganizationAdminIds: new Set(["admin-a", "admin-b"]),
  approverUserId: "admin-b",
} satisfies LegacyArchiveInclusionApprovalFacts;

test("F6: recusa autoaprovação sem administrador ativo", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval({
    ...soleAdminApproval,
    activeOrganizationAdminIds: new Set(),
  }), false);
});

test("F6: permite autoaprovação do único administrador ativo e elegível", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval(soleAdminApproval), true);
});

test("F6: recusa autoaprovação com dois administradores ativos", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval({
    ...twoAdminApproval,
    approverUserId: soleAdminApproval.requesterUserId,
  }), false);
});

test("F6: permite que outro administrador ativo e no alcance aprove", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval(twoAdminApproval), true);
});

test("F6: recusa aprovação do administrador desativado", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval({
    ...twoAdminApproval,
    activeOrganizationAdminIds: new Set(["admin-a"]),
  }), false);
});

test("F6: recusa autoaprovação do administrador desativado com outro ativo", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval({
    ...soleAdminApproval,
    activeOrganizationAdminIds: new Set(["admin-b"]),
  }), false);
});

test("F6: recusa o próprio ato no modo de promoção comum", () => {
  assert.equal(canAuthorizeLegacyArchiveInclusionApproval({
    ...soleAdminApproval,
    mode: "closed_record",
  }), false);
});

const invalidFacts: ReadonlyArray<readonly [string, Partial<LegacyArchiveInclusionApprovalFacts>]> = [
  ["solicitante inelegível", { requesterEligible: false }],
  ["aprovador fora do alcance", { approverInScope: false }],
  ["motivo em branco", { reason: " \t\n" }],
  ["prazo vencido", { approvalWithinDeadline: false }],
  ["integridade da aprovação inválida", { approvalIntegrityVerified: false }],
  ["aprovação já usada", { approvalUnused: false }],
  ["vistoria com fotos dispensada para a custódia", { photoInspectionRequiredBeforeCustody: false }],
  ["trilha de auditoria dispensada", { auditTrailRequired: false }],
];

for (const [label, facts] of invalidFacts) {
  test(`F6: recusa ${label} com aprovador único ou distinto`, () => {
    assert.equal(canAuthorizeLegacyArchiveInclusionApproval({ ...soleAdminApproval, ...facts }), false);
    assert.equal(canAuthorizeLegacyArchiveInclusionApproval({ ...twoAdminApproval, ...facts }), false);
  });
}
