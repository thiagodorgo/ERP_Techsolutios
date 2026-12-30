import { BranchLetterhead } from "../../registry/branches/components/BranchLetterhead";
import { fitSize, layoutRunPrint, type PrintMark, type RunPrint } from "../run-print";

const PAPER_CSS = `
.vistoria-os-folha { display: block; width: 210mm; height: 297mm; break-after: page; break-inside: avoid; }
.vistoria-os-folha:last-child { break-after: auto; }
@media print { html, body.dossie-printing { margin: 0 !important; padding: 0 !important; overflow: visible !important; } }
`;

type Images = ReadonlyMap<string, string>;

function Mark({ mark, images }: { readonly mark: PrintMark; readonly images: Images }) {
  if (mark.kind === "line") return <line x1={mark.x1} x2={mark.x2} y1={mark.y} y2={mark.y} stroke="currentColor" strokeWidth={0.5} />;
  if (mark.kind === "text") {
    return (
      <text x={mark.x} y={mark.y} fontSize={mark.size} fontWeight={mark.bold ? 700 : 400} wordSpacing={mark.wordSpacing || undefined}>
        {mark.text}
      </text>
    );
  }
  const { x, y, width, height } = mark;
  if (mark.kind === "frame") return <rect {...{ x, y, width, height }} rx={7} fill="none" stroke="currentColor" strokeWidth={0.5} />;
  const url = mark.id ? images.get(mark.id) : undefined;
  // A foto entra inteira no quadro, sem cortar nem esticar.
  if (url) return <image {...{ x, y, width, height }} href={url} preserveAspectRatio="xMidYMid meet" role="img" aria-label={mark.label} />;
  return (
    <>
      <rect {...{ x, y, width, height }} fill="none" stroke="currentColor" strokeWidth={0.4} />
      <text x={x + width / 2} y={y + height / 2} fontSize={8} textAnchor="middle">Imagem indisponível</text>
    </>
  );
}

/** A folha A4 da vistoria, com o timbre e o título dos impressos do pátio em toda página. */
export function ChecklistRunPrintSheet({ print, images, logoUrl }: { readonly print: RunPrint; readonly images: Images; readonly logoUrl: string | null }) {
  const pages = layoutRunPrint(print);
  const number = (value: number) => String(value).padStart(2, "0");
  const reference = [print.workOrderCode, print.vehicle.plate && `Placa ${print.vehicle.plate}`, print.checklistName].filter(Boolean).join(" · ");
  return (
    <>
      <style>{PAPER_CSS}</style>
      {pages.map((marks, index) => (
        <svg key={index} className="vistoria-os-folha" viewBox="0 0 595.28 841.89" role="img" aria-label={`${print.title}, página ${index + 1} de ${pages.length}`}
          fontFamily="Helvetica, Arial, sans-serif" fontSize={8} color="var(--impresso-texto)" fill="currentColor">
          <rect width={595.28} height={841.89} fill="white" />
          <BranchLetterhead variant="termo" state={{ status: "idle" }} resolved={{ ...print.letterhead, logoUrl }} />
          <text x={570} y={30} textAnchor="end">{`Página ${number(index + 1)}/${number(pages.length)}`}</text>
          <text x={150} y={110} fontSize={14} fontWeight={700}>{print.title}</text>
          <line x1={20} x2={580} y1={120} y2={120} stroke="currentColor" strokeWidth={0.5} />
          {marks.map((mark, position) => <Mark key={position} mark={mark} images={images} />)}
          <line x1={20} x2={580} y1={812} y2={812} stroke="currentColor" strokeWidth={0.5} />
          <text x={30} y={823} fontSize={fitSize(reference, 540, 7)}>{reference}</text>
        </svg>
      ))}
    </>
  );
}
