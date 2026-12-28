import { formatDocumentBr, formatPhoneBr } from "../../../../lib/mascaras-br";
import { textWidth } from "../../../../lib/metrica-helvetica";
import { BranchLetterhead } from "../../../registry/branches/components/BranchLetterhead";
import { ExitSheet, SheetLine, SheetText } from "../../processes/components/documents/AutorizacaoTransporteDocument";
import { TermoParagraphText, paragraphEnd, placeParagraph } from "../../processes/components/documents/termoTexto";
import { termDay, termHour, termLongDate, termStreet } from "../auction-document.adapter";
import type { AuctionReleaseTerm } from "../auction-document.types";

// B-LEG-M06-06 (06b) — a folha do TERMO DE LIBERAÇÃO DE VEÍCULO LEILOADO. Mesmo molde do sistema velho (A4 em pt, y =
// linha de base, cinza 40): quatro réguas, três blocos de dados, a declaração, o lugar e a data e as duas assinaturas.
// Português corrigido e declaração justificada (decisão do dono de 16/12). Componente PURO: só o retrato gravado no ato.

const BODY = { size: 10, step: 11.5 } as const;
const DECLARATION_WIDTH_PT = 545;
const FIELD_SIZE = 8;
const RIGHT_EDGE = 580;
const SIGNATURE_LINE = "______________________________________";

type Field = {
  readonly campo: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly valueX: number;
  /** Onde começa o próximo rótulo da linha: valor comprido sai menor, para não passar por cima dele. */
  readonly until?: number;
  readonly value: string;
};

function fieldSize(value: string, available: number): number {
  const width = textWidth(value, FIELD_SIZE, true);
  return width <= available ? FIELD_SIZE : Math.floor((FIELD_SIZE * available * 100) / width) / 100;
}

function Fields({ rows }: { readonly rows: readonly Field[] }) {
  return (
    <>
      {rows.map(({ campo, label, x, y, valueX, until = RIGHT_EDGE, value }) => (
        <g key={campo}>
          <SheetText campo={`${campo}_rotulo`} x={x} y={y} size={FIELD_SIZE}>
            {label}
          </SheetText>
          <SheetText campo={campo} x={valueX} y={y} size={fieldSize(value, until - valueX - 4)} bold>
            {value}
          </SheetText>
        </g>
      ))}
    </>
  );
}

const Rule = ({ y }: { readonly y: number }) => <SheetLine forma={`regua_${y}`} x1={20} y1={y} x2={RIGHT_EDGE} y2={y} />;

export function AuctionReleaseTermDocument({ term, logoUrl }: { readonly term: AuctionReleaseTerm; readonly logoUrl: string | null }) {
  const { legalName, address, phone, email, timeZone, releasedAt, auctioneerName, vehicle, yard } = term.snapshot;
  const issuerDocument = term.snapshot.matrixDocument;
  const retriever = term.snapshot.retriever;
  const declaration = placeParagraph(
    "Para os devidos fins, DECLARO ter recebido o bem arrematado no estado de conservação descrito e apresentado por meio de " +
      `fichas e/ou imagens no sítio eletrônico da leiloeira ${auctioneerName}, atestando a integridade das informações, ou ter ` +
      "examinado e vistoriado o bem arrematado no local onde se encontra recolhido e guardado, atestando que o estado do bem " +
      "entregue é o mesmo de quando foi vistoriado presencialmente, não tendo nada a declarar sobre o veículo recebido.",
    420,
    BODY,
    DECLARATION_WIDTH_PT,
  );
  const dateY = Math.max(505, paragraphEnd(declaration) + 2 * BODY.step);
  const signatureY = dateY + 50;

  return (
    <ExitSheet kind="leilao-liberacao">
      <g data-grupo="cabecalho">
        <BranchLetterhead state={{ status: "idle" }} variant="termo" resolved={{ legalName, document: issuerDocument, address, phone, email, logoUrl }} />
      </g>
      <g data-grupo="titulo">
        <SheetText campo="titulo" x={100} y={120} size={16} bold>
          TERMO DE LIBERAÇÃO DE VEÍCULO LEILOADO
        </SheetText>
      </g>
      <g data-grupo="veiculo">
        <Rule y={150} />
        <SheetText campo="secao_veiculo" x={30} y={165} size={12} bold>
          Dados do Veículo
        </SheetText>
        <Fields
          rows={[
            { campo: "entrada", label: "Entrada:", x: 36, y: 180, valueX: 70, until: 170, value: termDay(vehicle.enteredAt, timeZone) },
            { campo: "hora", label: "Hora:", x: 170, y: 180, valueX: 195, value: termHour(vehicle.enteredAt, timeZone) },
            { campo: "origem", label: "Origem:", x: 37, y: 190, valueX: 70, until: 170, value: vehicle.origin },
            { campo: "drv", label: "DRV:", x: 170, y: 190, valueX: 195, until: 325, value: vehicle.drv },
            { campo: "tipo", label: "Tipo:", x: 325, y: 190, valueX: 350, value: vehicle.type },
            { campo: "placa", label: "Placa:", x: 43, y: 200, valueX: 70, until: 165, value: vehicle.plate },
            { campo: "marca", label: "Marca:", x: 165, y: 200, valueX: 195, until: 315, value: vehicle.brand },
            { campo: "modelo", label: "Modelo:", x: 315, y: 200, valueX: 350, value: vehicle.model },
            { campo: "cor", label: "Cor:", x: 50, y: 210, valueX: 70, until: 163, value: vehicle.color },
            { campo: "chassi", label: "Chassi:", x: 163, y: 210, valueX: 195, until: 309, value: vehicle.chassis },
            { campo: "renavam", label: "Renavam:", x: 309, y: 210, valueX: 350, value: vehicle.renavam },
            { campo: "proprietario", label: "Proprietário:", x: 21, y: 220, valueX: 70, until: 302, value: vehicle.ownerName },
            { campo: "proprietario_documento", label: "CPF/CNPJ:", x: 302, y: 220, valueX: 350, value: formatDocumentBr(vehicle.ownerDocument) },
          ]}
        />
      </g>
      <g data-grupo="retirada">
        <Rule y={230} />
        <SheetText campo="secao_retirada" x={30} y={245} size={12} bold>
          Responsável pela Retirada do Veículo
        </SheetText>
        <Fields
          rows={[
            { campo: "retirante_nome", label: "Nome:", x: 40, y: 260, valueX: 70, until: retriever.foreign ? 285 : 302, value: retriever.name },
            retriever.foreign
              ? { campo: "retirante_documento", label: "Identificação:", x: 285, y: 260, valueX: 350, value: retriever.document }
              : { campo: "retirante_documento", label: "CPF/CNPJ:", x: 302, y: 260, valueX: 350, value: formatDocumentBr(retriever.document) },
            { campo: "retirante_fone", label: "Fone:", x: 43, y: 270, valueX: 70, value: formatPhoneBr(retriever.phone) },
          ]}
        />
      </g>
      <g data-grupo="patio">
        <Rule y={280} />
        <SheetText campo="secao_patio" x={30} y={295} size={12} bold>
          Dados do Pátio
        </SheetText>
        <Fields
          rows={[
            { campo: "patio_endereco", label: "Endereço:", x: 30, y: 310, valueX: 70, value: termStreet(yard) },
            { campo: "patio_bairro", label: "Bairro:", x: 43, y: 320, valueX: 70, value: yard.district },
            { campo: "patio_cidade", label: "Cidade:", x: 39, y: 330, valueX: 70, value: `${yard.city} - ${yard.state}` },
          ]}
        />
        <Rule y={350} />
      </g>
      <g data-grupo="declaracao">
        <SheetText campo="data_liberacao" x={30} y={370} size={10} bold>
          {`Data da Liberação ${termDay(releasedAt, timeZone)}`}
        </SheetText>
        <TermoParagraphText campo="declaracao" paragraph={declaration} />
      </g>
      <g data-grupo="assinatura">
        <SheetText campo="local_data" x={350} y={dateY} size={10}>
          {`${yard.city}, ${termLongDate(releasedAt, timeZone)}`}
        </SheetText>
        <SheetText campo="assinatura_retirada" x={30} y={signatureY} size={10}>
          {SIGNATURE_LINE}
        </SheetText>
        <SheetText campo="assinatura_entrega" x={350} y={signatureY} size={10}>
          {SIGNATURE_LINE}
        </SheetText>
        <SheetText campo="assinatura_retirada_rotulo" x={70} y={signatureY + 12} size={10}>
          Responsável pela Retirada
        </SheetText>
        <SheetText campo="assinatura_entrega_rotulo" x={390} y={signatureY + 12} size={10}>
          Responsável pela Entrega
        </SheetText>
      </g>
    </ExitSheet>
  );
}
