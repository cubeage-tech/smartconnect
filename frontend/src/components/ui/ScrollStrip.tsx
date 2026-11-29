import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CSSProperties, ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Which ends of the strip have content out of view, and where its row sits (for the edge buttons). */
interface Overflow {
  start: boolean;
  end: boolean;
  top: number;
  height: number;
}
const NONE: Overflow = { start: false, end: false, top: 0, height: 0 };

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The fade at an end that has more content (its edge button sits on it): a mask, so it works on any background. */
const fadeMask = ({ start, end }: Overflow): CSSProperties | undefined => {
  if (!start && !end) return undefined;
  const stops = [start ? 'transparent 0, #000 var(--strip-fade)' : '#000 0', end ? '#000 calc(100% - var(--strip-fade)), transparent 100%' : '#000 100%'];
  const mask = `linear-gradient(to right, ${stops.join(', ')})`;
  return { maskImage: mask, WebkitMaskImage: mask };
};

interface ScrollStripProps {
  /** One row (a tab list, a row of filter chips) that may be wider than the space it gets. */
  children: ReactNode;
  /** Changes when the active item changes, to scroll it into view. */
  activeKey?: unknown;
  /** Finds the active item inside the row. */
  activeSelector?: string;
}

/**
 * A row that scrolls sideways when it doesn't fit (phones, long tab sets) and
 * says so: the end with more content fades out under a chevron button that
 * scrolls the row, and the active item is kept in view. When everything fits
 * nothing is added, so wide layouts look exactly as before.
 *
 * The chevrons are a pointer convenience (mouse users can't swipe): they are
 * out of the tab order and the accessibility tree, because the row's own
 * items stay reachable from the keyboard and the active one is scrolled to.
 */
export const ScrollStrip = ({ children, activeKey, activeSelector = '[aria-selected="true"]' }: ScrollStripProps) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<Overflow>(NONE);

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const max = scroller.scrollWidth - scroller.clientWidth;
    if (max <= 1) {
      setOverflow((prev) => (prev.start || prev.end ? NONE : prev));
      return;
    }
    const row = scroller.firstElementChild?.getBoundingClientRect();
    const wrapper = wrapperRef.current?.getBoundingClientRect();
    const next = {
      start: scroller.scrollLeft > 1,
      end: scroller.scrollLeft < max - 1,
      top: row && wrapper ? row.top - wrapper.top : 0,
      height: row?.height ?? 0,
    };
    setOverflow((prev) => (prev.start === next.start && prev.end === next.end && prev.top === next.top && prev.height === next.height ? prev : next));
  }, []);

  // After every render (items, counts or labels may have changed width) and on resize.
  useLayoutEffect(() => measure());
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => observer.disconnect();
  }, [measure]);

  // Keep the active item in view (a deep link to the last tab on a phone, or arrowing past the edge).
  useEffect(() => {
    const scroller = scrollerRef.current;
    const active = scroller?.querySelector(activeSelector);
    if (!scroller || !active || scroller.scrollWidth - scroller.clientWidth <= 1) return;
    const box = scroller.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    const fade = 48;
    if (rect.left < box.left + fade) scroller.scrollLeft -= box.left + fade - rect.left;
    else if (rect.right > box.right - fade) scroller.scrollLeft += rect.right - (box.right - fade);
  }, [activeKey, activeSelector]);

  const scrollByPage = (direction: 1 | -1) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollBy({ left: direction * Math.max(120, scroller.clientWidth * 0.6), behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  const edgeButton = (side: 'start' | 'end') => (
    <button
      type="button"
      data-strip-scroll={side}
      aria-hidden="true"
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => scrollByPage(side === 'end' ? 1 : -1)}
      style={{ top: overflow.top, height: overflow.height }}
      className={`absolute z-[1] flex w-8 items-center text-fg-muted transition-colors hover:text-fg pointer-coarse:min-h-11 pointer-coarse:w-11 ${side === 'end' ? 'right-0 justify-end' : 'left-0 justify-start'}`}
    >
      {side === 'end' ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
    </button>
  );

  return (
    <div ref={wrapperRef} className="relative min-w-0">
      <div
        ref={scrollerRef}
        onScroll={measure}
        style={fadeMask(overflow)}
        // py-1/-my-1: room for the items' focus ring, which a scroll container would otherwise clip.
        className="relative -my-1 overflow-x-auto overflow-y-hidden overscroll-x-contain py-1 no-scrollbar [--strip-fade:40px] pointer-coarse:[--strip-fade:52px]"
      >
        {children}
      </div>
      {overflow.start && edgeButton('start')}
      {overflow.end && edgeButton('end')}
    </div>
  );
};
