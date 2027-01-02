import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, novaUnidade, pedir, pessoa, type MundoTriagem } from './helpers/triagem-mundo.js';
import { gravarAlcance, type Pessoa } from './helpers/work-order-yard.js';
import { requestJson } from './helpers/auth-identity-fixture.js';
process.env.CORE_SAAS_PERSISTENCE = 'prisma'; process.env.LOG_LEVEL = 'silent'; process.env.JWT_SECRET ||= 'dev-only-change-me';
let pr: Promise<MundoTriagem> | undefined; const mundo = () => (pr ??= montarMundoTriagem(process.env.DATABASE_URL!));
after(async () => { const m = await pr?.catch(() => undefined); if (m) await desmontarMundoTriagem(m); });
const avisos = async (m: MundoTriagem, q: Pessoa) => ((await requestJson(m.h.baseUrl, '/api/v1/notifications?limit=100', { method: 'GET', headers: q.headers } as never)).body as any).data as any[];
const ops = {} as Record<'p1' | 'p2' | 'dois', Pessoa>;
const gente = async (m: MundoTriagem) => { if (!ops.p1) { ops.p1 = await pessoa(m, 'operator', { patios: [m.p1] }); ops.p2 = await pessoa(m, 'operator', { patios: [m.p2] }); ops.dois = await pessoa(m, 'operator', { patios: [m.p1, m.p2] }); } return ops; };
const cenario = async (m: MundoTriagem) => {
  const o = await gente(m); const c1 = await novaCredencial(m, m.unidade, 'ORGAO-UM'); const c2 = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, m.p2), 'ORGAO-DOIS'); const plate = novaPlaca();
  assert.equal((await pedir(m, c1, { ...COMPLETO, plate })).status, 200);
  const antes = new Date();
  assert.equal((await pedir(m, c2, { ...COMPLETO, plate, location: 'RUA-DO-P2', freeText: 'SEGREDO-P2' })).status, 200);
  const principal = (await linhasDa(m, c1))[0]!; const absorvido = (await linhasDa(m, c2))[0]!;
  return { o, c1, c2, plate, principal, absorvido, antes };
};
const desde = (l: any[], d: Date, tipo: string) => l.filter((x) => new Date(x.createdAt ?? x.created_at) >= d && x.type === tipo);

test('T1 aviso antigo depois de perder o alcance (HTTP)', async () => {
  const m = await mundo(); const q = await pessoa(m, 'operator', { patios: [m.p1] }); const c = await novaCredencial(m, m.unidade); const plate = novaPlaca();
  assert.equal((await pedir(m, c, { ...COMPLETO, plate })).status, 200); const ped = (await linhasDa(m, c))[0]!;
  const ver = async () => (await avisos(m, q)).filter((x) => JSON.stringify(x).includes(plate) || JSON.stringify(x).includes(ped.id));
  const originais = await ver(); assert.equal(originais.length, 1);
  await gravarAlcance(m.h.admin, m.org, q.userId, { patios: [m.p2] });
  assert.equal((await noConsole(m, q, 'GET', `/${ped.id}`)).status, 404);
  const depois = await ver(); console.log('T1 depois de perder:', JSON.stringify(depois.map((x) => [x.message, x.sourceId, x.actionUrl])));
  assert.equal(depois.length, 0, 'VAZOU');
  for (const action of ['read', 'archive']) {
    const r = await requestJson(m.h.baseUrl, `/api/v1/notifications/${originais[0].id}/${action}`, { method: 'POST', headers: q.headers } as never);
    const body = JSON.stringify(r.body);
    for (const segredo of [plate, ped.id, '/patios/pedidos']) assert.ok(!body.includes(segredo));
  }
});
test('T2 conteúdo do p2 no pedido do p1: quem recebe o quê (HTTP)', async () => {
  const m = await mundo(); const s = await cenario(m);
  for (const [n, q] of [['p1', s.o.p1], ['p2', s.o.p2], ['dois', s.o.dois], ['gestor', m.gestor]] as const) console.log('T2', n, JSON.stringify(desde(await avisos(m, q), s.antes, 'authority.removal_new_info').map((x) => ({ msg: x.message, src: x.sourceId, url: x.actionUrl, meta: x.metadata }))));
  const t1 = JSON.stringify(desde(await avisos(m, s.o.p1), s.antes, 'authority.removal_new_info'));
  for (const x of ['RUA-DO-P2', 'ORGAO-DOIS', s.absorvido.id, m.p2]) assert.ok(!t1.includes(x), `p1 recebeu ${x}`);
  for (const x of [s.plate, s.principal.id, '/patios/pedidos']) assert.ok(t1.includes(x), `p1 enxerga o pedido e ficou sem ${x}`);
  const t2 = JSON.stringify(desde(await avisos(m, s.o.p2), s.antes, 'authority.removal_new_info')); assert.ok(!t2.includes(s.principal.id)); assert.ok(!t2.includes(m.p1));
  const d2 = await noConsole(m, s.o.p2, 'GET', `/${s.absorvido.id}`); assert.deepEqual([d2.status, d2.body.data.mergedIntoId], [200, null]);
  for (const st of ['?limit=100', '?status=CANCELLED&limit=100']) { const l = await noConsole(m, s.o.p2, 'GET', st); console.log('T2 lista p2', st, l.status, JSON.stringify(l.body).includes(s.absorvido.id)); assert.ok(!JSON.stringify(l.body).includes(s.principal.id)); }
});
test('T2b quem PODE ver o conteúdo continua vendo (HTTP)', async () => {
  const m = await mundo(); const s = await cenario(m);
  const ve = async (q: Pessoa) => JSON.stringify(desde(await avisos(m, q), s.antes, 'authority.removal_new_info')).includes(s.plate);
  const r = { p2: await ve(s.o.p2), dois: await ve(s.o.dois), gestor: await ve(m.gestor) }; console.log('T2b', r); assert.deepEqual(r, { p2: true, dois: true, gestor: true });
});
test('T2c aviso gravado antes desta versão (sem metadado) segue visível a quem alcança', async () => {
  const m = await mundo(); const o = await gente(m); const c = await novaCredencial(m, m.unidade); const plate = novaPlaca(); await pedir(m, c, { ...COMPLETO, plate }); const ped = (await linhasDa(m, c))[0]!;
  await m.h.admin.notification.updateMany({ where: { tenant_id: m.org, source_id: ped.id }, data: { metadata: {} } });
  const v = (await avisos(m, o.p1)).some((x) => x.message.includes(plate)); console.log('T2c', v); assert.ok(v);
});
test('T3 tirar o pátio', async () => {
  const m = await mundo(); const o = await gente(m); const c = await novaCredencial(m, m.unidade); await pedir(m, c, { ...COMPLETO, plate: novaPlaca() }); const id = (await linhasDa(m, c))[0]!.id;
  const antes = await linha(m, id); const aud = () => m.h.admin.auditLog.count({ where: { tenant_id: m.org, entity_id: id } }); const n = await aud();
  for (const q of [o.p1, o.dois]) { const r = await noConsole(m, q, 'PATCH', `/${id}/triage`, { expectedUpdatedAt: antes.updated_at.toISOString(), yardId: null, city: 'X', plate: novaPlaca() }); assert.equal(r.status, 403); }
  const fora = await noConsole(m, o.p2, 'PATCH', `/${id}/triage`, { expectedUpdatedAt: antes.updated_at.toISOString(), yardId: null }); assert.equal(fora.status, 404);
  assert.deepEqual(await linha(m, id), antes); assert.equal(await aud(), n);
  const ok = await noConsole(m, m.gestor, 'PATCH', `/${id}/triage`, { expectedUpdatedAt: antes.updated_at.toISOString(), yardId: null }); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal((await linha(m, id)).yard_id, null);
});
test('T4 sinal de novidade', async () => {
  const m = await mundo(); const s = await cenario(m); const sinal = async () => (await linha(m, s.principal.id)).new_info_at !== null;
  const d = await noConsole(m, s.o.p1, 'GET', `/${s.principal.id}`); assert.equal(d.status, 200); for (const x of ['SEGREDO-P2', 'RUA-DO-P2', 'ORGAO-DOIS', m.p2]) assert.ok(!JSON.stringify(d.body).includes(x), x);
  assert.ok(await sinal()); const l = await linha(m, s.principal.id);
  await noConsole(m, s.o.p1, 'PATCH', `/${s.principal.id}/triage`, { expectedUpdatedAt: l.updated_at.toISOString(), city: 'Cidade' }); assert.ok(await sinal(), 'salvar sem ler preserva o sinal');
  const s2 = await cenario(m); await noConsole(m, s2.o.dois, 'GET', `/${s2.principal.id}`); assert.equal((await linha(m, s2.principal.id)).new_info_at, null);
});
test('T5 pedido do policial entra sempre', async () => {
  const m = await mundo(); await gente(m);
  const nome = `j26_falha_${randomUUID().replaceAll('-', '')}`;
  await m.h.admin.$executeRawUnsafe(`CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'j26'; END $$`);
  try {
    await m.h.admin.$executeRawUnsafe(`CREATE TRIGGER ${nome} BEFORE INSERT ON notifications FOR EACH ROW WHEN (NEW.tenant_id = '${m.org}'::uuid) EXECUTE FUNCTION ${nome}()`);
    const c = await novaCredencial(m, m.unidade); const plate = novaPlaca();
    assert.equal((await pedir(m, c, { ...COMPLETO, plate })).status, 200);
    assert.equal((await pedir(m, c, { ...COMPLETO, plate, freeText: 'mais' })).status, 200);
    const l = (await linhasDa(m, c))[0]!;
    assert.equal(l.joined_entries.length, 1);
  } finally {
    try {
      await m.h.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${nome} ON notifications`);
    } finally {
      await m.h.admin.$executeRawUnsafe(`DROP FUNCTION ${nome}()`);
    }
  }
  // F13 (credential_unit_not_null): unidade sem pátio padrão no lugar de "sem unidade". Resultado esperado pelo
  // código: parseRemovalRequest só recusa corpo que não é record (400); fora isso o pedido entra sempre (200,
  // received, não juntado — credencial nova) e a linha fica gravada (propriedade do T5).
  const semPatio = await novaUnidade(m.h.admin, m.org, null);
  for (const [u, corpo] of [[semPatio, { plate: novaPlaca() }], [semPatio, { freeText: 'sem nada' }], [m.unidade, {}]] as const) {
    const k = await novaCredencial(m, u); const r = await pedir(m, k, corpo);
    assert.deepEqual({ status: r.status, body: r.body }, { status: 200, body: { data: { received: true, joined: false } } }, `T5 ${JSON.stringify(corpo)}: ${JSON.stringify(r.body)}`);
    assert.equal((await linhasDa(m, k)).length, 1, `T5 o pedido entra: ${JSON.stringify(corpo)}`);
  }
});
test('T6 órgão sem pátio padrão, triado para o p1, manda complemento', async () => {
  const m = await mundo(); const o = await gente(m); const c = await novaCredencial(m, await novaUnidade(m.h.admin, m.org, null)); const plate = novaPlaca(); await pedir(m, c, { ...COMPLETO, plate }); const p = (await linhasDa(m, c))[0]!;
  const r = await noConsole(m, m.gestor, 'PATCH', `/${p.id}/triage`, { expectedUpdatedAt: p.updated_at.toISOString(), yardId: m.p1 }); assert.equal(r.status, 200);
  await pedir(m, c, { ...COMPLETO, plate, freeText: 'COMPLEMENTO' }); const d = await noConsole(m, o.p1, 'GET', `/${p.id}`); assert.equal(d.status, 200); assert.ok(JSON.stringify(d.body).includes('COMPLEMENTO')); assert.equal(d.body.data.joinedHiddenCount, 0);
});
