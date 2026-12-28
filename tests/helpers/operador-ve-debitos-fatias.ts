// O percurso de todas as rotas do Operador de pátio repartido em fatias, cada uma num arquivo
// `b-operador-ve-debitos-rotas-fatia-<n>-db.test.ts`. `b-operador-ve-debitos-fatias.test.ts` prova que a união é a lista inteira.
import assert from "node:assert/strict";

import { percorrerApp } from "./route-walk.js";

export const FATIAS = 5;

// As cinco leituras de débito que o bloco abre e os itens da entrada, que o dono deu ao operador (B-J5-PERM-OPERADOR,
// D-DONO-2012-J5PERM-E-TREM). Escrita à mão: rota nova fora daqui deixa o T-04 vermelho.
export const OPENED = [
  "GET /api/v1/impound-processes/:processId/charge-comments",
  "GET /api/v1/impound-processes/:processId/charges",
  "GET /api/v1/impound-processes/:processId/charges/statement",
  "GET /api/v1/impound-processes/:processId/entry-charge-options",
  "GET /api/v1/impound-processes/:processId/entry-charges",
  "GET /api/v1/impound-processes/entry-charge-preview",
  "POST /api/v1/impound-processes/:processId/entry-charges",
];

/** As rotas do percurso. As de sessão (entrar, sair, trocar senha) não têm permissão de perfil e derrubariam a própria sessão do teste. */
export function rotasDoPercurso(app: unknown) {
  const { rotas, semCaminho } = percorrerApp(app);
  assert.deepEqual(semCaminho, []);
  return rotas.filter((route) => route.path.startsWith("/api/v1/") && !route.path.startsWith("/api/v1/auth/"));
}

/** Fatia `index` (0 a FATIAS-1): uma rota em cada FATIAS, para espalhar os roteadores por igual. */
export function fatiaDasRotas<T>(routes: readonly T[], index: number): T[] {
  assert.ok(Number.isInteger(index) && index >= 0 && index < FATIAS, `fatia inexistente: ${index}`);
  return routes.filter((_, position) => position % FATIAS === index);
}
