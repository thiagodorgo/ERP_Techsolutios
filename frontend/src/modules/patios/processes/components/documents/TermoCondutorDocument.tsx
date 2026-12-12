import { BranchLetterhead, TERMO_TEXT_FILL } from "../../../../registry/branches/components/BranchLetterhead";
import type { ExitDocumentPayload } from "../../exit-documents.types";
import { ExitSheet, SheetText } from "./AutorizacaoTransporteDocument";

// B-LEG-M08-06b — a folha do Termo de Responsabilidade do condutor no MOLDE do sistema velho
// (D-DONO-0512-IMPRESSOS-IGUAL-LEGADO): A4 em pt, y = linha de base, cinza 40, mesma ordem, texto fixo byte a byte.
// O timbre é o do termo (`BranchLetterhead` variante "termo": razão social, CNPJ, endereço, telefone e e-mail). Sem
// pessoa (decisão do dono de 12/12): os campos do condutor ficam em BRANCO, para preencher à mão, como no velho — nome,
// CPF, endereço e a linha do nome do proprietário nunca recebem dado da carga.

const BODY_SIZE = 10;

export function TermoCondutorDocument({ payload, logoUrl }: { readonly payload: ExitDocumentPayload; readonly logoUrl: string | null }) {
  const { process, print } = payload;
  const vehicleLine = `veículo (marca/modelo) ${process.vehicleBrand} ${process.vehicleModel} de cor ${process.vehicleColor}, placa ${process.vehiclePlate}.`;
  const yardLine = `${print.issuer.legalName}, ${print.yard.name}, ${print.yard.street}, ${print.yard.number}, ${print.yard.neighborhood}, `;
  const yardCityLine = `${print.yard.city}, ${print.yard.state} ___________________________.`;
  const placeDate = `${print.yard.city}, em ${print.issuedDateLong}.`;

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
          Eu, _______________________________________________, portador do CPF nº_____________________________
        </SheetText>
        <SheetText campo="residente" x={30} y={170} size={BODY_SIZE}>
          residente na rua ______________________________________, nº _______, Bairro ____________________________
        </SheetText>
        <SheetText campo="municipio" x={30} y={190} size={BODY_SIZE}>
          {"município de ___________________________/_____, fone nº ( _____ )__________________________, proprietário do "}
        </SheetText>
        <SheetText campo="veiculo" x={30} y={210} size={BODY_SIZE}>
          {vehicleLine}
        </SheetText>
        <SheetText campo="compromisso" x={30} y={230} size={BODY_SIZE}>
          Comprometo-me a apresentar o veículo regularizado PARA FINS ________________, retornando ao depósito da empresa
        </SheetText>
        <SheetText campo="patio" x={30} y={250} size={BODY_SIZE}>
          {yardLine}
        </SheetText>
        <SheetText campo="patio_cidade" x={30} y={270} size={BODY_SIZE}>
          {yardCityLine}
        </SheetText>
        <SheetText campo="outrossim" x={30} y={310} size={BODY_SIZE}>
          Outrossim, fico ciente de que o não cumprimento do estabelecido acima, sujeita-me a aplicação das medidas
        </SheetText>
        <SheetText campo="administrativas" x={30} y={330} size={BODY_SIZE}>
          administrativas, civis e penais previstas na legislação em vigor.
        </SheetText>
        <SheetText campo="local_data" x={130} y={420} size={BODY_SIZE}>
          {placeDate}
        </SheetText>
      </g>
      <g data-grupo="assinatura">
        {/* A linha do nome do condutor/proprietário sai em branco (para assinar e escrever à mão), nunca da carga. */}
        <text x={130} y={520} fontSize={BODY_SIZE} fontWeight="normal" fill={TERMO_TEXT_FILL} data-campo="nome_pessoa_branco" xmlSpace="preserve">
          ________________________________________
        </text>
        <SheetText campo="nome_proprietario" x={130} y={540} size={BODY_SIZE}>
          Nome do Proprietário:
        </SheetText>
        <SheetText campo="rg" x={130} y={560} size={BODY_SIZE}>
          RG:
        </SheetText>
      </g>
      <g data-grupo="observacao">
        <SheetText campo="observacao" x={30} y={700} size={BODY_SIZE}>
          Observação:
        </SheetText>
        <SheetText campo="observacao_1" x={30} y={720} size={BODY_SIZE}>
          1) Fica o condutor/proprietário ciente que o referido veículo está sendo liberado para o fim específico de regularização
        </SheetText>
        <SheetText campo="observacao_1b" x={30} y={740} size={BODY_SIZE}>
          das irregularidades, que deverão ser sanadas dentro do prazo determinado;
        </SheetText>
        <SheetText campo="observacao_2" x={30} y={760} size={BODY_SIZE}>
          2) Fica proibida a livre circulação do veículo.
        </SheetText>
      </g>
    </ExitSheet>
  );
}
