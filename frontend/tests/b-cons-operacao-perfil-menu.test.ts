import assert from "node:assert/strict";
import test from "node:test";

import { roleSubtitleFor } from "../src/layouts/appSidebarNav";

// Book 03 item 1 / Book 09 D5 — o menu e Meu perfil mostram o perfil verdadeiro, não o da família do menu.
test("cada perfil da família de campo aparece com o próprio nome", () => {
  assert.equal(roleSubtitleFor(["Operador Logistico"], ["operator"]), "Operador Logístico");
  assert.equal(roleSubtitleFor(["Operador Logistico"], ["field_technician"]), "Técnico de Campo");
  assert.equal(roleSubtitleFor(["Operação de Campo"], ["field_dispatcher"]), "Operação de Campo");
});
