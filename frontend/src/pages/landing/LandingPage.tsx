import { ArrowUpRight, Mail, MapPin, Phone } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ASSETS, COMPANY, FEATURES, HERO_BACKGROUND, LEADERS, ROUTES, SECURITY_POINTS, TAGLINE } from './content';
import { DemoRequestDialog } from './DemoRequestDialog';
import { LandingNav, Logo, SectionLink } from './LandingNav';
import { useLandingPage } from './useLandingPage';
import './landing.css';

/**
 * The public SmartConnect website at "/" for signed-out visitors (signed-in
 * people go straight to their workspace — see routes/HomeGate.tsx).
 *
 * Design direction (an unslop pass): dependable, organised, quietly warm.
 * Neutral ink surfaces and hairlines, the brand blue as the only accent, and
 * one rich moment — the real product on its lavender background. Section
 * labels are written like SmartConnect channel names, the page's one
 * signature detail. Styles live in landing.css under the `lp-` prefix.
 */
export const LandingPage = () => {
  const root = useRef<HTMLDivElement>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const openDemo = () => setDemoOpen(true);
  useLandingPage(root);

  return (
    <div ref={root} className="lp-root theme-fixed">
      <a href="#main" className="lp-skip-link">
        Skip to content
      </a>
      <LandingNav onRequestDemo={openDemo} />

      <main id="main" tabIndex={-1}>
        <Hero onRequestDemo={openDemo} />
        <Features />
        <About />
        <Contact onRequestDemo={openDemo} />
      </main>

      <Footer />
      <DemoRequestDialog open={demoOpen} onClose={() => setDemoOpen(false)} />
    </div>
  );
};

/** The signature: a section label written like a SmartConnect channel name. */
const Channel = ({ name }: { name: string }) => (
  <p className="lp-channel" aria-hidden="true">
    <span className="lp-channel__hash">#</span>
    {name}
  </p>
);

const CtaButtons = ({ onRequestDemo, tone = 'light' }: { onRequestDemo: () => void; tone?: 'light' | 'dark' }) => (
  <div className="lp-cta-row">
    <Link to={ROUTES.signup} className={`lp-button lp-button--lg ${tone === 'dark' ? 'lp-button--light' : 'lp-button--primary'}`}>
      Get Started Free
    </Link>
    <button type="button" className={`lp-button lp-button--lg ${tone === 'dark' ? 'lp-button--outline-dark' : 'lp-button--secondary'}`} onClick={onRequestDemo}>
      Request a Demo
    </button>
  </div>
);

const Hero = ({ onRequestDemo }: { onRequestDemo: () => void }) => (
  <section className="lp-hero" aria-labelledby="lp-hero-title">
    <div className="lp-container lp-hero__inner">
      <div className="lp-hero__head">
        <h1 id="lp-hero-title" className="lp-hero__title">
          <span>Connect Your Team.</span> <span>Simplify Your Work.</span>
        </h1>
        <div className="lp-hero__aside">
          <p className="lp-hero__text">
            Chat, Meetings, Projects, Tasks and more — everything your team needs to collaborate, communicate and get work done in one connected workspace.
          </p>
          <CtaButtons onRequestDemo={onRequestDemo} />
        </div>
      </div>

      {/*
        The page's one rich moment. Two separate layers: the lavender
        background behind, the laptop and phone showcase in front at its own
        proportions (object-fit: contain). On desktop the stage takes the rest
        of the window, and the visual is as large as fits in it whole.
      */}
      <div className="lp-hero__stage">
      <div className="lp-hero__visual">
        <div className={`lp-hero__backdrop ${HERO_BACKGROUND ? 'has-image' : ''}`} data-testid="hero-background" aria-hidden="true">
          {HERO_BACKGROUND && (
            // Decorative (empty alt). Loaded with the page but after the product image, which is the one that matters.
            <img className="lp-hero__background" src={HERO_BACKGROUND.src} width={HERO_BACKGROUND.width} height={HERO_BACKGROUND.height} alt="" loading="eager" decoding="async" />
          )}
        </div>
        <img
          className="lp-hero__product"
          src={ASSETS.product.src}
          width={ASSETS.product.width}
          height={ASSETS.product.height}
          alt="SmartConnect on a laptop, showing the workspace home with projects, tasks, meetings and recent activity, and on a phone in a video meeting"
          loading="eager"
          fetchPriority="high"
          decoding="async"
        />
      </div>
      </div>
    </div>
  </section>
);

const Features = () => (
  <section id="features" className="lp-section lp-section--tint" aria-labelledby="lp-features-title">
    <div className="lp-container lp-split">
      <div className="lp-split__head">
        <Channel name="features" />
        <h2 id="lp-features-title" className="lp-h2">
          What your team can do in SmartConnect
        </h2>
      </div>
      <div className="lp-split__body">
        <ul className="lp-rows">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <li key={title} className="lp-row">
              <Icon className="lp-row__icon" size={18} strokeWidth={1.5} aria-hidden="true" />
              <div>
                <h3 className="lp-h3">{title}</h3>
                <p>{text}</p>
              </div>
            </li>
          ))}
        </ul>
        <section className="lp-security" aria-labelledby="lp-security-title">
          <h3 id="lp-security-title" className="lp-h3">
            How your workspace is protected
          </h3>
          <ul className="lp-security__list">
            {SECURITY_POINTS.map(({ icon: Icon, text }) => (
              <li key={text}>
                <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                {text}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  </section>
);

const About = () => (
  <section id="about" className="lp-section" aria-labelledby="lp-about-title">
    <div className="lp-container lp-split">
      <div className="lp-split__head">
        <Channel name="about-us" />
        <h2 id="lp-about-title" className="lp-h2">
          Built by Smart Software Services in Pune
        </h2>
        <p className="lp-lead">
          A software and digital product company building websites, applications and software products for growing businesses since {COMPANY.since}. SmartConnect is
          designed, built and supported by the same team.
        </p>
        <a className="lp-text-link" href={COMPANY.website} target="_blank" rel="noopener noreferrer">
          Visit {COMPANY.websiteLabel}
          <ArrowUpRight size={18} strokeWidth={1.5} aria-hidden="true" />
          <span className="lp-visually-hidden"> (opens in a new tab)</span>
        </a>
      </div>

      <section className="lp-split__body lp-leaders" aria-labelledby="lp-leadership-title">
        <h3 id="lp-leadership-title" className="lp-visually-hidden">
          Leadership
        </h3>
        <ul className="lp-leaders__list">
          {LEADERS.map((leader) => (
            <li key={leader.name} className="lp-leader">
              <div className="lp-leader__photo">
                <img
                  src={leader.image.src}
                  width={leader.image.width}
                  height={leader.image.height}
                  alt={leader.alt}
                  loading="lazy"
                  decoding="async"
                  style={{ objectPosition: leader.focus, transform: leader.zoom === 1 ? undefined : `scale(${leader.zoom})`, transformOrigin: leader.zoomOrigin }}
                />
              </div>
              <p className="lp-leader__name">{leader.name}</p>
              <p className="lp-leader__role">{leader.role}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  </section>
);

const Contact = ({ onRequestDemo }: { onRequestDemo: () => void }) => (
  <section id="contact" className="lp-section lp-section--last" aria-labelledby="lp-final-title">
    <div className="lp-container">
      <div className="lp-cta">
        <Channel name="contact" />
        <h2 id="lp-final-title" className="lp-cta__title">
          Bring Your Team Together with SmartConnect.
        </h2>
        <p className="lp-cta__text">Give your team one connected place to communicate, collaborate and move work forward.</p>
        <CtaButtons onRequestDemo={onRequestDemo} tone="dark" />
        <ul className="lp-cta__contact" aria-label="Contact">
          <li>
            <Phone size={18} strokeWidth={1.5} aria-hidden="true" />
            <a href={COMPANY.phoneHref}>{COMPANY.phone}</a>
          </li>
          <li>
            <Mail size={18} strokeWidth={1.5} aria-hidden="true" />
            <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
          </li>
          <li>
            <MapPin size={18} strokeWidth={1.5} aria-hidden="true" />
            <a href={COMPANY.mapsHref} target="_blank" rel="noopener noreferrer" title={COMPANY.address}>
              Pimple Gurav, Pune
              <span className="lp-visually-hidden"> — {COMPANY.address} (opens Google Maps in a new tab)</span>
            </a>
          </li>
        </ul>
      </div>
    </div>
  </section>
);

const Footer = () => (
  <footer className="lp-footer">
    <div className="lp-container lp-footer__inner">
      <div className="lp-footer__brand">
        <Logo height={40} />
        <span className="lp-footer__tagline">{TAGLINE}</span>
      </div>
      <nav className="lp-footer__links" aria-label="Footer">
        <SectionLink id="features">Features</SectionLink>
        <SectionLink id="about">About Us</SectionLink>
        <SectionLink id="contact">Contact</SectionLink>
        <Link to={ROUTES.login}>Log in</Link>
        <a href={COMPANY.website} target="_blank" rel="noopener noreferrer">
          {COMPANY.websiteLabel}
          <span className="lp-visually-hidden"> (opens in a new tab)</span>
        </a>
      </nav>
      <p className="lp-footer__copy">
        © {new Date().getFullYear()} {COMPANY.name} All rights reserved.
      </p>
    </div>
  </footer>
);
