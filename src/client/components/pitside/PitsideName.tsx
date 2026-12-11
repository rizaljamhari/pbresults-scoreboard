import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { fitTextToBox } from "../FitText";

type NameProps = {
  className: string;
  text: string;
  minScale: number;
  /** Break a multi-word name onto two lines before shrinking it on one (the main board's tall name row). */
  preferTwoLines?: boolean;
  /** The largest size allowed, in px: the pair's shared size (see useMatchedNameSize). */
  maxSize?: number | null;
  /** Reports the largest size this name fits at on its own, in px. */
  onFit?: (size: number) => void;
};

/**
 * A team name at the largest size that fits its box. Main board names with a space split onto two lines when that
 * keeps them bigger than one squeezed line; otherwise one line shrinks down to `minScale`, then wraps and shrinks
 * further, and a single word too long for even that ends in an ellipsis. Names have no character cap.
 */
export function PitsideName({ className, text, minScale, preferTwoLines = false, maxSize = null, onFit }: NameProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [tick, remeasure] = useReducer((count: number) => count + 1, 0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const size = fitBest(element, minScale, preferTwoLines);
    onFit?.(size);
    if (maxSize !== null && maxSize < size - 0.5) {
      // Smaller than its own fit, so it fits: on one line when it can, else on the two lines it fitted on.
      element.classList.remove("is-two-lines");
      element.style.fontSize = `${maxSize}px`;
      if (overflowsWidth(element)) element.classList.add("is-two-lines");
    }
    // Only when something that changes the fit changes: the live feed re-renders the screen twice a second, and
    // each fit forces several layouts, which a TV stick can't afford.
  }, [text, minScale, preferTwoLines, maxSize, onFit, tick]);

  // The box can change size without a render (the layout around it moves).
  useEffect(() => {
    const box = ref.current?.parentElement;
    if (!box || typeof ResizeObserver === "undefined") return;
    let width = box.clientWidth;
    let height = box.clientHeight;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width && box.clientHeight === height) return;
      width = box.clientWidth;
      height = box.clientHeight;
      remeasure();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // A web font that finishes loading changes the text's width without a render.
  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return;
    document.fonts.addEventListener("loadingdone", remeasure);
    return () => document.fonts.removeEventListener("loadingdone", remeasure);
  }, []);

  return (
    <div className={className}>
      <span ref={ref} className="pitside-fit">
        {text}
      </span>
    </div>
  );
}

function overflowsWidth(element: HTMLElement) {
  return element.scrollWidth > element.clientWidth + 0.5;
}

function lineCount(element: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
}

/**
 * The largest size at which the wrapped name fits the width on at most two lines whose line boxes fit the row. The
 * font's glyph box is taller than the names' 0.95 line height, so a plain scroll-height check would always fail.
 */
function fitTwoLines(element: HTMLElement, minScale: number) {
  const base = Number.parseFloat(getComputedStyle(element.parentElement ?? element).fontSize);
  const box = element.parentElement ?? element;
  // A box that hugs its text (max-height) is measured by its limit, not its current one-line height.
  const rowHeight = Number.parseFloat(getComputedStyle(box).maxHeight) || box.clientHeight;
  const fits = (px: number) => {
    element.style.fontSize = `${px}px`;
    const lines = lineCount(element);
    return !overflowsWidth(element) && lines <= 2 && lines * Number.parseFloat(getComputedStyle(element).lineHeight) <= rowHeight + 0.5;
  };
  if (fits(base)) return base;
  let low = base * minScale;
  let high = base;
  for (let step = 0; step < 8; step += 1) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  element.style.fontSize = `${low}px`;
  return low;
}

/** Fits the name and returns the font size it ended at, in px. */
function fitBest(element: HTMLElement, minScale: number, preferTwoLines: boolean) {
  const sizeNow = () => Number.parseFloat(getComputedStyle(element).fontSize);
  element.classList.remove("is-two-lines");
  fitTextToBox(element, minScale, false);
  if (!overflowsWidth(element) && (!preferTwoLines || element.style.fontSize === "")) return sizeNow();

  const oneLine = overflowsWidth(element) ? 0 : sizeNow();
  if (preferTwoLines && !element.textContent?.trim().includes(" ")) return oneLine || sizeNow();

  element.classList.add("is-two-lines");
  const twoLines = fitTwoLines(element, minScale * (preferTwoLines ? 0.5 : 0.7));
  if (oneLine > twoLines) {
    // One line was bigger after all (a short second word).
    element.classList.remove("is-two-lines");
    element.style.fontSize = `${oneLine}px`;
    return oneLine;
  }
  return twoLines;
}

/**
 * Both names of a pair at one size: each reports the largest size it fits at, and both get the smaller. A short name
 * facing a long one comes down to match it, so the pair always reads as one row.
 */
export function useMatchedNameSize() {
  const [sizes, setSizes] = useState<[number | null, number | null]>([null, null]);
  const report = (index: 0 | 1, size: number) =>
    setSizes((current) => {
      if (current[index] !== null && Math.abs(current[index]! - size) < 0.5) return current;
      const next: [number | null, number | null] = [...current];
      next[index] = size;
      return next;
    });
  const onFitFirst = useCallback((size: number) => report(0, size), []);
  const onFitSecond = useCallback((size: number) => report(1, size), []);
  const maxSize = sizes[0] !== null && sizes[1] !== null ? Math.min(sizes[0], sizes[1]) : null;
  return { maxSize, onFitFirst, onFitSecond };
}
