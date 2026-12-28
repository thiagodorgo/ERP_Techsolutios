// B-OPERADOR-VE-DEBITOS-LIBERACAO, T-04 — nenhuma outra rota do aplicativo se abre: todas, antes e depois da concessão.
// Fatia 4 de 5. Arranjo e percurso em helpers/operador-ve-debitos-db.ts; a união das fatias é provada em b-operador-ve-debitos-fatias.test.ts.
import test from "node:test";

import { connectionString, registrarFatiaDoPercurso } from "./helpers/operador-ve-debitos-db.js";

if (!connectionString) {
  test("B-OPERADOR-VE-DEBITOS db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  registrarFatiaDoPercurso(3);
}
