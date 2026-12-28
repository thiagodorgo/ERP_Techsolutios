import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const server = await createServer({root: 'frontend', server: {host: '127.0.0.1', port: 0}, configFile: false});
let browser;
try {
 await server.listen();
 browser = await chromium.launch({headless:true});
 const page = await browser.newPage();
 const offsets=[];
 await page.addInitScript(() => { localStorage.setItem('erp-techsolutions.active-context', JSON.stringify({tenantId:'test',role:'tenant_admin',permissions:[]})); });
 await page.route('**/api/v1/audit-events**', async route => {
  const url = new URL(route.request().url()); const offset=Number(url.searchParams.get('offset') || 0); const limit=Number(url.searchParams.get('limit'));
  offsets.push(offset); assert.equal(limit,50);
  const data=Array.from({length:Math.min(limit,450-offset)},(_,i)=>({id:String(offset+i),action:'test',timestamp:'2026-12-29T01:30:00Z'}));
  await route.fulfill({json:{data,...(offset+limit<450?{nextOffset:offset+limit}:{})}});
 });
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/d1-probe.html`);
 await page.waitForFunction(() => document.querySelector('#count')?.textContent === '50');
 for(let n=2;n<=9;n++) { await page.getByRole('button',{name:'more'}).click(); await page.waitForFunction(count => document.querySelector('#count')?.textContent === String(count),n*50); }
 const ids=(await page.locator('#ids').textContent()).split(','); assert.equal(new Set(ids).size,450); assert.deepEqual(offsets,[0,50,100,150,200,250,300,350,400]);
 console.log('PASS: 450 eventos únicos, oito cliques, offsets 0..400');
} finally { if(browser) await browser.close(); await server.close(); }
