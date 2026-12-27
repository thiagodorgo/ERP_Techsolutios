import { formatCnpj } from "../../../../registry/branches/branches.adapter";
import { BranchLetterhead } from "../../../../registry/branches/components/BranchLetterhead";
import type { ExitDocumentPayload } from "../../exit-documents.types";
import { ExitSheet, SheetRect, SheetText } from "./AutorizacaoTransporteDocument";

// B-LEG-M08-06b — a folha do Termo de Responsabilidade da oficina (regularização de veículo apreendido) no MOLDE do
// sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO): A4 em pt, y = linha de base, cinza 40, mesma ordem, texto fixo
// byte a byte, a caixa do carimbo no mesmo lugar. Timbre do termo (`BranchLetterhead` variante "termo"). Sem pessoa
// (decisão do dono de 12/12): os dados do responsável e da oficina ficam em BRANCO, para preencher à mão, como no velho.

const BODY_SIZE = 10;

export function TermoOficinaDocument({ payload, logoUrl }: { readonly payload: ExitDocumentPayload; readonly logoUrl: string | null }) {
  const { process, print } = payload;
  const cnpj = formatCnpj(print.issuer.document) ?? "";
  const vehicleLine = `Veículo/Marca/Modelo: ${process.vehicleBrand}, ${process.vehicleModel}, placa ${process.vehiclePlate}, renavam ${process.vehicleRenavam},`;
  const companyLine = `empresa ${print.issuer.legalName} CNPJ: ${cnpj}, para que retorne ao pátio de sua`;
  const placeDate = `${print.yard.city}, em ${print.issuedDateLong}.`;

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
          Eu, _________________________________________________, nacionalidade______________________________,
        </SheetText>
        <SheetText campo="profissao" x={30} y={190} size={BODY_SIZE}>
          profissão ______________________________________, portador do CPF __________________________________
        </SheetText>
        <SheetText campo="rg_residencia" x={30} y={210} size={BODY_SIZE}>
          e do RG ______________________, residente e domiciliado na ___________________________________________
        </SheetText>
        <SheetText campo="numero_cargo" x={30} y={230} size={BODY_SIZE}>
          nº _________, em ______________________________/_____, cargo ______________________________________
        </SheetText>
        <SheetText campo="empresa_oficina" x={30} y={250} size={BODY_SIZE}>
          da empresa ____________________________________________, inscrita no CNPJ _________________________,
        </SheetText>
        <SheetText campo="sede_oficina" x={30} y={270} size={BODY_SIZE}>
          com sede na _____________________________________________, na cidade de _____________________/_____,
        </SheetText>
        <SheetText campo="declaracao_1" x={30} y={290} size={BODY_SIZE}>
          vem por meio do presente termo, declarar que o veículo abaixo especificado, será conduzido à nossa empresa para
        </SheetText>
        <SheetText campo="declaracao_2" x={30} y={310} size={BODY_SIZE}>
          realização de serviços necessários para sua regularização junto aos órgão de trânsito, de acordo com as normas do
        </SheetText>
        <SheetText campo="declaracao_3" x={30} y={330} size={BODY_SIZE}>
          Código Brasileiro de Transito e conforme as exigências constantes na GRV nº _____________________.
        </SheetText>
      </g>
      <g data-grupo="veiculo">
        <SheetText campo="veiculo" x={30} y={370} size={BODY_SIZE}>
          {vehicleLine}
        </SheetText>
        <SheetText campo="municipio_proprietario" x={30} y={390} size={BODY_SIZE}>
          Município _______________________, proprietário ___________________________ CPF nº ___________________
        </SheetText>
        <SheetText campo="servico" x={30} y={410} size={BODY_SIZE}>
          Serviço a ser realizado: ___________________________________________________________________________
        </SheetText>
        <SheetText campo="servico_linha" x={30} y={430} size={BODY_SIZE}>
          _______________________________________________________________________________________________
        </SheetText>
      </g>
      <g data-grupo="declaracoes">
        <SheetText campo="responsabilidade_1" x={30} y={470} size={BODY_SIZE}>
          Declaramos expressamente que nos responsabilizaremos pelo veículo apreendido, enquanto estiver sob nossa posse,
        </SheetText>
        <SheetText campo="responsabilidade_2" x={30} y={490} size={BODY_SIZE}>
          e que após os devidos reparos, realizaremos a devolução única e exclusivamente para o guincho designado pela
        </SheetText>
        <SheetText campo="responsabilidade_empresa" x={30} y={510} size={BODY_SIZE}>
          {companyLine}
        </SheetText>
        <SheetText campo="responsabilidade_3" x={30} y={530} size={BODY_SIZE}>
          responsabilidade e de lá seja liberado a quem de direito.
        </SheetText>
        <SheetText campo="ciencia_1" x={30} y={570} size={BODY_SIZE}>
          Declaramos expressamente estarmos cientes de que a entrega do veículo apreendido para terceiro ou diretamente
        </SheetText>
        <SheetText campo="ciencia_2" x={30} y={590} size={BODY_SIZE}>
          para o proprietário, caracterizará ato ilícito, passível das sanções criminais previstas no código penal brasileiro
        </SheetText>
        <SheetText campo="local_data" x={210} y={650} size={BODY_SIZE}>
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
          Carimbo CNPJ:
        </SheetText>
      </g>
    </ExitSheet>
  );
}
