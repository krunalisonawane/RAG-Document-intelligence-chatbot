import {useEffect, useState, type FormEvent} from 'react';
import {useNavigate, useSearchParams} from 'react-router';
import {ArrowRight, Building2, Check, KeyRound, Mail, ShieldCheck} from 'lucide-react';
import {apiRequest, type TokenPayload} from '../api/client';
import {useAuth} from '../context/AuthContext';
import {Badge, Brand, Button, field, panel} from '../components/ui';

type Mode = 'login' | 'register' | 'forgot' | 'reset' | 'invite';

interface InviteVerifyData {
  valid: boolean;
  email: string;
  organization_name: string;
  role_display_name: string;
  department: string;
  user_exists: boolean;
}

export function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const inviteToken = params.get('invite_token') || '';
  const resetToken = params.get('reset_token') || '';

  const [mode, setMode] = useState<Mode>(() =>
    inviteToken ? 'invite' : resetToken ? 'reset' : 'login',
  );
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteInfo, setInviteInfo] = useState<InviteVerifyData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (auth.user && !inviteToken && !resetToken) {
      navigate('/', {replace: true});
    }
  }, [auth.user, inviteToken, resetToken, navigate]);

  useEffect(() => {
    if (!inviteToken) return;
    setMode('invite');
    setBusy(true);
    setError('');
    apiRequest<InviteVerifyData>(`/invitations/verify?token=${encodeURIComponent(inviteToken)}`)
      .then((info) => {
        setInviteInfo(info);
        setEmail(info.email);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  }, [inviteToken]);

  useEffect(() => {
    if (resetToken) setMode('reset');
  }, [resetToken]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);

    try {
      if (mode === 'login') {
        await auth.login(email, password);
        navigate('/', {replace: true});
      } else if (mode === 'register') {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        await auth.register(fullName, email, password);
        navigate('/', {replace: true});
      } else if (mode === 'forgot') {
        const res = await apiRequest<{message: string}>('/auth/password-reset/request', {
          method: 'POST',
          body: JSON.stringify({email}),
        });
        setNotice(res.message);
      } else if (mode === 'reset') {
        if (password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        const res = await apiRequest<{message: string}>('/auth/password-reset/confirm', {
          method: 'POST',
          body: JSON.stringify({token: resetToken, new_password: password}),
        });
        setNotice(res.message);
        setParams({});
        setMode('login');
        setPassword('');
        setConfirmPassword('');
      } else if (mode === 'invite') {
        if (!inviteInfo?.user_exists && password !== confirmPassword) {
          setError('Passwords do not match.');
          return;
        }
        const payload = await apiRequest<TokenPayload>('/invitations/accept', {
          method: 'POST',
          body: JSON.stringify({
            token: inviteToken,
            full_name: inviteInfo?.user_exists ? undefined : fullName,
            password: inviteInfo?.user_exists ? undefined : password,
          }),
        });
        auth.applyTokenPayload(payload);
        navigate('/', {replace: true});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-[#111827] p-4">
      <div className="w-full max-w-[460px]">
        <div className="mb-6">
          <Brand />
        </div>
        <section className={`${panel} p-6 sm:p-8`}>
          <Badge color="purple">
            {mode === 'login'
              ? 'Enterprise SSO & JWT'
              : mode === 'register'
                ? 'Create account'
                : mode === 'invite'
                  ? 'Organization invitation'
                  : 'Password recovery'}
          </Badge>
          <h1 className="mt-3 text-3xl font-bold tracking-tight">
            {mode === 'login' && 'Sign in to DocuMind AI'}
            {mode === 'register' && 'Create your account'}
            {mode === 'forgot' && 'Reset your password'}
            {mode === 'reset' && 'Choose a new password'}
            {mode === 'invite' && 'Join your organization'}
          </h1>
          <p className="mt-2 text-muted">
            {mode === 'login' && 'Access your organization document intelligence workspace.'}
            {mode === 'register' && 'Register an account to request or join an organization.'}
            {mode === 'forgot' && 'Enter your account email and we will send a single-use reset link.'}
            {mode === 'reset' && 'Enter a strong password (8+ chars, upper, lower, digit).'}
            {mode === 'invite' &&
              (inviteInfo
                ? `Invited to ${inviteInfo.organization_name} as ${inviteInfo.role_display_name} (${inviteInfo.department}).`
                : 'Validating invitation token...')}
          </p>

          {error && (
            <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-[#fff6f6] p-3 text-sm text-[#b32634]">
              {error}
            </div>
          )}
          {notice && (
            <div role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-[#e8f8f0] p-3 text-sm text-[#137451]">
              <Check size={16} className="shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 grid gap-4">
            {(mode === 'register' || (mode === 'invite' && inviteInfo && !inviteInfo.user_exists)) && (
              <label className="grid gap-1.5 font-semibold">
                Full name
                <input
                  className={`${field} font-normal`}
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Morgan"
                />
              </label>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <label className="grid gap-1.5 font-semibold">
                Work email
                <input
                  className={`${field} font-normal`}
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                />
              </label>
            )}

            {mode === 'invite' && inviteInfo && (
              <div className="flex items-center gap-3 rounded-xl border border-line bg-canvas p-3">
                <Building2 size={18} className="text-brand" />
                <div className="min-w-0">
                  <p className="truncate font-semibold">{inviteInfo.organization_name}</p>
                  <p className="truncate text-xs text-muted">{inviteInfo.email}</p>
                </div>
              </div>
            )}

            {(mode === 'login' ||
              mode === 'register' ||
              mode === 'reset' ||
              (mode === 'invite' && inviteInfo && !inviteInfo.user_exists)) && (
              <label className="grid gap-1.5 font-semibold">
                Password
                <input
                  className={`${field} font-normal`}
                  type="password"
                  required
                  minLength={mode === 'login' ? 1 : 8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </label>
            )}

            {(mode === 'register' ||
              mode === 'reset' ||
              (mode === 'invite' && inviteInfo && !inviteInfo.user_exists)) && (
              <label className="grid gap-1.5 font-semibold">
                Confirm password
                <input
                  className={`${field} font-normal`}
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </label>
            )}

            <Button primary type="submit" disabled={busy} className="w-full">
              {busy ? (
                'Please wait...'
              ) : mode === 'login' ? (
                <>
                  Sign in <ArrowRight size={17} />
                </>
              ) : mode === 'register' ? (
                <>
                  Create account <ArrowRight size={17} />
                </>
              ) : mode === 'forgot' ? (
                <>
                  Send reset link <Mail size={17} />
                </>
              ) : mode === 'reset' ? (
                <>
                  Update password <KeyRound size={17} />
                </>
              ) : (
                <>
                  Accept & join workspace <ShieldCheck size={17} />
                </>
              )}
            </Button>
          </form>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-sm">
            {mode === 'login' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setMode('register');
                  }}
                  className="font-semibold text-brand hover:underline"
                >
                  Create an account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setMode('forgot');
                  }}
                  className="text-muted hover:text-ink"
                >
                  Forgot password?
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setNotice('');
                  setParams({});
                  setMode('login');
                }}
                className="font-semibold text-brand hover:underline"
              >
                Back to sign in
              </button>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
