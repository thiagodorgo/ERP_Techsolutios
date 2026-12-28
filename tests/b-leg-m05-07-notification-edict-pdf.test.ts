import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNoticeEdictPreview } from '../src/modules/impound/impound.notification-edict.service.js';
import { NOTICE_EDICT_COLUMNS, renderNoticeEdictPdf } from '../src/modules/impound/impound.notification-edict.pdf.js';

const row = { occurrenceNumber: 'DRV-001', owner: 'José', creditor: null, hasLien: false, plate: 'ABC1234', chassis: 'CHASSI', brand: 'Marca', model: 'Modelo', color: 'Azul' };

test('colunas do pdf seguem o legado na ordem', () => {
  assert.deepEqual(NOTICE_EDICT_COLUMNS, ['Registro de Ocorrência pelo número do DRV', 'Proprietário', 'Agente Financeiro / Arrendatário / Credor', 'Placa', 'Chassi', 'Marca', 'Modelo', 'Cor', 'Totais']);
  const pdf = renderNoticeEdictPdf(buildNoticeEdictPreview('2026-12', [row])).toString('ascii');
  assert.ok(pdf.startsWith('%PDF-'));
  assert.ok(pdf.trimEnd().endsWith('%%EOF'));
});

test('pdf preserva ordem e campos da previa e pagina', () => {
  const preview = buildNoticeEdictPreview('2026-12', Array.from({ length: 20 }, (_, i) => ({ ...row, occurrenceNumber: `DRV-${String(i).padStart(3, '0')}` })));
  const pdf = renderNoticeEdictPdf(preview).toString('ascii');
  assert.match(pdf, /\/Count [2-9]/);
  let last = -1;
  for (const item of preview.items) {
    const value = Buffer.from(`Registro de Ocorrência pelo número do DRV: ${item.occurrenceNumber}`, 'latin1').toString('hex');
    const index = pdf.indexOf(value, last + 1);
    assert.ok(index > last);
    last = index;
  }
  for (const value of ['José', 'não se aplica', 'ABC1234', 'CHASSI', 'Marca', 'Modelo', 'Azul', 'Totais: 20']) {
    assert.ok(pdf.includes(Buffer.from(value, 'latin1').toString('hex')), value);
  }
});
