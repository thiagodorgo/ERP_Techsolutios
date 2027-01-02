import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { desmontarMundoTriagem, montarMundoTriagem, novaCredencial, novaUnidade, type MundoTriagem } from "./helpers/triagem-mundo.js";

// Fotos do pedido pelo portal web: as mesmas regras do aplicativo (autor, permissão, limite, tipo, reenvio), com a sessão do portal.
const databaseUrl = process.env.DATABASE_URL;
const ROTA = "/portal/v1/authority/removals";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOIAgAAXABdbTws1wAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AMv/Z", "base64");

if (!databaseUrl) {
  test("T-FOTDB: fotos pelo portal exigem PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = "image/jpeg,image/png";

  let storage: Promise<string> | undefined;
  const mundos: MundoTriagem[] = [];
  const montar = async () => {
    process.env.CHECKLIST_STORAGE_LOCAL_DIR = await (storage ??= mkdtemp(join(tmpdir(), "portal-fotos-")));
    const m = await montarMundoTriagem(databaseUrl);
    mundos.push(m);
    return m;
  };
  after(async () => {
    for (const m of mundos) await desmontarMundoTriagem(m);
    if (storage) await rm(await storage, { recursive: true, force: true });
  });

  /** O portal de UMA organização: a organização vem da instância, nunca do pedido. */
  async function comPortal<T>(org: string, run: (url: string) => Promise<T>): Promise<T> {
    const [{ composeRuntimeApps }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { FakeEvidenceScanner }, scanner, { env }] = await Promise.all([
      import("../src/runtime-apps.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/evidence/evidence-storage.js"), import("../src/modules/evidence/evidence-scanner.factory.js"), import("../src/config/env.js"),
    ]);
    const { resetAuthorityPortalRuntimeForTests } = await import("../src/modules/authority/authority-portal.runtime.js");
    const { resetAuthorityRemovalRuntimeForTests } = await import("../src/modules/authority/authority-removal.runtime.js");
    const alvo = env as { PORTAL_TENANT_ID: string };
    const anterior = alvo.PORTAL_TENANT_ID;
    alvo.PORTAL_TENANT_ID = org;
    resetAuthorityPortalRuntimeForTests();
    resetAuthorityRemovalRuntimeForTests();
    scanner.setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    const { portalApp } = composeRuntimeApps(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), { sessionSecret: "segredo-do-app", tenantId: org, minLatencyMs: 0 });
    const server = portalApp.listen(0);
    try {
      return await run(await getBaseUrl(server));
    } finally {
      await closeServer(server);
      scanner.resetEvidenceScannerForTests();
      resetAuthorityPortalRuntimeForTests();
      resetAuthorityRemovalRuntimeForTests();
      alvo.PORTAL_TENANT_ID = anterior;
    }
  }

  async function sessao(credentialId: string) {
    const [{ signAuthoritySession }, { env }] = await Promise.all([import("../src/modules/portal-shared/index.js"), import("../src/config/env.js")]);
    return `Bearer ${await signAuthoritySession({ credentialId }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET })}`;
  }
  async function pedido(app: string, authorization: string): Promise<string> {
    const response = await fetch(app + ROTA, { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ location: "Rua do Fato, 10" }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body.data.photoTargetRef as string;
  }
  async function foto(app: string, authorization: string, ref: string, action: string = randomUUID(), bytes: Buffer = JPEG, type = "image/jpeg") {
    const form = new FormData();
    form.append("photo_client_action_id", action);
    form.append("file", new Blob([Uint8Array.from(bytes)], { type }), "original-interno");
    const response = await fetch(`${app}${ROTA}/${ref}/photos`, { method: "POST", headers: authorization ? { authorization } : {}, body: form });
    return { status: response.status, body: await response.json() };
  }
  const anexos = async (m: MundoTriagem, ref: string) => {
    const row = await m.h.admin.authorityRemovalRequest.findFirstOrThrow({ where: { photo_target_ref: ref }, select: { id: true } });
    return m.h.admin.attachment.findMany({ where: { entity_type: "authority_removal_photo", entity_id: row.id } });
  };

  test("T-FOTDB-01 o autor envia e lê a própria foto; reenvio não duplica; quinta foto e tipo errado são recusados", async () => {
    const m = await montar();
    const autor = await sessao(await novaCredencial(m, m.unidade, undefined, true));
    await comPortal(m.org, async (app) => {
      const ref = await pedido(app, autor);
      const action = randomUUID();
      const primeira = await foto(app, autor, ref, action);
      assert.equal(primeira.status, 200, JSON.stringify(primeira.body));
      assert.equal(primeira.body.data.status, "stored");
      assert.deepEqual(await foto(app, autor, ref, action), primeira, "o reenvio devolve a mesma foto");
      assert.equal((await foto(app, autor, ref, action, PNG, "image/png")).status, 409);
      const errada = await foto(app, autor, ref, randomUUID(), Buffer.from("isto não é foto"), "image/jpeg");
      assert.ok(errada.status >= 400 && errada.status < 500, String(errada.status));
      for (let i = 0; i < 3; i += 1) assert.equal((await foto(app, autor, ref, randomUUID(), PNG, "image/png")).status, 200);
      const quinta = await foto(app, autor, ref);
      assert.deepEqual([quinta.status, quinta.body.error.code], [422, "photo_limit_reached"]);
      assert.equal((await anexos(m, ref)).length, 4);
      const lista = await fetch(`${app}${ROTA}/${ref}/photos`, { headers: { authorization: autor } });
      assert.equal(lista.status, 200);
      assert.doesNotMatch(JSON.stringify([primeira.body, await lista.json()]), /original-interno|storage|authority_removal_photo/);
    });
  });

  test("T-FOTDB-02 outra credencial, da mesma unidade ou de outra, não envia nem lê; sem sessão é 401", async () => {
    const m = await montar();
    const autor = await sessao(await novaCredencial(m, m.unidade, undefined, true));
    const colega = await sessao(await novaCredencial(m, m.unidade, undefined, true));
    const deFora = await sessao(await novaCredencial(m, await novaUnidade(m.h.admin, m.org, null), undefined, true));
    await comPortal(m.org, async (app) => {
      const ref = await pedido(app, autor);
      assert.equal((await foto(app, autor, ref)).status, 200);
      for (const outra of [colega, deFora]) {
        assert.equal((await foto(app, outra, ref)).status, 404);
        assert.equal((await fetch(`${app}${ROTA}/${ref}/photos`, { headers: { authorization: outra } })).status, 404);
      }
      assert.equal((await foto(app, "", ref)).status, 401);
      assert.equal((await foto(app, "Bearer invalida", ref)).status, 401);
      assert.equal((await foto(app, autor, randomUUID())).status, 404);
      assert.equal((await anexos(m, ref)).length, 1);
    });
  });

  test("T-FOTDB-03 credencial sem permissão de foto é 403, a tela recebe o mesmo sinal, e a mudança vale na hora", async () => {
    const m = await montar();
    // A lista de pátios, que leva o sinal, só existe para a unidade com pátio ligado no cadastro.
    await m.h.admin.authorityUnitYard.create({ data: { tenant_id: m.org, unit_id: m.unidade, yard_id: m.p1 } });
    const credencial = await novaCredencial(m, m.unidade);
    const token = await sessao(credencial);
    const podeEnviar = async (app: string) => (await (await fetch(`${app}/portal/v1/authority/yards`, { headers: { authorization: token } })).json()).data?.canUploadPhotos;
    await comPortal(m.org, async (app) => {
      const ref = await pedido(app, token);
      assert.equal(await podeEnviar(app), false);
      assert.equal((await foto(app, token, ref)).status, 403);
      await m.h.admin.authorityCredential.update({ where: { id: credencial }, data: { can_upload_photos: true } });
      assert.equal(await podeEnviar(app), true);
      assert.equal((await foto(app, token, ref)).status, 200);
      await m.h.admin.authorityCredential.update({ where: { id: credencial }, data: { status: "SUSPENDED" } });
      assert.equal((await foto(app, token, ref)).status, 401);
      assert.equal((await anexos(m, ref)).length, 1);
    });
  });

  test("T-FOTDB-04 a unidade que mudou tira o pedido do alcance da credencial, também para enviar", async () => {
    const m = await montar();
    const credencial = await novaCredencial(m, m.unidade, undefined, true);
    const token = await sessao(credencial);
    const outraUnidade = await novaUnidade(m.h.admin, m.org, null);
    await comPortal(m.org, async (app) => {
      const ref = await pedido(app, token);
      await m.h.admin.authorityCredential.update({ where: { id: credencial }, data: { authority_unit_id: outraUnidade } });
      assert.equal((await foto(app, token, ref)).status, 404);
      assert.equal((await anexos(m, ref)).length, 0);
    });
  });

  test("T-FOTDB-05 no portal de outra organização, o pedido não existe e a sessão não vale", async () => {
    const [a, b] = [await montar(), await montar()];
    const autorA = await sessao(await novaCredencial(a, a.unidade, undefined, true));
    const autorB = await sessao(await novaCredencial(b, b.unidade, undefined, true));
    const ref = await comPortal(a.org, (app) => pedido(app, autorA));
    await comPortal(b.org, async (app) => {
      assert.equal((await foto(app, autorB, ref)).status, 404);
      assert.equal((await foto(app, autorA, ref)).status, 401);
      assert.equal((await fetch(`${app}${ROTA}/${ref}/photos`, { headers: { authorization: autorB } })).status, 404);
    });
    assert.equal((await anexos(a, ref)).length, 0);
    await comPortal(a.org, async (app) => assert.equal((await foto(app, autorA, ref)).status, 200, "controle: no portal certo a foto entra"));
  });
}
