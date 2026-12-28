import type { ReactNode } from "react";
import type { TextSize } from "./account.service";

export function TextSizeFrame({ textSize, children }: { readonly textSize: TextSize; readonly children: ReactNode }) {
  return <div className="ps-palco" style={textSize === "large" ? { zoom: 1.15 } : undefined}>{children}</div>;
}
