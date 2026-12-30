import { expect, test, type Page } from "@playwright/test";

import { createE2ePrisma } from "./apoio/banco.js";
import { SESSAO_ADMIN } from "./apoio/sessao.js";

// B-LEG-M01-02 — e2e dos aceites 001 e 008 da lista de Processos de custódia (PLANO/M01.md). Dado sintético, na
// organização demo: 180 veículos em pátio (placas QXZ0001…QXZ0180), 5.000 já liberados no histórico (QXR0001…QXR5000)
// e um liberado há 2 anos (QXV0008) com chassi e RENAVAM fictícios. A semeadura é idempotente: se as placas já
// existem (segunda tentativa da CI), nada é gravado de novo.

const EM_PATIO = 180;
const LIBERADOS = 5000;
const PLACA_ANTIGA = "QXV0008";
const CHASSI_ANTIGO = "9BWQXV00000000008";
const RENAVAM_ANTIGO = "90000000808";

test.use({ storageState: SESSAO_ADMIN });

test.beforeAll(async () => {
  const prisma = createE2ePrisma();
  try {
    const tenant = await prisma.tenant.findUnique({ where: { slug: "demo" }, select: { id: true } });
    if (!tenant) {
      throw new Error("Tenant demo nao encontrado. Execute npm run db:seed antes do E2E.");
    }
    const admin = await prisma.user.findUnique({
      where: { tenant_id_email: { tenant_id: tenant.id, email: "admin.demo@example.com" } },
      select: { id: true },
    });
    if (!admin) {
      throw new Error("Administrador demo nao encontrado. Execute npm run db:seed antes do E2E.");
    }
    const semeados = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM impound_processes WHERE tenant_id = ${tenant.id}::uuid AND vehicle_plate LIKE 'QX%'
    `;
    if (semeados[0].n !== 0 && semeados[0].n !== EM_PATIO + LIBERADOS + 1) {
      throw new Error(`e2e: semeadura parcial da lista de processos (${semeados[0].n} linhas QX%)`);
    }

    if (semeados[0].n === 0) await prisma.$transaction(async (tx) => {
      const perfis = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil E2E Lista de Processos', 'PUBLIC_AGREEMENT') RETURNING id
      `;
      const perfil = perfis[0].id;
      await tx.$executeRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, vehicle_unidentified, status, entered_at)
        SELECT ${tenant.id}::uuid, ${perfil}::uuid, 'Autoridade E2E', 'QXZ' || lpad(g::text, 4, '0'), 'Fabricante E2E', 'Modelo ' || (g % 7), 'Prata', false, 'ACTIVE_CUSTODY', now() - (g || ' hours')::interval
          FROM generate_series(1, ${EM_PATIO}) AS g
      `;
      await tx.$executeRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_brand, vehicle_model, vehicle_unidentified, status, entered_at)
        SELECT ${tenant.id}::uuid, ${perfil}::uuid, 'Autoridade E2E', 'QXR' || lpad(g::text, 4, '0'), 'Fabricante E2E', 'Modelo Liberado', false, 'RELEASED', now() - interval '400 days'
          FROM generate_series(1, ${LIBERADOS}) AS g
      `;
      const antigos = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_chassis, vehicle_renavam, vehicle_brand, vehicle_model, vehicle_unidentified, status, entered_at)
        VALUES (${tenant.id}::uuid, ${perfil}::uuid, 'Autoridade E2E', ${PLACA_ANTIGA}, ${CHASSI_ANTIGO}, ${RENAVAM_ANTIGO}, 'Fabricante E2E', 'Modelo Antigo', false, 'RELEASED', now() - interval '760 days')
        RETURNING id
      `;
      await tx.$executeRaw`
        INSERT INTO impound_releases (tenant_id, process_id, status, released_at, settled_total)
        VALUES (${tenant.id}::uuid, ${antigos[0].id}::uuid, 'COMPLETED', now() - interval '730 days', 0)
      `;
    });

    const perfil = await prisma.jurisdictionProfile.findFirst({
      where: { tenant_id: tenant.id, name: "Perfil E2E Lista de Processos" },
      select: { id: true },
    });
    if (!perfil) throw new Error("Perfil E2E da lista de processos nao encontrado.");
    await prisma.userAccessScope.createMany({
      data: [{ tenant_id: tenant.id, user_id: admin.id, scope_type: "AUTHORITY", jurisdiction_profile_id: perfil.id, created_by: admin.id, updated_by: admin.id }],
      skipDuplicates: true,
    });
  } finally {
    await prisma.$disconnect();
  }
});

// A linha não tem ação (D-PADRAO-BLOCOS-CLICAVEIS): "Abrir ficha do processo" fica no detalhe que a linha abre logo abaixo.
async function abrirFichaPelaLinha(page: Page, placa: string) {
  const linha = page.locator("tr[data-row-key]", { hasText: placa }).first();
  await expect(linha.getByRole("link")).toHaveCount(0);
  await expect(linha.getByRole("button")).toHaveCount(0);
  if ((await linha.getAttribute("aria-expanded")) !== "true") await linha.click();
  await expect(linha).toHaveAttribute("aria-expanded", "true");
  await expect(linha.locator("xpath=following-sibling::tr[1]").getByRole("link", { name: "Abrir ficha do processo" })).toBeVisible();
}

async function buscar(page: Page, termo: string) {
  const resposta = page.waitForResponse(
    (response) => response.url().includes("/api/v1/impound-processes?") && new URL(response.url()).searchParams.get("search") === termo,
  );
  await page.getByRole("button", { name: "Buscar ou ir para…" }).click();
  await page.getByRole("combobox", { name: "Buscar destino" }).fill(termo);
  expect((await resposta).status()).toBe(200);
}

test("aceite 001 — a fila Em pátio mostra o estoque inteiro (180) com o total do servidor, paginado no servidor", async ({ page }) => {
  await page.goto("/patios/processos?fila=em-patio&q=QXZ");
  await expect(page.getByRole("heading", { level: 1, name: "Processos", exact: true })).toBeVisible();

  await expect(page.getByText(`${EM_PATIO} registro(s)`)).toBeVisible();
  await expect(page.getByText(`1–20 de ${EM_PATIO}`)).toBeVisible();
  for (const coluna of ["Fabricante", "Modelo", "Situação", "Entrada"]) {
    await expect(page.getByRole("columnheader", { name: coluna })).toBeVisible();
  }
  await abrirFichaPelaLinha(page, "QXZ");

  // A página 2 é pedida AO SERVIDOR (offset), não recortada de uma janela carregada.
  const segunda = page.waitForRequest((request) => request.url().includes("/api/v1/impound-processes?") && new URL(request.url()).searchParams.get("offset") === "20");
  await page.getByRole("button", { name: "Próxima página" }).click();
  await segunda;
  await expect(page.getByText(`21–40 de ${EM_PATIO}`)).toBeVisible();
});

test("aceite 008 — veículo liberado há 2 anos é achado no servidor pelo chassi e pelo RENAVAM, com o total", async ({ page }) => {
  await page.goto("/patios/processos");
  await expect(page.getByRole("heading", { level: 1, name: "Processos", exact: true })).toBeVisible();

  for (const termo of [CHASSI_ANTIGO, RENAVAM_ANTIGO]) {
    await buscar(page, termo);
    const resultado = page.getByRole("option", { name: new RegExp(PLACA_ANTIGA, "i") });
    await expect(resultado).toHaveCount(1);
    await page.getByRole("combobox", { name: "Buscar destino" }).focus();
    await resultado.click();
    await expect(page.getByRole("heading", { level: 1, name: `${PLACA_ANTIGA} Liberado`, exact: true })).toBeVisible();
    await page.goto("/patios/processos");
  }
});
