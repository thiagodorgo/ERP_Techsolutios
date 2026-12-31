import assert from "node:assert/strict";
import test from "node:test";

// Book 07 D1: a credencial usa o remetente de e-mail do produto (antes, uma entrega sempre desligada).
test("CRED-LINK com ses e endereço do portal o envio sai pelo remetente do produto", async () => {
  Object.assign(process.env, {
    EMAIL_DELIVERY_PROVIDER: "ses",
    EMAIL_FROM_ADDRESS: "nao-responda@example.org",
    EMAIL_LINK_BASE_URL: "https://erp.example.org",
    AUTHORITY_PORTAL_PUBLIC_URL: "https://portal.example.org",
  });
  const { createMemoryAuthorityCredentialService } = await import("../src/modules/authority/authority-credential.service.js");
  const service = createMemoryAuthorityCredentialService() as unknown as {
    options: { accessLinks: { issueAndSend(credential: unknown, by: string): Promise<{ delivery: string }> } };
  };
  // Credencial que não está no repositório: o link não é emitido ("failed") e nada vai à rede. Desligado seria "unavailable".
  const result = await service.options.accessLinks.issueAndSend({ tenantId: "t", id: "c", agentEmail: "agente@example.org" }, "u");
  assert.equal(result.delivery, "failed");
});
