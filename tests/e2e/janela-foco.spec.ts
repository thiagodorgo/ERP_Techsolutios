import { expect, test } from "@playwright/test";

import { SESSAO_ADMIN } from "./apoio/sessao.js";

// B-JANELA-FOCO-ESCAPA — no navegador real, com a janela aberta, Tab e Shift+Tab giram dentro dela e nunca chegam ao fundo.
test.use({ storageState: SESSAO_ADMIN });

test("a tecla Tab não sai da janela aberta, nos dois sentidos", async ({ page }) => {
  await page.goto("/finance");
  await page.locator("summary", { hasText: "Mais ações" }).click();
  await page.getByRole("group", { name: "Atalhos do Financeiro" }).getByRole("button", { name: "Baixa agrupada" }).click();
  const janela = page.getByRole("dialog", { name: "Baixa agrupada" });
  await expect(janela).toBeVisible();
  await expect(janela).toHaveAttribute("aria-modal", "true");

  const focoNaJanela = () => janela.evaluate((element) => element.contains(document.activeElement));
  const paradas = await janela.locator("a[href], button, input, select, textarea, summary, [tabindex]").count();
  expect(paradas).toBeGreaterThan(0);
  for (const tecla of ["Tab", "Shift+Tab"]) {
    // Uma volta inteira e mais um passo: é na ponta que o foco escapava.
    for (let passo = 0; passo <= paradas + 1; passo += 1) {
      await page.keyboard.press(tecla);
      expect(await focoNaJanela(), `${tecla}, passo ${passo + 1}`).toBe(true);
    }
  }
});
