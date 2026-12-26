import assert from "node:assert/strict";
import test from "node:test";
import * as validators from "../src/modules/authority/authority-credential.validators.js";

function reason(expected: string): (error: unknown) => boolean {
  return (error) => (error as { statusCode?: number; reason?: string }).statusCode === 400 && (error as { reason?: string }).reason === expected;
}

test("CRED-LINK validadores normalizam telefone e email e recusam campos antigos", () => {
  assert.equal(validators.parseAuthorityUnitName(" Unidade Norte "), "Unidade Norte");
  assert.throws(() => validators.parseAuthorityUnitName(undefined), reason("authority_unit_name_required"));
  assert.throws(() => validators.parseYardId("não é uuid"), reason("yard_id_invalid"));
  assert.equal(validators.parseRequiredAgentPhone("+55 (11) 91234-5678"), "+5511912345678");
  assert.throws(() => validators.parseRequiredAgentPhone("123"), reason("agent_phone_invalid"));
  assert.throws(() => validators.parseRequiredAgentPhone("11312345678"), reason("agent_phone_invalid"));
  assert.equal(validators.parseRequiredAgentPhone("2012345678"), "+552012345678");
  assert.equal(validators.parseRequiredAgentEmail(" Exemplo@Exemplo.org "), "exemplo@exemplo.org");
  assert.throws(() => validators.parseRequiredAgentEmail("sem-dominio@exemplo"), reason("agent_email_invalid"));
  assert.throws(() => validators.parseRequiredAgentEmail("a\u0085b@example.org"), reason("agent_email_invalid"));
  assert.throws(() => validators.parseRequiredAgentEmail("a@example\u0085.org"), reason("agent_email_invalid"));
  assert.throws(() => validators.parseRequiredAgentEmail(17), reason("agent_email_invalid"));
  assert.throws(() => validators.parseRequiredAgentPhone(17), reason("agent_phone_invalid"));
  assert.throws(() => validators.rejectLegacyCreateFields({ password: "qualquer" }), reason("password_not_allowed"));
  assert.throws(() => validators.rejectLegacyCreateFields({ authority_unit_id: null }), reason("authority_unit_id_not_allowed"));
});
