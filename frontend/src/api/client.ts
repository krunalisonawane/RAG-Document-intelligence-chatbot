export interface ApiErrorPayload {
  detail?: string;
  code?: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const API_BASE = (import.meta.env?.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') || '/api';

const TOKEN_KEY = 'documind_access_token';
const ORG_KEY = 'documind_active_org_id';

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getStoredOrgId(): string {
  return localStorage.getItem(ORG_KEY) || '';
}

export function setStoredOrgId(orgId: string): void {
  if (orgId) localStorage.setItem(ORG_KEY, orgId);
  else localStorage.removeItem(ORG_KEY);
}

function buildHeaders(extra?: Record<string, string>, includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  const token = getStoredToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const orgId = getStoredOrgId();
  if (orgId) headers['X-Organization-Id'] = orgId;
  if (extra) Object.assign(headers, extra);
  return headers;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: buildHeaders(init.headers as Record<string, string> | undefined, !isFormData),
  });
  if (!res.ok) {
    let payload: ApiErrorPayload = {};
    try {
      payload = (await res.json()) as ApiErrorPayload;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(payload.detail || `Request failed (${res.status})`, res.status, payload.code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function apiDownload(path: string, filename: string): Promise<void> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: buildHeaders(undefined, false),
  });
  if (!res.ok) {
    let detail = `Download failed (${res.status})`;
    try {
      const payload = (await res.json()) as ApiErrorPayload;
      if (payload.detail) detail = payload.detail;
    } catch {
      // ignore
    }
    throw new ApiError(detail, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function uploadDocumentsWithProgress(
  files: File[],
  options: {category?: string; description?: string; access_policy?: string},
  onProgress: (percent: number) => void,
): Promise<DocumentItem[]> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    form.append('category', options.category || 'General');
    form.append('description', options.description || '');
    form.append('access_policy', options.access_policy || 'org_wide');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/documents/upload`);
    const token = getStoredToken();
    const orgId = getStoredOrgId();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    if (orgId) xhr.setRequestHeader('X-Organization-Id', orgId);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        try {
          resolve(JSON.parse(xhr.responseText) as DocumentItem[]);
        } catch {
          reject(new ApiError('Invalid server response', xhr.status));
        }
      } else {
        let detail = `Upload failed (${xhr.status})`;
        try {
          const err = JSON.parse(xhr.responseText) as ApiErrorPayload;
          if (err.detail) detail = err.detail;
        } catch {
          // ignore
        }
        reject(new ApiError(detail, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError('Network error during file upload', 0));
    xhr.send(form);
  });
}

export async function streamChatQuery(
  payload: {question: string; conversation_id?: string; category?: string; language?: string},
  handlers: {
    onMeta?: (meta: {conversation_id: string; model: string}) => void;
    onToken?: (text: string) => void;
    onDone?: (msg: ChatMessageItem) => void;
    onError?: (detail: string) => void;
  },
): Promise<void> {
  const res = await fetch(`${API_BASE}/chat/stream`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) {
    let detail = `Chat request failed (${res.status})`;
    try {
      const err = (await res.json()) as ApiErrorPayload;
      if (err.detail) detail = err.detail;
    } catch {
      // ignore
    }
    throw new ApiError(detail, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const frames = buffer.split('\n\n');
    buffer = frames.pop() || '';
    for (const frame of frames) {
      let eventType = 'message';
      let dataLine = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine);
      if (eventType === 'meta') handlers.onMeta?.(parsed);
      else if (eventType === 'token') handlers.onToken?.(parsed.text || '');
      else if (eventType === 'done') handlers.onDone?.(parsed as ChatMessageItem);
      else if (eventType === 'error') handlers.onError?.(parsed.detail || 'Stream error');
    }
  }
}

export interface MembershipSummary {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  organization_status: string;
  role_name: string;
  role_display_name: string;
  department: string;
  status: string;
  permissions: string[];
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  is_super_admin: boolean;
  is_active: boolean;
  preferred_language: string;
  timezone: string;
  created_at: string;
  memberships: MembershipSummary[];
}

export interface TokenPayload {
  access_token: string;
  token_type: string;
  expires_at: string;
  user: AuthUser;
}

export interface DocumentItem {
  id: string;
  organization_id: string;
  uploaded_by?: string;
  filename: string;
  mime_type: string;
  file_ext: string;
  file_size_bytes: number;
  file_size_display: string;
  sha256_hash: string;
  category: string;
  description: string;
  status: string;
  error_message?: string | null;
  page_count: number;
  chunk_count: number;
  access_policy: 'org_wide' | 'restricted';
  version: number;
  preview_text?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CitationItem {
  index: number;
  document_id: string;
  document_name: string;
  chunk_id: string;
  chunk_code: string;
  page_number?: number | null;
  section?: string | null;
  sheet_name?: string | null;
  slide_number?: number | null;
  score: number;
  supporting_text: string;
}

export interface ChatMessageItem {
  id: string;
  conversation_id: string;
  question: string;
  answer_text: string;
  citations: CitationItem[];
  verdict: 'Verified' | 'Needs Review' | 'Rejected';
  evidence_score: number;
  rejection_reason?: string | null;
  latency_seconds: number;
  retrieval_seconds: number;
  model_name: string;
  user_vote?: string | null;
  created_at: string;
}

export interface ConversationSummary {
  id: string;
  organization_id: string;
  user_id: string;
  user_name?: string | null;
  title: string;
  message_count: number;
  is_shared: boolean;
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessageItem[];
}

export interface OrganizationRequestItem {
  id: string;
  requested_by: string;
  requester_name?: string | null;
  requester_email?: string | null;
  organization_name: string;
  description: string;
  status: 'pending' | 'approved' | 'rejected';
  review_note?: string | null;
  organization_id?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface OrganizationMemberItem {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  department: string;
  role_name: string;
  role_display_name: string;
  status: string;
  joined_at: string;
}

export interface InvitationItem {
  id: string;
  organization_id: string;
  organization_name?: string | null;
  email: string;
  role_name: string;
  role_display_name: string;
  department: string;
  status: string;
  expires_at: string;
  created_at: string;
  invite_link?: string | null;
}

export interface SourceChunkItem {
  id: string;
  document_id: string;
  document_name: string;
  chunk_code: string;
  content: string;
  score: number;
  page_number?: number | null;
  section?: string | null;
  sheet_name?: string | null;
  slide_number?: number | null;
  category: string;
}

export interface SourceChunkDetail {
  id: string;
  document_id: string;
  document_name: string;
  page_count: number;
  chunk_index: number;
  chunk_code: string;
  content: string;
  page_number?: number | null;
  section?: string | null;
  sheet_name?: string | null;
  slide_number?: number | null;
  neighbors: {id: string; chunk_code: string; content: string; is_target: boolean}[];
  related_conversations: {id: string; title: string; updated_at: string}[];
}

export interface GuardrailLogItem {
  id: string;
  question: string;
  answer_preview: string;
  user: string;
  verdict: 'Verified' | 'Needs Review' | 'Rejected';
  confidence_score: number;
  relevance_score: number;
  injection_detected: boolean;
  unsupported_claims_detected: boolean;
  citation_valid: boolean;
  failure_reason?: string | null;
  citations: {document_id: string; document_name: string; chunk_id: string; chunk_code: string}[];
  created_at: string;
}

export interface GuardrailSummary {
  days: number;
  total_validated: number;
  verified_count: number;
  needs_review_count: number;
  rejected_count: number;
  unsupported_rate: number;
  verification_rate: number;
  policies: Record<string, boolean | number>;
  similarity_threshold: number;
}

export interface AnalyticsOverview {
  days: number;
  documents: {
    total: number;
    indexed: number;
    processing: number;
    failed: number;
    added_last_30_days: number;
  };
  queries: {
    total: number;
    growth_percent: number;
    active_users: number;
    avg_latency_seconds: number;
    avg_retrieval_seconds: number;
    verification_rate_percent: number;
    verification_method: string;
  };
  verdicts: {name: string; value: number}[];
  query_series: {date: string; queries: number}[];
  most_accessed_documents: {name: string; value: number}[];
  queries_by_department: {name: string; value: number}[];
  recent_conversations: {id: string; title: string; updated_at: string}[];
}

export interface OrgSettingsData {
  organization_id: string;
  organization_name: string;
  logo_data?: string | null;
  default_language: string;
  timezone: string;
  llm_model: string;
  embedding_model: string;
  temperature: number;
  max_chunks: number;
  similarity_threshold: number;
  session_timeout_minutes: number;
  default_access_policy: string;
  max_file_size_mb: number;
  guardrail_policies: Record<string, boolean | number>;
  notification_prefs: Record<string, boolean>;
  system_status: {
    gemini_configured: boolean;
    smtp_configured: boolean;
    max_upload_limit_mb: number;
    embedding_fallback_enabled: boolean;
    available_models: string[];
    available_embedding_models: string[];
  };
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  category: string;
  is_read: boolean;
  created_at: string;
}

export interface AuditLogItem {
  id: string;
  user_name?: string | null;
  user_email?: string | null;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  status: string;
  metadata: Record<string, unknown>;
  created_at: string;
}
