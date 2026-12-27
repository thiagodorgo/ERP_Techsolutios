import { BranchLetterhead, TERMO_TEXT_FILL } from "../../../../registry/branches/components/BranchLetterhead";
import type { ExitDocumentPayload } from "../../exit-documents.types";
import { ExitSheet, SheetText } from "./AutorizacaoTransporteDocument";
import { NBSP, TERMO_STEPS, TermoParagraphText, joinParts, paragraphEnd, placeParagraph, termoDate, type TermoStep } from "./termoTexto";

// B-LEG-M08-06b / B-LEG-M02-12 — a folha do Termo de Responsabilidade do condutor. O sistema velho rege o MOLDE
// (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO: A4 em pt, y = linha de base, cinza 40, mesmos campos e mesma ordem); o português é
// corrigido e o texto corrido sai justificado (decisão do dono de 16/12). O timbre é o do termo (`BranchLetterhead`
// variante "termo"). Sem pessoa (decisão do dono de 12/12): os campos do condutor ficam em BRANCO, para preencher à mão,
// e nunca recebem dado da carga.

const BODY_SIZE = 10;
/** Limite da assinatura: a linha do RG fica acima da "Observação". */
const LAST_RG_Y = 680;

function layout(statementText: string, awarenessText: string, spec: TermoStep) {
  const statement = placeParagraph(statementText, 210, spec);
  const awareness = placeParagraph(awarenessText, Math.max(310, paragraphEnd(statement) + 2 * spec.step), spec);
  const dateY = Math.max(420, paragraphEnd(awareness) + 60);
  const signatureY = Math.max(520, dateY + 70);
  return { statement, awareness, dateY, signatureY };
}

export function TermoCondutorDocument({ payload, logoUrl }: { readonly payload: ExitDocumentPayload; readonly logoUrl: string | null }) {
  const { process, print } = payload;
  const depot = joinParts(print.issuer.legalName, print.yard.name, print.yard.street, print.yard.number, print.yard.neighborhood, print.yard.city, print.yard.state);
  const statementText =
    `veículo (marca/modelo) ${process.vehicleBrand} ${process.vehicleModel}, de cor ${process.vehicleColor}, placa ${process.vehiclePlate}, ` +
    `comprometo-me a apresentar o veículo regularizado PARA FINS ________________, retornando ao depósito da empresa ` +
    `${depot}${NBSP}___________________________.`;
  const awarenessText =
    "Outrossim, fico ciente de que, em caso de não cumprimento do estabelecido acima, sujeito-me à aplicação das medidas " +
    "administrativas, civis e penais previstas na legislação em vigor.";
  const fits = TERMO_STEPS.map((spec) => layout(statementText, awarenessText, spec));
  const { statement, awareness, dateY, signatureY } = fits.find((option) => option.signatureY + 40 <= LAST_RG_Y) ?? fits[fits.length - 1];
  const observation = placeParagraph(
    "1) Fica o condutor/proprietário ciente de que o referido veículo está sendo liberado para o fim específico de " +
      "regularização das irregularidades, que deverão ser sanadas dentro do prazo determinado;",
    720,
    TERMO_STEPS[0],
  );
  const placeDate = `${print.yard.city}, em ${termoDate(print.issuedDateLong)}.`;

  return (
    <ExitSheet kind="termo-condutor">
      <g data-grupo="cabecalho">
        <BranchLetterhead
          state={{ status: "idle" }}
          variant="termo"
          resolved={{
            legalName: print.issuer.legalName,
            document: print.issuer.document,
            address: print.letterhead.address,
            phone: print.letterhead.phone,
            email: print.letterhead.email,
            logoUrl,
          }}
        />
      </g>
      <g data-grupo="titulo">
        <SheetText campo="titulo" x={190} y={110} size={14} bold>
          TERMO DE RESPONSABILIDADE
        </SheetText>
      </g>
      <g data-grupo="corpo">
        <SheetText campo="eu_condutor" x={30} y={150} size={BODY_SIZE}>
          Eu, ______________________________________________, portador do CPF nº _____________________________,
        </SheetText>
        <SheetText campo="residente" x={30} y={170} size={BODY_SIZE}>
          residente na rua ______________________________________, nº _______, bairro ____________________________,
        </SheetText>
        <SheetText campo="municipio" x={30} y={190} size={BODY_SIZE}>
          município de __________________________/_____, fone nº ( _____ ) __________________________, proprietário do
        </SheetText>
        <TermoParagraphText campo="compromisso" paragraph={statement} />
        <TermoParagraphText campo="ciencia" paragraph={awareness} />
        <SheetText campo="local_data" x={130} y={dateY} size={BODY_SIZE}>
          {placeDate}
        </SheetText>
      </g>
      <g data-grupo="assinatura">
        {/* A linha do nome do condutor/proprietário sai em branco (para assinar e escrever à mão), nunca da carga. */}
        <text x={130} y={signatureY} fontSize={BODY_SIZE} fontWeight="normal" fill={TERMO_TEXT_FILL} data-campo="nome_pessoa_branco" xmlSpace="preserve">
          ________________________________________
        </text>
        <SheetText campo="nome_proprietario" x={130} y={signatureY + 20} size={BODY_SIZE}>
          Nome do Proprietário:
        </SheetText>
        <SheetText campo="rg" x={130} y={signatureY + 40} size={BODY_SIZE}>
          RG:
        </SheetText>
      </g>
      <g data-grupo="observacao">
        <SheetText campo="observacao" x={30} y={700} size={BODY_SIZE}>
          Observação:
        </SheetText>
        <TermoParagraphText campo="observacao_1" paragraph={observation} />
        <SheetText campo="observacao_2" x={30} y={760} size={BODY_SIZE}>
          2) Fica proibida a livre circulação do veículo.
        </SheetText>
      </g>
    </ExitSheet>
  );
}
