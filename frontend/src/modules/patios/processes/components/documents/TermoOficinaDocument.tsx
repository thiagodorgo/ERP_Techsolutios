import { formatCnpj } from "../../../../registry/branches/branches.adapter";
import { BranchLetterhead } from "../../../../registry/branches/components/BranchLetterhead";
import type { ExitDocumentPayload } from "../../exit-documents.types";
import { ExitSheet, SheetRect, SheetText } from "./AutorizacaoTransporteDocument";
import { TERMO_STEPS, TermoParagraphText, joinParts, paragraphEnd, placeParagraph, termoDate, type TermoStep } from "./termoTexto";

// B-LEG-M08-06b / B-LEG-M02-12 — a folha do Termo de Responsabilidade da oficina (regularização de veículo apreendido).
// O sistema velho rege o MOLDE (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO: A4 em pt, y = linha de base, cinza 40, mesmos campos,
// mesma ordem e a caixa do carimbo no mesmo lugar); o português é corrigido e o texto corrido sai justificado (decisão do
// dono de 16/12). Sem pessoa (decisão do dono de 12/12): os dados do responsável e da oficina ficam em BRANCO.

const BODY_SIZE = 10;
/** A data fica acima da caixa do carimbo (y = 690). */
const LAST_DATE_Y = 675;

const DECLARATION_TEXT =
  "venho, por meio do presente termo, declarar que o veículo abaixo especificado será conduzido à nossa empresa para a " +
  "realização dos serviços necessários à sua regularização junto aos órgãos de trânsito, de acordo com as normas do Código " +
  "de Trânsito Brasileiro e conforme as exigências constantes na GRV nº\u00a0_____________________.";
const AWARENESS_TEXT =
  "Declaramos expressamente estar cientes de que a entrega do veículo apreendido a terceiro ou diretamente ao proprietário " +
  "caracterizará ato ilícito, passível das sanções criminais previstas no Código Penal brasileiro.";

function layout(vehicleText: string, liabilityText: string, spec: TermoStep) {
  const declaration = placeParagraph(DECLARATION_TEXT, 290, spec);
  const vehicle = placeParagraph(vehicleText, Math.max(370, paragraphEnd(declaration) + 2 * spec.step), spec);
  const ownerY = paragraphEnd(vehicle) + 20;
  const liability = placeParagraph(liabilityText, Math.max(470, ownerY + 40 + 2 * spec.step), spec);
  const awareness = placeParagraph(AWARENESS_TEXT, Math.max(570, paragraphEnd(liability) + 2 * spec.step), spec);
  const dateY = Math.max(650, paragraphEnd(awareness) + 2 * spec.step);
  return { declaration, vehicle, ownerY, liability, awareness, dateY };
}

export function TermoOficinaDocument({ payload, logoUrl }: { readonly payload: ExitDocumentPayload; readonly logoUrl: string | null }) {
  const { process, print } = payload;
  const cnpj = formatCnpj(print.issuer.document);
  const company = joinParts(print.issuer.legalName, cnpj ? `CNPJ\u00a0${cnpj}` : "");
  const vehicleText = `Veículo/Marca/Modelo: ${process.vehicleBrand}, ${process.vehicleModel}, placa ${process.vehiclePlate}, Renavam ${process.vehicleRenavam},`;
  const liabilityText =
    "Declaramos expressamente que nos responsabilizaremos pelo veículo apreendido enquanto estiver sob nossa posse e que, " +
    "após os devidos reparos, realizaremos a devolução única e exclusivamente ao guincho designado pela empresa " +
    `${company}, para que retorne ao pátio de sua responsabilidade e de lá seja liberado a quem de direito.`;
  const fits = TERMO_STEPS.map((spec) => layout(vehicleText, liabilityText, spec));
  const { declaration, vehicle, ownerY, liability, awareness, dateY } = fits.find((option) => option.dateY <= LAST_DATE_Y) ?? fits[fits.length - 1];
  const placeDate = `${print.yard.city}, em ${termoDate(print.issuedDateLong)}.`;

  return (
    <ExitSheet kind="termo-oficina">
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
        <SheetText campo="titulo" x={180} y={110} size={14} bold>
          TERMO DE RESPONSABILIDADE
        </SheetText>
        <SheetText campo="subtitulo" x={140} y={130} size={14} bold>
          REGULARIZAÇÃO DE VEÍCULO APREENDIDO
        </SheetText>
      </g>
      <g data-grupo="responsavel">
        <SheetText campo="eu_responsavel" x={30} y={170} size={BODY_SIZE}>
          Eu, _________________________________________________, nacionalidade ______________________________,
        </SheetText>
        <SheetText campo="profissao" x={30} y={190} size={BODY_SIZE}>
          profissão _______________________________________, portador do CPF __________________________________
        </SheetText>
        <SheetText campo="rg_residencia" x={30} y={210} size={BODY_SIZE}>
          e do RG _______________________, residente e domiciliado na ___________________________________________,
        </SheetText>
        <SheetText campo="numero_cargo" x={30} y={230} size={BODY_SIZE}>
          nº _________, em _______________________________/_____, cargo ______________________________________
        </SheetText>
        <SheetText campo="empresa_oficina" x={30} y={250} size={BODY_SIZE}>
          da empresa _____________________________________________, inscrita no CNPJ _________________________,
        </SheetText>
        <SheetText campo="sede_oficina" x={30} y={270} size={BODY_SIZE}>
          com sede na ______________________________________________, na cidade de _____________________/_____,
        </SheetText>
        <TermoParagraphText campo="declaracao" paragraph={declaration} />
      </g>
      <g data-grupo="veiculo">
        <TermoParagraphText campo="veiculo" paragraph={vehicle} />
        <SheetText campo="municipio_proprietario" x={30} y={ownerY} size={BODY_SIZE}>
          município _______________________, proprietário ___________________________, CPF nº ___________________.
        </SheetText>
        <SheetText campo="servico" x={30} y={ownerY + 20} size={BODY_SIZE}>
          Serviço a ser realizado: ____________________________________________________________________________
        </SheetText>
        <SheetText campo="servico_linha" x={30} y={ownerY + 40} size={BODY_SIZE}>
          _______________________________________________________________________________________________.
        </SheetText>
      </g>
      <g data-grupo="declaracoes">
        <TermoParagraphText campo="responsabilidade" paragraph={liability} />
        <TermoParagraphText campo="ciencia" paragraph={awareness} />
        <SheetText campo="local_data" x={210} y={dateY} size={BODY_SIZE}>
          {placeDate}
        </SheetText>
      </g>
      <g data-grupo="assinatura">
        <SheetText campo="assinatura" x={30} y={720} size={BODY_SIZE}>
          Assinatura: ________________________________
        </SheetText>
        <SheetText campo="nome" x={30} y={740} size={BODY_SIZE}>
          Nome: ____________________________________
        </SheetText>
        <SheetText campo="cargo_empresa" x={30} y={760} size={BODY_SIZE}>
          Cargo/Empresa: ____________________________
        </SheetText>
        <SheetText campo="telefone_responsavel" x={30} y={780} size={BODY_SIZE}>
          Telefone: __________________________________
        </SheetText>
        <SheetRect forma="carimbo" x={350} y={690} width={200} height={120} radius={7} />
        <SheetText campo="carimbo" x={360} y={705} size={8}>
          Carimbo do CNPJ:
        </SheetText>
      </g>
    </ExitSheet>
  );
}
