import { formatDocumentBr, normalizeDigits } from "../../../../lib/mascaras-br";
import { BranchLetterhead, TERMO_TEXT_FILL } from "../../../registry/branches/components/BranchLetterhead";
import { ExitSheet, SheetRect, SheetText } from "../../processes/components/documents/AutorizacaoTransporteDocument";
import { TermoParagraphText, joinParts, paragraphEnd, placeParagraph, type TermoParagraph } from "../../processes/components/documents/termoTexto";
import { termLongDate, termStreet } from "../auction-document.adapter";
import type { AuctionCommitmentTerm } from "../auction-document.types";

// B-LEG-M06-06 (06b) — a folha do TERMO DE COMPROMISSO do arrematante. O sistema velho rege o MOLDE (D-DONO-0512-
// IMPRESSOS-IGUAL-LEGADO: A4 em pt, y = linha de base, cinza 40, mesmos campos na mesma ordem); o português é corrigido
// e o texto corrido sai justificado (decisão do dono de 16/12). Componente PURO: só o retrato gravado no ato.

/** Corpo 10 com o passo padrão do jsPDF (1,15). */
const BODY = { size: 10, step: 11.5 } as const;
const BODY_WIDTH_PT = 520;
const CENTER_X = 275;

/** Cada parágrafo na posição do molde; nome ou endereço comprido empurra o que vem abaixo, sem sobrepor. */
function layout(texts: readonly (readonly [y: number, text: string])[]): readonly TermoParagraph[] {
  let previousEnd = 0;
  return texts.map(([y, text]) => {
    const paragraph = placeParagraph(text, Math.max(y, previousEnd + 2 * BODY.step), BODY, BODY_WIDTH_PT);
    previousEnd = paragraphEnd(paragraph);
    return paragraph;
  });
}

export function AuctionCommitmentTermDocument({ term, logoUrl }: { readonly term: AuctionCommitmentTerm; readonly logoUrl: string | null }) {
  const { signer, vehicle, yard, byProxy, signedAt, timeZone, legalName, matrixDocument, address, phone, email } = term.snapshot;
  const document = formatDocumentBr(signer.document);
  const identification = normalizeDigits(signer.document).length === 14 ? `inscrito(a) no CNPJ nº\u00a0${document}` : `portador(a) do CPF nº\u00a0${document}`;
  const transferTo = byProxy ? "o nome do Outorgante" : "meu nome";
  const plate = vehicle.plate ? `, de placa ${vehicle.plate}` : "";
  const [identity, awareness, liability, duty, closing] = layout([
    [
      170,
      `Eu, ${signer.name}, ${identification}, residente na ${joinParts(termStreet(signer), signer.district)}, na cidade de ` +
        `${signer.city}-${signer.state}, venho, por meio deste termo, declarar e assumir o compromisso de não utilizar o veículo de ` +
        `marca ${vehicle.brand}, modelo ${vehicle.model}${plate}, antes de proceder à devida transferência dele para ${transferTo}.`,
    ],
    [
      230,
      `Declaro estar ciente da necessidade legal de transferir a propriedade do veículo para ${transferTo} dentro do prazo ` +
        "estabelecido pela legislação vigente e reconheço que o uso do veículo antes da transferência constitui infração passível " +
        "de sanções legais.",
    ],
    [
      280,
      "Assumo, portanto, a responsabilidade integral pelo veículo mencionado, incluindo quaisquer eventuais penalidades " +
        "decorrentes do uso indevido antes da transferência de propriedade.",
    ],
    [
      320,
      `Comprometo-me a realizar todos os trâmites necessários para a transferência do veículo para ${transferTo} no prazo ` +
        "estabelecido por lei, sob pena de arcar com todas as consequências legais advindas do não cumprimento deste compromisso.",
    ],
    [370, "Por fim, declaro estar ciente das consequências legais caso venha a descumprir este termo de compromisso."],
  ]);
  const dateY = Math.max(420, paragraphEnd(closing) + 50);
  const signatureY = dateY + 60;

  return (
    <ExitSheet kind="leilao-compromisso">
      <g data-grupo="cabecalho">
        <BranchLetterhead state={{ status: "idle" }} variant="termo" resolved={{ legalName, document: matrixDocument, address, phone, email, logoUrl }} />
      </g>
      <g data-grupo="titulo">
        <SheetRect forma="titulo" x={30} y={95} width={540} height={20} />
        <SheetText campo="titulo" x={220} y={110} size={12} bold>
          TERMO DE COMPROMISSO
        </SheetText>
      </g>
      <g data-grupo="declaracoes">
        <TermoParagraphText campo="identificacao" paragraph={identity} />
        <TermoParagraphText campo="ciencia" paragraph={awareness} />
        <TermoParagraphText campo="responsabilidade" paragraph={liability} />
        <TermoParagraphText campo="compromisso" paragraph={duty} />
        <TermoParagraphText campo="encerramento" paragraph={closing} />
      </g>
      <g data-grupo="assinatura" fontSize={BODY.size} fill={TERMO_TEXT_FILL}>
        <text x={550} y={dateY} textAnchor="end" data-campo="local_data">
          {`${yard.city}-${yard.state}, ${termLongDate(signedAt, timeZone)}.`}
        </text>
        <text x={CENTER_X} y={signatureY} textAnchor="middle" data-campo="assinatura">
          ________________________________________
        </text>
        <text x={CENTER_X} y={signatureY + 10} textAnchor="middle" data-campo="assinante_nome">
          {signer.name}
        </text>
        <text x={CENTER_X} y={signatureY + 20} textAnchor="middle" data-campo="assinante_documento">
          {document}
        </text>
      </g>
    </ExitSheet>
  );
}
