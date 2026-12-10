import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { fitTextToBox } from "../FitText";

/**
 * A team name that keeps the largest size that fits on one line, down to `minScale`; then wraps to two lines and
 * shrinks further; a single word too long for even that is clipped with an ellipsis. Names have no character cap.
 */
export function PitsideName({ className, text, minScale }: { className: string; text: string; minScale: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [, remeasure] = useReducer((tick: number) => tick + 1, 0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.classList.remove("is-two-lines");
    fitTextToBox(element, minScale, false);
    if (element.scrollWidth > element.clientWidth + 0.5) {
      element.classList.add("is-two-lines");
      fitTextToBox(element, minScale * 0.7, true);
    }
  });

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
