import { pdfText, writePdf } from '../fiscal/providers/national/national-danfse.template.js';
import type { buildNoticeEdictPreview } from './impound.notification-edict.service.js';

export const NOTICE_EDICT_COLUMNS = [
  'Registro de Ocorrência pelo número do DRV', 'Proprietário',
  'Agente Financeiro / Arrendatário / Credor', 'Placa', 'Chassi', 'Marca', 'Modelo', 'Cor', 'Totais',
] as const;

export function renderNoticeEdictPdf(preview: ReturnType<typeof buildNoticeEdictPreview>): Buffer {
  const pages: string[] = [];
  let page = '';
  let y = 0;
  const beginPage = () => {
    if (page) pages.push(page);
    page = pdfText(`Edital de notificação - ${preview.month}`, 14, 'F2', 36, 806);
    page += pdfText(NOTICE_EDICT_COLUMNS.join(' | '), 5, 'F2', 36, 786);
    y = 765;
  };
  const line = (value: string) => {
    for (const part of value.normalize('NFC').split(/\r\n|\r|\n/)) {
      const chars = Array.from(part);
      do {
        if (y < 50) beginPage();
        page += pdfText(chars.splice(0, 90).join(''), 9, 'F1', 36, y);
        y -= 13;
      } while (chars.length);
    }
  };
  beginPage();
  for (const item of preview.items) {
    const values = [item.occurrenceNumber, item.owner, item.creditor, item.plate, item.chassis, item.brand, item.model, item.color];
    values.forEach((value, index) => line(`${NOTICE_EDICT_COLUMNS[index]}: ${value ?? ''}`));
    line('');
  }
  line(`Totais: ${preview.totalRecords}`);
  pages.push(page);
  return writePdf(pages);
}
