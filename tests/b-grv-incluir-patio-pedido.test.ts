import assert from "node:assert/strict";
import test from "node:test";

import * as validators from "../src/modules/legacy-archive/legacy-archive-promotion.validators.js";

const profileId = "11111111-1111-4111-8111-111111111111";
const yardId = "22222222-2222-4222-8222-222222222222";
const now = new Date("2026-12-28T01:00:00Z");
const yardTimeZone = "America/Sao_Paulo";
const target = {
  profile_id: profileId,
  yard_id: yardId,
  vehicle_plate: " abc-1234 ",
  origin_authority: " Autoridade sintética ",
};
const request = {
  mode: "include_in_yard",
  screen: "yard",
  motivo: " Veículo conferido no pátio ",
  entry_date: " 1990-01-01 ",
  target,
};

test("inclusão preserva a data civil desde 1990 e normaliza os dados para aprovação", () => {
  const parsed = validators.parseLegacyIncludeInYardRequest(request, { yardTimeZone, now });
  assert.equal(parsed.mode, "include_in_yard");
  assert.equal(parsed.entryDate, "1990-01-01");
  assert.equal(parsed.motivo, "Veículo conferido no pátio");
  assert.equal(parsed.target.profileId, profileId);
  assert.equal(parsed.target.yardId, yardId);
  assert.equal(parsed.target.vehiclePlate, "ABC1234");
  assert.equal(parsed.target.originAuthority, "Autoridade sintética");
});

test("inclusão aceita hoje e recusa amanhã no fuso do pátio", () => {
  const body = { ...request, entry_date: "2026-12-28" };
  assert.equal(
    validators.parseLegacyIncludeInYardRequest({ ...body, entry_date: "2026-12-27" }, { yardTimeZone, now }).entryDate,
    "2026-12-27",
  );
  assert.equal(
    validators.parseLegacyIncludeInYardRequest(body, { yardTimeZone: "UTC", now }).entryDate,
    "2026-12-28",
  );
  assert.throws(() => validators.parseLegacyIncludeInYardRequest(body, { yardTimeZone, now }), {
    reason: "entry_date_out_of_range",
    statusCode: 422,
  });
});

test("inclusão recusa data anterior a 1990 e datas civis impossíveis", () => {
  assert.throws(
    () => validators.parseLegacyIncludeInYardRequest({ ...request, entry_date: "1989-12-31" }, { yardTimeZone, now }),
    { reason: "entry_date_out_of_range", statusCode: 422 },
  );
  for (const entry_date of ["2025-02-29", "2024-04-31", "2024-01-01T00:00:00Z", undefined]) {
    assert.throws(
      () => validators.parseLegacyIncludeInYardRequest({ ...request, entry_date }, { yardTimeZone, now }),
      { reason: "entry_date_invalid", statusCode: 422 },
    );
  }
});

test("inclusão exige motivo e pátio", () => {
  for (const motivo of ["  ", "x".repeat(1001)]) {
    assert.throws(
      () => validators.parseLegacyIncludeInYardRequest({ ...request, motivo }, { yardTimeZone, now }),
      { reason: "motivo_required" },
    );
  }
  assert.throws(
    () => validators.parseLegacyIncludeInYardRequest({ ...request, target: { ...target, yard_id: undefined } }, { yardTimeZone, now }),
    { reason: "yard_id_required" },
  );
});

test("inclusão reusa a validação do pátio, perfil, órgão e identificação da promoção", () => {
  for (const [fields, reason] of [
    [{ yard_id: "pátio inválido" }, "invalid_uuid"],
    [{ profile_id: "perfil inválido" }, "invalid_uuid"],
    [{ origin_authority: "  " }, "required_field"],
    [{ vehicle_plate: "---" }, "vehicle_identifier_required"],
    [{ vehicle_plate: undefined, vehicle_unidentified: true, unidentified_reason: "Sem placa" }, "vehicle_identifier_required"],
  ] as const) {
    assert.throws(
      () => validators.parseLegacyIncludeInYardRequest({ ...request, target: { ...target, ...fields } }, { yardTimeZone, now }),
      { reason },
    );
  }
});

test("promoção comum aceita o corpo antigo e o modo fechado explícito", () => {
  const body = { screen: "yard", motivo: request.motivo, target: { ...target, yard_id: undefined } };
  const parsed = validators.parseLegacyPromotionRequest(body);
  assert.equal(parsed.motivo, "Veículo conferido no pátio");
  assert.equal(parsed.target.yardId, undefined);
  assert.equal(parsed.target.vehiclePlate, "ABC1234");
  assert.deepEqual(validators.parseLegacyPromotionRequest({ ...body, mode: "closed_record" }), parsed);
});

test("os parsers recusam o modo do outro fluxo", () => {
  assert.throws(() => validators.parseLegacyPromotionRequest(request), { reason: "mode_invalid" });
  assert.throws(
    () => validators.parseLegacyIncludeInYardRequest({ ...request, mode: "closed_record" }, { yardTimeZone, now }),
    { reason: "mode_invalid" },
  );
});
