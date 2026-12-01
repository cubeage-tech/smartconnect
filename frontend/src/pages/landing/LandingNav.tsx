import { Menu, X } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { ASSETS, NAV_LINKS, ROUTES } from './content';
import { LandingDialog } from './LandingDialog';
import { scrollToSection } from './useLandingPage';

/** In-page link: a real #anchor (works without JavaScript), scrolled smoothly with it. */
export const SectionLink = ({ id, className, children, onNavigate }: { id: string; className?: string; children: React.ReactNode; onNavigate?: () => void }) => (
  <a
    href={`#${id}`}
    className={className}
    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onNavigate?.();
      scrollToSection(id);
    }}
  >
    {children}
  </a>
);

export const Logo = ({ height, className = '' }: { height: number; className?: string }) => (
  <img
    src={ASSETS.logo.src}
    width={Math.round((height * ASSETS.logo.width) / ASSETS.logo.height)}
    height={height}
    alt="SmartConnect"
    className={`lp-logo ${className}`}
    draggable={false}
  />
);

/**
 * Sticky top bar. From 1100 px the section links, Log in and Get Started sit
 * in the bar; below that a menu button opens the same destinations in a
 * drawer (Get Started stays in the bar from 560 px).
 */
export const LandingNav = ({ onRequestDemo }: { onRequestDemo: () => void }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  // The drawer is for narrow screens only: close it if the window grows past them.
  useEffect(() => {
    if (!menuOpen || typeof window.matchMedia !== 'function') return;
    const wide = window.matchMedia('(min-width: 1100px)');
    const onChange = () => wide.matches && setMenuOpen(false);
    wide.addEventListener?.('change', onChange);
    return () => wide.removeEventListener?.('change', onChange);
  }, [menuOpen]);

  const closeMenu = () => setMenuOpen(false);

  return (
    <header className={`lp-nav ${scrolled ? 'is-scrolled' : ''}`}>
      <div className="lp-container lp-nav__inner">
        <Link
          to="/"
          className="lp-nav__brand"
          aria-label="SmartConnect home"
          onClick={(event) => {
            event.preventDefault();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        >
          <Logo height={44} />
        </Link>

        <nav className="lp-nav__links" aria-label="Main">
          <ul>
            {NAV_LINKS.map((link) => (
              <li key={link.id}>
                <SectionLink id={link.id} className="lp-nav__link">
                  {link.label}
                </SectionLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="lp-nav__actions">
          <Link to={ROUTES.login} className="lp-nav__login">
            Log in
          </Link>
          <Link to={ROUTES.signup} className="lp-button lp-button--primary lp-button--sm lp-nav__cta">
            Get Started
          </Link>
          <button
            ref={menuButton}
            type="button"
            className="lp-icon-button lp-nav__menu"
            aria-label="Open menu"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-controls="lp-menu"
            onClick={() => setMenuOpen(true)}
          >
            <Menu size={22} aria-hidden="true" />
          </button>
        </div>
      </div>

      <LandingDialog open={menuOpen} onClose={closeMenu} labelledBy="lp-menu-title" className="lp-drawer" initialFocus={firstLink} returnFocus={menuButton}>
        <div className="lp-drawer__panel" id="lp-menu">
          <div className="lp-drawer__header">
            <h2 id="lp-menu-title" className="lp-visually-hidden">
              Menu
            </h2>
            <Logo height={34} />
            <button type="button" className="lp-icon-button" aria-label="Close menu" onClick={closeMenu}>
              <X size={22} aria-hidden="true" />
            </button>
          </div>
          <nav aria-label="Main">
            <ul className="lp-drawer__links">
              {NAV_LINKS.map((link, index) => (
                <li key={link.id}>
                  <a
                    ref={index === 0 ? firstLink : undefined}
                    href={`#${link.id}`}
                    className="lp-drawer__link"
                    onClick={(event) => {
                      event.preventDefault();
                      closeMenu();
                      // After the drawer has closed and the page can scroll again.
                      requestAnimationFrame(() => scrollToSection(link.id));
                    }}
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="lp-drawer__actions">
            <Link to={ROUTES.signup} className="lp-button lp-button--primary lp-button--block" onClick={closeMenu}>
              Get Started Free
            </Link>
            <button
              type="button"
              className="lp-button lp-button--secondary lp-button--block"
              onClick={() => {
                closeMenu();
                onRequestDemo();
              }}
            >
              Request a Demo
            </button>
            <Link to={ROUTES.login} className="lp-button lp-button--ghost lp-button--block" onClick={closeMenu}>
              Log in
            </Link>
          </div>
        </div>
      </LandingDialog>
    </header>
  );
};
