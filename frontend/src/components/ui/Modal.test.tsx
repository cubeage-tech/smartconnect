import { fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Modal } from './Modal';

/**
 * The shared dialog shell: labelling, the close control, keyboard behaviour
 * (Escape, focus trap, focus return), background scroll lock, and the
 * structure that keeps the header and footer in place while the body scrolls.
 * Real sizes and responsive layout are verified in a browser
 * (e2e/modal-responsive.spec.ts) — jsdom has no layout.
 */

const footer = (
  <>
    <button type="button">Restore defaults</button>
    <button type="button">Cancel</button>
    <button type="button">Save</button>
  </>
);

afterEach(() => {
  document.documentElement.style.overflow = '';
});

describe('Modal', () => {
  it('is a labelled modal dialog with a named close button', () => {
    render(
      <Modal title="Call & notification sounds" subtitle="Saved to your account" onClose={vi.fn()} footer={footer}>
        <input aria-label="Name" />
      </Modal>
    );
    const dialog = screen.getByRole('dialog', { name: 'Call & notification sounds' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeInTheDocument();
  });

  it('close button: a 44×44 target with a keyboard focus ring and hover/active feedback', () => {
    render(<Modal title="T" onClose={vi.fn()}>body</Modal>);
    const close = screen.getByRole('button', { name: 'Close dialog' });
    const cls = close.className.split(/\s+/);
    // h-11 / w-11 = 2.75rem = 44px (measured in a real browser in the E2E spec).
    expect(cls).toEqual(expect.arrayContaining(['h-11', 'w-11', 'inline-flex', 'items-center', 'justify-center']));
    // The shared focus ring: shown for keyboard focus only (:focus-visible), 2px, offset, focus token.
    expect(cls).toEqual(
      expect.arrayContaining(['focus-visible:outline', 'focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-focus'])
    );
    expect(cls).toEqual(expect.arrayContaining(['hover:bg-surface-tertiary', 'active:bg-surface-secondary', 'disabled:opacity-50']));
    // The glyph stays small inside the large target.
    expect(close.querySelector('svg')).toHaveAttribute('width', '18');
  });

  it('close button, Escape and a backdrop click close it; a click inside does not', () => {
    const onClose = vi.fn();
    render(<Modal title="T" onClose={onClose}><p>Inside</p></Modal>);
    fireEvent.mouseDown(screen.getByText('Inside'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('moves focus inside, keeps Tab and Shift+Tab inside, and returns focus on close', () => {
    // jsdom has no layout, so every offsetParent is null and the trap would see
    // no visible controls; give elements one as a browser would.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return (this as HTMLElement).parentElement; } });
    onTestFinished(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', original);
    });
    const Opener = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open</button>
          {open && (
            <Modal title="T" onClose={() => setOpen(false)} footer={footer}>
              <input aria-label="Name" />
            </Modal>
          )}
        </>
      );
    };
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(name); // first field, not the close button
    const close = screen.getByRole('button', { name: 'Close dialog' });
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close); // wraps from the last control to the first
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(save); // and back
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it.each([
    ['', false],
    [' (React StrictMode, as in development: the open effect runs twice)', true],
  ])('a field that asks for focus (autoFocus) keeps it, even after other controls; closing still returns focus to the opener%s', (_label, strict) => {
    const Opener = () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open search</button>
          {open && (
            <Modal title="Search" onClose={() => setOpen(false)}>
              <button type="button">First tab</button>
              <input aria-label="Search people" autoFocus />
            </Modal>
          )}
        </>
      );
    };
    render(strict ? <StrictMode><Opener /></StrictMode> : <Opener />);
    const opener = screen.getByRole('button', { name: 'Open search' });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByLabelText('Search people'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('a dialog over a dialog (a confirmation): only the top one traps Tab and takes Escape; the one below gets focus back after', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return (this as HTMLElement).parentElement; } });
    onTestFinished(() => {
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', original);
    });
    const Stacked = () => {
      const [confirming, setConfirming] = useState(false);
      const [outerOpen, setOuterOpen] = useState(true);
      return outerOpen ? (
        <Modal title="Outer" onClose={() => setOuterOpen(false)} footer={<button type="button" onClick={() => setConfirming(true)}>Send</button>}>
          <input aria-label="Search" />
          {confirming && (
            <Modal
              title="Confirm"
              onClose={() => setConfirming(false)}
              footer={
                <>
                  <button type="button" onClick={() => setConfirming(false)}>No</button>
                  <button type="button">Yes</button>
                </>
              }
            >
              Sure?
            </Modal>
          )}
        </Modal>
      ) : null;
    };
    render(<Stacked />);
    const send = screen.getByRole('button', { name: 'Send' });
    send.focus();
    fireEvent.click(send);
    const confirm = screen.getByRole('dialog', { name: 'Confirm' });
    const yes = screen.getByRole('button', { name: 'Yes' });
    const closeConfirm = within(confirm).getByRole('button', { name: 'Close dialog' });
    // From a control in the middle, Tab is left to the browser (moves on to the next control) — the
    // dialog underneath must not cancel it and pull focus back (it used to, on every Tab).
    closeConfirm.focus();
    expect(fireEvent.keyDown(document, { key: 'Tab' }), 'Tab not cancelled').toBe(true);
    expect(document.activeElement).toBe(closeConfirm);
    expect(fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })).toBe(false); // first → wraps to last
    expect(document.activeElement).toBe(yes);
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false); // last → wraps to first, still in the confirmation
    expect(document.activeElement).toBe(closeConfirm);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Confirm' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument(); // only the top one closed
    expect(document.activeElement).toBe(send); // focus back where it was
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Outer' })).toBeNull();
  });

  it('locks the page scroll while open and restores the page’s own value, also with a dialog over a dialog', () => {
    document.documentElement.style.overflow = 'auto';
    const outer = render(<Modal title="Outer" onClose={vi.fn()}>outer</Modal>);
    expect(document.documentElement.style.overflow).toBe('hidden');
    const inner = render(<Modal title="Inner" onClose={vi.fn()}>inner</Modal>);
    inner.unmount();
    expect(document.documentElement.style.overflow).toBe('hidden'); // the outer one is still open
    outer.unmount();
    expect(document.documentElement.style.overflow).toBe('auto');
  });

  it('long content scrolls in the body only, between a fixed header and footer', () => {
    render(
      <Modal title="Long" onClose={vi.fn()} footer={footer}>
        {Array.from({ length: 80 }, (_, i) => (
          <p key={i}>Line {i}</p>
        ))}
      </Modal>
    );
    const dialog = screen.getByRole('dialog');
    const body = dialog.querySelector('[data-modal-body]')!;
    const foot = dialog.querySelector('[data-modal-footer]')!;
    expect(body.className.split(/\s+/)).toEqual(expect.arrayContaining(['min-h-0', 'flex-1', 'overflow-y-auto', 'overscroll-contain']));
    expect(foot.className.split(/\s+/)).toContain('shrink-0');
    expect(dialog.firstElementChild!.className.split(/\s+/)).toContain('shrink-0'); // header
    // The dialog itself is capped to the dynamic viewport on phones and wider screens.
    expect(dialog.className.split(/\s+/)).toEqual(expect.arrayContaining(['max-h-[92dvh]', 'sm:max-h-[85dvh]', 'flex', 'flex-col']));
  });

  it('footer: keeps the caller’s order, wraps instead of squeezing, and sizes buttons for touch', () => {
    render(<Modal title="T" onClose={vi.fn()} footer={footer}>body</Modal>);
    const foot = screen.getByRole('dialog').querySelector('[data-modal-footer]')!;
    expect(Array.from(foot.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Restore defaults', 'Cancel', 'Save']);
    const cls = foot.className.split(/\s+/);
    expect(cls).toEqual(expect.arrayContaining(['flex', 'flex-wrap', 'justify-end', 'gap-2']));
    // Phones (< 640px): buttons share the rows and are 44px tall; any touch screen: 44px tall.
    expect(cls).toEqual(expect.arrayContaining(['max-sm:[&>*]:grow', 'max-sm:[&>*]:min-h-11', 'pointer-coarse:[&>*]:min-h-11']));
    // Not full width on desktop: no unconditional grow / w-full on the children.
    expect(cls).not.toContain('[&>*]:grow');
    expect(cls).not.toContain('[&>*]:w-full');
  });

  it('has no footer region when none is given', () => {
    render(<Modal title="T" onClose={vi.fn()}>body</Modal>);
    expect(screen.getByRole('dialog').querySelector('[data-modal-footer]')).toBeNull();
  });
});
