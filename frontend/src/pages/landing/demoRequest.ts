import { COMPANY } from './content';

/**
 * The demo request has no SmartConnect API to post to, so it is sent the way
 * the company's own website takes enquiries: by e-mail to its published
 * address. The form composes the message and opens the visitor's e-mail app
 * with it; the visitor sends it. Nothing is reported as "sent" on their
 * behalf.
 */

export type DemoRequest = {
  name: string;
  email: string;
  company: string;
  teamSize: string;
  phone: string;
  message: string;
};

export type DemoField = keyof DemoRequest;

export const EMPTY_REQUEST: DemoRequest = { name: '', email: '', company: '', teamSize: '', phone: '', message: '' };

export const TEAM_SIZES = ['1–10', '11–50', '51–200', '201–500', 'More than 500'] as const;

export const MESSAGE_MAX = 1000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+?[\d\s()-]{7,20}$/;

/** One message per invalid field, in form order. */
export const validateDemoRequest = (request: DemoRequest): Partial<Record<DemoField, string>> => {
  const errors: Partial<Record<DemoField, string>> = {};
  if (request.name.trim().length < 2) errors.name = 'Enter your name.';
  const email = request.email.trim();
  if (!email) errors.email = 'Enter your work e-mail.';
  else if (!EMAIL.test(email)) errors.email = 'Enter an e-mail address like name@company.com.';
  if (!request.company.trim()) errors.company = 'Enter your company or team name.';
  const phone = request.phone.trim();
  if (phone && (!PHONE.test(phone) || phone.replace(/\D/g, '').length < 7)) errors.phone = 'Enter a phone number using digits, spaces and an optional +.';
  if (request.message.length > MESSAGE_MAX) errors.message = `Keep the message under ${MESSAGE_MAX} characters.`;
  return errors;
};

export const demoSubject = (request: DemoRequest) => `SmartConnect demo request: ${request.company.trim()}`;

/** The e-mail's text: also shown to copy by hand if no e-mail app opens. */
export const demoBody = (request: DemoRequest) =>
  [
    'Hello Smart Software Services team,',
    '',
    'I would like a demo of SmartConnect.',
    '',
    `Name: ${request.name.trim()}`,
    `Work e-mail: ${request.email.trim()}`,
    `Company: ${request.company.trim()}`,
    request.teamSize ? `Team size: ${request.teamSize}` : null,
    request.phone.trim() ? `Phone: ${request.phone.trim()}` : null,
    ...(request.message.trim() ? ['', 'Message:', request.message.trim()] : []),
    '',
    'Sent from the SmartConnect website.',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

/** RFC 6068 mailto: link, line breaks as CRLF. */
export const demoMailto = (request: DemoRequest) =>
  `mailto:${COMPANY.email}?subject=${encodeURIComponent(demoSubject(request))}&body=${encodeURIComponent(demoBody(request).replace(/\n/g, '\r\n'))}`;

/** Hands the message to the visitor's e-mail app (a module function so tests can observe it). */
export const openEmailApp = (href: string) => {
  window.location.assign(href);
};
