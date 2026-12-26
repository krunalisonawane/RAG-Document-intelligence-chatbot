import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {useSearchParams} from 'react-router';
import {Check, Copy, Mail, RefreshCw, ShieldCheck, Trash2, UserPlus, X} from 'lucide-react';
import {
  apiRequest,
  type AuditLogItem,
  type InvitationItem,
  type OrganizationMemberItem,
  type OrganizationRequestItem,
  type OrgSettingsData,
} from '../api/client';
import {useAuth} from '../context/AuthContext';
import {Badge, Button, CardHead, Empty, IconButton, PageHead, SearchBox, Select, Status, Toggle, field, panel, dateLabel} from '../components/ui';

export function SettingsPage({
  inform,
  onOrgUpdated,
}: {
  inform: (msg: string) => void;
  onOrgUpdated: () => void;
}) {
  const auth = useAuth();
  const canAudit = auth.hasPermission('audit:view');
  const canManageSettings = auth.hasPermission('settings:manage');
  const canManageUsers = auth.hasPermission('users:manage');
  const tabs = [
    'General',
    'AI Configuration',
    'Security',
    'User Management',
    'Notifications',
    ...(canAudit ? ['Audit Logs'] : []),
  ];

  const [params, setParams] = useSearchParams();
  const tab = tabs.includes(params.get('tab') || '') ? params.get('tab')! : 'General';

  const [orgSettings, setOrgSettings] = useState<OrgSettingsData | null>(null);
  const [orgName, setOrgName] = useState(auth.activeOrg?.organization_name || '');
  const [logoData, setLogoData] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // User profile & password
  const [profileName, setProfileName] = useState(auth.user?.full_name || '');
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');

  // Members & invitations
  const [members, setMembers] = useState<OrganizationMemberItem[]>([]);
  const [invitations, setInvitations] = useState<InvitationItem[]>([]);
  const [orgRequests, setOrgRequests] = useState<OrganizationRequestItem[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('member');
  const [inviteDept, setInviteDept] = useState('General');
  const [latestInviteLink, setLatestInviteLink] = useState('');

  // New org request from settings
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgDesc, setNewOrgDesc] = useState('');

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditFilter, setAuditFilter] = useState('');

  const logoReader = useRef<FileReader | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const s = await apiRequest<OrgSettingsData>('/settings');
      setOrgSettings(s);
      setOrgName(s.organization_name);
      setLogoData(s.logo_data || '');
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Could not load settings.');
    } finally {
      setLoading(false);
    }

    if (auth.hasPermission('users:view')) {
      apiRequest<OrganizationMemberItem[]>('/organizations/current/members')
        .then(setMembers)
        .catch(() => setMembers([]));
    }
    if (canManageUsers) {
      apiRequest<InvitationItem[]>('/invitations')
        .then(setInvitations)
        .catch(() => setInvitations([]));
    }
    apiRequest<OrganizationRequestItem[]>('/organizations/requests')
      .then(setOrgRequests)
      .catch(() => setOrgRequests([]));

    if (canAudit) {
      apiRequest<{items: AuditLogItem[]}>('/audit')
        .then((res) => setAuditLogs(res.items))
        .catch(() => setAuditLogs([]));
    }
  }, [auth, canManageUsers, canAudit, inform]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, auth.activeOrg?.organization_id]);

  useEffect(() => {
    setProfileName(auth.user?.full_name || '');
  }, [auth.user?.full_name]);

  function tabKey(e: React.KeyboardEvent<HTMLButtonElement>, i: number) {
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i + tabs.length - 1) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    setParams({tab: tabs[next]});
    document.getElementById(`settings-tab-${next}`)?.focus();
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    if (!orgSettings) return;
    setSaving(true);
    try {
      if (canManageSettings) {
        if (logoData !== (orgSettings.logo_data || '')) {
          await apiRequest('/organizations/current', {
            method: 'PATCH',
            body: JSON.stringify({name: orgName.trim(), logo_data: logoData}),
          });
        }
        const updated = await apiRequest<OrgSettingsData>('/settings', {
          method: 'PUT',
          body: JSON.stringify({
            organization_name: orgName.trim(),
            default_language: orgSettings.default_language,
            timezone: orgSettings.timezone,
            llm_model: orgSettings.llm_model,
            embedding_model: orgSettings.embedding_model,
            temperature: orgSettings.temperature,
            max_chunks: orgSettings.max_chunks,
            similarity_threshold: orgSettings.similarity_threshold,
            session_timeout_minutes: orgSettings.session_timeout_minutes,
            default_access_policy: orgSettings.default_access_policy,
            max_file_size_mb: orgSettings.max_file_size_mb,
            notification_prefs: orgSettings.notification_prefs,
          }),
        });
        setOrgSettings(updated);
        await auth.refreshUser();
        onOrgUpdated();
      }
      if (profileName.trim() && profileName.trim() !== auth.user?.full_name) {
        await apiRequest('/users/profile', {
          method: 'PATCH',
          body: JSON.stringify({full_name: profileName.trim()}),
        });
        await auth.refreshUser();
      }
      inform('Settings saved.');
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{message: string}>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({current_password: currentPwd, new_password: newPwd}),
      });
      setCurrentPwd('');
      setNewPwd('');
      inform(res.message);
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Could not change password.');
    }
  }

  async function handleInvite(e: FormEvent) {
    e.preventDefault();
    try {
      const created = await apiRequest<InvitationItem>('/invitations', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          role_name: inviteRole,
          department: inviteDept.trim() || 'General',
        }),
      });
      setInviteEmail('');
      setLatestInviteLink(created.invite_link || '');
      setInvitations((old) => [created, ...old]);
      inform(`Invitation created for ${created.email}.`);
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Failed to create invitation.');
    }
  }

  async function handleRoleChange(memberId: string, roleName: string) {
    try {
      const updated = await apiRequest<OrganizationMemberItem>(`/organizations/current/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({role_name: roleName}),
      });
      setMembers((old) => old.map((m) => (m.id === memberId ? updated : m)));
      inform(`Updated role to ${updated.role_display_name}.`);
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Failed to update role.');
    }
  }

  async function handleRemoveMember(memberId: string) {
    try {
      await apiRequest(`/organizations/current/members/${memberId}`, {method: 'DELETE'});
      setMembers((old) => old.filter((m) => m.id !== memberId));
      inform('Member removed.');
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Failed to remove member.');
    }
  }

  async function handleReviewRequest(reqId: string, action: 'approve' | 'reject') {
    try {
      const updated = await apiRequest<OrganizationRequestItem>(`/organizations/requests/${reqId}/review`, {
        method: 'POST',
        body: JSON.stringify({action}),
      });
      setOrgRequests((old) => old.map((r) => (r.id === reqId ? updated : r)));
      await auth.refreshUser();
      inform(`Organization request ${updated.status}.`);
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Review failed.');
    }
  }

  async function handleCreateOrgRequest(e: FormEvent) {
    e.preventDefault();
    try {
      const created = await apiRequest<OrganizationRequestItem>('/organizations/requests', {
        method: 'POST',
        body: JSON.stringify({organization_name: newOrgName.trim(), description: newOrgDesc.trim()}),
      });
      setOrgRequests((old) => [created, ...old]);
      setNewOrgName('');
      setNewOrgDesc('');
      inform('Organization creation request submitted for Super Admin review.');
    } catch (err) {
      inform(err instanceof Error ? err.message : 'Request failed.');
    }
  }

  const filteredMembers = members.filter((m) =>
    `${m.full_name} ${m.email} ${m.department} ${m.role_display_name}`
      .toLowerCase()
      .includes(userQuery.toLowerCase()),
  );

  const filteredAudit = auditLogs.filter((a) =>
    `${a.action} ${a.resource_type} ${a.user_name || ''} ${a.user_email || ''}`
      .toLowerCase()
      .includes(auditFilter.toLowerCase()),
  );

  return (
    <>
      <PageHead title="Settings" subtitle="Manage workspace preferences, member access, and notifications." />
      <section className={`${panel} min-w-0`}>
        <div role="tablist" aria-label="Settings sections" className="flex flex-wrap gap-1 border-b border-line px-3 pt-2 sm:px-5">
          {tabs.map((t, i) => (
            <button
              type="button"
              key={t}
              id={`settings-tab-${i}`}
              role="tab"
              aria-controls="settings-panel"
              aria-selected={t === tab}
              tabIndex={t === tab ? 0 : -1}
              onKeyDown={(e) => tabKey(e, i)}
              onClick={() => setParams({tab: t})}
              className={`min-h-11 rounded-t-lg border-b-2 px-3 font-semibold ${
                t === tab ? 'border-brand bg-indigo-50 text-brand' : 'border-transparent text-muted hover:bg-slate-50'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tabs.indexOf(tab)}`} className="p-4 sm:p-6">
          <CardHead
            title={tab === 'General' ? 'General Settings' : tab}
            subtitle={
              canManageSettings
                ? 'Changes are persisted to your active organization.'
                : 'Read-only view for organization policies; profile preferences can be updated.'
            }
          />

          {loading || !orgSettings ? (
            <p className="mt-5 text-muted">Loading settings...</p>
          ) : (
            <>
              {(tab === 'General' || tab === 'AI Configuration' || tab === 'Security' || tab === 'Notifications') && (
                <form onSubmit={saveSettings} className="mt-5 max-w-3xl space-y-4">
                  {tab === 'General' && (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <label className="grid gap-2 font-semibold">
                          Your full name
                          <input
                            className={`${field} font-normal`}
                            value={profileName}
                            onChange={(e) => setProfileName(e.target.value)}
                            required
                          />
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Your email
                          <input className={`${field} bg-canvas font-normal text-muted`} value={auth.user?.email || ''} disabled />
                        </label>
                      </div>
                      <label className="grid gap-2 font-semibold">
                        Organization name
                        <input
                          className={`${field} font-normal`}
                          value={orgName}
                          maxLength={60}
                          disabled={!canManageSettings}
                          onChange={(e) => setOrgName(e.target.value)}
                          required
                        />
                      </label>
                      <div className="flex flex-wrap items-center gap-3">
                        {logoData ? (
                          <div className="grid size-12 place-items-center rounded-lg border border-line bg-indigo-50">
                            <img src={logoData} alt="Organization logo" className="size-10 object-contain" />
                          </div>
                        ) : null}
                        <label className="grid gap-2 font-semibold">
                          Organization logo
                          <input
                            disabled={!canManageSettings}
                            className="max-w-full text-muted file:mr-2 file:min-h-11 file:rounded-lg file:border file:border-line file:bg-white file:px-2"
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
                                inform('Use a PNG, JPEG, or WebP image under 2 MB.');
                                return;
                              }
                              logoReader.current?.abort();
                              const reader = new FileReader();
                              logoReader.current = reader;
                              reader.onload = () => setLogoData(String(reader.result));
                              reader.readAsDataURL(file);
                            }}
                          />
                        </label>
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <label className="grid gap-2 font-semibold">
                          Default language
                          <select
                            className={`${field} font-normal`}
                            disabled={!canManageSettings}
                            value={orgSettings.default_language}
                            onChange={(e) => setOrgSettings({...orgSettings, default_language: e.target.value})}
                          >
                            {['English (US)', 'English (UK)', 'Hindi', 'Gujarati'].map((o) => (
                              <option key={o}>{o}</option>
                            ))}
                          </select>
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Time zone
                          <select
                            className={`${field} font-normal`}
                            disabled={!canManageSettings}
                            value={orgSettings.timezone}
                            onChange={(e) => setOrgSettings({...orgSettings, timezone: e.target.value})}
                          >
                            {Array.from(
                              new Set([
                                orgSettings.timezone,
                                Intl.DateTimeFormat().resolvedOptions().timeZone,
                                'UTC',
                                'Asia/Kolkata',
                                'America/New_York',
                                'Europe/London',
                              ]),
                            ).map((o) => (
                              <option key={o}>{o}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </>
                  )}

                  {tab === 'AI Configuration' && (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <label className="grid gap-2 font-semibold">
                          Gemini model
                          <select
                            className={`${field} font-normal`}
                            disabled={!canManageSettings}
                            value={orgSettings.llm_model}
                            onChange={(e) => setOrgSettings({...orgSettings, llm_model: e.target.value})}
                          >
                            {Array.from(new Set([orgSettings.llm_model, ...orgSettings.system_status.available_models])).map((m) => (
                              <option key={m}>{m}</option>
                            ))}
                          </select>
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Embedding model
                          <select
                            className={`${field} font-normal`}
                            disabled={!canManageSettings}
                            value={orgSettings.embedding_model}
                            onChange={(e) => setOrgSettings({...orgSettings, embedding_model: e.target.value})}
                          >
                            {Array.from(
                              new Set([orgSettings.embedding_model, ...orgSettings.system_status.available_embedding_models]),
                            ).map((m) => (
                              <option key={m}>{m}</option>
                            ))}
                          </select>
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Response temperature
                          <input
                            className={`${field} font-normal`}
                            type="number"
                            min={0}
                            max={2}
                            step={0.1}
                            disabled={!canManageSettings}
                            value={orgSettings.temperature}
                            onChange={(e) => setOrgSettings({...orgSettings, temperature: Number(e.target.value)})}
                          />
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Maximum retrieved chunks
                          <input
                            className={`${field} font-normal`}
                            type="number"
                            min={1}
                            max={20}
                            step={1}
                            disabled={!canManageSettings}
                            value={orgSettings.max_chunks}
                            onChange={(e) => setOrgSettings({...orgSettings, max_chunks: Number(e.target.value)})}
                          />
                        </label>
                        <label className="grid gap-2 font-semibold">
                          Retrieval similarity threshold
                          <input
                            className={`${field} font-normal`}
                            type="number"
                            min={0}
                            max={1}
                            step={0.05}
                            disabled={!canManageSettings}
                            value={orgSettings.similarity_threshold}
                            onChange={(e) => setOrgSettings({...orgSettings, similarity_threshold: Number(e.target.value)})}
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Badge color={orgSettings.system_status.gemini_configured ? 'green' : 'amber'}>
                          {orgSettings.system_status.gemini_configured
                            ? 'Gemini API Key Configured'
                            : 'Gemini API Key Missing in backend/.env'}
                        </Badge>
                      </div>
                    </>
                  )}

                  {tab === 'Security' && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <label className="grid gap-2 font-semibold">
                        Your current role
                        <input
                          className={`${field} bg-canvas font-normal text-muted`}
                          value={auth.activeOrg?.role_display_name || 'Member'}
                          disabled
                        />
                      </label>
                      <label className="grid gap-2 font-semibold">
                        Default document access policy
                        <select
                          className={`${field} font-normal`}
                          disabled={!canManageSettings}
                          value={orgSettings.default_access_policy}
                          onChange={(e) => setOrgSettings({...orgSettings, default_access_policy: e.target.value})}
                        >
                          <option value="org_wide">org_wide</option>
                          <option value="restricted">restricted</option>
                        </select>
                      </label>
                      <label className="grid gap-2 font-semibold">
                        Session timeout (minutes)
                        <input
                          className={`${field} font-normal`}
                          type="number"
                          min={5}
                          max={1440}
                          disabled={!canManageSettings}
                          value={orgSettings.session_timeout_minutes}
                          onChange={(e) =>
                            setOrgSettings({...orgSettings, session_timeout_minutes: Number(e.target.value)})
                          }
                        />
                      </label>
                      <label className="grid gap-2 font-semibold">
                        Max upload size (MB)
                        <input
                          className={`${field} font-normal`}
                          type="number"
                          min={1}
                          max={25}
                          disabled={!canManageSettings}
                          value={orgSettings.max_file_size_mb}
                          onChange={(e) => setOrgSettings({...orgSettings, max_file_size_mb: Number(e.target.value)})}
                        />
                      </label>
                    </div>
                  )}

                  {tab === 'Notifications' && (
                    <>
                      <div className="divide-y divide-line rounded-lg border border-line p-2">
                        {[
                          ['document_upload', 'Document upload notifications'],
                          ['indexing_complete', 'Indexing completion alerts'],
                          ['guardrail_alerts', 'Guardrail alerts'],
                        ].map(([key, label]) => (
                          <Toggle
                            key={key}
                            label={label}
                            disabled={!canManageSettings}
                            checked={Boolean(orgSettings.notification_prefs?.[key] ?? true)}
                            onChange={() =>
                              setOrgSettings({
                                ...orgSettings,
                                notification_prefs: {
                                  ...orgSettings.notification_prefs,
                                  [key]: !Boolean(orgSettings.notification_prefs?.[key] ?? true),
                                },
                              })
                            }
                          />
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Badge color={orgSettings.system_status.smtp_configured ? 'green' : 'amber'}>
                          {orgSettings.system_status.smtp_configured
                            ? 'Gmail SMTP Configured'
                            : 'Gmail SMTP Not Configured in backend/.env'}
                        </Badge>
                      </div>
                    </>
                  )}

                  <div className="mt-6 flex gap-2 border-t border-line pt-4">
                    <Button primary type="submit" disabled={saving}>
                      {saving ? 'Saving...' : 'Save changes'}
                    </Button>
                    <Button onClick={() => void loadAll()}>Reset form</Button>
                  </div>
                </form>
              )}

              {tab === 'General' && (
                <form onSubmit={handleChangePassword} className="mt-8 max-w-3xl space-y-4 border-t border-line pt-6">
                  <CardHead title="Change Password" subtitle="Update your account credentials." />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="grid gap-2 font-semibold">
                      Current password
                      <input
                        type="password"
                        required
                        className={`${field} font-normal`}
                        value={currentPwd}
                        onChange={(e) => setCurrentPwd(e.target.value)}
                      />
                    </label>
                    <label className="grid gap-2 font-semibold">
                      New password
                      <input
                        type="password"
                        required
                        minLength={8}
                        className={`${field} font-normal`}
                        value={newPwd}
                        onChange={(e) => setNewPwd(e.target.value)}
                      />
                    </label>
                  </div>
                  <Button type="submit">Update password</Button>
                </form>
              )}

              {tab === 'User Management' && (
                <div className="mt-5 grid gap-6">
                  {canManageUsers && (
                    <form onSubmit={handleInvite} className="rounded-xl border border-line bg-canvas p-4">
                      <CardHead title="Invite Team Member" subtitle="Send a secure single-use invitation link via Gmail SMTP." />
                      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_160px_160px_auto]">
                        <input
                          type="email"
                          required
                          placeholder="colleague@company.com"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          className={field}
                        />
                        <Select
                          label="Invite role"
                          value={inviteRole}
                          onChange={setInviteRole}
                          options={['member', 'analyst', 'viewer', 'org_admin']}
                        />
                        <input
                          placeholder="Department"
                          value={inviteDept}
                          onChange={(e) => setInviteDept(e.target.value)}
                          className={field}
                        />
                        <Button primary type="submit">
                          <UserPlus size={16} /> Send Invite
                        </Button>
                      </div>
                      {latestInviteLink && (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs">
                          <span className="truncate font-mono text-ink">{latestInviteLink}</span>
                          <Button
                            onClick={() => {
                              void navigator.clipboard.writeText(latestInviteLink);
                              inform('Invitation link copied.');
                            }}
                          >
                            <Copy size={14} /> Copy link
                          </Button>
                        </div>
                      )}
                    </form>
                  )}

                  <div>
                    <SearchBox label="Search team members" value={userQuery} onChange={setUserQuery} />
                    <div className="mt-4 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Team members">
                      <table className="w-full min-w-[680px] text-left">
                        <thead className="bg-canvas text-muted">
                          <tr>
                            {['User name', 'Email', 'Department', 'Role', 'Account status', ...(canManageUsers ? ['Actions'] : [])].map((t) => (
                              <th key={t} className="px-4 py-3">
                                {t}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {filteredMembers.map((m) => (
                            <tr key={m.id}>
                              <td className="px-4 py-3 font-semibold">{m.full_name}</td>
                              <td className="px-4 py-3 text-muted">{m.email}</td>
                              <td className="px-4 py-3">{m.department}</td>
                              <td className="px-4 py-3">
                                {canManageUsers && m.user_id !== auth.user?.id ? (
                                  <select
                                    aria-label={`Role for ${m.full_name}`}
                                    value={m.role_name}
                                    onChange={(e) => void handleRoleChange(m.id, e.target.value)}
                                    className="rounded-lg border border-line bg-white px-2 py-1 text-sm"
                                  >
                                    <option value="org_admin">Enterprise Administrator</option>
                                    <option value="member">Member</option>
                                    <option value="analyst">Analyst</option>
                                    <option value="viewer">Viewer</option>
                                  </select>
                                ) : (
                                  m.role_display_name
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <Status value={m.status} />
                              </td>
                              {canManageUsers && (
                                <td className="px-4 py-3">
                                  {m.user_id !== auth.user?.id ? (
                                    <IconButton
                                      icon={Trash2}
                                      label={`Remove ${m.full_name}`}
                                      onClick={() => void handleRemoveMember(m.id)}
                                    />
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!filteredMembers.length && (
                        <Empty title="No matching team members" detail="Try another name, department, or email." />
                      )}
                    </div>
                  </div>

                  {canManageUsers && invitations.length > 0 && (
                    <div>
                      <CardHead title="Invitations" subtitle="Pending and historical invitation links." />
                      <div className="mt-3 overflow-auto rounded-lg border border-line">
                        <table className="w-full min-w-[600px] text-left text-sm">
                          <thead className="bg-canvas text-muted">
                            <tr>
                              {['Email', 'Role', 'Department', 'Status', 'Expires', 'Action'].map((h) => (
                                <th key={h} className="px-4 py-2.5">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {invitations.map((inv) => (
                              <tr key={inv.id}>
                                <td className="px-4 py-2.5 font-medium">{inv.email}</td>
                                <td className="px-4 py-2.5">{inv.role_display_name}</td>
                                <td className="px-4 py-2.5">{inv.department}</td>
                                <td className="px-4 py-2.5">
                                  <Status value={inv.status} />
                                </td>
                                <td className="px-4 py-2.5 text-muted">{dateLabel(inv.expires_at)}</td>
                                <td className="px-4 py-2.5">
                                  {inv.status === 'Pending' ? (
                                    <IconButton
                                      icon={X}
                                      label={`Revoke invitation for ${inv.email}`}
                                      onClick={async () => {
                                        await apiRequest(`/invitations/${inv.id}`, {method: 'DELETE'});
                                        setInvitations((old) =>
                                          old.map((item) => (item.id === inv.id ? {...item, status: 'Revoked'} : item)),
                                        );
                                        inform('Invitation revoked.');
                                      }}
                                    />
                                  ) : (
                                    '—'
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="border-t border-line pt-6">
                    <CardHead
                      title={auth.user?.is_super_admin ? 'Organization Requests (Super Admin Approval)' : 'Request a New Organization'}
                      subtitle={
                        auth.user?.is_super_admin
                          ? 'Review pending tenant requests or submit a new organization.'
                          : 'Submitted requests stay pending until approved by a Super Administrator.'
                      }
                    />
                    <form onSubmit={handleCreateOrgRequest} className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
                      <input
                        required
                        placeholder="New organization name"
                        value={newOrgName}
                        onChange={(e) => setNewOrgName(e.target.value)}
                        className={field}
                      />
                      <input
                        placeholder="Description"
                        value={newOrgDesc}
                        onChange={(e) => setNewOrgDesc(e.target.value)}
                        className={field}
                      />
                      <Button type="submit">Request Organization</Button>
                    </form>
                    {orgRequests.length > 0 && (
                      <div className="mt-4 overflow-auto rounded-lg border border-line">
                        <table className="w-full min-w-[600px] text-left text-sm">
                          <thead className="bg-canvas text-muted">
                            <tr>
                              {['Organization', 'Requester', 'Status', 'Created', ...(auth.user?.is_super_admin ? ['Review'] : [])].map((h) => (
                                <th key={h} className="px-4 py-2.5">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {orgRequests.map((r) => (
                              <tr key={r.id}>
                                <td className="px-4 py-2.5 font-semibold">
                                  {r.organization_name}
                                  {r.description && <p className="font-normal text-muted">{r.description}</p>}
                                </td>
                                <td className="px-4 py-2.5 text-muted">{r.requester_email || auth.user?.email}</td>
                                <td className="px-4 py-2.5">
                                  <Status value={r.status} />
                                </td>
                                <td className="px-4 py-2.5 text-muted">{dateLabel(r.created_at)}</td>
                                {auth.user?.is_super_admin && (
                                  <td className="px-4 py-2.5">
                                    {r.status === 'pending' ? (
                                      <div className="flex gap-2">
                                        <Button primary onClick={() => void handleReviewRequest(r.id, 'approve')}>
                                          <Check size={15} /> Approve
                                        </Button>
                                        <Button onClick={() => void handleReviewRequest(r.id, 'reject')} className="text-red-700">
                                          Reject
                                        </Button>
                                      </div>
                                    ) : (
                                      '—'
                                    )}
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'Audit Logs' && canAudit && (
                <div className="mt-5 grid gap-4">
                  <div className="flex flex-wrap gap-2">
                    <SearchBox label="Filter audit events by action, resource, or user" value={auditFilter} onChange={setAuditFilter} />
                    <Button onClick={() => void loadAll()}>
                      <RefreshCw size={15} /> Refresh
                    </Button>
                  </div>
                  <div className="overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Audit logs">
                    <table className="w-full min-w-[700px] text-left text-sm">
                      <thead className="bg-canvas text-muted">
                        <tr>
                          {['Action', 'User', 'Resource', 'Status', 'Timestamp'].map((h) => (
                            <th key={h} className="px-4 py-2.5">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {filteredAudit.map((log) => (
                          <tr key={log.id}>
                            <td className="px-4 py-2.5 font-semibold">{log.action}</td>
                            <td className="px-4 py-2.5 text-muted">{log.user_name || log.user_email || 'System'}</td>
                            <td className="px-4 py-2.5 text-muted">
                              {log.resource_type} {log.resource_id ? `(${log.resource_id.slice(0, 8)}...)` : ''}
                            </td>
                            <td className="px-4 py-2.5">
                              <Badge color={log.status === 'success' ? 'green' : 'red'}>{log.status}</Badge>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-muted">
                              {dateLabel(log.created_at, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!filteredAudit.length && <Empty title="No audit events found" detail="Audit activity appears here automatically." />}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
