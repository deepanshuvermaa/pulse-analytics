import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { api } from '../api';

export default function Reset() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function requestReset(e: React.FormEvent) {
    e.preventDefault();
    setError(''); setMessage(''); setLoading(true);
    const res = await api.forgot({ email });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) { setError(data.error || 'Could not start a reset'); return; }
    setMessage(data.mailConfigured
      ? 'If that email has an account, a reset link is on its way.'
      : 'Password reset email is not configured on this server (RESEND_API_KEY).');
  }

  async function applyReset(e: React.FormEvent) {
    e.preventDefault();
    setError(''); setMessage(''); setLoading(true);
    const res = await api.resetPassword({ token, password });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) { setError(data.error || 'Could not reset the password'); return; }
    setMessage('Password updated. You can sign in now.');
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-meadow-50">
      <div className="w-full max-w-sm bg-white rounded-2xl p-8 shadow-xl border border-meadow-200">
        <Link to="/" className="inline-flex items-center gap-2 text-lg font-semibold text-forest mb-6">
          <Sparkles className="w-5 h-5 text-meadow-600" /> Pulse Analytics
        </Link>
        <h2 className="text-2xl font-bold text-forest mb-1">{token ? 'Choose a new password' : 'Reset password'}</h2>
        <p className="text-sm text-forest-muted mb-6">
          {token ? 'This link expires one hour after it was sent.' : 'We will email a one-hour reset link if the account exists.'}
        </p>
        {token ? (
          <form onSubmit={applyReset} className="space-y-4">
            <input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 8 characters" className="w-full px-4 py-2.5 rounded-lg border border-meadow-200 bg-meadow-50 text-sm" />
            <button disabled={loading} className="w-full bg-forest text-white font-semibold py-3 rounded-full">{loading ? '...' : 'Update password'}</button>
          </form>
        ) : (
          <form onSubmit={requestReset} className="space-y-4">
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com" className="w-full px-4 py-2.5 rounded-lg border border-meadow-200 bg-meadow-50 text-sm" />
            <button disabled={loading} className="w-full bg-forest text-white font-semibold py-3 rounded-full">{loading ? '...' : 'Send reset link'}</button>
          </form>
        )}
        {error && <p className="text-red-600 text-sm mt-4">{error}</p>}
        {message && <p className="text-forest text-sm mt-4">{message}</p>}
        <p className="text-center text-sm text-forest-muted mt-6">
          <Link to="/login" className="font-semibold text-meadow-600">Back to sign in</Link>
        </p>
      </div>
    </div>
  );
}
