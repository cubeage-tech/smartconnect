import { MoreHorizontal } from 'lucide-react';
import { KeyboardEvent, ReactNode, RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { placePopover, type PopoverBox } from '../../lib/reactions';
import { Layer } from '../ui/Layer';

export interface FormattingAction {
  /** Matches the inline toolbar button's data-format attribute. */
  id: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  run: () => void;
}

/** One 44px row per action, plus the menu's padding. */
const ROW = 44;
const PADDING = 12;
const WIDTH = 232;

const hiddenInline = (toolbar: HTMLElement | null) =>
  new Set(
    Array.from(toolbar?.querySelectorAll<HTMLElement>('[data-format]') ?? [])
      .filter((button) => getComputedStyle(button).display === 'none')
      .map((button) => button.dataset.format!)
  );

/**
 * Touch screens: the composer's formatting toolbar keeps its most used controls
 * inline at a 44px touch size and offers the rest here. Which ones are "the rest"
 * is decided by the toolbar's CSS (pointer and available width), read when the
 * menu opens — so the menu always lists exactly the controls that are not on
 * screen. Mouse layouts show every control inline and never render this button.
 *
 * Opened by touch or mouse, focus stays in the editor (no keyboard flicker on
 * tablets, the selection is kept); opened from the keyboard, focus moves into
 * the menu: arrows / Home / End move, Escape and Tab return to the button.
 */
export const FormattingMenu = ({ actions, toolbarRef, className = '' }: { actions: FormattingAction[]; toolbarRef: RefObject<HTMLElement | null>; className?: string }) => {
  const [open, setOpen] = useState<null | 'pointer' | 'keyboard'>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [box, setBox] = useState<PopoverBox | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const items = actions.filter((action) => hidden.has(action.id));

  const show = (how: 'pointer' | 'keyboard') => {
    setHidden(hiddenInline(toolbarRef.current));
    setOpen(how);
  };
  const close = (refocus: boolean) => {
    setOpen(null);
    setBox(null);
    if (refocus) triggerRef.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    setBox(placePopover(triggerRef.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { width: WIDTH, height: items.length * ROW + PADDING }));
  }, [open, items.length]);

  useEffect(() => {
    if (open === 'keyboard' && box) itemRefs.current.find(Boolean)?.focus();
  }, [open, box]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) => target instanceof Node && (menuRef.current?.contains(target) || triggerRef.current?.contains(target));
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) close(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      // Opened by touch or mouse, focus is still in the editor: leave it there.
      close(!!menuRef.current?.contains(document.activeElement));
    };
    const onScroll = (e: Event) => {
      if (!inside(e.target)) close(false);
    };
    const onResize = () => close(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (open) close(true);
    else show('keyboard');
  };
  const onItemKey = (e: KeyboardEvent, index: number) => {
    const count = items.length;
    const focus = (i: number) => itemRefs.current[(i + count) % count]?.focus();
    if (e.key === 'ArrowDown') focus(index + 1);
    else if (e.key === 'ArrowUp') focus(index - 1);
    else if (e.key === 'Home') focus(0);
    else if (e.key === 'End') focus(count - 1);
    else if (e.key === 'Tab') close(true);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-formatting-more=""
        aria-label="More formatting"
        title="More formatting"
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? menuId : undefined}
        // Like the other toolbar buttons: keep focus and the selection in the editor.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? close(false) : show('pointer'))}
        onKeyDown={onTriggerKey}
        className={`items-center justify-center rounded-md p-1.5 shrink-0 min-h-11 min-w-11 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
          open ? 'bg-brand-muted text-brand' : 'text-fg-subtle hover:bg-surface-tertiary hover:text-fg'
        } ${className}`}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {open && items.length > 0 && (
        <Layer>
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label="More formatting"
            style={box ? { top: box.top, left: box.left, width: box.width, maxHeight: box.height } : { visibility: 'hidden' }}
            className="fixed z-[165] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 shadow-xl animate-scale-in"
          >
            {items.map((action, index) => (
              <button
                key={action.id}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                role="menuitemcheckbox"
                aria-checked={action.active}
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  close(false);
                  action.run();
                }}
                onKeyDown={(e) => onItemKey(e, index)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  action.active ? 'bg-brand-soft text-brand' : 'text-fg hover:bg-surface-tertiary active:bg-surface-tertiary'
                }`}
              >
                <span className="shrink-0" aria-hidden="true">
                  {action.icon}
                </span>
                {action.label}
              </button>
            ))}
          </div>
        </Layer>
      )}
    </>
  );
};
