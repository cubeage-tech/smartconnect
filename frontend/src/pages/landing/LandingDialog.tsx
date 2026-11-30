import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

/**
 * A modal built on the native <dialog> element, for the landing page's mobile
 * menu and demo-request form. showModal() gives the browser's own focus
 * containment, top layer and inert background; this adds what it leaves out:
 * Escape and backdrop clicks close through the parent's state (so the state
 * and the element never disagree), the page behind stops scrolling, focus
 * moves to `initialFocus` on open and back on close to `returnFocus` or,
 * without one, to whatever had focus when it opened (Safari does not focus a
 * button on click, so a fixed opener is passed where there is one).
 *
 * Environments without showModal (jsdom, very old browsers) fall back to the
 * `open` attribute, so the content still renders and works.
 */
export const LandingDialog = ({
  open,
  onClose,
  labelledBy,
  className,
  initialFocus,
  returnFocus,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  className: string;
  initialFocus?: RefObject<HTMLElement | null>;
  returnFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  // A click counts as "outside" only when it also started outside: selecting
  // text in a field and releasing over the backdrop must not close the form.
  const pressedOutside = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      initialFocus?.current?.focus();
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      const target = returnFocus?.current ?? returnTo.current;
      if (target?.isConnected) target.focus();
      returnTo.current = null;
    }
  }, [open, initialFocus, returnFocus]);

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.classList.add('lp-scroll-lock');
    return () => root.classList.remove('lp-scroll-lock');
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={labelledBy}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
      }}
      // Other ways a browser cancels a dialog (e.g. a phone's back gesture).
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedOutside.current) onClose();
        pressedOutside.current = false;
      }}
    >
      {children}
    </dialog>
  );
};
