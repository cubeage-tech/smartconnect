import axios from 'axios';
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { AuthIcon, AuthLayout } from './AuthLayout';

const PASSWORD_MIN = 6;

/**
 * Reset password from an e-mailed link (/reset-password?token=…&id=…).
 * T.32: the token is read once and then removed from the address bar and the
 * browser history, so it does not linger after use (audit FE-13). The server
 * applies the same password rule as everywhere else and signs out every
 * other session of the account once the password changes.
 */
export const ResetPassword = () => {
  const [{ token, id }] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return { token: query.get('token'), id: query.get('id') };
  });
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'error' | 'success' } | null>(null);

  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    if (!token || !id) {
      setMessage({ text: 'Invalid or missing reset token. Please request a new link.', type: 'error' });
    }
  }, [token, id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setMessage({ text: 'Passwords do not match!', type: 'error' });
      return;
    }
    if (newPassword.length < PASSWORD_MIN) {
      setMessage({ text: `Password must be at least ${PASSWORD_MIN} characters long.`, type: 'error' });
      return;
    }

    setLoading(true);
    setMessage(null);
    try {
      const res = await axios.post('/api/auth/reset-password', { id, token, newPassword });
      setMessage({ text: res.data.message, type: 'success' });
      // Every session of the account has just ended, this one included: on to
      // sign-in ("/" is the public website for someone who is signed out).
      setTimeout(() => {
        window.location.href = '/login';
      }, 3000);
    } catch (err: unknown) {
      setMessage({ text: (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to reset password', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  if (message?.type === 'success') {
    return (
      <AuthLayout center>
        <div role="status">
          <AuthIcon tone="success">
            <CheckCircle2 size={26} />
          </AuthIcon>
          <h1 className="au-title">Password updated</h1>
          <p className="au-subtitle">{message.text}</p>
          <p className="au-hint mt-6">Taking you to sign in…</p>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <AuthIcon>
        <KeyRound size={24} />
      </AuthIcon>
      <h1 className="au-title">Create a new password</h1>
      <p className="au-subtitle">Choose a password you have not used here before. You will be signed out on your other devices.</p>

      {message && (
        <div role="alert" className="au-alert au-alert--error mt-5 mb-0">
          <AlertCircle size={18} aria-hidden="true" />
          <span>{message.text}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="reset-new" className="au-label">New password</label>
          <div className="relative">
            <input id="reset-new" required type={show ? 'text' : 'password'} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} disabled={!token || !id} className="au-input au-input--with-toggle" placeholder="••••••••" />
            <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} className="au-reveal">
              {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          <p className="au-hint">At least {PASSWORD_MIN} characters.</p>
        </div>
        <div>
          <label htmlFor="reset-confirm" className="au-label">Confirm password</label>
          <input id="reset-confirm" required type={show ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} disabled={!token || !id} className="au-input" placeholder="••••••••" />
        </div>
        <button disabled={loading || !token || !id} type="submit" className="au-submit">
          {loading ? <Loader2 size={18} className="animate-spin" aria-label="Working" /> : <>Reset password <ArrowRight size={18} aria-hidden="true" /></>}
        </button>
      </form>
    </AuthLayout>
  );
};
