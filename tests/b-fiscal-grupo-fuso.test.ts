import assert from "node:assert/strict";
import test from "node:test";

import { fiscalMembershipDay } from "../src/modules/fiscal/fiscal-prisma.repository.js";

// B-FISCAL-GRUPO-FUSO — o dia usado para conferir o vínculo de grupo é o dia civil de São Paulo, entregue como a
// meia-noite UTC daquele dia (o valor que a coluna `date` guarda). Nenhum caso lê o relógio real.
test("FUSO-0: o dia do vínculo de grupo é o dia de São Paulo, nas cinco bordas", () => {
  const casos: ReadonlyArray<readonly [string, string, string]> = [
    ["20:59 de 22/11 em São Paulo", "2026-11-22T23:59:00.000Z", "2026-11-22T00:00:00.000Z"],
    ["21:00 de 22/11 em São Paulo", "2026-11-23T00:00:00.000Z", "2026-11-22T00:00:00.000Z"],
    ["23:59 de 22/11 em São Paulo", "2026-11-23T02:59:59.999Z", "2026-11-22T00:00:00.000Z"],
    ["00:00 de 23/11 em São Paulo", "2026-11-23T03:00:00.000Z", "2026-11-23T00:00:00.000Z"],
    ["00:01 de 23/11 em São Paulo", "2026-11-23T03:01:00.000Z", "2026-11-23T00:00:00.000Z"],
  ];
  for (const [rotulo, instante, esperado] of casos) {
    assert.equal(fiscalMembershipDay(new Date(instante)).toISOString(), esperado, rotulo);
  }
});
