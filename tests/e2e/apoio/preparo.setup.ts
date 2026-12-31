import { test as setup } from "@playwright/test";

import { garantirAlcanceDaDemonstracao, garantirPatioDaDemonstracao, liberarViaturasDaDemonstracao } from "./banco.js";
import {
  DEMO_EMAIL,
  DEMO_PASSWORD,
  SESSAO_ADMIN,
  cadastrarSegundoFatorPorApi,
  entrarPelaTelaComSegundoFator,
  escolherOrganizacaoDemo,
} from "./sessao.js";

setup("prepara sessao do administrador demo", async ({ page }) => {
  await garantirPatioDaDemonstracao(DEMO_EMAIL);
  await garantirAlcanceDaDemonstracao(DEMO_EMAIL);
  await liberarViaturasDaDemonstracao(DEMO_EMAIL);
  // B-LEG-M11-05F (E3-2b): o administrador demo é obrigado ao 2º fator. O preparo cadastra o autenticador
  // pela API e guarda a chave só no estado de teste; os logins seguintes passam por MFA_REQUIRED + código.
  await cadastrarSegundoFatorPorApi(page.request, DEMO_EMAIL, DEMO_PASSWORD);
  const response = await entrarPelaTelaComSegundoFator(page, DEMO_EMAIL, DEMO_PASSWORD);
  if (response.status() !== 200) {
    throw new Error(`e2e: login de preparo respondeu ${response.status()}`);
  }
  await escolherOrganizacaoDemo(page);
  await page.context().storageState({ path: SESSAO_ADMIN });
});
