import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const email = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('./demoRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./demoRequest')>()),
  openEmailApp: (href: string) => email.open(href),
}));

import { COMPANY, FEATURES, LEADERS, NAV_LINKS, PAGE_TITLE, SECURITY_POINTS } from './content';
import { LandingPage } from './LandingPage';

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <LandingPage />
    </MemoryRouter>
  );

const hero = () => screen.getByRole('region', { name: /Connect Your Team/ });
const demoDialog = () => document.querySelector<HTMLDialogElement>('dialog.lp-modal')!;
const menuDialog = () => document.querySelector<HTMLDialogElement>('dialog.lp-drawer')!;

beforeEach(() => {
  email.open.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('Landing page: content and links', () => {
  it('shows the hero copy and its two actions', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Connect Your Team. Simplify Your Work.');
    expect(
      within(hero()).getByText(
        'Chat, Meetings, Projects, Tasks and more — everything your team needs to collaborate, communicate and get work done in one connected workspace.'
      )
    ).toBeInTheDocument();
    expect(within(hero()).getByRole('link', { name: 'Get Started Free' })).toHaveAttribute('href', '/signup');
    expect(within(hero()).getByRole('button', { name: 'Request a Demo' })).toBeInTheDocument();
  });

  it('sends every "Get Started" to sign-up and every "Log in" to sign-in', () => {
    renderPage();
    const getStarted = screen.getAllByRole('link', { name: /^Get Started/, hidden: true });
    expect(getStarted.length).toBeGreaterThanOrEqual(4); // bar, drawer, hero, final call to action, footer
    for (const link of getStarted) expect(link).toHaveAttribute('href', '/signup');
    const logIn = screen.getAllByRole('link', { name: /^Log in$/, hidden: true });
    expect(logIn.length).toBeGreaterThanOrEqual(3);
    for (const link of logIn) expect(link).toHaveAttribute('href', '/login');
  });

  it('links each navigation item to a section that exists on the page', () => {
    renderPage();
    const bar = screen.getAllByRole('navigation', { name: 'Main' })[0];
    expect(within(bar).getAllByRole('link').map((link) => link.textContent)).toEqual(NAV_LINKS.map((link) => link.label));
    for (const { id, label } of NAV_LINKS) {
      expect(within(bar).getByRole('link', { name: label })).toHaveAttribute('href', `#${id}`);
      expect(document.getElementById(id), `section #${id}`).not.toBeNull();
    }
  });

  it('scrolls to the section when a navigation link is clicked', () => {
    renderPage();
    const scroll = vi.fn();
    const target = document.getElementById('contact')!;
    target.scrollIntoView = scroll;
    fireEvent.click(within(screen.getAllByRole('navigation', { name: 'Main' })[0]).getByRole('link', { name: 'Contact' }));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }));
    expect(document.activeElement).toBe(target);
  });

  it('keeps the page short: hero, features, about, contact — and covers every implemented capability', () => {
    renderPage();
    const main = screen.getByRole('main');
    expect(within(main).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'What your team can do in SmartConnect',
      'Built by Smart Software Services in Pune',
      'Bring Your Team Together with SmartConnect.',
    ]);
    const features = screen.getByRole('region', { name: 'What your team can do in SmartConnect' });
    for (const { title } of FEATURES) expect(within(features).getByRole('heading', { name: title })).toBeInTheDocument();
    expect(within(features).getByRole('heading', { name: 'How your workspace is protected' })).toBeInTheDocument();
    for (const { text } of SECURITY_POINTS) expect(within(features).getByText(text)).toBeInTheDocument();
    const text = features.textContent ?? '';
    for (const capability of [/channels/i, /direct/i, /audio or video call/i, /screen/i, /schedule a meeting/i, /projects?/i, /tasks/i, /roles/i, /organization/i, /notifications|real-time feed/i]) {
      expect(text, String(capability)).toMatch(capability);
    }
  });

  it('keeps the design decisions: one accent, quiet type, section labels as channel names', () => {
    renderPage();
    const main = screen.getByRole('main');
    // Signature: each section is labelled like a SmartConnect channel.
    expect([...main.querySelectorAll('.lp-channel')].map((c) => c.textContent)).toEqual(['#features', '#about-us', '#contact']);
    // No pill badge above the headline, no gradient text spans.
    expect(main.querySelector('.lp-pill, .lp-gradient-text')).toBeNull();
    // One primary and one secondary action in the hero, nothing stacked under them.
    const hero = screen.getByRole('region', { name: /Connect Your Team/ });
    expect(within(hero).getAllByRole('link').map((a) => a.textContent)).toEqual(['Get Started Free']);
    expect(within(hero).getAllByRole('button').map((b) => b.textContent)).toEqual(['Request a Demo']);
  });

  it('makes no security claim the application cannot back (no certifications or guarantees)', () => {
    renderPage();
    const text = screen.getByRole('main').textContent ?? '';
    expect(text).not.toMatch(/certif|ISO|SOC ?2|GDPR|HIPAA|compliant|end-to-end|guarantee|100%|military|bank-grade/i);
  });

  it('uses the original brand, product and leadership images', () => {
    renderPage();
    const logos = screen.getAllByRole('img', { name: 'SmartConnect', hidden: true });
    expect(logos.length).toBeGreaterThanOrEqual(2); // bar and footer (and the drawer)
    for (const logo of logos) expect(logo).toHaveAttribute('src', '/brand/smartconnect-logo.png');

    const product = within(hero()).getByRole('img', { name: /SmartConnect on a laptop/ });
    expect(product).toHaveAttribute('src', '/lapphone.png');
    expect(product).toHaveAttribute('width', '1672');
    expect(product).toHaveAttribute('height', '941');
    expect(product).toHaveAttribute('loading', 'eager');
    expect(product).toHaveAttribute('fetchpriority', 'high');

    const founder = screen.getByRole('img', { name: /Mr\. Sanjay Wadatkar, Founder and CEO/ });
    expect(founder).toHaveAttribute('src', '/owner.png');
    expect(founder).toHaveAttribute('loading', 'lazy');
    const coFounder = screen.getByRole('img', { name: /Mrs\. Vandana Wadatkar, Co-Founder and Managing Director/ });
    expect(coFounder).toHaveAttribute('src', '/coowner.png');
    expect(coFounder).toHaveAttribute('loading', 'lazy');
  });

  it('layers the decorative background behind the product image, as a separate element', () => {
    renderPage();
    const background = screen.getByTestId('hero-background');
    const product = within(hero()).getByRole('img', { name: /SmartConnect on a laptop/ });
    expect(background).toHaveAttribute('aria-hidden', 'true');
    expect(background.parentElement).toBe(product.parentElement);
    // Earlier in the same stacking context = drawn behind it.
    expect(background.compareDocumentPosition(product) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(background).not.toContainElement(product);
  });

  it('draws the supplied lavender background image in that layer, decorative and at its natural size', () => {
    renderPage();
    const image = screen.getByTestId('hero-background').querySelector('img')!;
    expect(image).toHaveAttribute('src', '/lavender-bg.png');
    expect(image).toHaveAttribute('alt', ''); // decorative: not announced
    expect(image).toHaveAttribute('width', '1671');
    expect(image).toHaveAttribute('height', '941');
    expect(image).toHaveAttribute('loading', 'eager'); // above the fold
    expect(image).not.toHaveAttribute('fetchpriority', 'high'); // the product image goes first
  });

  it('presents the leadership with names and titles', () => {
    renderPage();
    const section = screen.getByRole('region', { name: 'Leadership' });
    for (const leader of LEADERS) {
      expect(within(section).getByText(leader.name)).toBeInTheDocument();
      expect(within(section).getByText(leader.role)).toBeInTheDocument();
      // Round portrait: the photo itself, framed by CSS (never edited).
      expect(within(section).getByRole('img', { name: leader.alt })).toHaveAttribute('src', leader.image.src);
    }
    expect(LEADERS.map((leader) => [leader.name, leader.role])).toEqual([
      ['Mr. Sanjay Wadatkar', 'Founder & CEO'],
      ['Mrs. Vandana Wadatkar', 'Co-Founder & Managing Director'],
    ]);
  });

  it('introduces the company with its website, and gives the contact details', () => {
    renderPage();
    const about = screen.getByRole('region', { name: 'Built by Smart Software Services in Pune' });
    expect(within(about).getByText(/software and digital product company building websites/)).toBeInTheDocument();
    const site = within(about).getByRole('link', { name: /Visit smartsoftwareservice\.com/ });
    expect(site).toHaveAttribute('href', 'https://smartsoftwareservice.com/');
    expect(site).toHaveAttribute('target', '_blank');
    expect(site).toHaveAttribute('rel', 'noopener noreferrer');

    const contact = screen.getByRole('list', { name: 'Contact' });
    expect(within(contact).getByRole('link', { name: COMPANY.phone })).toHaveAttribute('href', 'tel:+917066511234');
    expect(within(contact).getByRole('link', { name: COMPANY.email })).toHaveAttribute('href', 'mailto:hr@smartsoftwareservice.com');
    expect(within(contact).getByRole('link', { name: new RegExp(COMPANY.address.slice(0, 20)) })).toHaveAttribute('href', COMPANY.mapsHref);
  });

  it('shows the final call to action and a footer with the tagline and copyright', () => {
    renderPage();
    const final = screen.getByRole('region', { name: 'Bring Your Team Together with SmartConnect.' });
    expect(within(final).getByText('Give your team one connected place to communicate, collaborate and move work forward.')).toBeInTheDocument();
    expect(within(final).getByRole('link', { name: 'Get Started Free' })).toHaveAttribute('href', '/signup');
    expect(within(final).getByRole('button', { name: 'Request a Demo' })).toBeInTheDocument();

    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByText('Work together. Connect better.')).toBeInTheDocument();
    expect(within(footer).getByText(new RegExp(`© ${new Date().getFullYear()} Smart Software Services Pvt\\. Ltd\\.`))).toBeInTheDocument();
    // No Privacy Policy or Terms pages exist, so none are linked.
    expect(within(footer).queryByRole('link', { name: /privacy|terms/i })).toBeNull();
  });

  it('sets the page title and lets the page scroll while shown, and restores both afterwards', () => {
    document.title = 'SmartConnect';
    const { unmount } = renderPage();
    expect(document.title).toBe(PAGE_TITLE);
    expect(document.documentElement).toHaveClass('lp-page');
    unmount();
    expect(document.title).toBe('SmartConnect');
    expect(document.documentElement).not.toHaveClass('lp-page');
  });
});

describe('Landing page: mobile menu', () => {
  it('opens from the menu button and closes with Escape, the close button or a link', () => {
    renderPage();
    const button = screen.getByRole('button', { name: 'Open menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(menuDialog()).not.toHaveAttribute('open');

    fireEvent.click(button);
    expect(menuDialog()).toHaveAttribute('open');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(document.documentElement).toHaveClass('lp-scroll-lock');
    const links = within(menuDialog()).getAllByRole('link').map((link) => link.textContent);
    expect(links).toEqual([...NAV_LINKS.map((link) => link.label), 'Get Started Free', 'Log in']);
    expect(document.activeElement).toHaveTextContent(NAV_LINKS[0].label);

    fireEvent.keyDown(menuDialog(), { key: 'Escape' });
    expect(menuDialog()).not.toHaveAttribute('open');
    expect(document.documentElement).not.toHaveClass('lp-scroll-lock');
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    fireEvent.click(within(menuDialog()).getByRole('button', { name: 'Close menu' }));
    expect(menuDialog()).not.toHaveAttribute('open');

    fireEvent.click(button);
    fireEvent.click(within(menuDialog()).getByRole('link', { name: 'Features' }));
    expect(menuDialog()).not.toHaveAttribute('open');
  });

  it('opens the demo form from the menu', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(within(menuDialog()).getByRole('button', { name: 'Request a Demo' }));
    expect(menuDialog()).not.toHaveAttribute('open');
    expect(demoDialog()).toHaveAttribute('open');
  });
});

describe('Landing page: demo request', () => {
  const open = () => {
    renderPage();
    fireEvent.click(within(hero()).getByRole('button', { name: 'Request a Demo' }));
    return within(demoDialog());
  };
  const fill = (form: ReturnType<typeof open>, values: Record<string, string>) => {
    for (const [label, value] of Object.entries(values)) fireEvent.change(form.getByLabelText(label), { target: { value } });
  };

  it('opens a labelled dialog with the name field focused', () => {
    const form = open();
    expect(demoDialog()).toHaveAttribute('open');
    expect(demoDialog()).toHaveAccessibleName('Request a demo');
    expect(document.activeElement).toBe(form.getByLabelText('Full name'));
    expect(form.getByText(/Your request opens in your e-mail app, addressed to hr@smartsoftwareservice\.com/)).toBeInTheDocument();
  });

  it('validates the required fields and the e-mail address, and sends nothing until they are right', () => {
    const form = open();
    fireEvent.click(form.getByRole('button', { name: 'Continue in e-mail' }));
    expect(form.getByText('Enter your name.')).toBeInTheDocument();
    expect(form.getByText('Enter your work e-mail.')).toBeInTheDocument();
    expect(form.getByText('Enter your company or team name.')).toBeInTheDocument();
    expect(form.getByLabelText('Full name')).toHaveAttribute('aria-invalid', 'true');
    expect(form.getByLabelText('Full name')).toHaveAccessibleDescription('Enter your name.');
    expect(document.activeElement).toBe(form.getByLabelText('Full name'));
    expect(email.open).not.toHaveBeenCalled();

    // An error clears as soon as the field is right; a bad address and phone are explained.
    fill(form, { 'Full name': 'Asha Patil', 'Work e-mail': 'asha@', 'Phone (optional)': 'call me' });
    expect(form.queryByText('Enter your name.')).toBeNull();
    expect(form.getByText('Enter an e-mail address like name@company.com.')).toBeInTheDocument();
    expect(form.getByText('Enter a phone number using digits, spaces and an optional +.')).toBeInTheDocument();
    fireEvent.click(form.getByRole('button', { name: 'Continue in e-mail' }));
    expect(document.activeElement).toBe(form.getByLabelText('Work e-mail'));
    expect(email.open).not.toHaveBeenCalled();
  });

  it('shows an error only after a field is left, not while it is first typed', () => {
    const form = open();
    fill(form, { 'Work e-mail': 'asha' });
    expect(form.queryByText('Enter an e-mail address like name@company.com.')).toBeNull();
    fireEvent.blur(form.getByLabelText('Work e-mail'));
    expect(form.getByText('Enter an e-mail address like name@company.com.')).toBeInTheDocument();
  });

  it('opens the e-mail app with the complete request, then says plainly that it is not sent yet', async () => {
    const form = open();
    fill(form, {
      'Full name': 'Asha Patil',
      'Work e-mail': 'asha@acme.in',
      Company: 'Acme Logistics',
      'Team size (optional)': '11–50',
      'Phone (optional)': '+91 98765 43210',
      'What would you like to see? (optional)': 'Meetings & tasks',
    });
    fireEvent.click(form.getByRole('button', { name: 'Continue in e-mail' }));

    expect(email.open).toHaveBeenCalledTimes(1);
    const href = email.open.mock.calls[0][0] as string;
    expect(href.startsWith('mailto:hr@smartsoftwareservice.com?')).toBe(true);
    const params = new URLSearchParams(href.slice(href.indexOf('?') + 1));
    expect(params.get('subject')).toBe('SmartConnect demo request: Acme Logistics');
    const body = params.get('body')!;
    for (const line of ['Name: Asha Patil', 'Work e-mail: asha@acme.in', 'Company: Acme Logistics', 'Team size: 11–50', 'Phone: +91 98765 43210', 'Meetings & tasks']) {
      expect(body).toContain(line);
    }
    expect(body).toContain('\r\n'); // RFC 6068 line breaks

    const status = form.getByRole('status');
    expect(status).toHaveTextContent('Your request is ready in your e-mail app');
    expect(status).toHaveTextContent('It is not sent until you do.');
    expect(document.activeElement).toBe(form.getByRole('heading', { name: 'Your request is ready in your e-mail app' }));

    // Fallback: copy the text by hand.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () => {
      fireEvent.click(form.getByRole('button', { name: 'Copy request' }));
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('To: hr@smartsoftwareservice.com'));
    expect(form.getByText('Copied. Paste it into a new e-mail.')).toBeInTheDocument();

    // Done closes; the next request starts empty.
    fireEvent.click(form.getByRole('button', { name: 'Done' }));
    expect(demoDialog()).not.toHaveAttribute('open');
    fireEvent.click(within(hero()).getByRole('button', { name: 'Request a Demo' }));
    expect(within(demoDialog()).getByLabelText('Full name')).toHaveValue('');
  });

  it('reports a failure to open the e-mail app and still offers the text and phone number', () => {
    email.open.mockImplementation(() => {
      throw new Error('blocked');
    });
    const form = open();
    fill(form, { 'Full name': 'Asha Patil', 'Work e-mail': 'asha@acme.in', Company: 'Acme' });
    fireEvent.click(form.getByRole('button', { name: 'Continue in e-mail' }));
    expect(form.getByRole('alert')).toHaveTextContent('We could not open your e-mail app');
    expect((form.getByLabelText('Your request') as HTMLTextAreaElement).value).toContain('Company: Acme');
    expect(form.getByRole('link', { name: COMPANY.phone })).toHaveAttribute('href', COMPANY.phoneHref);
  });

  it('keeps an unfinished request when closed, and closes with Escape', () => {
    const form = open();
    fill(form, { 'Full name': 'Asha' });
    fireEvent.keyDown(demoDialog(), { key: 'Escape' });
    expect(demoDialog()).not.toHaveAttribute('open');
    fireEvent.click(within(hero()).getByRole('button', { name: 'Request a Demo' }));
    expect(form.getByLabelText('Full name')).toHaveValue('Asha');
  });
});
