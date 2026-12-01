import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { CreditCard } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import {
  ProductionCardBack,
  ProductionCardFront,
  StaffCardBack,
  StaffCardFront,
} from "@/components/idcard/IdCardViews";
import type { IdCardData } from "@/lib/api-client/custom-hooks";

// The employee's ID card (the old profile page's card and its "Download ID Card"): the two faces, a preview on the
// Overview that shrinks to its card's width, and an off-screen copy at full size that the download captures from any tab.

export function IdCardFaces({ card, qr }: { card: IdCardData; qr: string | undefined }) {
  return card.employmentType === "production" ? (
    <>
      <ProductionCardFront card={card} />
      <ProductionCardBack card={card} qr={qr} />
    </>
  ) : (
    <>
      <StaffCardFront card={card} />
      <StaffCardBack card={card} qr={qr} />
    </>
  );
}

/** Shrinks its content to the width it has (never grows it), keeping the height honest, so a card never pushes the page
 *  sideways on a phone. */
export function FitWidth({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const fit = () => {
      const w = i.scrollWidth;
      const s = w > 0 && o.clientWidth > 0 ? Math.min(1, o.clientWidth / w) : 1;
      setScale(s);
      setHeight(i.scrollHeight ? i.scrollHeight * s : undefined);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(o);
    observer.observe(i);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={outer} className="w-full overflow-hidden" style={{ height }}>
      <div ref={inner} className="inline-flex origin-top-left gap-4" style={{ transform: `scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}

/** The Overview's ID card. */
export function IdCardPreview({
  card,
  qr,
  loading,
}: {
  card: IdCardData | undefined;
  qr: string | undefined;
  loading: boolean;
}) {
  return (
    <SectionCard title="ID card" icon={CreditCard} description="Front and back, as printed." testId="overview-idcard">
      {card ? (
        <FitWidth>
          <IdCardFaces card={card} qr={qr} />
        </FitWidth>
      ) : (
        <p className="py-6 text-center text-sm text-muted-foreground" data-testid="idcard-none">
          {loading ? "Loading ID card…" : "No ID card for this employee yet."}
        </p>
      )}
    </SectionCard>
  );
}

/** The full-size copy the download captures (out of sight, still laid out so html2canvas can read it). */
export function IdCardCapture({
  card,
  qr,
  captureRef,
}: {
  card: IdCardData | undefined;
  qr: string | undefined;
  captureRef: RefObject<HTMLDivElement | null>;
}) {
  if (!card) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed left-[-10000px] top-0" data-testid="idcard-capture">
      <div ref={captureRef} className="inline-flex gap-4 bg-white p-2">
        <IdCardFaces card={card} qr={qr} />
      </div>
    </div>
  );
}

/** Captures the card as a PNG ("ID-Card-<code>-<name>.png", as before). */
export async function downloadIdCard(node: HTMLElement, filename: string) {
  // loaded on demand: the page opens often, the ID card is downloaded rarely
  const { default: html2canvas } = await import("html2canvas-pro");
  const canvas = await html2canvas(node, { backgroundColor: "#ffffff", scale: 3, useCORS: true });
  const link = document.createElement("a");
  link.download = filename;
  link.href = canvas.toDataURL("image/png");
  link.click();
}
