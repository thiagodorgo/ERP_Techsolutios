import assert from "node:assert/strict";
import test from "node:test";

// B-GRV-TELA-OPERACAO-PATIO (J1-01) — a janela do Dossiê (VehicleDossieModal) segue a MESMA régua
// da rota /patios/processos/:processId: impound:read e, para perfil do sistema antigo (legacy_*),
// uma das telas do detalhe (screen:patios.processes OU screen:patios.processDetail). Sem a
// concessão, zero leitura do detalhe e nenhuma placa na janela.

test("T-AC-DOSSIE-JANELA · sem a concessão da tela, a janela do dossiê fecha para perfil legado", async () => {
  const { canReadProcessDossie } = await import("../src/modules/patios/processes/dossie-access");

  // Sem a concessão: impound:read (e até yard:read, a porta de entrada pelo pátio) não abre o detalhe.
  assert.equal(canReadProcessDossie(["impound:read"], ["legacy_yard_operator"]), false);
  assert.equal(canReadProcessDossie(["impound:read", "yard:read"], ["legacy_unit_manager"]), false);
  assert.equal(canReadProcessDossie(["yard:read"], ["legacy_yard_operator"]), false);

  // Com a concessão: impound:read + UMA das telas do detalhe autoriza a leitura para perfil legado.
  assert.equal(canReadProcessDossie(["impound:read", "screen:patios.processDetail"], ["legacy_yard_operator"]), true);
  assert.equal(canReadProcessDossie(["impound:read", "screen:patios.processes"], ["legacy_unit_manager"]), true);

  // Perfil moderno: impound:read basta, sem exigência de tela; sem impound:read segue fechado.
  assert.equal(canReadProcessDossie(["impound:read", "yard:read"], ["Gestor Operacional"]), true);
  assert.equal(canReadProcessDossie(["yard:read"], ["Gestor Operacional"]), false);
});