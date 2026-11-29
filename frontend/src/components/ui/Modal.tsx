import { X } from 'lucide-react';
import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { focusRing } from './Button';
import { Layer } from './Layer';

interface ModalProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'lg';
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The page behind an open dialog does not scroll (the document scrolls on
// <html>). Counted, so a dialog opened over another keeps the lock until the
// last one closes, and the page's own value comes back afterwards.
let openDialogs = 0;
let pageOverflow = '';
const lockPageScroll = () => {
  const root = document.documentElement;
  if (openDialogs++ === 0) {
    pageOverflow = root.style.overflow;
    root.style.overflow = 'hidden';
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--openDialogs === 0) root.style.overflow = pageOverflow;
  };
};

/**
 * Accessible dialog shell: role="dialog" + aria-modal, labelled by its title,
 * closes on Escape and on backdrop click, moves focus into the dialog on open,
 * keeps Tab / Shift+Tab inside it (T.32), and restores focus to the previously
 * focused element on close. Enters with a short scale/fade (reduced-motion
 * aware via index.css). While open, the page behind it does not scroll; only
 * the dialog body does, between a fixed header and footer.
 */
/**
 * Open dialogs, the topmost last. Only the topmost handles Tab and Escape: with
 * a confirmation open over another dialog, the dialog underneath must not pull
 * focus back to itself (they used to take turns, so Tab never left the
 * confirmation's first button).
 */
const dialogStack: HTMLElement[] = [];

export const Modal = ({ title, subtitle, onClose, children, footer, size = 'md' }: ModalProps) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Where focus was when the dialog opened — read while rendering, before a field
  // inside it takes focus itself (autoFocus), so closing can give focus back.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)));
  // The control focused on open, chosen once: React StrictMode (development) runs the
  // effect below twice, and its first cleanup hands focus back to the opener.
  const initialFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const previouslyFocused = opener;
    const self = dialogRef.current;
    if (self) dialogStack.push(self);
    const unlockPageScroll = lockPageScroll();
    const first = dialogRef.current?.querySelector<HTMLElement>(
      'input, textarea, select, button:not([data-modal-close]), [tabindex]:not([tabindex="-1"])'
    );
    // A field that took focus itself (autoFocus) keeps it; otherwise the first control.
    if (!initialFocus.current?.isConnected) {
      initialFocus.current = dialogRef.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : (first ?? dialogRef.current);
    }
    initialFocus.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (self && dialogStack[dialogStack.length - 1] !== self) return; // a dialog on top handles its own keys
      if (e.key === 'Escape') {
        // A nested dialog (e.g. a confirmation) handles its own Escape first.
        if (dialogRef.current && !dialogRef.current.contains(document.activeElement) && document.activeElement !== document.body) return;
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const nodes = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (nodes.length === 0) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (e.shiftKey && (document.activeElement === firstNode || !dialogRef.current.contains(document.activeElement))) {
        e.preventDefault();
        lastNode.focus();
      } else if (!e.shiftKey && (document.activeElement === lastNode || !dialogRef.current.contains(document.activeElement))) {
        e.preventDefault();
        firstNode.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const index = self ? dialogStack.indexOf(self) : -1;
      if (index >= 0) dialogStack.splice(index, 1);
      unlockPageScroll();
      previouslyFocused?.focus?.();
    };
  }, [opener]);

  return (
    <Layer>
    <div
      // T.39: on phones (< 640px) dialogs rise from the bottom edge as sheets; unchanged from 640px up.
      // QA H1/M2/L23: rendered at the end of <body> (ui/Layer) above the app header.
      className="fixed inset-0 z-[150] flex items-end justify-center bg-overlay animate-fade-in sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        // Height: the dynamic viewport (dvh) so mobile browser toolbars never push the footer off screen.
        className={`flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-line bg-surface pb-[env(safe-area-inset-bottom)] text-fg shadow-2xl outline-none animate-sheet-in sm:max-h-[85dvh] sm:rounded-2xl sm:pb-0 sm:animate-scale-in ${size === 'lg' ? 'max-w-2xl' : 'max-w-md'}`}
      >
        <div className="flex shrink-0 items-start gap-3 px-5 pb-3 pt-5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-base font-semibold tracking-[-0.01em] text-fg">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-fg-subtle">{subtitle}</p>}
          </div>
          {/* A 44×44 target (touch floor) with an 18px glyph; the negative margins
              keep the glyph centred on the title line and the header height unchanged. */}
          <button
            type="button"
            data-modal-close
            onClick={onClose}
            aria-label="Close dialog"
            className={`-mr-2.5 -mt-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-surface-tertiary hover:text-fg active:bg-surface-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRing}`}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {/* The only scrolling region; overscroll-contain keeps a fling at its end from scrolling the page. */}
        <div data-modal-body className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
          {children}
        </div>
        {footer && (
          // Wraps instead of squeezing. Phones (the bottom-sheet layout, < 640px):
          // the buttons share each row and are 44px tall; touch screens of any
          // width get the 44px height too. Desktop keeps compact right-aligned
          // buttons. Order is the caller's DOM order everywhere.
          <div
            data-modal-footer
            className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5 max-sm:[&>*]:grow max-sm:[&>*]:min-h-11 pointer-coarse:[&>*]:min-h-11"
          >
            {footer}
          </div>
        )}
      </div>
    </div>
    </Layer>
  );
};
