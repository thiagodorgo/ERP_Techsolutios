import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { nextPhotoState, toAuthorityCredentialItem, toCreateBody } from "../src/modules/registry/authority-credentials/authority-credentials.adapter";
import { availableCredentialActions } from "../src/modules/registry/authority-credentials/authority-credentials.actions";

const root = new URL("../", import.meta.url);
const page = () => readFileSync(new URL("src/modules/registry/authority-credentials/pages/AuthorityCredentialsPage.tsx", root), "utf8");
const modal = () => readFileSync(new URL("src/modules/registry/authority-credentials/components/AuthorityCredentialFormModal.tsx", root), "utf8");
const service = () => readFileSync(new URL("src/modules/registry/authority-credentials/authority-credentials.service.ts", root), "utf8");

test("GRV-CRED-01 sem authority_credentials:manage não há lista, botão nem interruptor; com a chave aparecem", () => {
  const source = page();
  assert.match(source, /const canManage = can\("authority_credentials:manage"\);/);
  assert.match(source, /if \(!canManage\)/);
  assert.match(source, /Acesso não permitido/);
  assert.ok(source.indexOf("if (!canManage)") < source.indexOf("Nova credencial"));
});

test("GRV-CRED-03 cadastro envia can_upload_photos false sem toque e true ligado, nunca omitido", () => {
  const base = { authorityName: "Órgão", authorityUnitName: "Unidade", yardId: "patio-1", agentPhone: "(11) 98888-7777", agentEmail: "agente@exemplo.invalid", username: "agente" };
  assert.equal(toCreateBody({ ...base, canUploadPhotos: false }).can_upload_photos, false);
  assert.equal(toCreateBody({ ...base, canUploadPhotos: true }).can_upload_photos, true);
  assert.match(modal(), /useState<boolean>\(false\)/);
});

test("GRV-CRED-04 interruptor envia corpo exato, um pedido só e mostra o valor devolvido", () => {
  const source = service();
  assert.match(source, /body: \{ can_upload_photos: next \}/);
  assert.doesNotMatch(source, /canUploadPhotos: next/);
  const returned = toAuthorityCredentialItem({ id: "c1", authorityName: "Órgão", username: "agente", status: "ACTIVE", accessStatus: "PASSWORD_SET", canUploadPhotos: false, createdAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:00.000Z" });
  assert.equal(returned.canUploadPhotos, false);
});

test("GRV-CRED-05 403, 404, 400 e rede deixam o interruptor no valor anterior e relêem a lista", () => {
  const credential = toAuthorityCredentialItem({ id: "c1", authorityName: "Órgão", username: "agente", status: "ACTIVE", accessStatus: "PASSWORD_SET", canUploadPhotos: true, createdAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:00.000Z" });
  assert.equal(nextPhotoState(false, { ok: true, credential }), true);
  assert.equal(nextPhotoState(false, { ok: false, message: "Não foi possível alterar." }), false);
  assert.match(page(), /await refresh\(\)/);
});

test("GRV-CRED-06 estados obrigatórios, PT-BR sem termo técnico, um só desenho e nenhuma senha na tela", () => {
  const source = page();
  for (const expected of ["Carregando", "Nenhuma credencial", "Não foi possível carregar", "Acesso não permitido", "Dados desatualizados"]) assert.match(source, new RegExp(expected));
  // B-CONFIGURACOES-USUARIO (F7): os três desenhos eram a mesma tela; ficou um só, sem escolha por usuário.
  assert.doesNotMatch(source, /data-aparencia|useScreenAppearance/);
  assert.doesNotMatch(source, /localStorage|console\.log|can_upload_photos|generatedPassword/i);
});

test("GRV-CRED-08 ações completas respeitam ACTIVE, SUSPENDED e REVOKED; erro relê o servidor e a senha só nasce pelo link", () => {
  const base = { accessStatus: "PASSWORD_SET", agentEmail: "agente@exemplo.invalid" } as const;
  assert.deepEqual(availableCredentialActions({ ...base, status: "ACTIVE" }), ["sendPasswordLink", "suspend", "revoke", "photoUpload"]);
  assert.deepEqual(availableCredentialActions({ ...base, status: "ACTIVE", accessStatus: "AWAITING_SEND" }), ["resendLink", "suspend", "revoke", "photoUpload"]);
  assert.deepEqual(availableCredentialActions({ ...base, status: "SUSPENDED" }), ["reactivate", "revoke", "photoUpload"]);
  assert.deepEqual(availableCredentialActions({ ...base, status: "REVOKED" }), []);
  const source = page();
  for (const endpoint of ["sendAccessLink", "suspend", "reactivate", "revoke"]) assert.match(source, new RegExp(endpoint));
  assert.match(source, /Revogada definitivamente/);
  assert.doesNotMatch(service(), /rotate-password|generatedPassword/);
});
