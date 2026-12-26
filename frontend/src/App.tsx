import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createBrowserRouter,
  Link,
  Navigate,
  NavLink,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router';
import {
  Activity,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Building2,
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Clock3,
  CloudUpload,
  Copy,
  Database,
  Ellipsis,
  ExternalLink,
  FileSearch,
  Files,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings as SettingsIcon,
  Share2,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {useDropzone} from 'react-dropzone';
import {
  apiDownload,
  apiRequest,
  streamChatQuery,
  uploadDocumentsWithProgress,
  type AnalyticsOverview,
  type ChatMessageItem,
  type CitationItem,
  type ConversationDetail,
  type ConversationSummary,
  type DocumentItem,
  type GuardrailLogItem,
  type GuardrailSummary,
  type NotificationItem,
  type SourceChunkDetail,
  type SourceChunkItem,
} from './api/client';
import {AuthProvider, useAuth} from './context/AuthContext';
import {
  Avatar,
  Badge,
  Brand,
  Button,
  CardHead,
  Empty,
  IconButton,
  Overlay,
  PageHead,
  Progress,
  SearchBox,
  Select,
  Stat,
  Status,
  Tile,
  Toggle,
  categories,
  dateLabel,
  field,
  fmtNumber,
  fmtRate,
  panel,
  tint,
  type Icon,
} from './components/ui';
import {LoginPage} from './pages/LoginPage';
import {OnboardingPage} from './pages/OnboardingPage';
import {SettingsPage} from './pages/SettingsPage';

const navItems = [
  {label: 'Overview', path: '/', icon: LayoutDashboard},
  {label: 'AI Assistant', path: '/assistant', icon: Sparkles},
  {label: 'Knowledge Base', path: '/knowledge', icon: BookOpen},
  {label: 'Document Management', path: '/upload', icon: Files},
  {label: 'Source Explorer', path: '/sources', icon: FileSearch},
  {label: 'Guardrail Monitor', path: '/guardrails', icon: ShieldCheck},
  {label: 'Analytics', path: '/analytics', icon: ChartNoAxesCombined},
  {label: 'Settings', path: '/settings', icon: SettingsIcon},
];

const SUPPORTED_EXT_RE = /\.(pdf|docx|txt|csv|xlsx|pptx|html|htm|md|markdown|json|png|jpg|jpeg|webp|tiff|bmp)$/i;
const PROCESSING_STATES = new Set([
  'Uploaded',
  'Processing',
  'Extracting text',
  'Chunking',
  'Generating embeddings',
  'Indexing',
]);

type QueueItem = {
  id: string;
  file: File;
  progress: number;
  status: 'Queued' | 'Uploading' | 'Completed' | 'Failed';
  error?: string;
  documentId?: string;
  processingStatus?: string;
};

interface WorkspaceContextValue {
  docsVersion: number;
  bumpDocsVersion: () => void;
  queue: QueueItem[];
  setQueue: React.Dispatch<React.SetStateAction<QueueItem[]>>;
  detail: DocumentItem | null;
  setDetail: React.Dispatch<React.SetStateAction<DocumentItem | null>>;
  upload: boolean;
  setUpload: React.Dispatch<React.SetStateAction<boolean>>;
  uploadCategory: string;
  setUploadCategory: React.Dispatch<React.SetStateAction<string>>;
  uploadAccess: 'org_wide' | 'restricted';
  setUploadAccess: React.Dispatch<React.SetStateAction<'org_wide' | 'restricted'>>;
  toast: string;
  inform: (text: string) => void;
  addFiles: (files: File[]) => void;
  startUpload: () => Promise<void>;
  notifications: NotificationItem[];
  unreadCount: number;
  refreshNotifications: () => Promise<void>;
  markNotificationsRead: () => Promise<void>;
}

const Workspace = createContext<WorkspaceContextValue | null>(null);
const useWorkspace = () => useContext(Workspace)!;

function useWorkspaceState(): WorkspaceContextValue {
  const auth = useAuth();
  const [docsVersion, setDocsVersion] = useState(0);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [detail, setDetail] = useState<DocumentItem | null>(null);
  const [upload, setUpload] = useState(false);
  const [uploadCategory, setUploadCategory] = useState('General');
  const [uploadAccess, setUploadAccess] = useState<'org_wide' | 'restricted'>('org_wide');
  const [toast, setToast] = useState('');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const bumpDocsVersion = useCallback(() => setDocsVersion((v) => v + 1), []);

  const inform = useCallback((text: string) => {
    setToast(text);
    clearTimeout(timer.current);
    if (text) timer.current = setTimeout(() => setToast(''), 4200);
  }, []);

  const refreshNotifications = useCallback(async () => {
    if (!auth.user || !auth.activeOrg) return;
    try {
      const res = await apiRequest<{unread_count: number; items: NotificationItem[]}>('/analytics/notifications');
      setNotifications(res.items);
      setUnreadCount(res.unread_count);
    } catch {
      // ignore if permissions restrict
    }
  }, [auth.user, auth.activeOrg]);

  const markNotificationsRead = useCallback(async () => {
    if (!unreadCount) return;
    try {
      await apiRequest('/analytics/notifications/read', {method: 'POST'});
      setUnreadCount(0);
      setNotifications((old) => old.map((n) => ({...n, is_read: true})));
    } catch {
      // ignore
    }
  }, [unreadCount]);

  useEffect(() => {
    setQueue([]);
    setDetail(null);
    void refreshNotifications();
  }, [auth.activeOrg?.organization_id, refreshNotifications]);

  // Poll documents still in background processing
  useEffect(() => {
    const activeItems = queue.filter(
      (q) => q.documentId && q.processingStatus && PROCESSING_STATES.has(q.processingStatus),
    );
    if (!activeItems.length) return;
    const id = window.setInterval(async () => {
      let changed = false;
      for (const item of activeItems) {
        if (!item.documentId) continue;
        try {
          const doc = await apiRequest<DocumentItem>(`/documents/${item.documentId}`);
          setQueue((old) =>
            old.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    processingStatus: doc.status,
                    error: doc.error_message || undefined,
                  }
                : q,
            ),
          );
          if (!PROCESSING_STATES.has(doc.status)) changed = true;
        } catch {
          // ignore transient poll error
        }
      }
      if (changed) {
        bumpDocsVersion();
        void refreshNotifications();
      }
    }, 1200);
    return () => window.clearInterval(id);
  }, [queue, bumpDocsVersion, refreshNotifications]);

  function addFiles(files: File[]) {
    if (!files.length) return;
    setQueue((old) => [
      ...old,
      ...files.map((file): QueueItem => {
        const error = !SUPPORTED_EXT_RE.test(file.name)
          ? 'Unsupported file format.'
          : file.size > 25 * 1024 * 1024
            ? 'This file exceeds 25 MB.'
            : file.size === 0
              ? 'This file is empty.'
              : undefined;
        return {
          id: crypto.randomUUID(),
          file,
          progress: 0,
          status: error ? 'Failed' : 'Queued',
          error,
        };
      }),
    ]);
  }

  async function startUpload() {
    const ready = queue.filter((q) => q.status === 'Queued');
    if (!ready.length) return;
    const ids = new Set(ready.map((q) => q.id));
    setQueue((old) => old.map((q) => (ids.has(q.id) ? {...q, status: 'Uploading', progress: 5} : q)));

    try {
      const created = await uploadDocumentsWithProgress(
        ready.map((r) => r.file),
        {category: uploadCategory, access_policy: uploadAccess},
        (percent) => {
          setQueue((old) => old.map((q) => (ids.has(q.id) ? {...q, progress: percent} : q)));
        },
      );
      setQueue((old) =>
        old.map((q) => {
          if (!ids.has(q.id)) return q;
          const idx = ready.findIndex((r) => r.id === q.id);
          const doc = created[idx];
          return {
            ...q,
            progress: 100,
            status: 'Completed',
            documentId: doc?.id,
            processingStatus: doc?.status || 'Uploaded',
          };
        }),
      );
      bumpDocsVersion();
      void refreshNotifications();
      inform(`Uploaded ${created.length} document(s). Indexing started.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed.';
      setQueue((old) =>
        old.map((q) => (ids.has(q.id) ? {...q, status: 'Failed', progress: 0, error: msg} : q)),
      );
      inform(msg);
    }
  }

  return {
    docsVersion,
    bumpDocsVersion,
    queue,
    setQueue,
    detail,
    setDetail,
    upload,
    setUpload,
    uploadCategory,
    setUploadCategory,
    uploadAccess,
    setUploadAccess,
    toast,
    inform,
    addFiles,
    startUpload,
    notifications,
    unreadCount,
    refreshNotifications,
    markNotificationsRead,
  };
}

function SidebarLinks({close}: {close?: () => void}) {
  return (
    <nav aria-label="Main navigation" className="grid gap-1 px-3">
      <p className="px-3 pt-2 pb-2 text-xs font-semibold tracking-[.13em] text-slate-400">WORKSPACE</p>
      {navItems.map(({label, path, icon: Glyph}) => (
        <NavLink
          key={path}
          to={path}
          end={path === '/'}
          onClick={close}
          className={({isActive}) =>
            `flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium ${
              isActive
                ? 'bg-[#292652] text-[#e0dcff] shadow-[inset_3px_0_0_#8b80ff]'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`
          }
        >
          <Glyph size={18} />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

function ActivityList({items}: {items: NotificationItem[]}) {
  if (!items.length) return <p className="py-4 text-sm text-muted">No workspace activity yet.</p>;
  const iconFor = (cat: string): Icon =>
    cat === 'green' ? Database : cat === 'purple' ? Upload : cat === 'amber' ? ShieldCheck : MessageCircle;
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => (
        <li key={a.id} className="flex items-start gap-3 py-3">
          <Tile icon={iconFor(a.category)} color={a.category} className="size-8" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{a.title}</p>
            <p className="mt-0.5 break-words text-muted">{a.detail}</p>
          </div>
          <span className="shrink-0 pt-0.5 text-xs text-muted">
            {dateLabel(a.created_at, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Toast() {
  const {toast, inform} = useWorkspace();
  const isError = /error|failed|invalid|denied|exceeds|missing|unavailable|not found/i.test(toast);
  return (
    <div role="status" aria-live="polite" className="fixed top-[78px] right-4 z-50 w-[min(420px,calc(100vw-2rem))]">
      {toast && (
        <div className="flex items-start gap-2.5 rounded-xl border border-line bg-white py-2.5 pr-1.5 pl-3.5 text-sm font-medium shadow-lg">
          {isError ? (
            <CircleAlert size={18} className="mt-0.5 shrink-0 text-[#b32634]" />
          ) : (
            <Check size={18} className="mt-0.5 shrink-0 text-emerald-700" />
          )}
          <span className="min-w-0 flex-1 max-h-36 overflow-y-auto break-words leading-5">{toast}</span>
          <IconButton icon={X} label="Dismiss notification" onClick={() => inform('')} />
        </div>
      )}
    </div>
  );
}

function Layout() {
  const auth = useAuth();
  const w = useWorkspace();
  const location = useLocation();
  const go = useNavigate();
  const [menu, setMenu] = useState('');
  const [mobile, setMobile] = useState(false);
  const [help, setHelp] = useState(false);
  const [global, setGlobal] = useState(false);
  const [query, setQuery] = useState('');
  const [searchDocs, setSearchDocs] = useState<DocumentItem[]>([]);
  const drop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMenu('');
    setMobile(false);
    setGlobal(false);
  }, [location.pathname]);

  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobal(true);
      }
      if (e.key === 'Escape') setMenu('');
    }
    function outside(e: PointerEvent) {
      if (!drop.current?.contains(e.target as Node)) setMenu('');
    }
    document.addEventListener('keydown', keys);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', keys);
      document.removeEventListener('pointerdown', outside);
    };
  }, []);

  useEffect(() => {
    if (!global || !auth.activeOrg) return;
    const t = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{items: DocumentItem[]}>(
          `/documents?search=${encodeURIComponent(query)}&page_size=5`,
        );
        setSearchDocs(res.items);
      } catch {
        setSearchDocs([]);
      }
    }, 180);
    return () => window.clearTimeout(t);
  }, [global, query, auth.activeOrg]);

  if (auth.loading) {
    return (
      <main className="grid min-h-dvh place-items-center bg-canvas p-6">
        <p className="text-muted">Loading workspace...</p>
      </main>
    );
  }
  if (!auth.user) return <Navigate to="/login" replace />;
  if (!auth.activeOrg) return <OnboardingPage />;

  const current = navItems.find((n) => n.path === location.pathname)?.label || 'Workspace';
  const dropdown = (key: string) => setMenu(menu === key ? '' : key);
  const roleLabel = auth.user.is_super_admin ? 'Super Administrator' : auth.activeOrg.role_display_name;

  return (
    <div className="min-h-dvh">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col bg-[#111827] text-white lg:flex">
        <div className="px-5 pt-6 pb-7">
          <Brand />
        </div>
        <SidebarLinks />
        <div className="mt-auto px-3 pb-4">
          <div className="mx-1 mb-3 flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-slate-200">
            <span className="size-2 rounded-full bg-emerald-400" />
            <span className="truncate text-sm">{auth.activeOrg.organization_name}</span>
          </div>
          <button
            onClick={() => setHelp(true)}
            className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-slate-300 hover:bg-white/10"
          >
            <CircleHelp size={18} />
            Help & Support
          </button>
          <div className="mt-3 flex items-center gap-2.5 border-t border-white/10 px-1 pt-4">
            <Avatar name={auth.user.full_name} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{auth.user.full_name}</p>
              <p className="truncate text-sm leading-snug text-slate-300">{roleLabel}</p>
            </div>
            <button
              type="button"
              aria-label="Log out"
              title="Log out"
              onClick={() => void auth.logout().then(() => go('/login'))}
              className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-white/10"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>

      <div className="min-w-0 lg:pl-[248px]">
        <header className="sticky top-0 z-20 border-b border-line bg-white">
          <div className="flex h-[68px] items-center justify-between gap-2 px-3 sm:px-6 xl:px-8" ref={drop}>
            <div className="flex min-w-0 items-center gap-2">
              <div className="lg:hidden">
                <IconButton icon={Menu} label="Open navigation" onClick={() => setMobile(true)} />
              </div>
              <span className="hidden text-muted sm:inline">Workspace</span>
              <ChevronRight size={15} className="hidden text-muted sm:block" />
              <span className="truncate font-semibold">{current}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <button
                onClick={() => setGlobal(true)}
                aria-label="Search workspace"
                className="flex min-h-11 items-center gap-2 rounded-lg border border-transparent px-2 text-muted hover:bg-slate-100 md:w-[224px] md:border-line md:bg-[#f8f9fc] md:px-3"
              >
                <Search size={17} />
                <span className="hidden flex-1 text-left md:inline">Search anything...</span>
                <kbd className="hidden rounded border border-line bg-white px-1.5 py-0.5 font-sans text-xs md:inline">⌘ K</kbd>
              </button>

              <div className="relative hidden sm:block">
                <button
                  aria-expanded={menu === 'org'}
                  onClick={() => dropdown('org')}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 font-semibold hover:bg-slate-50"
                >
                  <Building2 size={16} className="text-brand" />
                  <span className="max-w-28 truncate xl:max-w-40">{auth.activeOrg.organization_name}</span>
                  <ChevronDown size={14} className="text-muted" />
                </button>
                {menu === 'org' && (
                  <div className={`${panel} absolute top-full right-0 mt-2 w-68 p-3`}>
                    <p className="px-2 py-1 font-semibold">Switch Organization</p>
                    <div className="mt-1 grid gap-1">
                      {auth.activeOrgs.map((orgItem) => (
                        <button
                          key={orgItem.organization_id}
                          onClick={() => {
                            auth.setActiveOrgId(orgItem.organization_id);
                            setMenu('');
                            w.inform(`Switched to ${orgItem.organization_name}`);
                          }}
                          className="flex min-h-10 items-center justify-between gap-2 rounded-lg px-2 text-left hover:bg-slate-50"
                        >
                          <span className="truncate">{orgItem.organization_name}</span>
                          {orgItem.organization_id === auth.activeOrg?.organization_id && (
                            <Check className="shrink-0 text-brand" size={16} />
                          )}
                        </button>
                      ))}
                    </div>
                    <Link
                      to="/settings?tab=User%20Management"
                      onClick={() => setMenu('')}
                      className="mt-2 flex min-h-11 items-center rounded-lg border-t border-line px-2 text-brand hover:bg-indigo-50"
                    >
                      Manage or request organization
                    </Link>
                  </div>
                )}
              </div>

              <div className="relative">
                <IconButton
                  icon={Bell}
                  label="Notifications"
                  pressed={menu === 'notifications'}
                  onClick={() => {
                    dropdown('notifications');
                    void w.markNotificationsRead();
                  }}
                />
                {w.unreadCount > 0 && (
                  <span className="pointer-events-none absolute top-2.5 right-3 size-2 rounded-full bg-[#ef727c] ring-2 ring-white" />
                )}
                {menu === 'notifications' && (
                  <div className={`${panel} absolute top-full right-[-48px] mt-2 w-[min(350px,calc(100vw-24px))] p-4 sm:right-0`}>
                    <CardHead title="Notifications" subtitle="Recent activity in this workspace" />
                    <div className="mt-3 max-h-72 overflow-auto">
                      <ActivityList items={w.notifications.slice(0, 8)} />
                    </div>
                  </div>
                )}
              </div>

              <div className="hidden xl:block">
                <IconButton icon={CircleHelp} label="Help" onClick={() => setHelp(true)} />
              </div>

              <div className="relative">
                <button
                  aria-label="User profile"
                  aria-expanded={menu === 'profile'}
                  onClick={() => dropdown('profile')}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-1 hover:bg-slate-100"
                >
                  <Avatar name={auth.user.full_name} />
                  <ChevronDown size={14} className="hidden text-muted sm:block" />
                </button>
                {menu === 'profile' && (
                  <div className={`${panel} absolute top-full right-0 mt-2 w-60 p-3`}>
                    <p className="truncate px-2 font-bold">{auth.user.full_name}</p>
                    <p className="truncate px-2 py-1 text-muted">{roleLabel}</p>
                    <Link
                      to="/settings?tab=General"
                      onClick={() => setMenu('')}
                      className="mt-2 flex min-h-11 items-center gap-2 rounded-lg px-2 hover:bg-slate-100"
                    >
                      <SettingsIcon size={16} />
                      Profile settings
                    </Link>
                    <button
                      onClick={() => void auth.logout().then(() => go('/login'))}
                      className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-slate-100"
                    >
                      <LogOut size={16} />
                      Log out
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1700px] px-4 pt-6 pb-10 sm:px-6 xl:px-8 xl:pt-7">
          <Outlet />
        </main>
      </div>

      {mobile && (
        <Overlay title="Workspace navigation" close={() => setMobile(false)} drawer>
          <div className="rounded-xl bg-[#111827] py-4 text-white">
            <div className="px-5 pb-4">
              <Brand />
            </div>
            <SidebarLinks close={() => setMobile(false)} />
            <div className="mx-6 mt-4 border-t border-white/15 pt-3">
              <button
                className="min-h-11 text-slate-200"
                onClick={() => {
                  setMobile(false);
                  setHelp(true);
                }}
              >
                Help & Support
              </button>
              <button
                className="flex min-h-11 items-center text-slate-200"
                onClick={() => void auth.logout().then(() => go('/login'))}
              >
                Log out
              </button>
            </div>
          </div>
        </Overlay>
      )}

      {global && (
        <Overlay title="Search workspace" close={() => setGlobal(false)}>
          <SearchBox label="Search documents or pages" value={query} onChange={setQuery} />
          <div className="mt-3 grid gap-1">
            {navItems
              .filter((n) => n.label.toLowerCase().includes(query.toLowerCase()))
              .map((n) => (
                <Link
                  key={n.path}
                  to={n.path}
                  onClick={() => setGlobal(false)}
                  className="flex min-h-11 items-center gap-3 rounded-lg px-3 hover:bg-indigo-50"
                >
                  <n.icon size={16} className="text-brand" />
                  {n.label}
                </Link>
              ))}
            {searchDocs.map((d) => (
              <button
                key={d.id}
                onClick={() => {
                  setGlobal(false);
                  w.setDetail(d);
                }}
                className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-left break-all hover:bg-indigo-50"
              >
                <FileText size={16} className="shrink-0 text-brand" />
                {d.filename}
              </button>
            ))}
            {query &&
              !searchDocs.length &&
              !navItems.some((n) => n.label.toLowerCase().includes(query.toLowerCase())) && (
                <Empty title="No matches" detail="Try a page name or a document keyword." />
              )}
          </div>
        </Overlay>
      )}

      {help && (
        <Overlay title="Help & Support" close={() => setHelp(false)}>
          <p className="text-muted">
            DocuMind AI indexes your organization&apos;s uploaded documents into an isolated FAISS vector store and
            answers questions with Gemini, source citations, and hallucination guardrails.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              primary
              onClick={() => {
                setHelp(false);
                go('/assistant');
              }}
            >
              Open AI Assistant <ArrowRight size={16} />
            </Button>
            <Button
              onClick={() => {
                setHelp(false);
                go('/upload');
              }}
            >
              Upload Documents
            </Button>
          </div>
        </Overlay>
      )}

      {w.upload && (
        <Overlay title="Upload documents" close={() => w.setUpload(false)}>
          <UploadContent compact />
          <div className="mt-4">
            <Button to="/upload" onClick={() => w.setUpload(false)}>
              Open Document Management <ArrowRight size={16} />
            </Button>
          </div>
        </Overlay>
      )}

      {w.detail && <DocumentDrawer selected={w.detail} />}
      <Toast />
    </div>
  );
}

function HeroArt() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 490 210"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[48%] sm:block"
    >
      <defs>
        <pattern id="heroDots" width="15" height="15" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="#d7ceff" opacity=".24" />
        </pattern>
        <radialGradient id="halo">
          <stop stopColor="#bfa9ff" stopOpacity=".37" />
          <stop offset="1" stopColor="#8e72ff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="page" x2=".85" y2="1">
          <stop stopColor="#ece8ff" stopOpacity=".98" />
          <stop offset="1" stopColor="#a6a0ff" stopOpacity=".72" />
        </linearGradient>
        <linearGradient id="chip" x2="1" y2="1">
          <stop stopColor="#f0eaff" />
          <stop offset="1" stopColor="#a78cff" />
        </linearGradient>
        <linearGradient id="gridFade">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".47" stopColor="white" />
        </linearGradient>
        <mask id="gridMask">
          <rect width="490" height="210" fill="url(#gridFade)" />
        </mask>
        <filter id="docShadow" x="-50%" y="-50%" width="200%" height="215%">
          <feDropShadow dx="0" dy="12" stdDeviation="13" floodColor="#1c116d" floodOpacity=".42" />
        </filter>
      </defs>
      <rect width="490" height="210" fill="url(#heroDots)" mask="url(#gridMask)" />
      <ellipse cx="315" cy="108" rx="181" ry="113" fill="url(#halo)" />
      <g fill="none" stroke="#e4d9ff" strokeOpacity=".22">
        <ellipse cx="321" cy="130" rx="180" ry="60" transform="rotate(-14 321 130)" />
        <ellipse cx="321" cy="130" rx="137" ry="43" transform="rotate(-14 321 130)" />
        <ellipse cx="321" cy="130" rx="100" ry="30" transform="rotate(-14 321 130)" />
        <path
          d="M129 87h48l31 31h25m109-66h45l25-23h56M336 145h72l31-31h54M149 171h62l18-21h50"
          strokeDasharray="3 5"
        />
      </g>
      <g fill="#e2d5ff">
        <circle cx="177" cy="87" r="3" />
        <circle cx="407" cy="145" r="3" />
        <circle cx="416" cy="28" r="2.5" />
        <circle cx="205" cy="171" r="2.5" />
        <circle cx="448" cy="108" r="2" />
        <path
          d="M218 48v18m-9-9h18m177 13v14m-7-7h14m-62 96v12m-6-6h12"
          stroke="#e5dbff"
          strokeWidth="1.6"
        />
      </g>
      <g filter="url(#docShadow)">
        <rect
          x="245"
          y="45"
          width="93"
          height="120"
          rx="13"
          transform="rotate(-20 291 105)"
          fill="#a497ff"
          fillOpacity=".44"
          stroke="#e5dfff"
          strokeOpacity=".60"
        />
        <rect
          x="277"
          y="39"
          width="91"
          height="119"
          rx="13"
          transform="rotate(17 322 96)"
          fill="#bbaeff"
          fillOpacity=".66"
          stroke="#e5dfff"
          strokeOpacity=".70"
        />
        <g transform="rotate(-8 299 104)">
          <path
            d="M268 40h48l26 26v88a11 11 0 0 1-11 11h-63a11 11 0 0 1-11-11V51a11 11 0 0 1 11-11Z"
            fill="url(#page)"
            stroke="#f4eeff"
            strokeWidth="1.3"
          />
          <path d="M316 40v18a8 8 0 0 0 8 8h18" fill="#e1d8ff" stroke="#f7f2ff" strokeWidth="1.2" />
          <rect x="271" y="68" width="24" height="24" rx="6" fill="#6253dd" opacity=".75" />
          <path d="M283 73v14m-7-7h14" stroke="white" strokeWidth="1.7" strokeLinecap="round" />
          <path
            d="M273 106h52m-52 12h48m-48 12h38m-38 12h28"
            stroke="#6657ce"
            strokeOpacity=".64"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </g>
        <g transform="rotate(9 358 129)">
          <rect
            x="333"
            y="104"
            width="51"
            height="51"
            rx="13"
            fill="url(#chip)"
            stroke="#f2eaff"
            strokeWidth="1.4"
          />
          <path d="M358 116c1 8 5 12 13 13-8 1-12 5-13 13-1-8-5-12-13-13 8-1 12-5 13-13Z" fill="#4b36bd" />
          <path d="M370 115v8m-4-4h8" stroke="#4b36bd" strokeWidth="1.5" strokeLinecap="round" />
        </g>
      </g>
    </svg>
  );
}

function Trend({points, days = 30}: {points: {date: string; queries: number}[]; days?: number}) {
  return (
    <div className="h-[206px] w-full min-w-0" role="img" aria-label={`Line chart of query volume for the last ${days} days`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{top: 10, right: 13, left: -18, bottom: 0}}>
          <defs>
            <linearGradient id="queryGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7364fa" stopOpacity={0.23} />
              <stop offset="100%" stopColor="#7364fa" stopOpacity={0.025} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="#e9ebf3" strokeDasharray="4 4" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{fontSize: 12, fill: '#596579'}} tickMargin={9} minTickGap={28} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{fontSize: 12, fill: '#596579'}} tickMargin={8} width={54} />
          <Tooltip contentStyle={{borderRadius: 10, borderColor: '#e5e7ef'}} />
          <Area type="monotone" dataKey="queries" name="Queries" stroke="#6254ef" strokeWidth={2.7} fill="url(#queryGradient)" isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const colors = ['#6455ef', '#fab64d', '#ea6676'];

function Donut({data, center, caption}: {data: {name: string; value: number; color: string}[]; center: string; caption: string}) {
  const hasValues = data.some((d) => d.value > 0);
  const chartData = hasValues ? data : [{name: 'No data', value: 1, color: '#e5e7ef'}];
  return (
    <div className="relative mx-auto h-[144px] w-[164px]" role="img" aria-label={data.map((d) => `${d.name}: ${d.value}`).join(', ')}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={chartData}
            dataKey="value"
            nameKey="name"
            innerRadius={50}
            outerRadius={66}
            startAngle={90}
            endAngle={-270}
            stroke="none"
            isAnimationActive={false}
            paddingAngle={data.filter((d) => d.value > 0).length > 1 ? 2 : 0}
          >
            {chartData.map((d) => (
              <Cell key={d.name} fill={d.color} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
        <div className="text-[25px] font-extrabold tracking-[-.05em]">{center}</div>
        <div className="text-xs font-medium text-muted">{caption}</div>
      </div>
    </div>
  );
}

function Legend({data}: {data: {name: string; value: number; color: string}[]}) {
  return (
    <div className="grid gap-2.5">
      {data.map((d) => (
        <div key={d.name} className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-muted">
            <span className="size-2.5 rounded-full" style={{background: d.color}} />
            {d.name}
          </span>
          <span className="font-semibold">{fmtNumber(d.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Dashboard() {
  const auth = useAuth();
  const w = useWorkspace();
  const [range, setRange] = useState('Last 30 days');
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [recentDocs, setRecentDocs] = useState<DocumentItem[]>([]);
  const [recentChats, setRecentChats] = useState<ConversationSummary[]>([]);
  const days = parseInt(range.split(' ')[1], 10);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<AnalyticsOverview>(`/analytics/overview?days=${days}`),
      apiRequest<{items: DocumentItem[]}>('/documents?page=1&page_size=5'),
      apiRequest<ConversationSummary[]>('/conversations'),
    ])
      .then(([ov, docsRes, chatsRes]) => {
        if (!active) return;
        setOverview(ov);
        setRecentDocs(docsRes.items);
        setRecentChats(chatsRes.slice(0, 4));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [days, auth.activeOrg?.organization_id, w.docsVersion]);

  const firstName = (auth.user?.full_name || 'User').split(' ')[0];
  const answers = (overview?.verdicts || [
    {name: 'Verified', value: 0},
    {name: 'Needs Review', value: 0},
    {name: 'Rejected', value: 0},
  ]).map((v, i) => ({...v, color: colors[i]}));

  const docTotal = overview?.documents.total ?? 0;
  const docIndexed = overview?.documents.indexed ?? 0;
  const verificationPct = overview?.queries.verification_rate_percent ?? 0;
  const growth = overview?.queries.growth_percent ?? 0;

  return (
    <div className="grid gap-6">
      <section className="relative isolate overflow-hidden rounded-[16px] bg-gradient-to-r from-[#4135cc] via-[#5243e0] to-[#6351e9] px-5 py-6 text-white shadow-[0_6px_18px_#5142d629] sm:px-7 sm:py-[25px]">
        <HeroArt />
        <div className="relative max-w-2xl sm:pr-[42%] lg:pr-[34%]">
          <p className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-white/12 px-2.5 py-1 text-xs font-semibold tracking-[.09em]">
            <Sparkles size={13} /> WORKSPACE OVERVIEW
          </p>
          <h1 className="mt-3 text-[30px] leading-tight font-bold tracking-[-.05em] sm:text-[38px]">
            Welcome back, {firstName}.
          </h1>
          <p className="mt-2 max-w-[490px] text-[#f0edff]">
            Monitor {auth.activeOrg?.organization_name}&apos;s document intelligence workspace.
          </p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            {auth.hasPermission('documents:upload') && (
              <Button onClick={() => w.setUpload(true)} className="border-white text-[#4235c7]">
                <Upload size={16} />
                Upload Documents
              </Button>
            )}
            <Link
              to="/assistant"
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/45 bg-white/10 px-3.5 font-semibold text-white hover:bg-white/20"
            >
              <Sparkles size={16} />
              Ask AI Assistant
              <ArrowRight size={15} />
            </Link>
          </div>
        </div>
      </section>

      <section aria-label="Workspace metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total Documents" value={fmtNumber(docTotal)} color="purple" icon={Files} to="/knowledge">
          <span className="font-semibold text-emerald-700">+{overview?.documents.added_last_30_days ?? 0}</span> this month
        </Stat>
        <Stat label="Total Queries" value={fmtNumber(overview?.queries.total ?? 0)} color="blue" icon={MessageCircle} to="/analytics">
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
            <TrendingUp size={14} />
            {growth >= 0 ? '+' : ''}
            {growth}%
          </span>{' '}
          vs. previous period
        </Stat>
        <Stat label="Verification Pass Rate" value={`${verificationPct}%`} color="green" icon={ShieldCheck} to="/guardrails">
          <div className="flex items-center gap-2">
            <Progress label="Verified answers" value={verificationPct} color="bg-emerald-500" />
            <span className="whitespace-nowrap text-xs">Verified</span>
          </div>
        </Stat>
        <Stat
          label="Indexed Documents"
          value={
            <>
              {docIndexed}
              <span className="ml-1 text-lg font-semibold tracking-normal text-muted">/ {docTotal}</span>
            </>
          }
          color="amber"
          icon={Database}
          to="/knowledge?status=Indexed"
        >
          <div className="flex items-center gap-2">
            <Progress label="Indexing coverage" value={Number(fmtRate(docIndexed, docTotal))} />
            <span className="text-xs">{fmtRate(docIndexed, docTotal)}%</span>
          </div>
        </Stat>
      </section>

      <section className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.8fr)_minmax(300px,1fr)]">
        <div className={`${panel} min-w-0 p-4.5 sm:p-5`}>
          <CardHead title="AI Query Activity" subtitle="Query volume across your workspace">
            <Select label="Query activity date range" value={range} onChange={setRange} options={['Last 7 days', 'Last 30 days', 'Last 90 days']} />
          </CardHead>
          <div className="mt-4">
            <Trend points={overview?.query_series || []} days={days} />
          </div>
        </div>
        <div className={`${panel} min-w-0 p-4.5 sm:p-5`}>
          <CardHead title="AI Performance Overview" subtitle="Guardrail verification and latency" />
          <div className="mt-1 grid grid-cols-1 items-center gap-1 min-[460px]:grid-cols-[164px_1fr] xl:grid-cols-1 2xl:grid-cols-[152px_1fr]">
            <Donut center={fmtNumber(overview?.queries.total ?? 0)} caption="Total answers" data={answers} />
            <Legend data={answers} />
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3 text-muted">
            <span className="flex items-center gap-2">
              <Clock3 size={15} />
              Avg. response time
            </span>
            <span className="font-semibold text-ink">{overview?.queries.avg_latency_seconds ?? 0} s</span>
          </div>
        </div>
      </section>

      <section className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.8fr)_minmax(300px,1fr)]">
        <div className={`${panel} min-w-0`}>
          <div className="p-5">
            <CardHead title="Recent Documents" subtitle="Latest uploads in your knowledge base">
              <Link to="/knowledge" className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-brand">
                View all <ArrowRight size={15} />
              </Link>
            </CardHead>
          </div>
          <DocumentTable docs={recentDocs} />
        </div>
        <div className={`${panel} min-w-0 p-5`}>
          <CardHead title="System Activity" subtitle="Latest workspace events">
            <Tile icon={Activity} color="gray" />
          </CardHead>
          <div className="mt-2">
            <ActivityList items={w.notifications.slice(0, 5)} />
          </div>
        </div>
      </section>

      <section className={`${panel} min-w-0 p-5`}>
        <CardHead title="Recent AI Conversations" subtitle="Pick up where your team left off" />
        <div className="mt-3 grid gap-2 lg:grid-cols-2">
          {recentChats.length ? (
            recentChats.map((c) => (
              <Link
                key={c.id}
                to={`/assistant?chat=${c.id}`}
                className="flex min-h-16 items-center gap-3 rounded-lg border border-line p-3 hover:border-indigo-300"
              >
                <Tile icon={MessageCircle} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{c.title}</p>
                  <p className="text-muted">
                    {c.user_name || 'Member'} · {dateLabel(c.updated_at, {month: 'short', day: 'numeric'})} · {c.message_count * 2} messages
                  </p>
                </div>
                <ChevronRight size={17} className="text-muted" />
              </Link>
            ))
          ) : (
            <p className="text-muted">No conversations yet. Start a conversation in AI Assistant.</p>
          )}
        </div>
      </section>
    </div>
  );
}

function DocumentTable({docs, full = false}: {docs: DocumentItem[]; full?: boolean}) {
  const w = useWorkspace();
  if (!docs.length) return <Empty icon={Files} title="No documents found" detail="Try removing a filter or upload a document to get started." />;
  return (
    <div className="overflow-x-auto rounded-b-xl" tabIndex={0} aria-label="Document table" role="region">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="border-y border-line bg-[#f8f9fd] text-muted">
          <tr>
            {['Document name', 'Category', 'Uploaded date', full ? 'Pages / Chunks' : 'File size', 'Status', 'Actions'].map((h) => (
              <th key={h} scope="col" className="px-3 py-3 font-semibold first:pl-5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {docs.map((d) => (
            <tr key={d.id} className="hover:bg-slate-50">
              <td className="max-w-[320px] px-3 py-2 pl-5">
                <button
                  onClick={() => w.setDetail(d)}
                  className="flex min-h-11 max-w-full items-center gap-2 text-left font-semibold hover:text-brand"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-[#f0edff] text-brand">
                    <FileText size={16} />
                  </span>
                  <span className="min-w-0 break-all">
                    {d.filename}
                    {full && d.description && <span className="mt-1 block font-normal break-normal text-muted">{d.description}</span>}
                  </span>
                </button>
              </td>
              <td className="px-3 py-2">
                <Badge dot={false}>{d.category}</Badge>
              </td>
              <td className="px-3 py-2 whitespace-nowrap text-muted">{dateLabel(d.created_at)}</td>
              <td className="px-3 py-2 whitespace-nowrap text-muted">
                {full ? `${d.page_count || '—'} / ${d.chunk_count || '—'}` : d.file_size_display}
              </td>
              <td className="px-3 py-2">
                <Status value={d.status} />
              </td>
              <td className="px-3 py-2">
                <IconButton icon={Ellipsis} label={`Actions for ${d.filename}`} onClick={() => w.setDetail(d)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Knowledge() {
  const auth = useAuth();
  const w = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All categories');
  const [date, setDate] = useState('Any upload date');
  const [sort, setSort] = useState('Newest first');
  const [page, setPage] = useState(1);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({total: 0, indexed: 0, processing: 0, failed: 0});
  const status = params.get('status') || 'All statuses';
  const pageSize = 8;

  const loadDocs = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
        sort: sort === 'Newest first' ? 'newest' : 'oldest',
      });
      if (query.trim()) qs.set('search', query.trim());
      if (category !== 'All categories') qs.set('category', category);
      if (status !== 'All statuses') qs.set('status', status);
      if (date === 'Last 7 days') qs.set('days', '7');
      if (date === 'Last 30 days') qs.set('days', '30');

      const [listRes, ov] = await Promise.all([
        apiRequest<{items: DocumentItem[]; total: number}>(`/documents?${qs.toString()}`),
        apiRequest<AnalyticsOverview>('/analytics/overview?days=30'),
      ]);
      setDocs(listRes.items);
      setTotal(listRes.total);
      setCounts({
        total: ov.documents.total,
        indexed: ov.documents.indexed,
        processing: ov.documents.processing,
        failed: ov.documents.failed,
      });
    } catch (err) {
      w.inform(err instanceof Error ? err.message : 'Could not load documents.');
    }
  }, [page, sort, query, category, status, date, w]);

  useEffect(() => {
    void loadDocs();
  }, [loadDocs, w.docsVersion, auth.activeOrg?.organization_id]);

  useEffect(() => {
    setPage(1);
  }, [status, query, category, date, sort]);

  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <>
      <PageHead title="Knowledge Base" subtitle="Explore and manage your organization's indexed knowledge.">
        <div className="flex flex-wrap gap-2">
          {auth.hasPermission('documents:delete') && (
            <Button
              onClick={async () => {
                try {
                  const res = await apiRequest<{message: string}>('/documents/rebuild-index', {method: 'POST'});
                  w.inform(res.message);
                } catch (err) {
                  w.inform(err instanceof Error ? err.message : 'Rebuild failed.');
                }
              }}
            >
              <RefreshCw size={16} />
              Rebuild Index
            </Button>
          )}
          {auth.hasPermission('documents:upload') && (
            <Button primary onClick={() => w.setUpload(true)}>
              <Upload size={17} />
              Upload Documents
            </Button>
          )}
        </div>
      </PageHead>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total Documents" value={counts.total} color="purple" icon={Files} to="/knowledge" />
        <Stat label="Indexed Documents" value={counts.indexed} color="green" icon={Database} to="/knowledge?status=Indexed" />
        <Stat label="Processing Documents" value={counts.processing} color="amber" icon={RefreshCw} to="/knowledge?status=Processing" />
        <Stat label="Failed Documents" value={counts.failed} color="red" icon={CircleAlert} to="/knowledge?status=Failed" />
      </div>

      <section className={panel}>
        <div className="grid gap-4 p-5">
          <CardHead title="Document Library" subtitle={`${fmtNumber(total)} documents found`} />
          <div className="flex flex-col flex-wrap gap-2 sm:flex-row">
            <SearchBox label="Search documents" value={query} onChange={setQuery} />
            <Select label="Category" value={category} onChange={setCategory} options={['All categories', ...categories]} />
            <Select label="Upload date" value={date} onChange={setDate} options={['Any upload date', 'Last 7 days', 'Last 30 days']} />
            <Select
              label="Indexing status"
              value={status}
              onChange={(v) => setParams(v === 'All statuses' ? {} : {status: v})}
              options={['All statuses', 'Indexed', 'Processing', 'Failed']}
            />
            <Select label="Sort documents" value={sort} onChange={setSort} options={['Newest first', 'Oldest first']} />
          </div>
        </div>
        <DocumentTable docs={docs} full />
        <footer className="flex items-center justify-between gap-2 border-t border-line px-5 py-2 text-muted">
          <span>
            Page {page} of {pages}
          </span>
          <div className="flex gap-2">
            <Button onClick={() => setPage(page - 1)} disabled={page <= 1}>
              <ChevronLeft size={16} />
              Previous
            </Button>
            <Button onClick={() => setPage(page + 1)} disabled={page >= pages}>
              Next
              <ChevronRight size={16} />
            </Button>
          </div>
        </footer>
      </section>
    </>
  );
}

function DocumentDrawer({selected}: {selected: DocumentItem}) {
  const auth = useAuth();
  const w = useWorkspace();
  const [doc, setDoc] = useState<DocumentItem>(selected);
  const [confirm, setConfirm] = useState(false);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDoc(selected);
    apiRequest<DocumentItem>(`/documents/${selected.id}`)
      .then(setDoc)
      .catch(() => {});
  }, [selected]);

  async function handleReplaceFile(file: File) {
    const form = new FormData();
    form.append('file', file);
    try {
      const updated = await apiRequest<DocumentItem>(`/documents/${doc.id}/replace`, {
        method: 'PUT',
        body: form,
      });
      setDoc(updated);
      w.bumpDocsVersion();
      w.inform('Document replaced and queued for re-indexing.');
    } catch (err) {
      w.inform(err instanceof Error ? err.message : 'Replace failed.');
    }
  }

  return (
    <Overlay title="Document details" close={() => w.setDetail(null)} drawer>
      <Tile icon={FileText} />
      <h3 className="mt-3 text-xl font-bold break-all">{doc.filename}</h3>
      <p className="mt-2 text-muted">{doc.description || 'Enterprise knowledge document.'}</p>
      {doc.error_message && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {doc.error_message}
        </div>
      )}
      <dl className="my-5 grid grid-cols-2 gap-4 rounded-xl border border-line p-4">
        {Object.entries({
          'File size': doc.file_size_display,
          'Upload date': dateLabel(doc.created_at),
          Category: doc.category,
          'Total pages': doc.page_count || '—',
          'Text chunks': doc.chunk_count,
          'Indexing status': doc.status,
          'Access policy': doc.access_policy,
          Version: `v${doc.version}`,
        }).map(([key, val]) => (
          <div key={key}>
            <dt className="text-muted">{key}</dt>
            <dd className="mt-1 font-semibold">{key === 'Indexing status' ? <Status value={String(val)} /> : val}</dd>
          </div>
        ))}
      </dl>

      <div className="rounded-xl border border-line bg-canvas p-4">
        <h4 className="font-semibold">Document preview</h4>
        <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-sm text-muted">
          {doc.preview_text || 'Preview will appear once text extraction completes.'}
        </p>
        {doc.chunk_count > 0 && (
          <Link
            to={`/sources?doc=${doc.id}`}
            onClick={() => w.setDetail(null)}
            className="mt-2 inline-flex min-h-11 items-center gap-2 font-semibold text-brand"
          >
            Open in Source Explorer <ExternalLink size={15} />
          </Link>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <Button onClick={() => void apiDownload(`/documents/${doc.id}/download`, doc.filename).catch((e: Error) => w.inform(e.message))}>
          <ArrowDownToLine size={16} />
          Download
        </Button>

        {auth.hasPermission('documents:upload') && (
          <>
            <Button
              disabled={PROCESSING_STATES.has(doc.status)}
              onClick={async () => {
                try {
                  const updated = await apiRequest<DocumentItem>(`/documents/${doc.id}/reprocess`, {method: 'POST'});
                  setDoc(updated);
                  w.bumpDocsVersion();
                  w.inform('Re-indexing started.');
                } catch (err) {
                  w.inform(err instanceof Error ? err.message : 'Reprocess failed.');
                }
              }}
            >
              <RefreshCw size={16} />
              Re-index
            </Button>

            <input
              ref={replaceInputRef}
              type="file"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleReplaceFile(f);
                e.currentTarget.value = '';
              }}
            />
            <Button onClick={() => replaceInputRef.current?.click()}>
              <Upload size={16} />
              Replace file
            </Button>
          </>
        )}

        {auth.hasPermission('documents:permissions') && (
          <select
            aria-label="Document access policy"
            value={doc.access_policy}
            onChange={async (e) => {
              const policy = e.target.value as 'org_wide' | 'restricted';
              try {
                const updated = await apiRequest<DocumentItem>(`/documents/${doc.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({access_policy: policy}),
                });
                setDoc(updated);
                w.bumpDocsVersion();
                w.inform(`Access policy set to ${policy}.`);
              } catch (err) {
                w.inform(err instanceof Error ? err.message : 'Failed to update access policy.');
              }
            }}
            className="min-h-11 rounded-lg border border-line bg-white px-3 text-sm font-semibold"
          >
            <option value="org_wide">Org-wide access</option>
            <option value="restricted">Restricted access</option>
          </select>
        )}

        {auth.hasPermission('documents:delete') && (
          <Button onClick={() => setConfirm(!confirm)} className="text-red-700">
            <Trash2 size={16} />
            Delete document
          </Button>
        )}
      </div>

      {confirm && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
          <p>Permanently delete this document, its chunks, and its FAISS vectors?</p>
          <div className="mt-2 flex gap-2">
            <Button
              onClick={async () => {
                try {
                  await apiRequest(`/documents/${doc.id}`, {method: 'DELETE'});
                  w.setDetail(null);
                  w.bumpDocsVersion();
                  w.inform('Document deleted and removed from index.');
                } catch (err) {
                  w.inform(err instanceof Error ? err.message : 'Delete failed.');
                }
              }}
              className="text-red-700"
            >
              Confirm delete
            </Button>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </Overlay>
  );
}

function UploadContent({compact = false}: {compact?: boolean}) {
  const w = useWorkspace();
  const {getRootProps, getInputProps, open, isDragActive} = useDropzone({
    onDrop: w.addFiles,
    noClick: true,
    noKeyboard: true,
    multiple: true,
  });

  return (
    <>
      <div
        {...getRootProps()}
        className={`grid justify-items-center gap-2 rounded-xl border border-dashed px-4 text-center ${
          compact ? 'py-6' : 'py-10'
        } ${isDragActive ? 'border-brand bg-indigo-100' : 'border-[#acaae8] bg-[#f8f7ff]'}`}
      >
        <input
          {...getInputProps({
            'aria-label': 'Choose document files',
            accept: '.pdf,.docx,.txt,.csv,.xlsx,.pptx,.html,.htm,.md,.markdown,.json,.png,.jpg,.jpeg,.webp,.tiff,.bmp',
          })}
        />
        <Tile icon={CloudUpload} className="size-12" />
        <h3 className="mt-1 text-lg font-semibold">
          {isDragActive ? 'Drop your files to queue them' : 'Drag your documents here'}
        </h3>
        <p className="text-muted">PDF, DOCX, XLSX, PPTX, CSV, TXT, MD, HTML, JSON, Images (OCR) · Max 25 MB</p>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Select label="Document category" value={w.uploadCategory} onChange={w.setUploadCategory} options={categories} />
          <select
            aria-label="Access policy"
            value={w.uploadAccess}
            onChange={(e) => w.setUploadAccess(e.target.value as 'org_wide' | 'restricted')}
            className={`${field} w-auto`}
          >
            <option value="org_wide">Org-wide access</option>
            <option value="restricted">Restricted access</option>
          </select>
          <Button primary onClick={open}>
            Browse Files
          </Button>
        </div>
      </div>

      <section className={`${compact ? 'mt-4' : `${panel} mt-6`} min-w-0`}>
        <div className={compact ? 'mb-3' : 'p-5'}>
          <CardHead title="Upload queue" subtitle="Files are securely uploaded, parsed, embedded, and indexed in FAISS.">
            <Button primary onClick={() => void w.startUpload()} disabled={!w.queue.some((q) => q.status === 'Queued')}>
              <Upload size={16} />
              Start upload
            </Button>
          </CardHead>
        </div>
        {!w.queue.length ? (
          <Empty icon={Files} title="No files in the queue" detail="Add documents to upload and monitor indexing status." />
        ) : (
          <div className="max-h-80 overflow-auto" tabIndex={0} aria-label="Upload queue table" role="region">
            <table className="w-full min-w-[530px] text-left">
              <thead className="bg-canvas text-muted">
                <tr>
                  {['File name', 'File size', 'Progress', 'Status', 'Remove'].map((t) => (
                    <th className="px-3 py-2.5" key={t}>
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {w.queue.map((q) => (
                  <tr key={q.id}>
                    <td className="max-w-44 px-3 py-2 font-semibold break-all">
                      {q.file.name}
                      {q.error && <p className="mt-1 font-normal break-normal text-red-700">{q.error}</p>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{Math.ceil(q.file.size / 1024)} KB</td>
                    <td className="min-w-24 px-3 py-2">
                      <Progress value={q.progress} label={`Upload progress for ${q.file.name}`} />
                      <span className="text-xs text-muted">{q.progress}%</span>
                    </td>
                    <td className="px-3 py-2">
                      <Status value={q.processingStatus || q.status} />
                    </td>
                    <td className="px-3 py-2">
                      {q.status !== 'Uploading' ? (
                        <IconButton
                          icon={X}
                          label={`Remove ${q.file.name} from queue`}
                          onClick={() => w.setQueue((old) => old.filter((item) => item.id !== q.id))}
                        />
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function UploadPage() {
  const w = useWorkspace();
  const steps = [
    'Document Uploaded',
    'Text Extraction',
    'Text Chunking',
    'Embedding Generation',
    'FAISS Indexing',
    'Ready for AI Search',
  ];
  const latest = w.queue[w.queue.length - 1];
  const pStatus = latest?.processingStatus || '';
  const stageMap: Record<string, number> = {
    Uploaded: 0,
    Processing: 1,
    'Extracting text': 1,
    Chunking: 2,
    'Generating embeddings': 3,
    Indexing: 4,
    Completed: 6,
    Failed: -1,
  };
  const stage = latest?.status === 'Uploading' ? 0 : pStatus in stageMap ? stageMap[pStatus] : -1;

  return (
    <>
      <PageHead title="Upload Documents" subtitle="Add company documents to your AI knowledge base." />
      <UploadContent />
      <section className={`${panel} mt-6 p-5`}>
        <CardHead title="Processing workflow" subtitle="Live pipeline tracking from upload to FAISS readiness." />
        <ol className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s} className="flex items-center gap-3 rounded-lg border border-line p-3">
              <span
                className={`grid size-9 shrink-0 place-items-center rounded-full font-bold ${
                  tint[i < stage ? 'green' : i === stage ? 'purple' : 'gray']
                }`}
              >
                {i < stage ? <Check size={17} /> : i + 1}
              </span>
              <div>
                <p className="font-semibold">{s}</p>
                <p className="text-muted">{i < stage ? 'Completed' : i === stage ? 'In progress' : 'Waiting'}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

async function copyText(text: string, inform: (s: string) => void, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    inform(label);
  } catch {
    inform('Clipboard unavailable in this browser.');
  }
}

function CitationLoc(c: CitationItem) {
  if (c.page_number) return `Page ${c.page_number}`;
  if (c.slide_number) return `Slide ${c.slide_number}`;
  if (c.sheet_name) return `Sheet ${c.sheet_name}`;
  return c.section || c.chunk_code;
}

function ChatMessage({
  message,
  onSource,
  onVote,
  onRegenerate,
}: {
  message: ChatMessageItem;
  onSource: (c: CitationItem) => void;
  onVote: (vote: 'up' | 'down' | 'clear') => void;
  onRegenerate: () => void;
}) {
  const auth = useAuth();
  const w = useWorkspace();
  const verified = message.verdict === 'Verified';

  return (
    <article className="grid gap-4">
      <div className="flex items-start justify-end gap-2">
        <p className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#eeecff] px-4 py-3 font-medium break-words">
          {message.question}
        </p>
        <Avatar name={auth.user?.full_name || 'U'} />
      </div>
      <div className="flex items-start gap-2 sm:gap-3">
        <Tile icon={Sparkles} className="hidden sm:inline-grid" />
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="font-bold">DocuMind AI</p>
            <Badge dot={false}>{message.model_name}</Badge>
          </div>
          <div className="leading-7 whitespace-pre-wrap">{message.answer_text}</div>

          {message.citations.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {message.citations.map((c) => (
                <button
                  key={`${c.chunk_id}-${c.index}`}
                  onClick={() => onSource(c)}
                  className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-indigo-200 bg-[#f8f7ff] px-2.5 text-left font-medium break-all text-[#4434bf] hover:bg-indigo-100"
                >
                  <FileText size={15} className="shrink-0" />
                  [{c.index}] {c.document_name} · {CitationLoc(c)}
                </button>
              ))}
            </div>
          )}

          <div
            className={`mt-4 rounded-xl border p-3 sm:p-4 ${
              verified
                ? 'border-emerald-200 bg-[#f2fbf7]'
                : message.verdict === 'Rejected'
                  ? 'border-red-200 bg-[#fff6f6]'
                  : 'border-amber-200 bg-[#fff9eb]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 font-bold">
                <ShieldCheck size={17} />
                Answer Verification
              </p>
              <Status value={message.verdict} />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-muted">Evidence Support</dt>
                <dd className="mt-1 font-bold">{message.evidence_score}%</dd>
              </div>
              <div>
                <dt className="text-muted">Source Match</dt>
                <dd className="mt-1 font-bold">
                  {verified ? 'High' : message.verdict === 'Rejected' ? 'None' : 'Weak'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Hallucination Risk</dt>
                <dd className="mt-1 font-bold">
                  {verified ? 'Low' : message.verdict === 'Rejected' ? 'Blocked' : 'Elevated'}
                </dd>
              </div>
            </dl>
            {message.rejection_reason && (
              <p className="mt-3 text-muted">
                <strong>Reason:</strong> {message.rejection_reason}
              </p>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-0.5">
            <IconButton
              icon={Copy}
              label="Copy answer"
              onClick={() => void copyText(message.answer_text, w.inform, 'Answer copied.')}
            />
            <IconButton
              icon={ThumbsUp}
              label="Helpful"
              pressed={message.user_vote === 'up'}
              onClick={() => onVote(message.user_vote === 'up' ? 'clear' : 'up')}
            />
            <IconButton
              icon={ThumbsDown}
              label="Not helpful"
              pressed={message.user_vote === 'down'}
              onClick={() => onVote(message.user_vote === 'down' ? 'clear' : 'down')}
            />
            <IconButton icon={RefreshCw} label="Regenerate answer" onClick={onRegenerate} />
            {message.citations.length > 0 && (
              <button
                onClick={() => onSource(message.citations[0])}
                className="ml-1 min-h-11 rounded-lg px-2 font-semibold text-brand hover:bg-indigo-50"
              >
                View Sources
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

const suggestedPrompts = [
  "What is the company's annual leave policy?",
  'Summarize the employee handbook.',
  'What are the remote working guidelines?',
  'Explain the IT security policy.',
];

function Assistant() {
  const auth = useAuth();
  const w = useWorkspace();
  const [params, setParams] = useSearchParams();
  const chatId = params.get('chat') || '';

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeChat, setActiveChat] = useState<ConversationDetail | null>(null);
  const [draft, setDraft] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeCitation, setActiveCitation] = useState<CitationItem | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamingQuestion, setStreamingQuestion] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameTitle, setRenameTitle] = useState('');

  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(async () => {
    try {
      const list = await apiRequest<ConversationSummary[]>('/conversations');
      setConversations(list);
    } catch {
      setConversations([]);
    }
  }, []);

  const loadChatDetail = useCallback(
    async (id: string) => {
      if (!id) {
        setActiveChat(null);
        return;
      }
      try {
        const detail = await apiRequest<ConversationDetail>(`/conversations/${id}`);
        setActiveChat(detail);
      } catch {
        setActiveChat(null);
      }
    },
    [],
  );

  useEffect(() => {
    void loadConversations();
  }, [loadConversations, auth.activeOrg?.organization_id]);

  useEffect(() => {
    void loadChatDetail(chatId);
  }, [chatId, loadChatDetail]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [activeChat?.messages.length, streamingText, streaming]);

  function choose(id?: string) {
    setParams(id ? {chat: id} : {});
    setHistoryOpen(false);
    setActiveCitation(null);
    setRenaming(false);
    requestAnimationFrame(() => input.current?.focus());
  }

  async function submit(q: string) {
    const trimmed = q.trim();
    if (!trimmed || streaming) return;
    setDraft('');
    setStreaming(true);
    setStreamingQuestion(trimmed);
    setStreamingText('');
    let targetConvId = chatId;

    try {
      await streamChatQuery(
        {question: trimmed, conversation_id: chatId || undefined},
        {
          onMeta: (meta) => {
            targetConvId = meta.conversation_id;
          },
          onToken: (tok) => {
            setStreamingText((prev) => prev + tok);
          },
          onDone: (msg) => {
            targetConvId = msg.conversation_id;
            setParams({chat: targetConvId});
            void loadConversations();
            void loadChatDetail(targetConvId);
            void w.refreshNotifications();
          },
          onError: (detail) => {
            w.inform(detail);
          },
        },
      );
    } catch (err) {
      w.inform(err instanceof Error ? err.message : 'Failed to query AI assistant.');
    } finally {
      setStreaming(false);
      setStreamingQuestion('');
      setStreamingText('');
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  async function handleVote(messageId: string, vote: 'up' | 'down' | 'clear') {
    try {
      await apiRequest(`/conversations/messages/${messageId}/feedback`, {
        method: 'POST',
        body: JSON.stringify({vote}),
      });
      setActiveChat((old) =>
        old
          ? {
              ...old,
              messages: old.messages.map((m) =>
                m.id === messageId ? {...m, user_vote: vote === 'clear' ? null : vote} : m,
              ),
            }
          : old,
      );
    } catch (err) {
      w.inform(err instanceof Error ? err.message : 'Could not save feedback.');
    }
  }

  async function handleRegenerate(messageId: string) {
    if (streaming) return;
    setStreaming(true);
    try {
      await apiRequest<ChatMessageItem>(`/conversations/messages/${messageId}/regenerate`, {method: 'POST'});
      if (chatId) await loadChatDetail(chatId);
      w.inform('Response regenerated.');
    } catch (err) {
      w.inform(err instanceof Error ? err.message : 'Regenerate failed.');
    } finally {
      setStreaming(false);
    }
  }

  const matches = conversations.filter((c) => c.title.toLowerCase().includes(historyQuery.toLowerCase()));
  const history = (
    <>
      <Button primary onClick={() => choose()} className="w-full">
        <Plus size={17} />
        New Conversation
      </Button>
      <div className="mt-3">
        <SearchBox label="Search conversations" value={historyQuery} onChange={setHistoryQuery} />
      </div>
      <div className="mt-4 flex min-w-0 flex-col gap-1">
        {matches.map((c) => (
          <button
            key={c.id}
            aria-current={c.id === chatId ? 'true' : undefined}
            onClick={() => choose(c.id)}
            className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left ${
              c.id === chatId ? 'bg-indigo-100 font-semibold text-[#4537c4]' : 'text-muted hover:bg-slate-100'
            }`}
          >
            <MessageCircle size={16} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
          </button>
        ))}
        {!matches.length && <p className="px-2 text-muted">No conversations yet.</p>}
      </div>
    </>
  );

  return (
    <>
      <PageHead title="AI Assistant" subtitle="Ask grounded questions and inspect verified citations from your documents.">
        <div className="flex flex-wrap items-center gap-2">
          <Badge color="green">RAG + Guardrails Active</Badge>
          <Button primary onClick={() => choose()}>
            <Plus size={17} />
            New Chat
          </Button>
        </div>
      </PageHead>

      <div className={`${panel} grid h-[calc(100dvh-230px)] min-h-[480px] min-w-0 overflow-hidden lg:grid-cols-[224px_minmax(0,1fr)] 2xl:grid-cols-[280px_minmax(0,1fr)]`}>
        <aside className="hidden min-w-0 overflow-y-auto border-r border-line bg-[#fafaff] p-4 lg:block" aria-label="Chat history">
          {history}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="lg:hidden">
                <IconButton icon={Menu} label="Chat history" onClick={() => setHistoryOpen(true)} />
              </div>
              {renaming && activeChat ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!renameTitle.trim()) return;
                    await apiRequest(`/conversations/${activeChat.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({title: renameTitle.trim()}),
                    });
                    setRenaming(false);
                    void loadConversations();
                    void loadChatDetail(activeChat.id);
                  }}
                  className="flex flex-1 items-center gap-2"
                >
                  <input value={renameTitle} onChange={(e) => setRenameTitle(e.target.value)} className={`${field} max-w-sm`} />
                  <Button primary type="submit">
                    Save
                  </Button>
                </form>
              ) : (
                <p className="truncate font-semibold">{activeChat?.title || 'New conversation'}</p>
              )}
            </div>

            {activeChat && (
              <div className="flex items-center gap-1">
                <IconButton
                  icon={Pencil}
                  label="Rename conversation"
                  onClick={() => {
                    setRenameTitle(activeChat.title);
                    setRenaming(!renaming);
                  }}
                />
                {auth.hasPermission('chat:share') && (
                  <IconButton
                    icon={Share2}
                    label="Share conversation with organization"
                    onClick={async () => {
                      await apiRequest(`/conversations/${activeChat.id}/share`, {
                        method: 'POST',
                        body: JSON.stringify({share_scope: 'organization'}),
                      });
                      w.inform('Conversation shared with organization members.');
                    }}
                  />
                )}
                <IconButton
                  icon={ArrowDownToLine}
                  label="Export conversation"
                  onClick={() =>
                    void apiDownload(`/conversations/${activeChat.id}/export`, `${activeChat.title.slice(0, 40)}.md`).catch(
                      (e: Error) => w.inform(e.message),
                    )
                  }
                />
                <IconButton
                  icon={Trash2}
                  label="Delete conversation"
                  onClick={async () => {
                    await apiRequest(`/conversations/${activeChat.id}`, {method: 'DELETE'});
                    choose();
                    void loadConversations();
                    w.inform('Conversation deleted.');
                  }}
                />
              </div>
            )}
          </div>

          <div ref={log} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6" aria-label="Conversation">
            {activeChat?.messages.length || streaming ? (
              <div className="mx-auto grid max-w-3xl gap-6">
                {activeChat?.messages.map((m) => (
                  <ChatMessage
                    key={m.id}
                    message={m}
                    onSource={setActiveCitation}
                    onVote={(vote) => void handleVote(m.id, vote)}
                    onRegenerate={() => void handleRegenerate(m.id)}
                  />
                ))}
                {streaming && (
                  <article className="grid gap-4">
                    <div className="flex items-start justify-end gap-2">
                      <p className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#eeecff] px-4 py-3 font-medium">
                        {streamingQuestion}
                      </p>
                      <Avatar name={auth.user?.full_name || 'U'} />
                    </div>
                    <div className="flex items-start gap-2 sm:gap-3">
                      <Tile icon={Sparkles} className="hidden sm:inline-grid" />
                      <div className="min-w-0 flex-1">
                        <p className="mb-2 font-bold">DocuMind AI</p>
                        <div className="leading-7 whitespace-pre-wrap text-ink">
                          {streamingText || 'Retrieving authorized documents and verifying answer...'}
                        </div>
                      </div>
                    </div>
                  </article>
                )}
              </div>
            ) : (
              <div className="mx-auto grid max-w-xl justify-items-center gap-3 pt-5 text-center sm:pt-8">
                <Tile icon={Sparkles} className="size-14" />
                <h2 className="text-[25px] font-bold tracking-[-.04em] sm:text-[30px]">
                  Your Enterprise Knowledge Assistant
                </h2>
                <p className="max-w-md text-muted">
                  Ask questions in English, Hindi, or Gujarati and get evidence-based answers with citations.
                </p>
                <div className="mt-3 grid w-full gap-2 text-left sm:grid-cols-2">
                  {suggestedPrompts.map((p, i) => {
                    const Glyph = [Clock3, BookOpen, Building2, ShieldCheck][i];
                    return (
                      <button
                        key={p}
                        onClick={() => void submit(p)}
                        disabled={streaming}
                        className="flex min-h-16 items-center gap-2 rounded-lg border border-line px-3 py-2 text-left font-medium hover:border-indigo-300 hover:bg-indigo-50"
                      >
                        <Glyph size={17} className="shrink-0 text-brand" />
                        {p}
                        <ArrowUpRight size={15} className="ml-auto shrink-0 text-muted" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="mt-auto border-t border-line bg-white px-3 py-3 sm:px-5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit(draft);
              }}
              className="mx-auto max-w-3xl"
            >
              <div className="flex items-end gap-1 rounded-xl border border-line p-1.5 focus-within:border-brand">
                <textarea
                  ref={input}
                  rows={1}
                  aria-label="Ask anything about your company documents"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit(draft);
                    }
                  }}
                  placeholder="Ask anything about your company documents..."
                  className="min-h-11 min-w-0 flex-1 resize-y rounded-lg px-2 py-3 placeholder:text-muted focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Send message"
                  disabled={streaming || !draft.trim()}
                  className="grid size-11 shrink-0 place-items-center rounded-lg bg-brand text-white hover:bg-indigo-700"
                >
                  <Send size={17} />
                </button>
              </div>
              <p className="mt-2 text-center text-xs text-muted">
                Answers are grounded in your organization&apos;s documents and checked by hallucination guardrails.
              </p>
            </form>
          </div>
        </div>
      </div>

      {historyOpen && (
        <Overlay title="Chat history" close={() => setHistoryOpen(false)} drawer>
          {history}
        </Overlay>
      )}

      {activeCitation && (
        <Overlay title="Source reference" close={() => setActiveCitation(null)} drawer>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Tile icon={FileText} />
              <h3 className="min-w-0 text-lg font-bold break-all">{activeCitation.document_name}</h3>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Badge dot={false}>{CitationLoc(activeCitation)}</Badge>
              <Badge dot={false} color="purple">
                {activeCitation.chunk_code}
              </Badge>
              <Badge dot={false} color="green">
                Relevance {(activeCitation.score * 100).toFixed(0)}%
              </Badge>
            </div>
            <div className="mt-4 rounded-xl border border-line bg-[#fafbfe] p-4 sm:p-6">
              <p className="text-xs font-bold tracking-widest text-muted uppercase">Supporting Extracted Passage</p>
              {activeCitation.section && <h4 className="mt-2 text-base font-semibold">{activeCitation.section}</h4>}
              <p className="mt-3 leading-7 whitespace-pre-wrap">
                <mark className="rounded bg-[#fff0ad] p-0.5 text-[#4d3500]">{activeCitation.supporting_text}</mark>
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button to={`/sources?chunk=${activeCitation.chunk_id}&doc=${activeCitation.document_id}`}>
              <ExternalLink size={16} />
              Open Source Explorer
            </Button>
            <Button
              onClick={() =>
                void copyText(
                  `${activeCitation.document_name} – ${CitationLoc(activeCitation)} · ${activeCitation.chunk_code}`,
                  w.inform,
                  'Citation copied.',
                )
              }
            >
              <Copy size={16} />
              Copy citation
            </Button>
          </div>
        </Overlay>
      )}
    </>
  );
}

function SourceExplorer() {
  const auth = useAuth();
  const w = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<{id: string; filename: string; page_count: number; chunk_count: number}[]>([]);
  const [chunks, setChunks] = useState<SourceChunkItem[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<SourceChunkDetail | null>(null);

  const selectedDocId = params.get('doc') || '';
  const selectedChunkId = params.get('chunk') || '';

  useEffect(() => {
    const t = window.setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (query.trim()) qs.set('q', query.trim());
        if (selectedDocId) qs.set('document_id', selectedDocId);
        const res = await apiRequest<{
          documents: {id: string; filename: string; page_count: number; chunk_count: number}[];
          chunks: SourceChunkItem[];
        }>(`/sources/chunks?${qs.toString()}`);
        setDocs(res.documents);
        setChunks(res.chunks);
        const targetId = selectedChunkId || res.chunks[0]?.id;
        if (targetId) {
          const detail = await apiRequest<SourceChunkDetail>(`/sources/chunks/${targetId}`);
          setSelectedDetail(detail);
        } else {
          setSelectedDetail(null);
        }
      } catch {
        setDocs([]);
        setChunks([]);
        setSelectedDetail(null);
      }
    }, 180);
    return () => window.clearTimeout(t);
  }, [query, selectedDocId, selectedChunkId, auth.activeOrg?.organization_id]);

  return (
    <>
      <PageHead title="Source Explorer" subtitle="Search and inspect indexed document chunks and citation passages." />
      <div className="grid min-w-0 gap-5 md:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)]">
        <section className={`${panel} h-fit min-w-0 overflow-hidden p-4`}>
          <CardHead title="Document & Chunk Search" subtitle={`${chunks.length} matching passage(s)`} />
          <div className="mt-3">
            <SearchBox label="Search passages or keywords" value={query} onChange={setQuery} />
          </div>
          <div className="mt-3 flex max-h-60 flex-col gap-1.5 overflow-auto">
            <button
              onClick={() => setParams({})}
              className={`flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg border px-2 text-left text-sm font-semibold ${
                !selectedDocId ? 'border-indigo-200 bg-indigo-50 text-brand' : 'border-line hover:bg-slate-50'
              }`}
            >
              <span className="truncate">All authorized documents ({docs.length})</span>
            </button>
            {docs.map((d) => (
              <button
                key={d.id}
                onClick={() => setParams({doc: d.id})}
                className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border px-2 text-left text-sm font-semibold ${
                  selectedDocId === d.id ? 'border-indigo-200 bg-indigo-50 text-brand' : 'border-line hover:bg-slate-50'
                }`}
              >
                <FileText size={15} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{d.filename}</span>
              </button>
            ))}
          </div>

          <div className="mt-4 border-t border-line pt-3">
            <p className="mb-2 text-xs font-bold tracking-wide text-muted uppercase">Chunks</p>
            <div className="flex max-h-72 flex-col gap-1.5 overflow-auto">
              {chunks.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setParams({...(selectedDocId ? {doc: selectedDocId} : {}), chunk: c.id})}
                  className={`rounded-lg border p-2 text-left text-xs ${
                    selectedDetail?.id === c.id ? 'border-indigo-300 bg-indigo-50' : 'border-line hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold text-ink">
                    <span className="truncate">{c.chunk_code}</span>
                    {c.score < 1 && <span className="text-brand">{(c.score * 100).toFixed(0)}%</span>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-muted">{c.content}</p>
                </button>
              ))}
              {!chunks.length && <p className="text-muted">No chunks matched.</p>}
            </div>
          </div>
        </section>

        <section className={`${panel} min-w-0 p-4 sm:p-6`}>
          {selectedDetail ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Tile icon={FileText} />
                <h3 className="min-w-0 text-lg font-bold break-all">{selectedDetail.document_name}</h3>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {selectedDetail.page_number && (
                  <Badge dot={false}>
                    Page {selectedDetail.page_number} of {selectedDetail.page_count}
                  </Badge>
                )}
                {selectedDetail.slide_number && <Badge dot={false}>Slide {selectedDetail.slide_number}</Badge>}
                {selectedDetail.sheet_name && <Badge dot={false}>Sheet {selectedDetail.sheet_name}</Badge>}
                <Badge dot={false} color="purple">
                  {selectedDetail.chunk_code}
                </Badge>
              </div>

              <div className="mt-4 rounded-xl border border-line bg-[#fafbfe] p-4 sm:p-6">
                <p className="text-xs font-bold tracking-widest text-muted uppercase">Indexed Passage Context</p>
                {selectedDetail.section && <h4 className="mt-2 text-lg font-semibold">{selectedDetail.section}</h4>}
                <div className="mt-3 space-y-3 leading-7 whitespace-pre-wrap">
                  {selectedDetail.neighbors.map((n) =>
                    n.is_target ? (
                      <p key={n.id}>
                        <mark className="rounded bg-[#fff0ad] p-0.5 text-[#4d3500]">{n.content}</mark>
                      </p>
                    ) : (
                      <p key={n.id} className="text-muted">
                        {n.content}
                      </p>
                    ),
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  onClick={async () => {
                    try {
                      const d = await apiRequest<DocumentItem>(`/documents/${selectedDetail.document_id}`);
                      w.setDetail(d);
                    } catch (err) {
                      w.inform(err instanceof Error ? err.message : 'Unable to open document.');
                    }
                  }}
                >
                  <ExternalLink size={16} />
                  Open document
                </Button>
                <Button
                  onClick={() =>
                    void copyText(
                      `${selectedDetail.document_name} · ${selectedDetail.chunk_code}`,
                      w.inform,
                      'Citation copied.',
                    )
                  }
                >
                  <Copy size={16} />
                  Copy citation
                </Button>
              </div>

              <div className="mt-6 border-t border-line pt-5">
                <CardHead title="Related AI conversations" />
                {selectedDetail.related_conversations.length ? (
                  selectedDetail.related_conversations.map((c) => (
                    <Link
                      key={c.id}
                      to={`/assistant?chat=${c.id}`}
                      className="mt-2 flex min-h-11 items-center gap-2 rounded-lg bg-indigo-50 px-3 font-semibold text-brand"
                    >
                      <MessageCircle size={16} />
                      <span className="break-words">{c.title}</span>
                      <ArrowRight className="ml-auto shrink-0" size={16} />
                    </Link>
                  ))
                ) : (
                  <p className="mt-2 text-muted">No conversations cite this document yet.</p>
                )}
              </div>
            </>
          ) : (
            <Empty icon={FileSearch} title="No indexed sources yet" detail="Upload and index documents to explore chunks and citations." />
          )}
        </section>
      </div>
    </>
  );
}

const policyLabels: [string, string][] = [
  ['only_retrieved_documents', 'Answer only using retrieved company documents'],
  ['require_citations', 'Require source citations'],
  ['reject_unsupported_claims', 'Reject unsupported claims'],
  ['reject_unrelated_questions', 'Reject unrelated questions'],
  ['enforce_evidence_threshold', 'Require minimum evidence threshold'],
  ['display_fallback_on_insufficient', 'Display fallback response when evidence is insufficient'],
  ['prompt_injection_protection', 'Enable prompt injection protection'],
];

function Guardrails() {
  const auth = useAuth();
  const w = useWorkspace();
  const [status, setStatus] = useState('All statuses');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState<GuardrailSummary | null>(null);
  const [logs, setLogs] = useState<GuardrailLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [inspection, setInspection] = useState<GuardrailLogItem | null>(null);
  const pageSize = 7;

  const loadGuardrails = useCallback(async () => {
    try {
      const qs = new URLSearchParams({days: '30', page: String(page), page_size: String(pageSize)});
      if (status !== 'All statuses') qs.set('status', status);
      if (query.trim()) qs.set('search', query.trim());
      const [sumRes, logRes] = await Promise.all([
        apiRequest<GuardrailSummary>('/guardrails/summary?days=30'),
        apiRequest<{items: GuardrailLogItem[]; total: number}>(`/guardrails/logs?${qs.toString()}`),
      ]);
      setSummary(sumRes);
      setLogs(logRes.items);
      setTotal(logRes.total);
    } catch {
      // ignore
    }
  }, [page, status, query]);

  useEffect(() => {
    void loadGuardrails();
  }, [loadGuardrails, auth.activeOrg?.organization_id]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const canManage = auth.hasPermission('guardrails:manage');
  const labels = {
    Verified: 'Answer is supported by retrieved document evidence.',
    'Needs Review': 'Answer has incomplete or moderate supporting evidence.',
    Rejected: 'Answer was blocked due to insufficient evidence, invalid citations, or prompt injection.',
  };

  return (
    <>
      <PageHead title="Guardrail Monitor" subtitle="Monitor answer reliability, citation verification, and blocked responses.">
        <Badge dot={false} color="purple">
          Last 30 days
        </Badge>
      </PageHead>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total Validated Answers" value={fmtNumber(summary?.total_validated ?? 0)} icon={ShieldCheck} color="purple" />
        <Stat label="Verified Answers" value={fmtNumber(summary?.verified_count ?? 0)} icon={Check} color="green" />
        <Stat label="Rejected Answers" value={fmtNumber(summary?.rejected_count ?? 0)} icon={CircleAlert} color="red" />
        <Stat label="Unsupported Answer Rate" value={`${summary?.unsupported_rate ?? 0}%`} icon={Activity} color="amber" />
      </div>

      <section className={`${panel} min-w-0`}>
        <div className="grid gap-4 p-5">
          <CardHead title="Guardrail Activity Log" subtitle={`${fmtNumber(total)} validation events`} />
          <div className="flex flex-col gap-2 sm:flex-row">
            <SearchBox
              label="Search logged queries"
              value={query}
              onChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
            />
            <Select
              label="Answer status"
              value={status}
              onChange={(v) => {
                setStatus(v);
                setPage(1);
              }}
              options={['All statuses', 'Verified', 'Needs Review', 'Rejected']}
            />
          </div>
        </div>
        {logs.length ? (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Guardrail activity table">
            <table className="w-full min-w-[800px] text-left">
              <thead className="border-y border-line bg-canvas text-muted">
                <tr>
                  {['Query', 'User', 'Answer status', 'Evidence score', 'Rejection reason', 'Timestamp'].map((t) => (
                    <th key={t} className="px-4 py-3">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {logs.map((e) => (
                  <tr key={e.id}>
                    <td className="px-4 py-1">
                      <button onClick={() => setInspection(e)} className="min-h-11 text-left font-semibold hover:text-brand">
                        {e.question}
                      </button>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">{e.user}</td>
                    <td className="px-4 py-2">
                      <Status value={e.verdict} />
                    </td>
                    <td className="px-4 py-2">{e.confidence_score}%</td>
                    <td className="px-4 py-2 text-muted">{e.failure_reason || '—'}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-muted">
                      {dateLabel(e.created_at, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="No matching events" detail="Guardrail validations will appear here after AI queries." />
        )}
        <div className="flex items-center justify-between border-t border-line px-5 py-2 text-muted">
          <span>
            Page {page} of {pages}
          </span>
          <div className="flex gap-2">
            <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft size={15} />
              Previous
            </Button>
            <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
              <ChevronRight size={15} />
            </Button>
          </div>
        </div>
      </section>

      <div className="mt-6 grid gap-5 xl:grid-cols-2">
        <section className={`${panel} p-5`}>
          <CardHead title="Validation Status" />
          <div className="mt-3 grid gap-3">
            {Object.entries(labels).map(([v, description]) => (
              <div key={v} className="rounded-lg border border-line p-3">
                <Status value={v} />
                <p className="mt-2 text-muted">{description}</p>
              </div>
            ))}
          </div>
        </section>
        <section className={`${panel} p-5`}>
          <CardHead
            title="Guardrail Rules"
            subtitle={canManage ? 'Active policies enforced on every AI query.' : 'Configured by organization administrators.'}
          />
          <div className="mt-3 divide-y divide-line">
            {policyLabels.map(([key, label]) => (
              <Toggle
                key={key}
                label={label}
                disabled={!canManage}
                checked={Boolean(summary?.policies?.[key] ?? true)}
                onChange={async () => {
                  if (!summary) return;
                  const nextVal = !Boolean(summary.policies?.[key] ?? true);
                  const res = await apiRequest<{policies: Record<string, boolean | number>}>('/guardrails/policies', {
                    method: 'PUT',
                    body: JSON.stringify({policies: {[key]: nextVal}}),
                  });
                  setSummary({...summary, policies: res.policies});
                  w.inform('Guardrail policy updated.');
                }}
              />
            ))}
          </div>
        </section>
      </div>

      {inspection && (
        <Overlay title="Validation details" close={() => setInspection(null)}>
          <p className="font-bold">{inspection.question}</p>
          <div className="mt-3">
            <Status value={inspection.verdict} />
          </div>
          <p className="mt-3 text-muted">{inspection.answer_preview}</p>
          <p className="mt-3">
            Evidence score: <strong>{inspection.confidence_score}%</strong> · Relevance:{' '}
            <strong>{(inspection.relevance_score * 100).toFixed(0)}%</strong>
          </p>
          {inspection.failure_reason && <p className="mt-2 text-muted">{inspection.failure_reason}</p>}
          {inspection.citations.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {inspection.citations.map((c) => (
                <Button key={c.chunk_id} to={`/sources?chunk=${c.chunk_id}&doc=${c.document_id}`}>
                  Open {c.document_name} ({c.chunk_code})
                </Button>
              ))}
            </div>
          )}
        </Overlay>
      )}
    </>
  );
}

function Bars({data}: {data: {name: string; value: number}[]}) {
  if (!data.length) return <p className="mt-4 text-muted">No recorded activity in this period.</p>;
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="mt-4 grid gap-3">
      {data.map((d) => (
        <div key={d.name}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="break-all text-muted">{d.name}</span>
            <span className="font-semibold">{fmtNumber(d.value)}</span>
          </div>
          <Progress value={(d.value / max) * 100} label={d.name} />
        </div>
      ))}
    </div>
  );
}

function Analytics() {
  const auth = useAuth();
  const [range, setRange] = useState('Last 30 days');
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const days = parseInt(range.split(' ')[1], 10);

  useEffect(() => {
    apiRequest<AnalyticsOverview>(`/analytics/overview?days=${days}`)
      .then(setOverview)
      .catch(() => setOverview(null));
  }, [days, auth.activeOrg?.organization_id]);

  const verdict = (overview?.verdicts || [
    {name: 'Verified', value: 0},
    {name: 'Needs Review', value: 0},
    {name: 'Rejected', value: 0},
  ]).map((v, i) => ({...v, color: colors[i]}));

  const indexing = [
    {name: 'Indexed', value: overview?.documents.indexed ?? 0, color: colors[0]},
    {name: 'Processing', value: overview?.documents.processing ?? 0, color: colors[1]},
    {name: 'Failed', value: overview?.documents.failed ?? 0, color: colors[2]},
  ];

  const chart = (title: string, subtitle: string, body: ReactNode) => (
    <section className={`${panel} min-w-0 p-5`}>
      <CardHead title={title} subtitle={subtitle} />
      {body}
    </section>
  );

  return (
    <>
      <PageHead title="Analytics" subtitle="Understand workspace usage, source coverage, and document health.">
        <Select label="Analytics date range" value={range} onChange={setRange} options={['Last 7 days', 'Last 30 days', 'Last 90 days']} />
      </PageHead>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Average response time" value={`${overview?.queries.avg_latency_seconds ?? 0} s`} icon={Clock3} color="purple" />
        <Stat label="Average retrieval time" value={`${overview?.queries.avg_retrieval_seconds ?? 0} s`} icon={Search} color="blue" />
        <Stat label="Verification pass rate" value={`${overview?.queries.verification_rate_percent ?? 0}%`} icon={ShieldCheck} color="green" />
        <Stat label="Total active users" value={overview?.queries.active_users ?? 0} icon={Building2} color="amber" />
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        {chart(
          'AI Queries Over Time',
          'Volume of queries in the selected period',
          <div className="mt-4">
            <Trend points={overview?.query_series || []} days={days} />
          </div>,
        )}
        {chart(
          'Verified vs Rejected Answers',
          overview?.queries.verification_method || 'Validation outcomes across guardrail checks',
          <div className="mt-4 grid items-center gap-4 sm:grid-cols-[164px_1fr]">
            <Donut data={verdict} center={fmtNumber(overview?.queries.total ?? 0)} caption="Total answers" />
            <Legend data={verdict} />
          </div>,
        )}
        {chart('Most Accessed Documents', 'Number of citations in AI answers', <Bars data={overview?.most_accessed_documents || []} />)}
        {chart('Queries by Department', 'Questions grouped by member department', <Bars data={overview?.queries_by_department || []} />)}
        {chart(
          'Document Indexing Status',
          'Current library snapshot',
          <div className="mt-4 grid items-center gap-4 sm:grid-cols-[164px_1fr]">
            <Donut data={indexing} center={fmtNumber(overview?.documents.total ?? 0)} caption="Documents" />
            <Legend data={indexing} />
          </div>,
        )}
      </div>
    </>
  );
}

function SettingsRoute() {
  const w = useWorkspace();
  return <SettingsPage inform={w.inform} onOrgUpdated={w.bumpDocsVersion} />;
}

function NotFound() {
  return (
    <div className={panel}>
      <Empty title="Page not found" detail="This page isn't part of DocuMind AI.">
        <Button to="/" primary>
          <ArrowLeft size={16} />
          Back to overview
        </Button>
      </Empty>
    </div>
  );
}

function Root() {
  const w = useWorkspaceState();
  return (
    <Workspace.Provider value={w}>
      <Outlet />
    </Workspace.Provider>
  );
}

const router = createBrowserRouter([
  {
    Component: Root,
    children: [
      {path: '/login', Component: LoginPage},
      {
        Component: Layout,
        children: [
          {index: true, Component: Dashboard},
          {path: '/assistant', Component: Assistant},
          {path: '/knowledge', Component: Knowledge},
          {path: '/upload', Component: UploadPage},
          {path: '/sources', Component: SourceExplorer},
          {path: '/guardrails', Component: Guardrails},
          {path: '/analytics', Component: Analytics},
          {path: '/settings', Component: SettingsRoute},
          {path: '*', Component: NotFound},
        ],
      },
    ],
  },
]);

export default function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
