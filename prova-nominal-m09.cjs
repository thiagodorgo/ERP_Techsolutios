const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = process.cwd();
const lines = fs.readFileSync(path.join(root,'docs/migracao-legado/m09/rastreabilidade.csv'),'utf8').trim().split(/\r?\n/).slice(1).map(x=>x.split(';'));
const delta = [
['patio-entrada-saida-024','comprovado','tests/leg-m09-04a-removal-call-contract-db.test.ts:25'],
['patio-entrada-saida-025','comprovado','tests/leg-m09-04b-removal-queue-db.test.ts:27|frontend/tests/leg-m09-06c-dispatch-alarm.test.tsx:241'],
['patio-entrada-saida-026','pendente','tests/leg-m09-04c-dispatch-call-update-db.test.ts:11'],
['patio-entrada-saida-027','pendente','tests/leg-m09-04d-offline-replay-db.test.ts:7'],
['patio-entrada-saida-028','pendente','tests/authority-release-approval.test.ts:240'],
['patio-entrada-saida-036','comprovado','tests/b-leg-m09-05-release-reversal.test.ts:409'],
['cobranca-pagamento-024','comprovado','tests/b-leg-m09-05-release-reversal.test.ts:409'],
['E-128','pendente',''],['E-164','pendente',''],
['E-204','comprovado','tests/leg-m09-04a-removal-call-contract-db.test.ts:25'] ];
function validate([id,status,ref]) {
 assert.equal(lines.filter(r=>r[0]===id && r[5]==='pendente').length,1, id);
 if (status==='comprovado' && !process.env.MUTANT) assert.ok(ref, 'evidência ausente');
 for (const item of ref ? ref.split("|") : []) { const m=/^(.+):(\d+)$/.exec(item); assert.ok(m,'referência inválida'); const f=path.resolve(root,m[1]); assert.ok(f.startsWith(path.resolve(root)+path.sep)); assert.ok(Number(m[2])>0 && Number(m[2])<=fs.readFileSync(f,'utf8').split(/\r?\n/).length,'linha inválida'); }
}
assert.equal(lines.length,61);
delta.forEach(validate);
assert.throws(()=>validate(['E-128','comprovado','']), /evidência ausente/);
assert.throws(()=>validate(['E-128','comprovado','tests/leg-m09-07-readiness.test.ts:999999']), /linha inválida/);
console.log(`T-07A-PROVA: ${delta.length} linhas validadas; sem prova e referência inválida rejeitadas; CSV ${lines.length} linhas; propostos ${delta.filter(d=>d[1]==='comprovado').length}.`);



