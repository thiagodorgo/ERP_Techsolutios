// B-NFSE-NACIONAL · T-NAC-01 (F0) — contrato nacional v1.02 valida DPS, NFS-e e eventos:
// namespaces/envelopes/erros/limites, sempre fail-closed. Vermelho-controle M-NAC-01:
// rebaixar `CONTRACT_VERSION` ou aceitar namespace/versão desconhecidos mata este teste.
//
// Nenhuma rede real: o único socket aberto é o falso local (`127.0.0.1`), e o teste confere isso.
import assert from "node:assert/strict";
import test from "node:test";

import {
  CONTRACT_VERSION,
  NATIONAL_ACCESS_KEY_LENGTH,
  NATIONAL_ERROR_CODES,
  NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY,
  NFS_E_NATIONAL_V102_NAMESPACE,
  NationalContractError,
  assertPayloadWithinLimit,
  assertSupportedContractDocument,
  assertValidAccessKey,
  assertValidDpsIdentifier,
  readContractVersion,
  sanitizeRejection,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";

import {
  FIXTURE_ACCESS_KEY_V102,
  FIXTURE_DPS_V102,
  FIXTURE_EVENT_REQUEST_V102,
  FIXTURE_NFSE_V102,
  eventEnvelopeV102,
  startNfseNationalFake,
} from "./helpers/fake-providers/nfse-national.js";

function drift(versao: string, ns: string): string {
  return FIXTURE_DPS_V102.replace(NFS_E_NATIONAL_V102_NAMESPACE, ns).replace(`versao="${CONTRACT_VERSION}"`, `versao="${versao}"`);
}

function kindOf(error: unknown): string {
  return error instanceof NationalContractError ? error.kind : String(error);
}

test("[CA-01] contrato nacional v1.02 valida DPS NFS-e e eventos", async (t) => {
  await t.test("aceita os três documentos v1.02 (DPS, NFS-e, evento)", () => {
    assert.equal(readContractVersion(FIXTURE_DPS_V102), CONTRACT_VERSION);
    assert.equal(readContractVersion(FIXTURE_NFSE_V102), CONTRACT_VERSION);
    assert.equal(readContractVersion(FIXTURE_EVENT_REQUEST_V102), CONTRACT_VERSION);
    assert.doesNotThrow(() => assertSupportedContractDocument(FIXTURE_DPS_V102));
    assert.doesNotThrow(() => assertSupportedContractDocument(FIXTURE_NFSE_V102));
    assert.doesNotThrow(() => assertSupportedContractDocument(FIXTURE_EVENT_REQUEST_V102));
  });

  await t.test("falha fechado para versão 1.01 e versão desconhecida", () => {
    assert.throws(
      () => assertSupportedContractDocument(drift("1.01", NFS_E_NATIONAL_V102_NAMESPACE)),
      (e) => kindOf(e) === "unsupported_version",
    );
    assert.throws(
      () => assertSupportedContractDocument(drift("1.03", NFS_E_NATIONAL_V102_NAMESPACE)),
      (e) => kindOf(e) === "unsupported_version",
    );
    // versão ausente também falha fechado (ausência não é aceita)
    assert.throws(
      () => assertSupportedContractDocument(FIXTURE_DPS_V102.replace(` versao="${CONTRACT_VERSION}"`, "")),
      (e) => kindOf(e) === "unsupported_version",
    );
  });

  await t.test("falha fechado para namespace desconhecido", () => {
    assert.throws(
      () => assertSupportedContractDocument(drift(CONTRACT_VERSION, "http://sefin.nfse.gov.br/v1.01/xsd")),
      (e) => kindOf(e) === "unknown_namespace",
    );
  });

  await t.test("recusa DTD/entidade externa antes de qualquer leitura", () => {
    const withDoctype = `<!DOCTYPE nota SYSTEM "file:///etc/passwd">${FIXTURE_DPS_V102}`;
    assert.throws(() => assertSupportedContractDocument(withDoctype), (e) => kindOf(e) === "prohibited_xml");
  });

  await t.test("chave de acesso: exatos 50 caracteres alfanuméricos", () => {
    assert.equal(FIXTURE_ACCESS_KEY_V102.length, NATIONAL_ACCESS_KEY_LENGTH);
    assert.doesNotThrow(() => assertValidAccessKey(FIXTURE_ACCESS_KEY_V102));
    assert.throws(() => assertValidAccessKey("curta"), (e) => kindOf(e) === "invalid_access_key");
    assert.throws(
      () => assertValidAccessKey(`a${"0".repeat(NATIONAL_ACCESS_KEY_LENGTH)}`), // 51
      (e) => kindOf(e) === "invalid_access_key",
    );
    assert.throws(
      () => assertValidAccessKey("0".repeat(NATIONAL_ACCESS_KEY_LENGTH - 1)), // 49
      (e) => kindOf(e) === "invalid_access_key",
    );
  });

  await t.test("identificador DPS: composição obrigatória município/tipo/inscrição/série/número", () => {
    const ok = {
      municipalityCode: "9999999",
      registrationType: "cnpj" as const,
      registration: "11111111000191",
      series: "1",
      number: "1",
    };
    assert.doesNotThrow(() => assertValidDpsIdentifier(ok));
    assert.throws(
      () => assertValidDpsIdentifier({ ...ok, number: "" }),
      (e) => kindOf(e) === "malformed_dps_identifier",
    );
    assert.throws(
      () => assertValidDpsIdentifier({ ...ok, registrationType: "naipe" as never }),
      (e) => kindOf(e) === "malformed_dps_identifier",
    );
    assert.throws(
      () => assertValidDpsIdentifier({ ...ok, municipalityCode: "ABC" }),
      (e) => kindOf(e) === "malformed_dps_identifier",
    );
  });

  await t.test("limite de corpo: excesso é recusado", () => {
    assert.doesNotThrow(() => assertPayloadWithinLimit(FIXTURE_DPS_V102));
    const huge = `<?xml version="1.0"?><Dps xmlns="${NFS_E_NATIONAL_V102_NAMESPACE}" versao="${CONTRACT_VERSION}">${"x".repeat(
      1_000_001,
    )}</Dps>`;
    assert.throws(() => assertPayloadWithinLimit(huge), (e) => kindOf(e) === "payload_too_large");
  });

  await t.test("erros: catálogo por nome e rejeição saneada sem XML cru", () => {
    assert.ok(NATIONAL_ERROR_CODES.includes(NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY));
    const raw = "<Detalhes>corpo bruto de rejeição <Segredo>CHAVE</Segredo></Detalhes>";
    const safe = sanitizeRejection(raw);
    assert.ok(!safe.includes("<"));
    assert.ok(safe.length <= 500);
  });

  await t.test("evento usa envelope JSON com o XML fiscal (plano §3)", () => {
    const parsed = JSON.parse(eventEnvelopeV102()) as { xml?: unknown };
    assert.equal(typeof parsed.xml, "string");
    assert.doesNotThrow(() => assertSupportedContractDocument(parsed.xml as string));
  });

  await t.test("emissor falso: loopback, emite/rejeita/não-aderente sem tocar rede real", async () => {
    const fake = await startNfseNationalFake();
    try {
      assert.ok(fake.baseUrl.startsWith("http://127.0.0.1:"), "falso só em loopback");

      const emitted = await fetch(`${fake.baseUrl}/nfse`, {
        method: "POST",
        headers: { "content-type": "application/xml" },
        body: FIXTURE_DPS_V102,
      });
      assert.equal(emitted.status, 200);
      const emittedBody = (await emitted.json()) as { accessKey?: unknown };
      assert.equal((emittedBody.accessKey as string).length, NATIONAL_ACCESS_KEY_LENGTH);

      const lookup = await fetch(`${fake.baseUrl}/dps/dps-1`);
      assert.equal(lookup.status, 200);

      const rejected = await fetch(`${fake.baseUrl}/nfse`, {
        method: "POST",
        headers: { "content-type": "application/xml", "x-fake-scenario": "reject" },
        body: FIXTURE_DPS_V102,
      });
      assert.equal(rejected.status, 422);

      const unavailable = await fetch(`${fake.baseUrl}/nfse`, {
        method: "POST",
        headers: { "content-type": "application/xml", "x-fake-scenario": "unavailable" },
        body: FIXTURE_DPS_V102,
      });
      assert.equal(unavailable.status, 422);
      const unavailableBody = (await unavailable.json()) as { code?: unknown };
      assert.equal(unavailableBody.code, NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY);

      for (const rec of fake.recorded) {
        assert.ok(rec.path.startsWith("/"), "rota do falso é caminho local, sem host real");
      }
    } finally {
      await fake.close();
    }
  });
});