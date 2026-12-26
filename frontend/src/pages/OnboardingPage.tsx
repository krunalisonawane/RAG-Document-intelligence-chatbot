import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {Building2, Check, LogOut, RefreshCw, ShieldCheck} from 'lucide-react';
import {apiRequest, type OrganizationRequestItem} from '../api/client';
import {useAuth} from '../context/AuthContext';
import {Badge, Brand, Button, CardHead, Status, dateLabel, field, panel} from '../components/ui';

export function OnboardingPage() {
  const auth = useAuth();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [requests, setRequests] = useState<OrganizationRequestItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const loadRequests = useCallback(async () => {
    try {
      const rows = await apiRequest<OrganizationRequestItem[]>('/organizations/requests');
      setRequests(rows);
    } catch {
      setRequests([]);
    }
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  async function submitRequest(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const req = await apiRequest<OrganizationRequestItem>('/organizations/requests', {
        method: 'POST',
        body: JSON.stringify({organization_name: name.trim(), description: description.trim()}),
      });
      setRequests((old) => [req, ...old]);
      setName('');
      setDescription('');
      setMessage('Organization request submitted. A Super Administrator must approve it before activation.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit request.');
    } finally {
      setBusy(false);
    }
  }

  async function review(id: string, action: 'approve' | 'reject') {
    setError('');
    setMessage('');
    try {
      const updated = await apiRequest<OrganizationRequestItem>(`/organizations/requests/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({action}),
      });
      setRequests((old) => old.map((r) => (r.id === id ? updated : r)));
      await auth.refreshUser();
      setMessage(`Organization request ${updated.status}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review request.');
    }
  }

  return (
    <main className="min-h-dvh bg-[#111827] p-4 sm:p-8">
      <div className="mx-auto max-w-4xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <Brand />
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-300">{auth.user?.email}</span>
            <Button onClick={() => void auth.logout()}>
              <LogOut size={16} /> Sign out
            </Button>
          </div>
        </header>

        <div className="grid gap-6 lg:grid-cols-2">
          <section className={`${panel} p-6`}>
            <Badge color="purple">Workspace onboarding</Badge>
            <h1 className="mt-3 text-2xl font-bold tracking-tight">Request an Organization</h1>
            <p className="mt-2 text-muted">
              Your account is signed in as <strong>{auth.user?.full_name}</strong>, but you do not belong to an active organization yet. Request a workspace or accept an email invitation.
            </p>
            {error && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
            {message && <p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}

            <form onSubmit={submitRequest} className="mt-4 grid gap-3">
              <label className="grid gap-1.5 font-semibold">
                Organization name
                <input
                  required
                  className={`${field} font-normal`}
                  placeholder="Acme Corporation"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="grid gap-1.5 font-semibold">
                Description
                <textarea
                  rows={3}
                  className={`${field} py-2 font-normal`}
                  placeholder="Enterprise knowledge base for internal policies and engineering docs"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              <Button primary type="submit" disabled={busy}>
                <Building2 size={16} /> {busy ? 'Submitting...' : 'Submit Organization Request'}
              </Button>
            </form>
          </section>

          <section className={`${panel} p-6`}>
            <CardHead
              title={auth.user?.is_super_admin ? 'Super Admin Approval Queue' : 'Your Organization Requests'}
              subtitle="Check approval status or refresh after approval."
            >
              <Button onClick={() => { void loadRequests(); void auth.refreshUser(); }}>
                <RefreshCw size={15} /> Refresh
              </Button>
            </CardHead>
            <div className="mt-4 grid gap-3">
              {!requests.length ? (
                <p className="text-muted">No organization requests yet.</p>
              ) : (
                requests.map((r) => (
                  <div key={r.id} className="rounded-xl border border-line p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold">{r.organization_name}</p>
                        <p className="text-xs text-muted">
                          {r.requester_email || auth.user?.email} · {dateLabel(r.created_at)}
                        </p>
                      </div>
                      <Status value={r.status} />
                    </div>
                    {r.description && <p className="mt-2 text-sm text-muted">{r.description}</p>}
                    {auth.user?.is_super_admin && r.status === 'pending' && (
                      <div className="mt-3 flex gap-2">
                        <Button primary onClick={() => void review(r.id, 'approve')}>
                          <Check size={15} /> Approve & Activate
                        </Button>
                        <Button onClick={() => void review(r.id, 'reject')} className="text-red-700">
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
            {auth.user?.is_super_admin && (
              <div className="mt-4 flex items-center gap-2 rounded-lg bg-indigo-50 p-3 text-xs text-brand">
                <ShieldCheck size={16} className="shrink-0" />
                <span>Signed in as Super Administrator. Approving a request activates the organization immediately.</span>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
