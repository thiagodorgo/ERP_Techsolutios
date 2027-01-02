import assert from "node:assert/strict";
import test from "node:test";

import { anchorBox, moveBox, rectOf, snapPoint } from "../src/components/floating-boxes/floating-boxes.geometry";

const stage = { width: 1200, height: 700 };
const size = { width: 320, height: 200 };

test("T-01 geometria: encaixe, vizinha, limite e âncora", () => {
  // Encaixa a 12 px da borda quando chega a menos de 18 px do lugar de encaixe.
  assert.deepEqual(snapPoint(25, 25, size, stage, []), { left: 12, top: 12 });
  assert.deepEqual(snapPoint(31, 31, size, stage, []), { left: 31, top: 31 });
  assert.deepEqual(snapPoint(855, 480, size, stage, []), { left: 868, top: 488 });
  // Vizinha: alinha pela esquerda e deixa vão de 8 px, por baixo e por cima.
  const other = { left: 400, top: 100, width: 320, height: 200 };
  assert.deepEqual(snapPoint(410, 315, size, stage, [other]), { left: 400, top: 308 });
  assert.deepEqual(snapPoint(410, 100, size, stage, [{ ...other, top: 310 }]), { left: 400, top: 102 });
  // Limite: nunca passa de 4 px da borda, mesmo sem encaixe.
  assert.deepEqual(moveBox({ left: -500, top: 9999, size, stage, snap: false }), { ax: "l", ay: "b", x: 4, y: 4 });
  // Âncora no lado mais perto: a caixa acompanha a borda quando o palco muda.
  const anchor = anchorBox(860, 40, size, stage);
  assert.deepEqual(anchor, { ax: "r", ay: "t", x: 20, y: 40 });
  assert.equal(rectOf(anchor, size, { width: 1600, height: 700 }).left, 1260);
});
