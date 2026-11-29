import { KeyboardEvent, ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { focusRing } from './Button';
import { Layer } from './Layer';

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

interface MenuProps {
  /** Accessible name of the trigger button. */
  label: string;
  /** Visible trigger content (icon and/or text). */
  trigger: ReactNode;
  items: MenuItem[];
  align?: 'left' | 'right';
  triggerClassName?: string;
}

type Box = { top: number; bottom: number; left: number; right: number };
export interface MenuPlacement {
  top: number;
  left: number;
  /** The menu scrolls when its items need more room than this. */
  maxHeight: number;
  side: 'below' | 'above';
}

/** Space kept between the menu and the viewport's edges, and between the menu and its trigger. */
const MARGIN = 8;
const GAP = 4;

/**
 * Where an open menu goes: below its trigger when it fits there, above when only
 * that fits, otherwise on the roomier side with its height capped (it scrolls).
 * Aligned to the trigger's right or left edge, and kept inside the viewport.
 */
export const placeMenu = (
  trigger: Box,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  align: 'left' | 'right'
): MenuPlacement => {
  const below = viewport.height - trigger.bottom - GAP - MARGIN;
  const above = trigger.top - GAP - MARGIN;
  const side = menu.height <= below || below >= above ? 'below' : 'above';
  const maxHeight = Math.max(0, Math.min(menu.height, side === 'below' ? below : above));
  const width = Math.min(menu.width, viewport.width - MARGIN * 2);
  const preferred = align === 'right' ? trigger.right - width : trigger.left;
  const left = Math.min(Math.max(preferred, MARGIN), viewport.width - width - MARGIN);
  const top = side === 'below' ? trigger.bottom + GAP : trigger.top - GAP - maxHeight;
  return { top, left, maxHeight, side };
};

/**
 * WAI-ARIA menu button: Enter/Space/ArrowDown open and focus the first item,
 * arrows move, Escape closes and returns focus, Tab closes and moves on, an
 * outside press closes. Renders nothing when there are no items (no empty menus).
 *
 * The open menu is rendered at the end of <body> (ui/Layer) with fixed
 * positioning. Declared in place it was absolutely positioned inside its
 * trigger's ancestors, so any of them with overflow hidden/auto cut it off:
 * the action menu of the last accounts in User Management lost most of its
 * items, Reactivate included. Now it is placed against the viewport (opening
 * upwards when there is no room below), follows its trigger on scroll and
 * resize, and closes if the trigger scrolls out of view.
 */
export const Menu = ({ label, trigger, items, align = 'left', triggerClassName = '' }: MenuProps) => {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<MenuPlacement | null>(null);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = items.filter((i) => !i.disabled);

  const close = useCallback((refocus = true) => {
    setOpen(false);
    setPlace(null);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const position = useCallback(() => {
    const triggerEl = triggerRef.current;
    const menuEl = menuRef.current;
    if (!triggerEl || !menuEl) return;
    const r = triggerEl.getBoundingClientRect();
    // The trigger scrolled out of view: a menu left on screen would belong to nothing visible.
    if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
      close(false);
      return;
    }
    setPlace(placeMenu(r, { width: menuEl.offsetWidth, height: menuEl.scrollHeight }, { width: window.innerWidth, height: window.innerHeight }, align));
  }, [align, close]);

  // Measured once rendered (hidden until placed), before it is painted.
  useLayoutEffect(() => {
    if (open) position();
  }, [open, position, items.length]);

  const placed = place !== null;
  useEffect(() => {
    if (open && placed) itemRefs.current.find((el) => el && !el.disabled)?.focus({ preventScroll: true });
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node && (!!triggerRef.current?.contains(target) || !!menuRef.current?.contains(target));
    const onDown = (e: Event) => {
      if (!inside(e.target)) close(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    let frame = 0;
    const reposition = (e?: Event) => {
      if (e?.target instanceof Node && menuRef.current?.contains(e.target)) return; // the menu's own scrolling
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, close, position]);

  if (items.length === 0) return null;

  const move = (from: number, delta: number) => {
    const focusable = itemRefs.current.filter((el): el is HTMLButtonElement => !!el && !el.disabled);
    const index = focusable.indexOf(itemRefs.current[from]!);
    focusable[(index + delta + focusable.length) % focusable.length]?.focus();
  };
  const onItemKey = (e: KeyboardEvent, index: number) => {
    if (e.key === 'ArrowDown') move(index, 1);
    else if (e.key === 'ArrowUp') move(index, -1);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') {
      // Back to the trigger; the browser's Tab then moves on from it, as if the menu were in place.
      close();
      return;
    } else return;
    e.preventDefault();
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`${focusRing} ${triggerClassName}`}
      >
        {trigger}
      </button>
      {open && enabled.length > 0 && (
        <Layer>
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            data-side={place?.side}
            style={place ? { top: place.top, left: place.left, maxHeight: place.maxHeight } : { top: 0, left: 0, visibility: 'hidden' }}
            // Above the app's layers that can hold a menu (drawer 105/110, dialog 150, sheet 160).
            className="fixed z-[175] min-w-[200px] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain bg-surface border border-line rounded-xl shadow-xl p-1.5"
          >
            {items.map((item, index) => (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                role="menuitem"
                type="button"
                disabled={item.disabled}
                tabIndex={-1}
                onKeyDown={(e) => onItemKey(e, index)}
                onClick={() => {
                  close(false);
                  item.onSelect();
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 pointer-coarse:min-h-11 text-sm font-medium rounded-lg text-left transition-colors disabled:opacity-50 ${focusRing} ${
                  item.danger ? 'text-danger hover:bg-danger-soft' : 'text-fg hover:bg-surface-tertiary'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
        </Layer>
      )}
    </div>
  );
};
