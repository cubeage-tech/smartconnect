import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Menu, placeMenu } from './Menu';

const VIEWPORT = { width: 400, height: 800 };
const box = (top: number, left: number, height = 40, width = 40) => ({ top, bottom: top + height, left, right: left + width });

describe('placeMenu', () => {
  it('opens below the trigger when the menu fits there', () => {
    expect(placeMenu(box(100, 300), { width: 220, height: 300 }, VIEWPORT, 'right')).toEqual({ top: 144, left: 120, maxHeight: 300, side: 'below' });
  });

  it('opens upwards when there is not enough room below (a trigger near the bottom of the screen)', () => {
    const p = placeMenu(box(740, 300), { width: 220, height: 300 }, VIEWPORT, 'right');
    expect(p).toEqual({ top: 740 - 4 - 300, left: 120, maxHeight: 300, side: 'above' });
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(740); // never over its own trigger
  });

  it('when neither side fits, uses the roomier one and caps the height so every item scrolls into reach', () => {
    const short = { width: 400, height: 320 };
    const p = placeMenu(box(200, 300), { width: 220, height: 400 }, short, 'right');
    expect(p.side).toBe('above');
    expect(p.maxHeight).toBe(200 - 4 - 8);
    expect(p.top).toBe(8);
  });

  it('stays inside the viewport at the right and left edges, and on screens narrower than the menu', () => {
    expect(placeMenu(box(100, 380, 40, 20), { width: 220, height: 100 }, VIEWPORT, 'left').left).toBe(400 - 220 - 8);
    expect(placeMenu(box(100, 0, 40, 20), { width: 220, height: 100 }, VIEWPORT, 'right').left).toBe(8);
    const narrow = placeMenu(box(100, 100), { width: 500, height: 100 }, { width: 320, height: 568 }, 'right');
    expect(narrow.left).toBe(8);
  });
});

/** jsdom has no layout: the trigger's box, the menu's size and the viewport are given here. */
let triggerBox = box(100, 300);
let menuHeight = 300;
const originals = {
  rect: Element.prototype.getBoundingClientRect,
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
  offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!,
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
};

beforeEach(() => {
  triggerBox = box(100, 300);
  menuHeight = 300;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const b = this.getAttribute('aria-haspopup') === 'menu' ? triggerBox : { top: 0, bottom: 0, left: 0, right: 0 };
    return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b } as DOMRect;
  };
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get(this: Element) { return this.getAttribute('role') === 'menu' ? menuHeight : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return this.getAttribute('role') === 'menu' ? 220 : 0; } });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: VIEWPORT.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEWPORT.height });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = originals.rect;
  Object.defineProperty(Element.prototype, 'scrollHeight', originals.scrollHeight);
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originals.offsetWidth);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originals.innerWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: originals.innerHeight });
  vi.restoreAllMocks();
});

const renderMenu = (onSelect = vi.fn()) => {
  const utils = render(
    // A clipping ancestor, like the User Management account card.
    <div data-testid="card" style={{ overflow: 'hidden', height: 60 }}>
      <Menu
        label="Actions for sam"
        trigger="⋮"
        align="right"
        items={[
          { id: 'reactivate', label: 'Reactivate', onSelect },
          { id: 'password', label: 'Set password…', onSelect: vi.fn() },
          { id: 'delete', label: 'Delete account', onSelect: vi.fn(), danger: true },
        ]}
      />
    </div>
  );
  return { ...utils, trigger: screen.getByRole('button', { name: 'Actions for sam' }) };
};

describe('Menu', () => {
  it('renders the open menu outside any clipping ancestor, fixed to the viewport, above the app layers', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Actions for sam' });
    expect(screen.getByTestId('card').contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
    expect(menu).toHaveClass('fixed', 'z-[175]', 'overflow-y-auto');
    expect(menu.style.visibility).toBe('');
    expect(menu).toHaveAttribute('data-side', 'below');
    expect(menu.style.top).toBe('144px');
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
  });

  it('opens upwards for a trigger near the bottom of the screen, every item reachable and clickable', () => {
    const onSelect = vi.fn();
    triggerBox = box(740, 300);
    const { trigger } = renderMenu(onSelect);
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    expect(menu).toHaveAttribute('data-side', 'above');
    expect(menu.style.top).toBe(`${740 - 4 - 300}px`);
    expect(menu.style.maxHeight).toBe('300px');
    const reactivate = screen.getByRole('menuitem', { name: 'Reactivate' });
    expect(reactivate).toHaveFocus();
    fireEvent.click(reactivate);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('follows its trigger when a scroll container scrolls or the window resizes, and closes once the trigger leaves the screen', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    triggerBox = box(500, 300);
    act(() => {
      fireEvent.scroll(screen.getByTestId('card'));
    });
    expect(menu).toHaveAttribute('data-side', 'above');
    expect(menu.style.top).toBe(`${500 - 4 - 300}px`);
    triggerBox = box(100, 200);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(menu).toHaveAttribute('data-side', 'below');
    expect(menu.style.left).toBe(`${240 - 220}px`);
    triggerBox = box(-80, 200);
    act(() => {
      fireEvent.scroll(screen.getByTestId('card'));
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('scrolling inside the menu itself does not move it', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    triggerBox = box(500, 300);
    act(() => {
      fireEvent.scroll(menu);
    });
    expect(menu.style.top).toBe('144px');
  });

  it('closes on a press outside it (keeping focus where the press went), on Escape (back to the trigger), and on Tab', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Reactivate' }));
    expect(screen.getByRole('menu')).toBeInTheDocument(); // a press inside does not close it
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Reactivate' }), { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('a second click on its trigger closes it', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
