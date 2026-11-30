import { ArrowLeft, CalendarClock, MessagesSquare, ShieldCheck, ScrollText, UserCog } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import './auth.css';

const LOGO = { src: '/brand/smartconnect-logo.png', width: 781, height: 192 };
const PRODUCT = { src: '/lapphone.png', width: 1672, height: 941 };

const PANELS = {
  default: {
    title: ['Work together.', 'Connect better.'],
    text: 'Chat, meetings, projects and tasks in one connected workspace for your whole team.',
    points: [
      { icon: MessagesSquare, text: 'Channels, direct messages and calls' },
      { icon: CalendarClock, text: 'Meetings, projects and tasks in one place' },
      { icon: ShieldCheck, text: 'Private workspaces with role-based access' },
    ],
  },
  admin: {
    title: ['Run your company’s', 'workspace.'],
    text: 'Provision team leads, manage people and keep an eye on every workspace — from one console.',
    points: [
      { icon: UserCog, text: 'Access checked on the server for every request' },
      { icon: ScrollText, text: 'Every administrative action is audit-logged' },
    ],
  },
} as const;

/**
 * The frame of every public account screen — sign-in and sign-up, password
 * reset, activation, invitations: one frosted-glass card over slowly moving
 * colour, with the brand message beside it from 1024 px (auth.css). The
 * screen's own content, including its <main> landmark, goes in the card.
 */
export const AuthLayout = ({ children, variant = 'default', center = false }: { children: ReactNode; variant?: keyof typeof PANELS; center?: boolean }) => {
  const panel = PANELS[variant];
  return (
    <div className="au-root theme-fixed">
      <div className="au-bg" aria-hidden="true">
        <span className="au-bg__blob au-bg__blob--blue" />
        <span className="au-bg__blob au-bg__blob--violet" />
        <span className="au-bg__blob au-bg__blob--pink" />
      </div>

      <div className="au-shell">
        <aside className="au-panel" aria-label="About SmartConnect">
          <span className="au-panel__logo-chip">
            <img className="au-panel__logo" src={LOGO.src} width={Math.round((38 * LOGO.width) / LOGO.height)} height={38} alt="SmartConnect" />
          </span>
          <div className="au-panel__copy">
            <p className="au-panel__title">
              {panel.title[0]} <span>{panel.title[1]}</span>
            </p>
            <p className="au-panel__text">{panel.text}</p>
            <ul className="au-panel__list">
              {panel.points.map(({ icon: Icon, text }) => (
                <li key={text}>
                  <Icon aria-hidden="true" />
                  {text}
                </li>
              ))}
            </ul>
          </div>
          {/* Decorative here (the landing page describes it); lazy, so screens that never show it never download it. */}
          <img className="au-panel__product" src={PRODUCT.src} width={PRODUCT.width} height={PRODUCT.height} alt="" loading="lazy" decoding="async" />
        </aside>

        <div className="au-main">
          <div className="au-top">
            <span className="au-top__logo-chip">
              <img className="au-top__logo" src={LOGO.src} width={Math.round((30 * LOGO.width) / LOGO.height)} height={30} alt="SmartConnect" />
            </span>
            <Link to="/" className="au-home" aria-label="SmartConnect home">
              <ArrowLeft size={16} aria-hidden="true" />
              <span>
                <span className="au-home__long">SmartConnect </span>home
              </span>
            </Link>
          </div>
          <main className={`au-card ${center ? 'au-card--center' : ''}`}>{children}</main>
          <p className="au-legal">© {new Date().getFullYear()} Smart Software Services Pvt. Ltd.</p>
        </div>
      </div>
    </div>
  );
};

/** Icon tile at the top of a status card. */
export const AuthIcon = ({ children, tone }: { children: ReactNode; tone?: 'success' | 'danger' }) => (
  <span className={`au-icon ${tone ? `au-icon--${tone}` : ''}`} aria-hidden="true">
    {children}
  </span>
);
