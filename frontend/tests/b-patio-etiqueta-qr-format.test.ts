import assert from "node:assert/strict";
import test from "node:test";

import { formatQrVehicleLabel } from "../src/modules/patios/processes/qr-label/format-qr-vehicle-label";

const code = "opaque.code-signature";

test("T-04 exibe somente a placa normalizada quando disponível", () => {
  assert.equal(formatQrVehicleLabel("  abc-1234  ", code), "ABC-1234");
  assert.equal(formatQrVehicleLabel("abc1d23", code), "ABC1D23");
});

test("T-04 usa somente S/PL e dois algarismos quando a placa está ausente", () => {
  const label = formatQrVehicleLabel(null, code);

  assert.match(label, /^S\/PL [0-9]{2}$/);
  for (const absentPlate of [undefined, "", " \t\n "]) {
    assert.equal(formatQrVehicleLabel(absentPlate, code), label);
  }
  assert.equal(formatQrVehicleLabel(null, "d"), "S/PL 00");
});

test("T-04 deriva o sufixo do código completo", () => {
  const label = formatQrVehicleLabel(null, code);

  assert.notEqual(formatQrVehicleLabel(null, "Opaque.code-signature"), label);
  assert.notEqual(formatQrVehicleLabel(null, "opaque.code-signaturE"), label);
});

test("T-05 mantém o rótulo sem placa ao reimprimir em outro horário", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  const label = formatQrVehicleLabel(null, code);

  assert.equal(formatQrVehicleLabel(null, code), label);
  context.mock.timers.tick(1);
  assert.equal(formatQrVehicleLabel(null, code), label);
});
