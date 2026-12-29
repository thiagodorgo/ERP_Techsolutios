import assert from 'node:assert/strict';
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { test, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '../src/database/pg-connection.js';
import { createOrgWithUser } from './helpers/auth-identity-fixture.js';
import { FinancialCashSessionService } from '../src/modules/financial-cash-sessions/financial-cash-session.service.js';
import { CashOutPaymentService } from '../src/modules/financial-cash-sessions/cash-out-payment.service.js';
import { PrismaCashOutPaymentUow, PrismaFinancialCashSessionUow } from '../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js';
import { FinancialEntryService } from '../src/modules/financial-entries/financial-entry.service.js';
import { RlsPrismaFinancialEntryRepository, RlsPrismaAccountReader, RlsPrismaFinancialYardAccess } from '../src/modules/financial-entries/financial-entry-prisma.repository.js';
import { RlsPrismaFinancialPeriodCloseRepository } from '../src/modules/financial-titles/financial-title-prisma.repository.js';
import { PrismaFinancialUnitOfWork } from '../src/modules/financial-uow/financial-uow-prisma.js';

const db = createPrismaClient(process.env.DATABASE_URL!);
after(async () => db.$disconnect());
test('não torna negativa a gaveta ao estornar entrada depois de saída paga', {timeout:120_000}, async () => {
  const slug = `gaveta-${randomUUID()}`;
  const org = await createOrgWithUser(db,{name:'Operador',slug,email:`${slug}@example.test`,password:'SenhaForte#123',roleKey:'tenant_admin'});
  const account = await db.financialAccount.create({data:{tenant_id:org.tenantId,name:'Caixa'}});
  const yard = await db.yard.create({data:{tenant_id:org.tenantId, branch_id: await insertFilialSql(db, org.tenantId),name:'Pátio',address:'Endereço',financial_account_id:account.id}});
  await db.userAccessScope.create({data:{tenant_id:org.tenantId,user_id:org.userId,scope_type:'YARD',yard_id:yard.id,created_by:org.userId,updated_by:org.userId}});
  const session = await db.financialCashSession.create({data:{tenant_id:org.tenantId,yard_id:yard.id,account_id:account.id,opening_amount:0,opened_by:org.userId}});
  const actor={tenantId:org.tenantId,userId:org.userId,roles:[],permissions:[]};
  const financial = new FinancialEntryService(new RlsPrismaFinancialEntryRepository(db),new RlsPrismaFinancialPeriodCloseRepository(db),new RlsPrismaAccountReader(db),async()=>{throw Error('não é título');},async()=>new PrismaFinancialUnitOfWork(db),async()=>({findActiveByLinkedEntry:async()=>undefined}),{yardAccess:new RlsPrismaFinancialYardAccess(db)});
  const incoming=await financial.create(actor,{account_id:account.id,yard_id:yard.id,direction:'in',amount:50,payment_method:'cash'});
  const cashout = new CashOutPaymentService(new PrismaCashOutPaymentUow(db));
  const paid = await cashout.register(actor,session.id,{kind:'withdrawal',amount:'50.00',destination:'Banco',responsible_name:'Pessoa',client_action_id:randomUUID()});
  assert.equal(paid.status,'paid');
  const uow=new PrismaFinancialCashSessionUow(db);
  const before=await uow.run(org.tenantId,ctx=>ctx.sumCashMovements(org.tenantId,session.id));
  console.log('ANTES estorno inflow=',String(before.inflowCents),'outflow=',String(before.outflowCents),'caixa=',String(before.inflowCents-before.outflowCents));
  await assert.rejects(financial.reverse(actor,incoming.id,{reason:'Correção'}), (e:any) => e.statusCode === 409 && /saldo/i.test(e.message));
  const afterTotals=await uow.run(org.tenantId,ctx=>ctx.sumCashMovements(org.tenantId,session.id));
  assert.deepEqual(afterTotals,before);
  await assert.rejects(financial.delete(actor, incoming.id), (e:any) => e.statusCode === 409 && /saldo/i.test(e.message));
  assert.equal((await db.financialEntry.findUniqueOrThrow({ where: { id: incoming.id } })).deleted_at, null);
  assert.equal(await db.financialEntry.count({where:{tenant_id:org.tenantId,reversal_of:incoming.id}}),0);
});

test('estorno financeiro atualiza estado da saída e fechamento confere', {timeout:120_000}, async () => {
  const slug=`cancel-${randomUUID()}`;
  const org=await createOrgWithUser(db,{name:'Operador',slug,email:`${slug}@example.test`,password:'SenhaForte#123',roleKey:'tenant_admin'});
  const account=await db.financialAccount.create({data:{tenant_id:org.tenantId,name:'Caixa'}});
  const yard=await db.yard.create({data:{tenant_id:org.tenantId, branch_id: await insertFilialSql(db, org.tenantId),name:'Pátio',address:'Endereço',financial_account_id:account.id}});
  await db.userAccessScope.create({data:{tenant_id:org.tenantId,user_id:org.userId,scope_type:'YARD',yard_id:yard.id,created_by:org.userId,updated_by:org.userId}});
  const session=await db.financialCashSession.create({data:{tenant_id:org.tenantId,yard_id:yard.id,account_id:account.id,opening_amount:100,opened_by:org.userId}});
  const actor={tenantId:org.tenantId,userId:org.userId,roles:[],permissions:[]};
  const real=new PrismaCashOutPaymentUow(db); const cashout=new CashOutPaymentService(real);
  const paid=await cashout.register(actor,session.id,{kind:'withdrawal',amount:'12.34',destination:'Banco',responsible_name:'Pessoa',client_action_id:randomUUID()});
  assert.equal(paid.status,'paid'); assert.ok(paid.entryId);
  const failing={run:async(tenant:string,work:any)=>real.run(tenant,tx=>work({...tx,markCashOutReversed:async(...args:any[])=>{await (tx.markCashOutReversed as any)(...args);throw Error('falha após duas escritas');}}))};
  await assert.rejects(new CashOutPaymentService(failing as any).reverse(actor,paid.id,{reason:'Correção'}),/falha após duas escritas/);
  let row=await db.cashOutRequest.findUniqueOrThrow({where:{id:paid.id}}); let counters=await db.financialEntry.count({where:{tenant_id:org.tenantId,reversal_of:paid.entryId}});
  console.log('ROLLBACK status=',row.status,'contrapartidas=',counters); assert.equal(row.status,'paid'); assert.equal(counters,0);
  const financial=new FinancialEntryService(new RlsPrismaFinancialEntryRepository(db),new RlsPrismaFinancialPeriodCloseRepository(db),new RlsPrismaAccountReader(db),async()=>{throw Error('não é título');},async()=>new PrismaFinancialUnitOfWork(db),async()=>({findActiveByLinkedEntry:async()=>undefined}),{yardAccess:new RlsPrismaFinancialYardAccess(db)});
  const beforeRow = row;
  const beforeEntry = await db.financialEntry.findUniqueOrThrow({where:{id:paid.entryId}});
  await assert.rejects(financial.delete(actor,paid.entryId), (e:any) => e.statusCode === 409 && /caixa/i.test(e.message));
  await assert.rejects(financial.reverse(actor,paid.entryId,{reason:'Correção'}), (e:any) => e.statusCode === 409 && /caixa/i.test(e.message));
  row=await db.cashOutRequest.findUniqueOrThrow({where:{id:paid.id}});
  assert.deepEqual(row,beforeRow);
  assert.deepEqual(await db.financialEntry.findUniqueOrThrow({where:{id:paid.entryId}}),beforeEntry);
  assert.equal(await db.financialEntry.count({where:{tenant_id:org.tenantId,reversal_of:paid.entryId}}),0);
  assert.equal((await cashout.reverse(actor,paid.id,{reason:'Correção'})).status,'cancelled');
});


test('corrida entre saída e estorno de entrada não deixa gaveta negativa', { timeout: 120_000 }, async () => {
  const slug = `race-${randomUUID()}`;
  const org = await createOrgWithUser(db, { name: 'Operador', slug, email: `${slug}@example.test`, password: 'SenhaForte#123', roleKey: 'tenant_admin' });
  const account = await db.financialAccount.create({ data: { tenant_id: org.tenantId, name: 'Caixa' } });
  const yard = await db.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(db, org.tenantId), name: 'Pátio', address: 'Endereço', financial_account_id: account.id } });
  await db.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: 'YARD', yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const session = await db.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id, opening_amount: 0, opened_by: org.userId } });
  const actor = { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] };
  const finUow = new PrismaFinancialUnitOfWork(db);
  const makeFinancial = (resolve: any) => new FinancialEntryService(new RlsPrismaFinancialEntryRepository(db), new RlsPrismaFinancialPeriodCloseRepository(db), new RlsPrismaAccountReader(db), async () => { throw Error('não é título'); }, resolve, async () => ({ findActiveByLinkedEntry: async () => undefined }), { yardAccess: new RlsPrismaFinancialYardAccess(db) });
  const incoming = await makeFinancial(async () => finUow).create(actor, { account_id: account.id, yard_id: yard.id, direction: 'in', amount: 50, payment_method: 'cash' });
  let arrived = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => { release = resolve; });
  const barrier = async () => { if (++arrived === 2) release(); await both; };
  const cashUow = new PrismaCashOutPaymentUow(db);
  const cash = new CashOutPaymentService({ run: (tenant, work) => cashUow.run(tenant, (tx) => work({
    ...tx, findOpenForUpdate: async (...args) => { await barrier(); return tx.findOpenForUpdate(...args); },
  })) });
  const financial = makeFinancial(async () => ({ run: (tenant: string, work: any) => finUow.run(tenant, (tx) => work({
    ...tx, entries: new Proxy(tx.entries, { get(target, key, receiver) {
      if (key === 'create') return async (...args: Parameters<typeof target.create>) => { await barrier(); return target.create(...args); };
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    } }),
  })) }));
  const results = await Promise.allSettled([
    cash.register(actor, session.id, { kind: 'withdrawal', amount: '50.00', destination: 'Banco', responsible_name: 'Pessoa', client_action_id: randomUUID() }),
    financial.reverse(actor, incoming.id, { reason: 'Correção' }),
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  const rejected = results.find((item): item is PromiseRejectedResult => item.status === 'rejected');
  assert.ok(rejected && ['cash_out_insufficient_drawer', 'cash_drawer_insufficient'].includes(rejected.reason.reason));
  const totals = await new PrismaFinancialCashSessionUow(db).run(org.tenantId, (ctx) => ctx.sumCashMovements(org.tenantId, session.id));
  assert.equal(totals.inflowCents - totals.outflowCents, 0n);
});
