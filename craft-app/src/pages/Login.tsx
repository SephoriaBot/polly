import { useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';

const LAST_EMAIL_KEY = 'polly:last-email';

export default function Login() {
  const { signIn, signUp, signInAsGuest } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState(() => {
    try {
      return localStorage.getItem(LAST_EMAIL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setConfirmMsg(null);
    setBusy(true);
    try {
      try {
        localStorage.setItem(LAST_EMAIL_KEY, email);
      } catch {
        // ignore storage failures (e.g. private browsing)
      }
      if (mode === 'signin') {
        const { error } = await signIn(email, password);
        if (error) setError(error);
      } else {
        const { error, needsEmailConfirm } = await signUp(email, password);
        if (error) {
          setError(error);
        } else if (needsEmailConfirm) {
          setConfirmMsg('Check your email for a confirmation link, then come back and sign in.');
          setMode('signin');
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleGuest() {
    setError(null);
    setConfirmMsg(null);
    setBusy(true);
    try {
      const { error } = await signInAsGuest();
      if (error) setError(error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="login-head">
          <div className="login-title">Polly</div>
          <div className="login-sub">
            {mode === 'signin' ? 'Welcome back' : 'Create your account'}
          </div>
        </div>

        {confirmMsg && <div className="login-notice">{confirmMsg}</div>}
        {error && <div className="login-notice is-error">{error}</div>}

        <label className="login-field">
          <span className="form-label">Email</span>
          <input
            className="form-input"
            type="email"
            required
            autoComplete="email"
            enterKeyHint="next"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>

        <label className="login-field">
          <span className="form-label">Password</span>
          <input
            className="form-input"
            type="password"
            required
            minLength={6}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            enterKeyHint="go"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        <button type="submit" className="btn btn-block login-submit" disabled={busy}>
          {busy ? 'One moment…' : mode === 'signin' ? 'Sign in' : 'Sign up'}
        </button>

        <button
          type="button"
          className="login-switch"
          onClick={() => {
            setMode(mode === 'signin' ? 'signup' : 'signin');
            setError(null);
            setConfirmMsg(null);
          }}
        >
          {mode === 'signin' ? "Don't have an account? Sign up" : 'Already have an account? Sign in'}
        </button>

        <div className="login-divider">
          <span>or</span>
        </div>

        <button
          type="button"
          className="btn-secondary btn-block login-guest"
          onClick={handleGuest}
          disabled={busy}
        >
          Continue as guest (demo)
        </button>
        <div className="login-note">
          No email needed. Guest data can be cleared anytime and isn't tied to a real account.
        </div>
      </form>
    </div>
  );
}
