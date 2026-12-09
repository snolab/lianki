import { useLayoutEffect, useRef, type ReactNode } from "react";

/** The face reports its intrinsic height, independently of the virtual row around it. */
export function ExampleSlip({
  term,
  meaning,
  example,
  translation,
  status,
  stamp,
  show,
  itemKey,
  onMeasure,
}: {
  term: ReactNode;
  meaning: ReactNode;
  example: ReactNode;
  translation?: string;
  status: ReactNode;
  stamp: ReactNode;
  show: boolean;
  itemKey: string;
  onMeasure: (key: string, height: number) => void;
}) {
  const face = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = face.current;
    if (!el) return;
    const measure = () => onMeasure(itemKey, Math.ceil(el.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [itemKey, onMeasure]);
  const back = show ? "slip-back" : "slip-back slip-blank";
  return (
    <div className="slip-example-content" ref={face}>
      <div className="flex items-baseline gap-2">
        {stamp}
        <strong className="slip-term">{term}</strong>
        <small className="ml-auto shrink-0 opacity-60">{status}</small>
      </div>
      <div className={back}>{meaning}</div>
      <div className={back} data-row-example>
        {example}
      </div>
      {translation && (
        <div className={back} data-row-ex-tr>
          {translation}
        </div>
      )}
    </div>
  );
}
