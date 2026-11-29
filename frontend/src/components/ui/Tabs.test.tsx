import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Tabs } from './Tabs';

const TABS = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'invitations', label: 'Invitations', count: 2 },
  { id: 'mine', label: 'My meetings' },
  { id: 'past', label: 'Past' },
];

const Harness = ({ initial = 'upcoming' }: { initial?: string }) => {
  const [value, setValue] = useState(initial);
  return <Tabs label="Meeting views" idPrefix="meetings" tabs={TABS} value={value} onChange={setValue} className="mb-6" />;
};

/** jsdom has no layout: give the strip's scroller a size, a content width and a scroll position. */
const layOut = (scroller: HTMLElement, { client, content, left = 0 }: { client: number; content: number; left?: number }) => {
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: client });
  Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: content });
  Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: left });
  act(() => {
    fireEvent.scroll(scroller);
  });
};

const scrollerOf = () => screen.getByRole('tablist').parentElement as HTMLElement;
const edge = (side: 'start' | 'end') => document.querySelector(`[data-strip-scroll="${side}"]`);

describe('Tabs', () => {
  it('keeps the tab semantics: one tablist, roving tabindex, arrows select', () => {
    render(<Harness />);
    const list = screen.getByRole('tablist', { name: 'Meeting views' });
    expect(list).toHaveClass('mb-6');
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Calendar' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Calendar' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Past' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows no scroll affordance when every tab fits', () => {
    render(<Harness />);
    layOut(scrollerOf(), { client: 600, content: 600 });
    expect(edge('start')).toBeNull();
    expect(edge('end')).toBeNull();
  });

  it('marks the side that has more tabs, and both sides in the middle', () => {
    render(<Harness />);
    const scroller = scrollerOf();
    layOut(scroller, { client: 300, content: 520 });
    expect(edge('start')).toBeNull();
    expect(edge('end')).not.toBeNull();
    layOut(scroller, { client: 300, content: 520, left: 100 });
    expect(edge('start')).not.toBeNull();
    expect(edge('end')).not.toBeNull();
    layOut(scroller, { client: 300, content: 520, left: 220 });
    expect(edge('start')).not.toBeNull();
    expect(edge('end')).toBeNull();
  });

  it('scrolls the strip from its edge buttons, which stay out of the tab order and the accessibility tree', () => {
    render(<Harness />);
    const scroller = scrollerOf();
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy as unknown as typeof scroller.scrollBy;
    layOut(scroller, { client: 300, content: 520 });
    const next = edge('end') as HTMLElement;
    expect(next).toHaveAttribute('aria-hidden', 'true');
    expect(next).toHaveAttribute('tabindex', '-1');
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: expect.any(Number) }));
    expect(scrollBy.mock.calls[0][0].left).toBeGreaterThan(0);
  });
});
