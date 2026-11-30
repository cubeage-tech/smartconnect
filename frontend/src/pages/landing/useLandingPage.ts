import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { PAGE_TITLE } from './content';

const prefersReducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Scrolls to an in-page section (smoothly unless the visitor asked for less
 * motion) and moves keyboard focus there, so the next Tab continues from the
 * section rather than from the link.
 */
export const scrollToSection = (id: string) => {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  if (window.location.hash !== `#${id}`) window.history.replaceState(window.history.state, '', `#${id}`);
};

/**
 * Page-level setup while the landing page is shown:
 *  - the app's global stylesheet locks <body> scrolling (the workspace shell
 *    scrolls inside its own panes); `lp-page` lets this page scroll normally;
 *  - the document title;
 *  - an in-page address (/#contact) scrolls to its section after load.
 * (Motion is one short entrance in CSS; nothing is revealed on scroll.)
 */
export const useLandingPage = (_root: RefObject<HTMLElement | null>) => {
  useLayoutEffect(() => {
    const html = document.documentElement;
    const previousTitle = document.title;
    html.classList.add('lp-page');
    document.title = PAGE_TITLE;
    return () => {
      html.classList.remove('lp-page');
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
  }, []);
};
