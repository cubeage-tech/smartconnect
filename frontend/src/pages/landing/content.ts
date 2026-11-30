import { Bell, FolderKanban, KeyRound, MessagesSquare, ShieldCheck, UserCheck, Users, Video, type LucideIcon } from 'lucide-react';

/**
 * Everything the public landing page says, in one place — kept short on
 * purpose: one hero, one feature grid, the people behind it, one call to
 * action.
 *
 * Product claims describe features that exist in this codebase today. Company
 * facts come from the official website, https://smartsoftwareservice.com/;
 * the leadership names and titles come from the company. Nothing here is a
 * customer logo, testimonial, certification or statistic.
 */

/** Images in frontend/public, used as they are (never resized or edited). */
export const ASSETS = {
  /** The official logo, trimmed by scripts/generate-brand-assets.mjs from the master public/logo.png. */
  logo: { src: '/brand/smartconnect-logo.png', width: 781, height: 192 },
  /** Laptop and phone product showcase (transparent PNG). */
  product: { src: '/lapphone.png', width: 1672, height: 941 },
  founder: { src: '/owner.png', width: 955, height: 1280 },
  coFounder: { src: '/coowner.png', width: 1145, height: 1374 },
} as const;

/**
 * The abstract lavender background that sits BEHIND the product showcase in
 * the hero: a separate layer, drawn at its own proportions (1671 × 941, an
 * opaque PNG). Set to null to fall back to a CSS-only lavender wash.
 */
export const HERO_BACKGROUND: { src: string; width: number; height: number } | null = { src: '/lavender-bg.png', width: 1671, height: 941 };

export const COMPANY = {
  name: 'Smart Software Services Pvt. Ltd.',
  website: 'https://smartsoftwareservice.com/',
  websiteLabel: 'smartsoftwareservice.com',
  since: 2016,
  city: 'Pune, Maharashtra, India',
  phone: '+91 7066511234',
  phoneHref: 'tel:+917066511234',
  email: 'hr@smartsoftwareservice.com',
  address: '406 Changbhale Heights, Jawalkar Nagar, Near Kalpataru Society, Phase-3, Pimple Gurav, Pune 411061',
  mapsHref: 'https://maps.google.com/?cid=3424852591962689888',
} as const;

export const TAGLINE = 'Work together. Connect better.';

export const ROUTES = { signup: '/signup', login: '/login' } as const;

/** In-page sections the navigation links to (ids on the page). */
export const NAV_LINKS = [
  { id: 'features', label: 'Features' },
  { id: 'about', label: 'About Us' },
  { id: 'contact', label: 'Contact' },
] as const;

export type Feature = { icon: LucideIcon; title: string; text: string };

/**
 * Six tiles that cover every implemented capability: channels and direct
 * messages, audio/video calls, the meeting scheduler, projects and tasks,
 * people and workspace management, activity and notifications, organization
 * administration and file sharing.
 */
export const FEATURES: Feature[] = [
  { icon: MessagesSquare, title: 'Chat, channels and DMs', text: 'Public and private channels with threads, mentions and reactions, plus direct and small-group messages for quick questions.' },
  { icon: Video, title: 'Calls and meetings', text: 'Start an audio or video call from any conversation, share your screen, or schedule a meeting with invitations and reminders.' },
  { icon: FolderKanban, title: 'Projects and tasks', text: 'Boards, lists and calendars with owners and due dates, and everything assigned to you in My Tasks.' },
  { icon: Users, title: 'People and workspaces', text: 'Invite colleagues, manage roles, and run several workspaces under one organization.' },
  { icon: Bell, title: 'Activity and notifications', text: 'Mentions, replies, invitations and reminders arrive in one real-time feed.' },
];

/** Security measures implemented in the application — shown as one tile, stated as built. */
export const SECURITY_POINTS: { icon: LucideIcon; text: string }[] = [
  { icon: KeyRound, text: 'Passwords stored only as bcrypt hashes' },
  { icon: ShieldCheck, text: 'Every request checked against a live session' },
  { icon: UserCheck, text: 'Role-based access, enforced on the server' },
];

export const LEADERS = [
  {
    name: 'Mr. Sanjay Wadatkar',
    role: 'Founder & CEO',
    image: ASSETS.founder,
    /** Crop focus for the round portrait (a square crop of the photo): head and shoulders, the head never cut. */
    focus: '50% 0%',
    /** Display zoom around the face, so both portraits are framed alike (the photo itself is never edited). */
    zoom: 1,
    zoomOrigin: '50% 40%',
    alt: 'Portrait of Mr. Sanjay Wadatkar, Founder and CEO of Smart Software Services',
  },
  {
    name: 'Mrs. Vandana Wadatkar',
    role: 'Co-Founder & Managing Director',
    image: ASSETS.coFounder,
    focus: '50% 10%',
    // A wider photo: her face is smaller in the frame, so it is shown a little closer.
    zoom: 1.24,
    zoomOrigin: '49% 36%',
    alt: 'Portrait of Mrs. Vandana Wadatkar, Co-Founder and Managing Director of Smart Software Services',
  },
] as const;

export const PAGE_TITLE = 'SmartConnect: team chat, meetings, projects and tasks in one workspace';
