import type { NationalDanfseFiscalDrawingModel } from "./national-danfse.renderer.js";

const TEMPLATE = "DANFSE-NATIONAL-1.02";
// Mesmo teto da entrega fiscal de PDF em FiscalDocumentService.fetchPdf.
const MAX_PDF_BYTES = 10_485_760;
const LEFT = 36;
const BOTTOM = 44;
const COLUMNS = 92; // Courier 9 pt: 92 × 5,4 pt cabem entre as margens A4.
const LINE_HEIGHT = 13;

type Field = readonly [label: string, value: string | null];
type Party = NationalDanfseFiscalDrawingModel["issuer"];

function partyFields(party: Party | null): Field[] {
  if (!party) return [["Identificação", "Tomador não identificado"]];
  const fields: Field[] = [
    ["Nome", party.name],
    [party.identification.type, party.identification.value],
    ["Inscrição municipal", party.municipalRegistration],
  ];
  if (party.address) {
    const { street, number, complement, neighborhood, locality } = party.address;
    fields.push(["Logradouro", [street, number, complement].filter(Boolean).join(", ")], ["Bairro", neighborhood]);
    if ("municipalityCode" in locality) {
      fields.push(["Município (IBGE)", locality.municipalityCode], ["UF", locality.state], ["CEP", locality.postalCode]);
    } else {
      fields.push(["País (código)", locality.countryCode], ["Cidade", locality.city],
        ["Estado ou região", locality.region], ["Código postal", locality.postalCode]);
    }
  }
  return fields;
}

function* wrapText(text: string) {
  for (const paragraph of text.normalize("NFC").split(/\r\n|\r|\n/)) {
    const characters = Array.from(paragraph.replace(/\t/g, " "));
    let start = 0;
    while (characters.length - start > COLUMNS) {
      const window = characters.slice(start, start + COLUMNS + 1);
      const space = window.lastIndexOf(" ");
      const count = space > 0 ? space : COLUMNS;
      yield window.slice(0, count).join("");
      start += count + (space > 0 ? 1 : 0);
    }
    yield characters.slice(start).join("");
  }
}

// Posições de 0x80 a 0x9f do WinAnsi. As posições sem glifo aparecem como NUL.
const WIN_ANSI = "€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ";

export function pdfText(text: string, size: number, font: "F1" | "F2", x: number, y: number): string {
  let needsActualText = false;
  const glyphs = Buffer.from(Array.from(text, (character) => {
    const point = character.codePointAt(0)!;
    if ((point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff)) return point;
    const index = WIN_ANSI.indexOf(character);
    if (index >= 0 && point !== 0) return 0x80 + index;
    needsActualText = true;
    return 0x3f;
  }));
  const operator = `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm <${glyphs.toString("hex")}> Tj ET\n`;
  if (!needsActualText) return operator;

  // Mantém o texto Unicode selecionável quando a fonte padrão não possui o glifo.
  const utf16be = Buffer.from(text, "utf16le").swap16().toString("hex");
  return `/Span << /ActualText <feff${utf16be}> >> BDC\n${operator}EMC\n`;
}

export function drawNationalDanfsePdf(model: NationalDanfseFiscalDrawingModel): Buffer {
  const pages: string[] = [];
  let page = "";
  let y = 0;

  function beginPage() {
    if (page) pages.push(page);
    page = "0.12 0.18 0.25 rg\n"
      + pdfText("DANFSe - Documento Auxiliar da NFS-e", 18, "F2", LEFT, 799)
      + pdfText(TEMPLATE, 9, "F1", LEFT, 781);
    if (model.cancellationMark) {
      page += "0.65 0.08 0.08 rg\n36 745 523 24 re f\n1 g\n"
        + pdfText(model.cancellationMark, 14, "F2", 47, 752);
    }
    page += "0.12 0.18 0.25 rg\n";
    y = 728;
  }

  function section(title: string, fields: readonly Field[]) {
    if (y < BOTTOM + 2 * LINE_HEIGHT) beginPage();
    page += "0.88 0.91 0.94 rg\n" + `36 ${y - 4} 523 15 re f\n0.12 0.18 0.25 rg\n`
      + pdfText(title, 10, "F2", LEFT + 4, y);
    y -= 18;
    for (const [label, value] of fields) {
      if (value === null) continue;
      for (const line of wrapText(`${label}: ${value}`)) {
        if (y < BOTTOM) beginPage();
        if (line) page += pdfText(line, 9, "F1", LEFT + 4, y);
        y -= LINE_HEIGHT;
      }
    }
    y -= 7;
  }

  beginPage();
  section("IDENTIFICAÇÃO DA NOTA", [
    ["Situação", model.status === "CANCELLED" ? "Cancelada" : "Confirmada"],
    ["Chave de acesso", model.accessKey],
    ["Número da NFS-e", model.number],
    ["Emissão", model.issuedAt],
    ["Processamento", model.processedAt],
    ["Competência", model.competenceDate],
  ]);
  section("EMITENTE", partyFields(model.issuer));
  section("TOMADOR", partyFields(model.recipient));
  section("SERVIÇO", [
    ["Descrição", model.service.description],
    ["Tributação nacional", `${model.service.nationalTaxCode} - ${model.service.nationalTaxDescription}`],
    ["Código municipal", model.service.municipalTaxCode],
    ["Local da prestação", model.service.provisionLocality],
    ["Município da prestação (IBGE)", model.service.provisionMunicipalityCode],
    ["País da prestação (código)", model.service.provisionCountryCode],
  ]);
  section("VALORES E ISS", [
    ["Valor do serviço (R$)", model.values.service],
    ["Valor líquido (R$)", model.values.net],
    ["Total retido (R$)", model.values.totalRetained],
    ["Base do ISS (R$)", model.iss.base],
    ["Alíquota do ISS (%)", model.iss.rate],
    ["Valor do ISS (R$)", model.iss.amount],
  ]);
  pages.push(page);
  return writePdf(pages);
}

export type PdfJpeg = { readonly bytes: Buffer; readonly width: number; readonly height: number };

export function writePdf(pages: readonly string[], logo?: PdfJpeg): Buffer {
  const pageIds = pages.map((_, index) => (logo ? 6 : 5) + index * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  ];
  if (logo) {
    const image = logo.bytes.toString("hex") + ">";
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height}`
        + ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${image.length} >>\nstream\n${image}\nendstream`,
    );
  }
  for (const [index, content] of pages.entries()) {
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]"
        + " /Resources << /Font << /F1 3 0 R /F2 4 0 R >>"
        + (logo ? " /XObject << /Logo 5 0 R >>" : "") + " >>"
        + ` /Contents ${pageIds[index] + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content, "ascii")} >>\nstream\n${content}endstream`,
    );
  }

  // Os objetos são ASCII, inclusive o texto fiscal representado em hexadecimal.
  const chunks = ["%PDF-1.4\n"];
  const offsets = ["0000000000 65535 f \n"];
  let bytes = chunks[0].length;
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(bytes).padStart(10, "0")} 00000 n \n`);
    const chunk = `${index + 1} 0 obj\n${object}\nendobj\n`;
    chunks.push(chunk);
    bytes += chunk.length;
    if (bytes > MAX_PDF_BYTES) throw new Error("DANFSE_PDF_TOO_LARGE");
  }
  const size = offsets.length;
  const trailer = `xref\n0 ${size}\n${offsets.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${bytes}\n%%EOF\n`;
  if (bytes + trailer.length > MAX_PDF_BYTES) throw new Error("DANFSE_PDF_TOO_LARGE");
  return Buffer.from(chunks.join("") + trailer, "ascii");
}
