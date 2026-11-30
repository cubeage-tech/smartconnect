import axios from 'axios';
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, Loader2, Lock, Shield } from 'lucide-react';
import React, { useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../../contexts/AuthContext';
import { isInvitationToken } from '../../lib/invitationToken';
import { type SignupErrors, type SignupInput, passwordStrength, validateResetEmail, validateSignIn, validateSignup } from '../../lib/signupValidation';
import { AuthLayout } from './AuthLayout';

interface AuthFormProps {
  // /signup lands here defaulted to the Sign Up tab instead of Login.
  startOnSignup?: boolean;
  // Comes from ?email=... on an invite-driven signup (see LoginPage.tsx) —
  // the invited address is fixed, so the field is locked rather than editable.
  presetEmail?: string;
  // QA L5: /admin/login opens the Administrator console form directly.
  startInAdminMode?: boolean;
}

const FIELD_ORDER: (keyof SignupInput)[] = ['fullName', 'email', 'password', 'confirmPassword'];
const FIELD_IDS: Record<keyof SignupInput, string> = {
  fullName: 'auth-name',
  email: 'auth-email',
  password: 'auth-password',
  confirmPassword: 'auth-confirm-password',
};

export const AuthForm = ({ startOnSignup = false, presetEmail, startInAdminMode = false }: AuthFormProps) => {
  const { login, signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [isLogin, setIsLogin] = useState(!startOnSignup);
  const [email, setEmail] = useState(presetEmail ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [fieldErrors, setFieldErrors] = useState<SignupErrors>({});
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  // QA M16: "Forgot password?" opens its own step instead of firing at once.
  const [resetting, setResetting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string, type: 'error' | 'success' } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Sign-up is public. An e-mail invitation's token may arrive as
  // ?inviteToken= (InviteHandler → /signup) and goes with the sign-up request,
  // so the new account also joins the invited workspace; the server verifies
  // it. Only a well-formed token is ever sent.
  const [searchParams] = useSearchParams();
  const rawInviteToken = searchParams.get('inviteToken');
  const inviteToken = isInvitationToken(rawInviteToken) ? rawInviteToken : undefined;

  // Admin Portal State
  const [isAdminMode, setIsAdminMode] = useState(startInAdminMode);

  // QA L5: the address follows the screen (/login, /signup, /admin/login), so
  // each can be linked and bookmarked. The query (invite token, preset e-mail)
  // is kept.
  const go = (pathname: string) => {
    if (location.pathname !== pathname) navigate({ pathname, search: location.search }, { replace: true });
  };

  const switchMode = (toLogin: boolean) => {
    setIsLogin(toLogin);
    setResetting(false);
    setMessage(null);
    setFieldErrors({});
    go(toLogin ? '/login' : '/signup');
  };

  /** Clears a field's error as soon as the person edits it. */
  const edit = (field: keyof SignupInput, set: (value: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    if (fieldErrors[field]) setFieldErrors((errors) => ({ ...errors, [field]: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const signingUp = !isAdminMode && !isLogin;
    // QA L3: sign-in explains a missing field inline, like sign-up, instead
    // of the browser's own validation bubble.
    const errors = signingUp ? validateSignup({ fullName, email, password, confirmPassword }) : validateSignIn(email, password);
    setFieldErrors(errors);
    const first = FIELD_ORDER.find((field) => errors[field]);
    if (first) {
      formRef.current?.querySelector<HTMLInputElement>(`#${FIELD_IDS[first]}`)?.focus();
      return;
    }
    setLoading(true);
    try {
      if (!signingUp) {
        await login(email.trim(), password, { adminOnly: isAdminMode });
      } else {
        // Direct signup, no email/OTP round-trip — see auth.service.ts's
        // signup. Only these fields are sent: the server makes every new
        // account a Member of SmartConnect Collab. AuthContext hydrates the
        // session on success; the router then lands them in the workspace.
        await signup({ fullName: fullName.trim(), email: email.trim(), password, confirmPassword, inviteToken });
        toast.success('Account created — welcome to SmartConnect Collab!');
      }
    } catch (err: any) {
      // QA L1: the reason is shown once, inline (no duplicate toast).
      // QA L39: a non-administrator on the Administrator console is told so.
      const text = err?.name === 'NotAnAdministratorError' ? err.message : err.response?.data?.error || 'Authentication failed';
      setMessage({ text, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const openReset = () => {
    setResetting(true);
    setMessage(null);
    setFieldErrors({});
    setPassword('');
  };

  // QA M16 + C2: a reset is only requested from its own step, for the address
  // typed there, and the answer is shown as the server gives it — including
  // "can't send right now" when no e-mail can go out.
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    const problem = validateResetEmail(address);
    if (problem) {
      setFieldErrors({ email: problem });
      formRef.current?.querySelector<HTMLInputElement>('#auth-email')?.focus();
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const res = await axios.post('/api/auth/forgot-password', { email: address });
      setMessage({ text: res.data.message, type: 'success' });
    } catch (err: any) {
      setMessage({ text: err.response?.data?.error || 'Could not request a reset link. Check your connection and try again.', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const toggleAdminMode = () => {
    setIsAdminMode(!isAdminMode);
    setIsLogin(true);
    setResetting(false);
    setMessage(null);
    setFieldErrors({});
    setEmail('');
    setPassword('');
    setConfirmPassword('');
    go(isAdminMode ? '/login' : '/admin/login');
  };

  // T.32 design: one sign-in surface for both modes. The administrator mode
  // is a visual variant only — it calls the same login() as everyone else
  // (the server decides who is an administrator).
  const isSignup = !isAdminMode && !isLogin;
  const strength = isSignup && password ? passwordStrength(password) : null;
  const errorOf = (field: keyof SignupInput) => fieldErrors[field];
  const describedBy = (field: keyof SignupInput, ...more: (string | false)[]) =>
    [errorOf(field) && `${FIELD_IDS[field]}-error`, ...more].filter(Boolean).join(' ') || undefined;
  const fieldError = (field: keyof SignupInput) =>
    errorOf(field) ? (
      <p id={`${FIELD_IDS[field]}-error`} className="au-error">
        {errorOf(field)}
      </p>
    ) : null;

  return (
    <AuthLayout variant={isAdminMode ? 'admin' : 'default'}>
      {!isAdminMode && !resetting && (
        <div role="tablist" aria-label="Sign in or sign up" className="au-tabs">
          <button type="button" role="tab" aria-selected={isLogin} onClick={() => switchMode(true)} className="au-tab">Login</button>
          <button type="button" role="tab" aria-selected={!isLogin} onClick={() => switchMode(false)} className="au-tab">Sign Up</button>
        </div>
      )}

      <div className="mb-6">
        {isAdminMode && (
          <span className="au-badge">
            <Shield size={13} aria-hidden="true" /> Administrator
          </span>
        )}
        <h1 className="au-title">
          {resetting ? 'Reset your password' : isAdminMode ? 'Workspace administration' : isLogin ? 'Sign In' : 'Create Account'}
        </h1>
        <p className="au-subtitle">
          {resetting
            ? 'Enter the e-mail address of your account. We’ll e-mail you a link to choose a new password.'
            : isAdminMode
            ? 'Sign in with your administrator account to continue.'
            : isLogin
              ? 'Welcome back. Enter your details to continue.'
              : inviteToken
                ? 'Create your account to join the workspace you were invited to.'
                : 'Join SmartConnect Collab, the shared workspace for everyone.'}
        </p>
      </div>

      {message && (
        <div role={message.type === 'error' ? 'alert' : 'status'} className={`au-alert au-alert--${message.type}`}>
          {message.type === 'error' ? <AlertCircle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
          <span>{message.text}</span>
        </div>
      )}

      {resetting ? (
        <form ref={formRef} onSubmit={handleForgotPassword} className="space-y-4" noValidate>
          <div>
            <label htmlFor="auth-email" className="au-label">Email address</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={edit('email', setEmail)}
              aria-invalid={!!errorOf('email')}
              aria-describedby={describedBy('email')}
              className="au-input"
              placeholder="you@company.com"
              autoFocus
            />
            {fieldError('email')}
          </div>
          <button disabled={loading} type="submit" className="au-submit">
            {loading ? <Loader2 size={18} className="animate-spin" aria-label="Working" /> : 'Send reset link'}
          </button>
          <div className="text-center">
            <button type="button" onClick={() => switchMode(true)} className="au-link">
              Back to sign in
            </button>
          </div>
        </form>
      ) : (
      <form ref={formRef} onSubmit={handleSubmit} className="space-y-4" noValidate>
        {isSignup && (
          <div>
            <label htmlFor="auth-name" className="au-label">Full name</label>
            <input
              id="auth-name"
              required
              type="text"
              autoComplete="name"
              maxLength={120}
              value={fullName}
              onChange={edit('fullName', setFullName)}
              aria-invalid={!!errorOf('fullName')}
              aria-describedby={describedBy('fullName')}
              className="au-input"
              placeholder="Jane Doe"
            />
            {fieldError('fullName')}
          </div>
        )}

        <div>
          <label htmlFor="auth-email" className="au-label">{isAdminMode ? 'Administrator e-mail' : 'Email address'}</label>
          <input
            id="auth-email"
            required
            type="email"
            autoComplete="email"
            value={email}
            onChange={edit('email', setEmail)}
            disabled={isSignup && !!presetEmail}
            readOnly={isSignup && !!presetEmail}
            aria-invalid={!!errorOf('email')}
            aria-describedby={describedBy('email', isSignup && !!presetEmail && 'auth-email-invite-note')}
            className="au-input"
            placeholder="you@company.com"
          />
          {fieldError('email')}
          {isSignup && !!presetEmail && <p id="auth-email-invite-note" className="au-hint">This invite was sent to this address.</p>}
        </div>

        <div>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="auth-password" className="au-label">Password</label>
            {isLogin && !isAdminMode && (
              <button type="button" onClick={openReset} disabled={loading} className="au-link -mt-1.5 text-sm">
                Forgot password?
              </button>
            )}
          </div>
          <div className="relative">
            <input
              id="auth-password"
              required
              type={showPassword ? 'text' : 'password'}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              value={password}
              onChange={edit('password', setPassword)}
              aria-invalid={!!errorOf('password')}
              aria-describedby={describedBy('password', isSignup && 'auth-password-hint')}
              className="au-input au-input--with-toggle"
              placeholder={isSignup ? 'Create a password' : 'Enter your password'}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              className="au-reveal"
            >
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          {fieldError('password')}
          {isSignup && !errorOf('password') && (
            <p id="auth-password-hint" className="au-hint">
              At least 6 characters.
              {/* QA L7: a strength hint (advice only; the server's rule is unchanged). */}
              {strength && <span className={`ml-1 font-semibold ${strength.tone}`}> Strength: {strength.label}.</span>}
              {strength?.tip && <span> {strength.tip}</span>}
            </p>
          )}
        </div>

        {isSignup && (
          <div>
            <label htmlFor="auth-confirm-password" className="au-label">Confirm password</label>
            <div className="relative">
              <input
                id="auth-confirm-password"
                required
                type={showConfirm ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={edit('confirmPassword', setConfirmPassword)}
                aria-invalid={!!errorOf('confirmPassword')}
                aria-describedby={describedBy('confirmPassword')}
                className="au-input au-input--with-toggle"
                placeholder="Repeat your password"
              />
              {/* QA L6: the confirmation can be shown too. */}
              <button
                type="button"
                onClick={() => setShowConfirm(!showConfirm)}
                aria-label={showConfirm ? 'Hide password confirmation' : 'Show password confirmation'}
                aria-pressed={showConfirm}
                className="au-reveal"
              >
                {showConfirm ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
            {fieldError('confirmPassword')}
          </div>
        )}

        <button disabled={loading} type="submit" className="au-submit">
          {loading ? <Loader2 size={18} className="animate-spin" aria-label="Working" /> : <>{isAdminMode || isLogin ? 'Sign In' : 'Create Account'} {isAdminMode ? <Lock size={16} aria-hidden="true" /> : <ArrowRight size={18} aria-hidden="true" />}</>}
        </button>
      </form>
      )}

      {!isAdminMode && !resetting && (
        <p className="mt-4 text-center text-[15px] text-fg-muted">
          {/* Labels avoid "Sign In" / "Create Account": the submit button is the only control with those names. */}
          {isLogin ? 'New to SmartConnect?' : 'Already have an account?'}{' '}
          <button type="button" onClick={() => switchMode(!isLogin)} className="au-link">
            {isLogin ? 'Sign up for free' : 'Log in instead'}
          </button>
        </p>
      )}

      <div className="au-divider">
        <button type="button" onClick={toggleAdminMode} className="au-link au-link--quiet">
          {/* Labels avoid the words "Sign In": the submit button is the only control with that name. */}
          {isAdminMode ? '← Use a regular account' : 'Administrator console'}
        </button>
      </div>
    </AuthLayout>
  );
};
