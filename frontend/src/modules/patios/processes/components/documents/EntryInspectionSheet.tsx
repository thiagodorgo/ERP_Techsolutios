import type { ReactNode } from "react";
import type { EntryInspectionSheetData } from "../../entry-inspection-print.service";

export const PAPER_CSS = `
[data-entry-print-outlet] { display: none; }
@page entry-inspection { size: A4; margin: 0; }
@media print {
  body[data-entry-print] { margin: 0 !important; padding: 0 !important; overflow: visible !important; }
  body[data-entry-print] > :not([data-entry-print-outlet]) { display: none !important; }
  body[data-entry-print] [data-entry-print-outlet] { display: block; page: entry-inspection; }
  body[data-entry-print] .entry-inspection-page {
    display: block;
    width: 210mm;
    height: 297mm;
    break-after: page;
  }
  body[data-entry-print] .entry-inspection-page:last-child { break-after: auto; }
}
`;

type Images = ReadonlyMap<string, string>;

export function entryInspectionImageSlots(print: EntryInspectionSheetData): readonly string[] {
  return [
    ...(print.hasLogo ? ["timbre"] : []),
    ...print.photos.flatMap((photo, index) => photo.available ? [`foto-${index}`] : []),
    ...print.signatures.flatMap((signature, index) => signature.available ? [`assinatura-${index}`] : []),
    ...(print.hasCard ? ["carteira"] : []),
  ];
}

type Frame = { x: number; y: number; width: number; height: number };
function Media({ frame, url, empty }: { readonly frame: Frame; readonly url?: string; readonly empty?: string }) {
  const { x, y, width, height } = frame;
  const box = { x, y, width, height };
  if (url) return <image {...box} href={url} preserveAspectRatio="none" />;
  if (!empty) return null;
  return (
    <>
      <rect {...box} fill="none" stroke="currentColor" strokeWidth={0.4} />
      <text x={frame.x + frame.width / 2} y={frame.y + frame.height / 2} textAnchor="middle">{empty}</text>
    </>
  );
}

function FrozenField({ label, value, x, y, width, fontSize = 8 }: {
  readonly label: string;
  readonly value: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fontSize?: number;
}) {
  const textLength = (label.length + value.length + 3) * fontSize * 0.55 > width ? width : undefined;
  return (
    <text x={x} y={y} fontSize={fontSize} textLength={textLength} lengthAdjust={textLength ? "spacingAndGlyphs" : undefined}>
      {label}{": "}<tspan fontWeight={700}>{value}</tspan>
    </text>
  );
}

function EntryPage({ page, print, images, children }: {
  readonly page: 1 | 2;
  readonly print: EntryInspectionSheetData;
  readonly images: Images;
  readonly children: ReactNode;
}) {
  return (
    <svg className="entry-inspection-page" viewBox="0 0 595.28 841.89" role="img"
      aria-label={`${print.title}, página ${page} de 2`} width="100%" fontFamily="Helvetica, Arial, sans-serif" fontSize={8} color="#282828" fill="currentColor">
      <rect width={595.28} height={841.89} fill="white" />
      <Media frame={print.logo} url={images.get("timbre")} />
      {print.header.map((text, index) => (
        <text key={index} x={130} y={[42, 53, 61, 69, 77][index]} fontSize={index === 0 ? 16 : 8} fontWeight={index === 0 ? 700 : 400}>{text}</text>
      ))}
      <text x={530} y={30}>{`Página 0${page}/02`}</text>
      <text x={150} y={110} fontSize={14} fontWeight={700}>{print.title}</text>
      <line x1={20} x2={580} y1={120} y2={120} stroke="currentColor" />
      <text x={30} y={135} fontSize={12} fontWeight={700}>{print.vehicleTitle}</text>
      {print.vehicle.map(({ label, value, x, valueX, y }, index) => print.historical ? (
        <FrozenField key={index} label={label} value={value} x={x} y={y} width={128} />
      ) : (
        <g key={label}>
          <text x={x} y={y}>{label}:</text>
          <text x={valueX} y={y} fontWeight={700}>{value}</text>
        </g>
      ))}
      <line x1={20} x2={580} y1={210} y2={210} stroke="currentColor" />
      {children}
    </svg>
  );
}

export function EntryInspectionSheet({ print, images, identity = false }: {
  readonly print: EntryInspectionSheetData;
  readonly images: Images;
  readonly identity?: boolean;
}) {
  const photos = (page: 1 | 2) => print.photos.map((photo, index) =>
    photo.page === page ? <Media key={index} frame={photo} url={images.get(`foto-${index}`)} empty={photo.available ? "Foto disponível na impressão" : "Sem imagem"} /> : null);
  const date = print.vehicle.find(({ label }) => label === "Data")?.value;
  const time = print.vehicle.find(({ label }) => label === "Hora")?.value;

  return (
    <>
      <EntryPage page={1} print={print} images={images}>
        <text x={30} y={225} fontSize={12} fontWeight={700}>{print.inspectionTitle}</text>
        <text x={30} y={240} fontSize={9} fontWeight={700}>{print.legend}</text>
        {print.inspection.map(({ label, value, x, valueX, y }, index) => print.historical ? (
          <FrozenField key={index} label={label} value={value} x={x} y={y} width={172}
            fontSize={Math.min(8, 125 / Math.ceil(print.inspection.length / 3))} />
        ) : (
          <g key={label}>
            <text x={x} y={y}>{label}</text>
            <text x={valueX} y={y} fontWeight={700}>{value}</text>
          </g>
        ))}
        <line x1={20} x2={580} y1={395} y2={395} stroke="currentColor" />
        {photos(1)}
        <line x1={20} x2={580} y1={630} y2={630} stroke="currentColor" />
        <rect x={30} y={650} width={540} height={70} rx={7} fill="none" stroke="currentColor" />
        <text x={40} y={665}>{print.observationsLabel}:</text>
        <foreignObject x={40} y={670} width={520} height={43}>
          <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "justify", fontSize: 8 }}>{print.observations}</div>
        </foreignObject>
      </EntryPage>
      <EntryPage page={2} print={print} images={images}>
        {photos(2)}
        <line x1={20} x2={580} y1={610} y2={610} stroke="currentColor" />
        {print.signatures.map(({ label, name, image, available }, index) => (
          <g key={label}>
            <rect x={30 + index * 290} y={700} width={250} height={90} rx={7} fill="none" stroke="currentColor" />
            <text x={40 + index * 290} y={715}>{label}:</text>
            <Media frame={image} url={identity ? images.get(`assinatura-${index}`) : undefined}
              empty={identity || !available ? "Sem assinatura" : "Assinatura disponível na impressão"} />
            <line x1={45 + index * 290} x2={245 + index * 290} y1={775} y2={775} stroke="currentColor" strokeWidth={0.4} />
            {name ? <text x={45 + index * 290} y={785}>{name}</text> : null}
          </g>
        ))}
        {!print.historical ? (
          <>
            <text x={330} y={730}>RG:________________</text>
            <text x={430} y={730}>Data:</text><text x={450} y={730} fontWeight={700}>{date}</text>
            <text x={510} y={730}>Hora:</text><text x={530} y={730} fontWeight={700}>{time}</text>
          </>
        ) : null}
        {identity && print.hasCard ? <Media frame={{ x: 45, y: 620, width: 120, height: 72 }} url={images.get("carteira")} /> : null}
      </EntryPage>
    </>
  );
}
