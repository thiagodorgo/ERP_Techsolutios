import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROLE_PERMISSIONS } from '../src/modules/core-saas/permissions/catalog.js';
import { FLEET_PROFILE_DEFAULTS } from '../src/modules/core-saas/permissions/fleet-profile-policy.js';
const sql = fs.readFileSync(new URL('../prisma/migrations/20270120960100_d01_caixaop_profiles/migration.sql', import.meta.url), 'utf8');
const grantRows = () => [...sql.split('INSERT INTO d01_caixaop_grants')[1]!.split(';')[0]!.matchAll(/\('([^']+)', '([^']+)'\)/g)].map(m => [m[1]!,m[2]!] as const);
test('AJ-01 migração do pacote concede os novos padrões da Frota e só pares do catálogo', () => {
 const rows=grantRows();
 for(const [role,keys] of Object.entries(FLEET_PROFILE_DEFAULTS)) for(const key of keys) {
  assert.ok(rows.some(([r,p])=>r===role && p===key), `${role}|${key} ausente da migração`);
 }
 for(const [role,key] of rows) assert.ok((ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes(key), `${role}|${key} excede o catálogo`);
});
test('AJ-02 revogações de Frota são explícitas e somente nos papéis globais', () => {
 for(const [role,keys] of Object.entries({legacy_yard_operator:['provider_vehicles:read','tow_drivers:read','screen:registry.providerVehicles','screen:registry.guincheiros'], operator:['fuel_logs:read','damages:create'], inventory:['yard:read','suppliers:read']})) {
  const statements=sql.split(';').filter(s=>s.includes('DELETE FROM role_permissions') && s.includes(`r.key = '${role}'`));
  for(const key of keys) assert.ok(statements.some(s=>s.includes(`'${key}'`) && s.includes('r.tenant_id IS NULL')), `${role}|${key} sem revogação global`);
 }
});
