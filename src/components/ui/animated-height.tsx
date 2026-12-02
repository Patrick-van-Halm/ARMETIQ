import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

export function AnimatedHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const node = inner.current;
    if (!node) return;
    setHeight(node.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // overflow-clip, not hidden: focusing a child must not scroll this wrapper mid-animation.
  // The padding and negative margin keep focus rings inside the clip.
  return (
    <div
      className="-m-1.5 overflow-clip transition-[height] duration-200 ease-out motion-reduce:transition-none"
      style={{ height }}
    >
      <div ref={inner} className="p-1.5">
        {children}
      </div>
    </div>
  );
}
