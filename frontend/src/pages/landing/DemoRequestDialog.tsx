import { CircleCheck, Copy, TriangleAlert, X } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { COMPANY } from './content';
import {
  demoBody,
  demoMailto,
  demoSubject,
  EMPTY_REQUEST,
  MESSAGE_MAX,
  openEmailApp,
  TEAM_SIZES,
  validateDemoRequest,
  type DemoField,
  type DemoRequest,
} from './demoRequest';
import { LandingDialog } from './LandingDialog';

type Status = 'form' | 'ready' | 'failed';
type CopyState = 'idle' | 'copied' | 'failed';

const FIELD_ORDER: DemoField[] = ['name', 'email', 'company', 'teamSize', 'phone', 'message'];

/**
 * "Request a Demo": a validated form that composes the request and opens it
 * in the visitor's e-mail app, addressed to the company (see demoRequest.ts:
 * there is no SmartConnect endpoint for it). The result screen says exactly
 * that, and offers the text to copy plus the phone number in case no e-mail
 * app opens.
 */
export const DemoRequestDialog = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const id = useId().replace(/:/g, '');
  const titleId = `${id}-title`;
  const [request, setRequest] = useState<DemoRequest>(EMPTY_REQUEST);
  const [touched, setTouched] = useState<Partial<Record<DemoField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [status, setStatus] = useState<Status>('form');
  const [copy, setCopy] = useState<CopyState>('idle');
  const firstField = useRef<HTMLInputElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const fields = useRef<Partial<Record<DemoField, HTMLElement | null>>>({});

  const errors = validateDemoRequest(request);
  const visibleError = (field: DemoField) => (submitted || touched[field] ? errors[field] : undefined);

  const update = (field: DemoField) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setRequest((current) => ({ ...current, [field]: event.target.value }));
  const blur = (field: DemoField) => () => setTouched((current) => ({ ...current, [field]: true }));

  const close = () => {
    // A request that was handed to the e-mail app starts fresh next time; an
    // unfinished one is kept, like a draft.
    if (status !== 'form') {
      setRequest(EMPTY_REQUEST);
      setTouched({});
      setSubmitted(false);
      setStatus('form');
    }
    setCopy('idle');
    onClose();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    const invalid = FIELD_ORDER.find((field) => errors[field]);
    if (invalid) {
      fields.current[invalid]?.focus();
      return;
    }
    try {
      openEmailApp(demoMailto(request));
      setStatus('ready');
    } catch {
      setStatus('failed');
    }
    // The result replaces the form; LandingDialog moves focus to its heading.
    setCopy('idle');
  };

  const fullText = `To: ${COMPANY.email}\nSubject: ${demoSubject(request)}\n\n${demoBody(request)}`;
  const copyRequest = async () => {
    try {
      await navigator.clipboard.writeText(fullText);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  const field = (name: DemoField, label: string, control: (props: FieldProps) => ReactNode, hint?: string) => {
    const error = visibleError(name);
    const errorId = `${id}-${name}-error`;
    const hintId = `${id}-${name}-hint`;
    return (
      <div className="lp-field">
        <label className="lp-field__label" htmlFor={`${id}-${name}`}>
          {label}
        </label>
        {control({
          id: `${id}-${name}`,
          name,
          value: request[name],
          onChange: update(name),
          onBlur: blur(name),
          'aria-invalid': error ? true : undefined,
          'aria-describedby': [hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined,
          ref: (element: HTMLElement | null) => {
            fields.current[name] = element;
          },
        })}
        {hint && (
          <p id={hintId} className="lp-field__hint">
            {hint}
          </p>
        )}
        {/* Always present, so a message appearing on blur never moves the
            fields or the submit button under the pointer mid-click. */}
        <p id={errorId} className="lp-field__error">
          {error}
        </p>
      </div>
    );
  };

  return (
    <LandingDialog open={open} onClose={close} labelledBy={titleId} className="lp-modal" initialFocus={status === 'form' ? firstField : resultHeading}>
      <div className="lp-modal__panel">
        <div className="lp-modal__header">
          <div>
            <h2 id={titleId} className="lp-modal__title">
              Request a demo
            </h2>
            <p className="lp-modal__subtitle">Tell us a little about your team, and Smart Software Services will get in touch to arrange a walkthrough of SmartConnect.</p>
          </div>
          <button type="button" className="lp-icon-button" aria-label="Close" onClick={close}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {status === 'form' ? (
          <form className="lp-modal__form" noValidate onSubmit={submit} aria-describedby={`${id}-how`}>
            <div className="lp-form-grid">
              {field('name', 'Full name', (props) => (
                <input {...props} ref={(element) => { props.ref(element); firstField.current = element; }} className="lp-input" type="text" autoComplete="name" required />
              ))}
              {field('email', 'Work e-mail', (props) => (
                <input {...props} className="lp-input" type="email" autoComplete="email" inputMode="email" required />
              ))}
              {field('company', 'Company', (props) => (
                <input {...props} className="lp-input" type="text" autoComplete="organization" required />
              ))}
              {field('teamSize', 'Team size (optional)', (props) => (
                <select {...props} className="lp-input lp-select">
                  <option value="">Choose a size</option>
                  {TEAM_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} people
                    </option>
                  ))}
                </select>
              ))}
            </div>
            {field('phone', 'Phone (optional)', (props) => (
              <input {...props} className="lp-input" type="tel" autoComplete="tel" inputMode="tel" />
            ))}
            {field(
              'message',
              'What would you like to see? (optional)',
              (props) => <textarea {...props} className="lp-input lp-textarea" rows={4} maxLength={MESSAGE_MAX} />,
              `${request.message.length} of ${MESSAGE_MAX} characters`
            )}
            <div className="lp-modal__footer">
              <p id={`${id}-how`} className="lp-modal__note">
                Your request opens in your e-mail app, addressed to {COMPANY.email}, ready for you to send.
              </p>
              <div className="lp-modal__actions">
                <button type="button" className="lp-button lp-button--ghost" onClick={close}>
                  Cancel
                </button>
                <button type="submit" className="lp-button lp-button--primary">
                  Continue in e-mail
                </button>
              </div>
            </div>
          </form>
        ) : (
          <div className="lp-result">
            <div className={`lp-result__banner ${status === 'failed' ? 'is-error' : ''}`} role={status === 'failed' ? 'alert' : 'status'}>
              {status === 'failed' ? <TriangleAlert size={22} aria-hidden="true" /> : <CircleCheck size={22} aria-hidden="true" />}
              <div>
                <h3 ref={resultHeading} tabIndex={-1} className="lp-result__title">
                  {status === 'failed' ? 'We could not open your e-mail app' : 'Your request is ready in your e-mail app'}
                </h3>
                <p className="lp-result__text">
                  {status === 'failed'
                    ? 'Copy the request below and send it from any e-mail account.'
                    : 'Check the message, then press Send in your e-mail app. It is not sent until you do.'}
                </p>
              </div>
            </div>
            <p className="lp-result__text">
              No e-mail app opened? Copy the request and send it to <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>, or call{' '}
              <a href={COMPANY.phoneHref}>{COMPANY.phone}</a>.
            </p>
            <label className="lp-field__label" htmlFor={`${id}-text`}>
              Your request
            </label>
            <textarea id={`${id}-text`} className="lp-input lp-textarea lp-result__copy" readOnly rows={8} value={fullText} />
            <p className={`lp-result__copy-status ${copy === 'failed' ? 'is-error' : ''}`} aria-live="polite">
              {copy === 'copied' ? 'Copied. Paste it into a new e-mail.' : copy === 'failed' ? 'Could not copy automatically. Select the text above and copy it.' : ''}
            </p>
            <div className="lp-modal__actions lp-modal__actions--spread">
              <button type="button" className="lp-button lp-button--ghost" onClick={() => setStatus('form')}>
                Edit request
              </button>
              <div className="lp-modal__actions">
                <button type="button" className="lp-button lp-button--secondary" onClick={copyRequest}>
                  <Copy size={16} aria-hidden="true" />
                  Copy request
                </button>
                <button type="button" className="lp-button lp-button--primary" onClick={close}>
                  Done
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </LandingDialog>
  );
};

type FieldProps = {
  id: string;
  name: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void;
  onBlur: () => void;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
  ref: (element: HTMLElement | null) => void;
};
