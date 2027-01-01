import { randomUUID } from "node:crypto";
import { expect, test, type APIResponse, type Page } from "@playwright/test";

import { authSessionStorageKey } from "../../frontend/src/modules/auth/auth.storage.js";
import { generateTotp } from "../../src/modules/auth/services/account-security.crypto.js";
import { hashPassword } from "../../src/modules/auth/services/password.service.js";
import { cpfDeTeste } from "../helpers/cpf-de-teste.js";
import { createE2ePrisma } from "./apoio/banco.js";
import { SESSAO_ADMIN } from "./apoio/sessao.js";

// B-ARNES-E2E-ONDA1 — as jornadas da Onda 1 de ponta a ponta: o administrador da organização demo percorre cada uma com a
// sessão real, contra a API e o banco reais. O que ainda não existe na organização demo (veículo em custódia, documento da
// autoridade, conta, prestador) é semeado; todo ATO da jornada passa pela rota que a tela usa, e o resultado é relido.
// Nenhum pátio novo nasce aqui: as outras telas do e2e contam com o pátio único da organização demo.

const apiPort = process.env.E2E_API_PORT ?? "3442";
const apiBaseUrl = process.env.E2E_API_BASE_URL ?? `http://127.0.0.1:${apiPort}/api/v1`;

type Corpo = Record<string, unknown>;
type Metodo = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

test.use({ storageState: SESSAO_ADMIN });

/** Executa a semeadura com uma conexão própria e devolve só o que a jornada usa. */
async function comBanco<T>(semear: (prisma: ReturnType<typeof createE2ePrisma>, tenantId: string) => Promise<T>): Promise<T> {
  const prisma = createE2ePrisma();
  try {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: "demo" }, select: { id: true } });
    return await semear(prisma, tenant.id);
  } finally {
    await prisma.$disconnect();
  }
}

/** Abre a tela com a sessão do preparo e devolve a chamada autenticada da mesma pessoa. */
async function entrarNaTela(page: Page, caminho: string) {
  await page.goto(caminho);
  const token = await page.evaluate((key) => {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as { accessToken: string }).accessToken : null;
  }, authSessionStorageKey);
  expect(Boolean(token), "sessão autenticada do preparo E2E").toBe(true);
  const pedir = (metodo: Metodo, rota: string, data?: Corpo): Promise<APIResponse> =>
    page.request.fetch(`${apiBaseUrl}${rota}`, { method: metodo, headers: { Authorization: `Bearer ${token}` }, data });
  /** Exige o status e devolve o `data` da resposta; na divergência, o corpo da recusa aparece no relatório. */
  const exigir = async (status: number, metodo: Metodo, rota: string, data?: Corpo) => {
    const resposta = await pedir(metodo, rota, data);
    const texto = await resposta.text();
    expect(resposta.status(), `${metodo} ${rota}: ${texto.slice(0, 400)}`).toBe(status);
    return texto ? JSON.parse(texto).data : undefined;
  };
  /** Exige a recusa pelo motivo, não só pelo status. */
  const recusar = async (status: number, motivo: string, metodo: Metodo, rota: string, data?: Corpo) => {
    const resposta = await pedir(metodo, rota, data);
    const corpo = await resposta.json() as { error?: { reason?: string } };
    expect([resposta.status(), corpo.error?.reason], `${metodo} ${rota}`).toEqual([status, motivo]);
  };
  return { exigir, recusar };
}

const naTela = (page: Page, texto: string) => page.getByText(texto).filter({ visible: true }).first();

function placaNova(): string {
  const digitos = String(Number.parseInt(randomUUID().slice(0, 8), 16)).padStart(10, "0");
  return `JR${"ABCDEFGHIJ"[Number(digitos[9])]}${digitos.slice(2, 3)}${"ABCDEFGHIJ"[Number(digitos[8])]}${digitos.slice(4, 6)}`;
}

test("liberação por autoridade percorrida de ponta a ponta", async ({ page }) => {
  const placa = placaNova();
  const { processId, documentId } = await test.step("Prepara o veículo em custódia, a remoção em aberto e o documento da autoridade", () =>
    comBanco(async (prisma, tenantId) => {
      const yard = await prisma.yard.findFirstOrThrow({
        where: { tenant_id: tenantId, active: true }, orderBy: { created_at: "asc" }, select: { id: true, financial_account_id: true },
      });
      // A quitação só entra na conta cadastrada do pátio.
      if (yard.financial_account_id === null) {
        const conta = await prisma.financialAccount.create({
          data: { tenant_id: tenantId, name: `Conta do pátio E2E ${placa}`, kind: "bank", currency: "BRL" }, select: { id: true },
        });
        await prisma.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: conta.id, yard_id: yard.id } });
        await prisma.yard.update({ where: { id: yard.id }, data: { financial_account_id: conta.id } });
      }
      const [perfil] = await prisma.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
        VALUES (${tenantId}::uuid, ${`Convênio E2E ${placa}`}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id
      `;
      // O regime do processo é copiado do perfil pelo próprio banco, por isso a inserção direta.
      const [processo] = await prisma.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, owner_name, vehicle_unidentified, status, entered_at)
        VALUES (${tenantId}::uuid, ${perfil.id}::uuid, ${yard.id}::uuid, 'Autoridade E2E', ${placa}, 'Fabricante E2E', 'Modelo E2E', 'Prata', 'Proprietário E2E', false, 'ACTIVE_CUSTODY', now() - interval '1 hour')
        RETURNING id
      `;
      await prisma.processCharge.create({
        data: { tenant_id: tenantId, process_id: processo.id, kind: "REMOVAL", quantity: 1, unit_amount: 150, total_amount: 150, currency: "BRL" },
      });
      const documento = await prisma.attachment.create({
        data: {
          tenant_id: tenantId, entity_type: "custody_document", entity_id: processo.id, file_url: "local://documento-de-liberacao",
          status: "stored", metadata: { documentType: "oficio" },
        },
        select: { id: true },
      });
      return { processId: processo.id, documentId: documento.id };
    }));

  const { exigir, recusar } = await entrarNaTela(page, `/patios/processos?fila=em-patio&q=${placa}`);
  const processo = `/impound-processes/${processId}`;
  await test.step("Acha o veículo na lista do pátio", async () => {
    await expect(page.locator("tr[data-row-key]", { hasText: placa })).toHaveCount(1);
  });

  await test.step("Abre a liberação com quem retira", async () => {
    await exigir(201, "POST", `${processo}/release/start`, {
      recipient_name: "Quem Retira", recipient_phone: "11987654321", recipient_street: "Rua Um", recipient_number: "1",
      recipient_city: "Cidade", recipient_state: "SP",
    });
  });

  const versao = async (): Promise<string> => (await exigir(200, "GET", `${processo}/release`)).version;
  const autorizar = () =>
    exigir(200, "POST", `${processo}/release/approve`, { authority_reference: "OF-123/2026", document_id: documentId });

  await test.step("Quita a remoção pelo valor e pela conta que o balcão mostra", async () => {
    const previa = await exigir(200, "GET", `${processo}/charges/settlement-preview`);
    expect(previa).toMatchObject({ kind: "payment", amount: "150.00", currency: "BRL" });
    await exigir(200, "POST", `${processo}/charges/settle`, {
      client_action_id: randomUUID(), amount: previa.amount, account_id: previa.account.id, payment_method: "pix", occurred_at: previa.today,
    });
  });

  await test.step("Sem a autorização o veículo não sai", async () => {
    await recusar(409, "release_authority_missing", "POST", `${processo}/release/consume`, { expected_version: await versao() });
  });

  await test.step("Autoriza, desfaz a autorização e o veículo volta a não sair", async () => {
    const autorizada = await autorizar();
    expect(autorizada).toMatchObject({ status: "AUTHORIZED", authorityReference: "OF-123/2026" });
    await exigir(200, "POST", `${processo}/release/approve/undo`, {
      reason: "Ofício anexado era de outro veículo", client_action_id: randomUUID(), approved_at: autorizada.authorityApprovedAt,
    });
    await recusar(409, "release_authority_missing", "POST", `${processo}/release/consume`, { expected_version: await versao() });
  });

  await test.step("Autoriza de novo e conclui a saída", async () => {
    await autorizar();
    expect(await exigir(200, "POST", `${processo}/release/consume`, { expected_version: await versao() })).toMatchObject({ status: "COMPLETED" });
  });

  await test.step("Relê o processo liberado, a dívida quitada e a liberação concluída", async () => {
    const relido = await comBanco(async (prisma, tenantId) => ({
      processo: await prisma.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id: processId }, select: { status: true } }),
      liberacoes: await prisma.impoundRelease.findMany({ where: { tenant_id: tenantId, process_id: processId }, select: { status: true, recipient_name: true, authority_reference: true, authority_document_id: true } }),
      emAberto: await prisma.processCharge.count({ where: { tenant_id: tenantId, process_id: processId, settled_at: null } }),
    }));
    expect(relido).toEqual({ processo: { status: "RELEASED" }, liberacoes: [{ status: "COMPLETED", recipient_name: "Quem Retira", authority_reference: "OF-123/2026", authority_document_id: documentId }], emAberto: 0 });
  });
});

test("usuários, perfis e acesso percorridos de ponta a ponta", async ({ page, playwright }) => {
  const sufixo = randomUUID().slice(0, 8);
  const nome = `Pessoa E2E ${sufixo}`;
  const email = `pessoa-e2e-${sufixo}@example.com`;
  const patio = await comBanco((prisma, tenantId) =>
    prisma.yard.findFirstOrThrow({ where: { tenant_id: tenantId, active: true }, orderBy: { created_at: "asc" }, select: { id: true } }));
  const { exigir, recusar } = await entrarNaTela(page, "/users");
  // O CPF do gerador é sequencial; o deslocamento evita repetir o de uma tentativa anterior no mesmo banco.
  const cpf = await comBanco(async (prisma, tenantId) => {
    let candidato = cpfDeTeste();
    while (await prisma.user.count({ where: { tenant_id: tenantId, document_key: candidato } }) > 0) candidato = cpfDeTeste();
    return candidato;
  });
  const pessoa = { name: nome, email, cpf, roles: ["operator"] };

  await test.step("Sem dizer onde a pessoa atua, o cadastro é recusado", async () => {
    await recusar(422, "access_scope_required", "POST", "/users", pessoa);
  });

  const userId = await test.step("Cadastra a pessoa com perfil e pátio", async () => {
    const criada = await exigir(201, "POST", "/users", { ...pessoa, scopes: [{ scope_type: "YARD", resource_id: patio.id }] });
    expect(criada).toMatchObject({ name: nome, email });
    expect(JSON.stringify(criada).includes(cpf), "o CPF não volta na resposta").toBe(false);
    return criada.id as string;
  });

  await test.step("A pessoa aparece na tela de Usuários", async () => {
    await page.goto(`/users?q=${encodeURIComponent(email)}`);
    await expect(naTela(page, nome)).toBeVisible();
  });

  await test.step("Amplia o acesso do pátio para a organização e relê", async () => {
    const acesso = `/users/${userId}/access-scope`;
    expect((await exigir(200, "GET", acesso)).scopes).toEqual([{ scopeType: "YARD", resourceId: patio.id }]);
    await exigir(200, "PUT", acesso, {
      expected_scopes: [{ scope_type: "YARD", resource_id: patio.id }], scopes: [{ scope_type: "ORGANIZATION", resource_id: null }],
    });
    expect((await exigir(200, "GET", acesso)).scopes).toEqual([{ scopeType: "ORGANIZATION", resourceId: null }]);
  });

  await test.step("Troca o perfil e confere o acesso com a sessão da pessoa criada", async () => {
    await exigir(200, "PATCH", `/users/${userId}`, { roles: ["finance"], expected_roles: ["operator"] });
    // Precondição do arnês: credencial definitiva só desta pessoa. O perfil e o alcance
    // continuam sendo os gravados pelas rotas acima; a sessão nasce pelo login real.
    const password = `E2e!${randomUUID()}`;
    const credential = await hashPassword(password);
    await comBanco(async (prisma, tenantId) => {
      const updated = await prisma.localAuthCredential.updateMany({
        where: { tenant_id: tenantId, user_id: userId, email },
        data: { ...credential, must_change_password: false },
      });
      expect(updated.count).toBe(1);
    });
    const sessao = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      let login = await sessao.post(`${apiBaseUrl}/auth/login`, { data: { email, password } });
      test.info().annotations.push({ type: "e2e-login", description: email });
      if (login.status() === 401) {
        const desafio = await login.json() as { error: { code: string; challenge_token: string } };
        expect(desafio.error.code).toBe("MFA_ENROLLMENT_REQUIRED");
        const challengeToken = desafio.error.challenge_token;
        expect(challengeToken).toBeTruthy();
        const inicio = await sessao.post(`${apiBaseUrl}/auth/mfa/challenge/enroll`, { data: { challengeToken } });
        expect(inicio.status()).toBe(201);
        const { data: { secret } } = await inicio.json() as { data: { secret: string } };
        login = await sessao.post(`${apiBaseUrl}/auth/mfa/challenge/confirm`, {
          data: { challengeToken, code: generateTotp(secret).code },
        });
      }
      expect(login.status()).toBe(200);
      const { data: autenticada } = await login.json() as {
        data: { accessToken: string; user: { id: string }; permissions: string[]; must_change_password: boolean };
      };
      expect(autenticada.user.id).toBe(userId);
      expect(autenticada.must_change_password).toBe(false);
      expect(autenticada.accessToken).toBeTruthy();
      expect(autenticada.permissions).toContain("financial_accounts:read");
      const headers = { Authorization: `Bearer ${autenticada.accessToken}` };
      const contexto = await sessao.get(`${apiBaseUrl}/me`, { headers });
      expect(contexto.status()).toBe(200);
      const { data: efetivo } = await contexto.json();
      expect(efetivo).toMatchObject({
        user: { id: userId, email, status: "active" },
        roles: ["finance"], accessScope: { organizationWide: true },
      });
      expect(efetivo.permissions).toContain("financial_accounts:read");
      const contas = await sessao.get(`${apiBaseUrl}/financial-accounts`, { headers });
      expect(contas.status()).toBe(200);
      const { items } = await contas.json() as { items: unknown[] };
      expect(Array.isArray(items)).toBe(true);
    } finally {
      await sessao.dispose();
    }
  });

  await test.step("Desativa a pessoa e relê o cadastro", async () => {
    await exigir(200, "PATCH", `/users/${userId}`, { status: "inactive" });
    expect(await exigir(200, "GET", `/users/${userId}`)).toMatchObject({ id: userId, name: nome, roles: ["finance"], status: "inactive" });
  });
});

test("tabela de preços e cadastros base percorridos de ponta a ponta", async ({ page }) => {
  const sufixo = randomUUID().slice(0, 8);
  const { patio, prestador } = await comBanco(async (prisma, tenantId) => ({
    patio: await prisma.yard.findFirstOrThrow({ where: { tenant_id: tenantId, active: true }, orderBy: { created_at: "asc" }, select: { id: true } }),
    prestador: await prisma.supplier.create({ data: { tenant_id: tenantId, name: `Prestador E2E ${sufixo}` }, select: { id: true } }),
  }));
  const { exigir, recusar } = await entrarNaTela(page, "/cadastros/tabelas-valores");
  const nomeTipo = `Tipo E2E ${sufixo}`;
  const nomeTabela = `Tabela E2E ${sufixo}`;

  await test.step("Cadastra o tipo de veículo e o vê na tela", async () => {
    const tipo = await exigir(201, "POST", "/vehicle-types", { name: nomeTipo, category: "CAR" });
    expect(await exigir(200, "GET", `/vehicle-types/${tipo.id}`)).toMatchObject({ name: nomeTipo, category: "CAR" });
    await page.goto("/cadastros/tipos-veiculo");
    await expect(naTela(page, nomeTipo)).toBeVisible();
  });

  const servico = await test.step("Cadastra o serviço com preço fixo", async () => {
    const criado = await exigir(201, "POST", "/service-catalog", {
      name: `Remoção E2E ${sufixo}`, category: "custodia", service_type: "reboque", is_vehicle_service: true, pricing_mode: "fixed", base_price: "210.00",
    });
    expect(Number((await exigir(200, "GET", `/service-catalog/${criado.id}`)).basePrice)).toBe(210);
    return criado;
  });

  await test.step("Monta a tabela, dá o preço do serviço, publica e arquiva", async () => {
    const inicio = new Date(Date.now() - 86_400_000).toISOString();
    const tabela = await exigir(201, "POST", "/price-tables", { name: nomeTabela, currency: "BRL", valid_from: inicio, scope: "PUBLIC_AGREEMENT" });
    const preco = await exigir(201, "POST", "/tariffs", {
      price_table_id: tabela.id, service_catalog_id: servico.id, billing_mode: "UNIT", unit_price: "230.00", valid_from: inicio, currency: "BRL", origin: "manual",
    });
    const relido = await exigir(200, "GET", `/tariffs/${preco.id}`);
    expect(relido).toMatchObject({ priceTableId: tabela.id, serviceCatalogId: servico.id, billingMode: "UNIT", currency: "BRL" });
    expect(Number(relido.unitPrice)).toBe(230);
    await exigir(200, "PATCH", `/price-tables/${tabela.id}`, { status: "published" });
    expect(await exigir(200, "GET", `/price-tables/${tabela.id}`)).toMatchObject({ name: nomeTabela, status: "published", scope: "PUBLIC_AGREEMENT" });
    await page.goto("/cadastros/tabelas-valores");
    await expect(naTela(page, nomeTabela)).toBeVisible();
    // Arquivada no fim, a tabela não disputa preço com as outras jornadas do mesmo banco.
    await exigir(200, "PATCH", `/price-tables/${tabela.id}`, { status: "archived" });
    expect(await exigir(200, "GET", `/price-tables/${tabela.id}`)).toMatchObject({ status: "archived" });
  });

  await test.step("Cadastra a viatura, que não nasce sem pátio de base", async () => {
    const viatura = { plate: placaNova(), model: "Guincho E2E" };
    await recusar(422, "base_yard_required", "POST", "/vehicles", viatura);
    const criada = await exigir(201, "POST", "/vehicles", { ...viatura, base_yard_id: patio.id });
    expect(await exigir(200, "GET", `/vehicles/${criada.id}`)).toMatchObject({ ...viatura, baseYardId: patio.id });
  });

  await test.step("Cadastra o reboque do prestador, que não nasce sem prestador, pátio e validade", async () => {
    const reboque = { plate: placaNova(), kind: "RAMPA" };
    await recusar(422, "provider_vehicle_incomplete", "POST", "/provider-vehicles", reboque);
    const criado = await exigir(201, "POST", "/provider-vehicles", {
      ...reboque, supplier_id: prestador.id, yard_id: patio.id, authorized_until: "2030-01-15",
    });
    expect(await exigir(200, "GET", `/provider-vehicles/${criado.id}`)).toMatchObject({ ...reboque, supplierId: prestador.id, yardId: patio.id });
  });
});

test("financeiro do dia a dia percorrido de ponta a ponta", async ({ page }) => {
  const sufixo = randomUUID().slice(0, 8);
  const { patio, conta } = await comBanco(async (prisma, tenantId) => {
    const patio = await prisma.yard.findFirstOrThrow({ where: { tenant_id: tenantId, active: true }, orderBy: { created_at: "asc" }, select: { id: true } });
    const conta = await prisma.financialAccount.create({
      data: { tenant_id: tenantId, name: `Conta E2E Dia ${sufixo}`, kind: "bank", currency: "BRL" }, select: { id: true },
    });
    await prisma.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: conta.id, yard_id: patio.id } });
    return { patio, conta };
  });
  const { exigir, recusar } = await entrarNaTela(page, "/finance");
  const hoje = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const lancar = (documento: string, valor: number) => exigir(201, "POST", "/financial-titles", {
    direction: "receivable", party_type: "customer", party_name: `Cliente E2E ${sufixo}`, document: documento, description: "Serviço do dia",
    amount: valor, issue_date: hoje, due_date: hoje, account_id: conta.id, yard_id: patio.id,
  });

  const titulo = await test.step("Lança o título a receber e corrige o valor", async () => {
    const criado = await lancar(`DIA-${sufixo}-1`, 100);
    expect(criado).toMatchObject({ status: "open", amount: 100, openBalanceCents: 10_000, yardId: patio.id });
    await exigir(200, "PATCH", `/financial-titles/${criado.id}`, { amount: 120, document: `DIA-${sufixo}-1B` });
    expect(await exigir(200, "GET", `/financial-titles/${criado.id}`)).toMatchObject({ amount: 120, document: `DIA-${sufixo}-1B`, openBalanceCents: 12_000 });
    return criado;
  });
  const receber = (valor: number) => exigir(201, "POST", `/financial-titles/${titulo.id}/pay`, {
    client_action_id: randomUUID(), amount: valor, payment_method: "pix", account_id: conta.id, yard_id: patio.id,
  });

  await test.step("Recebe uma parte e depois o resto", async () => {
    await receber(50);
    expect(await exigir(200, "GET", `/financial-titles/${titulo.id}`)).toMatchObject({ paidAmount: 50, openBalanceCents: 7_000 });
    await receber(70);
    expect(await exigir(200, "GET", `/financial-titles/${titulo.id}`)).toMatchObject({ status: "paid", paidAmount: 120, openBalanceCents: 0 });
  });

  await test.step("O extrato e o saldo da conta trazem as duas entradas", async () => {
    const extrato = await exigir(200, "GET", `/financial-accounts/${conta.id}/statement`);
    expect(extrato).toMatchObject({ total: 2, closingBalanceCents: 12_000 });
    const entradas = await comBanco((prisma, tenantId) => prisma.financialEntry.findMany({
      where: { tenant_id: tenantId, account_id: conta.id, title_id: titulo.id, deleted_at: null },
      select: { amount: true, direction: true },
    }));
    expect(entradas.map((entrada) => ({ amount: Number(entrada.amount), direction: entrada.direction })))
      .toEqual(expect.arrayContaining([{ amount: 50, direction: "in" }, { amount: 70, direction: "in" }]));
    expect(entradas).toHaveLength(2);
  });

  await test.step("Título recebido não se exclui; título em aberto, sim", async () => {
    await recusar(422, "title_has_payments", "DELETE", `/financial-titles/${titulo.id}`);
    const engano = await lancar(`DIA-${sufixo}-2`, 30);
    await exigir(200, "DELETE", `/financial-titles/${engano.id}`);
    await comBanco(async (prisma, tenantId) => {
      const excluido = await prisma.financialTitle.findFirstOrThrow({ where: { tenant_id: tenantId, id: engano.id }, select: { deleted_at: true } });
      expect(excluido.deleted_at).not.toBeNull();
    });
  });
});
