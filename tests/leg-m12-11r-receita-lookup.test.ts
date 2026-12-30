import assert from "node:assert/strict";
import test from "node:test";
import { lookupReceita, receitaConfig } from "../src/modules/branches/branch-receita.js";

const cnpj = "11222333000181";
const consumerKey = "chave-sintetica-do-cofre";
const consumerSecret = "segredo-sintetico-do-cofre";
const accessToken = "token-sintetico-temporario";
const baseUrl = "https://serpro.example.invalid/consulta-cnpj-df/v2";
const tokenUrl = "https://serpro.example.invalid/token";
const secret = async () => ({ consumerKey, consumerSecret });
const signal = () => AbortSignal.timeout(1000);
const raw = () => ({
  ni: cnpj, nomeEmpresarial: "Empresa sintética", nomeFantasia: "Fantasia sintética",
  situacaoCadastral: { codigo: "02", data: "2026-12-01", motivo: "SEM MOTIVO" },
  endereco: { tipoLogradouro: "RUA", logradouro: "EXEMPLO", numero: "10", complemento: "SALA 1", bairro: "CENTRO", cep: "01000000", municipio: { codigo: "7107", descricao: "CIDADE SINTÉTICA" }, uf: "SP" },
  cnaePrincipal: { codigo: "5223100", descricao: "Estacionamento" },
  socios: [{ cpf: "dado pessoal descartado", nome: "Não publicar" }], capitalSocial: "Não publicar",
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test("T-R7-porta: composição exige flag explícita e leitor do cofre, sem consultar na construção", async () => {
  let requests = 0;
  const fetchImpl = async () => { requests++; throw new Error("rede não deveria ser usada"); };
  const env = { SERPRO_CNPJ_ENABLED: "true", SERPRO_CNPJ_BASE_URL: baseUrl, SERPRO_CNPJ_TOKEN_URL: tokenUrl };
  const configured = receitaConfig(env, { readSecret: secret, fetchImpl });
  assert.equal(configured.cnpjProvider?.ready, true, "o provedor Serpro deve compor a porta própria");
  for (const flag of [undefined, "false", "1", "TRUE"]) {
    const disabled = receitaConfig({ ...env, SERPRO_CNPJ_ENABLED: flag }, { readSecret: secret, fetchImpl });
    assert.equal(disabled.cnpjProvider?.ready ?? false, false);
    const response = await lookupReceita({ tenantId: "sintetico", userId: "sintetico" }, cnpj, disabled);
    assert.equal(response.status, 503);
  }
  assert.equal(receitaConfig(env).cnpjProvider?.ready ?? false, false, "ambiente sozinho não fornece segredo");
  assert.equal(requests, 0);
});

test("T-R1-porta/T-R9/T-R11: OAuth e Básica Serpro, só projeção antes de devolver ao serviço", async () => {
  const { SerproCnpjProvider } = await import("../src/modules/branches/branch-receita.provider.js");
  for (const status of [200, 206]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret,
      fetchImpl: async (input, init) => {
        calls.push({ url: String(input), init: init ?? {} });
        return calls.length === 1 ? json(200, { access_token: accessToken, token_type: "Bearer", expires_in: 3600 }) : json(status, raw());
      },
    });
    const answer = await provider.lookup(cnpj, signal());
    assert.equal(answer.status, status);
    assert.equal(answer.billed, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.url, tokenUrl);
    assert.equal(calls[0]!.init.method, "POST");
    assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), `Basic ${Buffer.from(`${consumerKey}:${consumerSecret}`).toString("base64")}`);
    assert.equal(calls[0]!.init.body, "grant_type=client_credentials");
    assert.equal(calls[1]!.url, `${baseUrl}/basica/${cnpj}`);
    assert.equal(calls[1]!.init.method, "GET");
    assert.equal(new Headers(calls[1]!.init.headers).get("authorization"), `Bearer ${accessToken}`);
    assert.ok(calls.every(({ init }) => init.redirect === "error" && init.signal instanceof AbortSignal));
    assert.deepEqual(answer.result, {
      cnpj, legalName: "Empresa sintética", tradeName: "Fantasia sintética",
      address: { street: "RUA EXEMPLO", number: "10", complement: "SALA 1", district: "CENTRO", postalCode: "01000000", city: "CIDADE SINTÉTICA", state: "SP", ibgeCode: null },
      primaryCnae: { code: "5223100", description: "Estacionamento" },
      situation: { status: "ATIVA", statusDate: "2026-12-01" },
    });
    const serialized = JSON.stringify(answer);
    for (const value of [consumerKey, consumerSecret, accessToken, "socios", "cpf", "capitalSocial", "Não publicar", "7107"]) assert.equal(serialized.includes(value), false);
  }
});

test("T-R2-porta/T-R3-porta: 404 consumido e falhas não bilhetadas, sem retransmitir texto externo", async () => {
  const { SerproCnpjProvider } = await import("../src/modules/branches/branch-receita.provider.js");
  for (const status of [400, 401, 403, 404, 429, 500, 502, 503, 504]) {
    let calls = 0;
    const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret,
      fetchImpl: async () => ++calls === 1 ? json(200, { access_token: accessToken, expires_in: 3600, token_type: "Bearer" }) : json(status, { message: consumerSecret }),
    });
    assert.deepEqual(await provider.lookup(cnpj, signal()), { status: status === 404 ? 404 : 503, billed: status === 404 });
    assert.equal(calls, 2, "não repetir uma consulta paga automaticamente");
  }
});

test("T-R7-porta: sem segredo, endereço válido ou CNPJ válido não há transporte", async () => {
  const { SerproCnpjProvider } = await import("../src/modules/branches/branch-receita.provider.js");
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error(consumerSecret); };
  for (const override of [
    { enabled: false }, { readSecret: undefined }, { readSecret: async () => null },
    { readSecret: async () => { throw new Error(consumerSecret); } },
    { readSecret: async () => ({ consumerKey: "", consumerSecret }) },
    { baseUrl: "http://serpro.example.invalid" }, { tokenUrl: "invalid" },
  ]) {
    const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret, fetchImpl, ...override });
    assert.deepEqual(await provider.lookup(cnpj, signal()), { status: 503, billed: false });
  }
  const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret, fetchImpl });
  assert.deepEqual(await provider.lookup("00000000000000", signal()), { status: 503, billed: false });
  assert.equal(calls, 0);
});

test("T-R9-porta: resposta paga ilegível, de outro CNPJ ou contendo segredo não chega à persistência", async () => {
  const { SerproCnpjProvider } = await import("../src/modules/branches/branch-receita.provider.js");
  for (const payload of [null, [], { ...raw(), ni: "01020304000183" }, { ...raw(), nomeFantasia: consumerSecret },
    { ...raw(), situacaoCadastral: { codigo: "02", data: "2026-02-30" } }]) {
    let calls = 0;
    const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret,
      fetchImpl: async () => ++calls === 1 ? json(200, { access_token: accessToken, expires_in: 3600, token_type: "Bearer" }) : json(200, payload),
    });
    assert.deepEqual(await provider.lookup(cnpj, signal()), { status: 503, billed: true });
  }
});

test("T-R3-porta: falha de leitura e cancelamento usam resposta fixa sem segredo", async () => {
  const { SerproCnpjProvider } = await import("../src/modules/branches/branch-receita.provider.js");
  const aborted = AbortSignal.abort();
  let calls = 0;
  const provider = new SerproCnpjProvider({ enabled: true, baseUrl, tokenUrl, readSecret: secret,
    fetchImpl: async () => { calls++; throw new Error(consumerSecret); },
  });
  assert.deepEqual(await provider.lookup(cnpj, aborted), { status: 503, billed: false });
  assert.equal(calls, 0);
  assert.deepEqual(await provider.lookup(cnpj, signal()), { status: 503, billed: false });
  assert.equal(calls, 1);
});

test("T-R7-config: teto do contrato não ultrapassa 50 e não fica abaixo de 10 na configuração pública", () => {
  assert.equal(receitaConfig({}).limit, 10);
  assert.equal(receitaConfig({ SERPRO_CNPJ_MONTHLY_LIMIT: "50" }).limit, 50);
  for (const value of ["0", "9", "51", "100000", "10.5", "inválido", ""]) {
    assert.equal(Number.isNaN(receitaConfig({ SERPRO_CNPJ_MONTHLY_LIMIT: value }).limit), true, value);
  }
});
