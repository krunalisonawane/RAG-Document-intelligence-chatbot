import assert from 'node:assert/strict';
import test from 'node:test';

// Provide minimal browser globals for testing client.ts in Node
const storage = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, v),
  removeItem: (k: string) => storage.delete(k),
};

import {
  apiRequest,
  getStoredOrgId,
  getStoredToken,
  setStoredOrgId,
  setStoredToken,
  streamChatQuery,
  uploadDocumentsWithProgress,
  type AnalyticsOverview,
  type ChatMessageItem,
  type TokenPayload,
} from '../src/api/client.ts';

test('Frontend API client: login, org header, dashboard stats, citations, and streaming chat', async () => {
  setStoredToken('');
  setStoredOrgId('');

  const requests: Array<{url: string; headers: Record<string, string> | undefined; method: string | undefined}> = [];

  (globalThis as Record<string, unknown>).fetch = async (input: string, init?: RequestInit) => {
    requests.push({
      url: String(input),
      headers: init?.headers as Record<string, string> | undefined,
      method: init?.method,
    });

    if (String(input).endsWith('/auth/login')) {
      const body: TokenPayload = {
        access_token: 'jwt-test-token',
        token_type: 'bearer',
        expires_at: '2026-12-27T00:00:00Z',
        user: {
          id: 'user-1',
          email: 'admin@acme.test',
          full_name: 'Acme Admin',
          is_super_admin: false,
          is_active: true,
          preferred_language: 'English (US)',
          timezone: 'UTC',
          created_at: '2026-12-26T00:00:00Z',
          memberships: [
            {
              organization_id: 'org-1',
              organization_name: 'Acme Corp',
              organization_slug: 'acme-corp',
              organization_status: 'active',
              role_name: 'org_admin',
              role_display_name: 'Enterprise Administrator',
              department: 'Operations',
              status: 'Active',
              permissions: ['documents:view', 'chat:ask', 'analytics:view'],
            },
          ],
        },
      };
      return new Response(JSON.stringify(body), {status: 200});
    }

    if (String(input).includes('/analytics/overview')) {
      const ov: AnalyticsOverview = {
        days: 30,
        documents: {total: 12, indexed: 11, processing: 1, failed: 0, added_last_30_days: 4},
        queries: {
          total: 25,
          growth_percent: 15.0,
          active_users: 3,
          avg_latency_seconds: 1.2,
          avg_retrieval_seconds: 0.25,
          verification_rate_percent: 92.0,
          verification_method: 'Verified guardrail outcomes / total AI responses',
        },
        verdicts: [
          {name: 'Verified', value: 23},
          {name: 'Needs Review', value: 0},
          {name: 'Rejected', value: 2},
        ],
        query_series: [{date: 'Dec 26', queries: 25}],
        most_accessed_documents: [{name: 'Leave_Policy.pdf', value: 14}],
        queries_by_department: [{name: 'Operations', value: 25}],
        recent_conversations: [],
      };
      return new Response(JSON.stringify(ov), {status: 200});
    }

    if (String(input).endsWith('/chat/stream')) {
      const msg: ChatMessageItem = {
        id: 'msg-1',
        conversation_id: 'conv-1',
        question: 'What is the leave policy?',
        answer_text: 'Employees receive 20 days of annual leave [1].',
        citations: [
          {
            index: 1,
            document_id: 'doc-1',
            document_name: 'Leave_Policy.pdf',
            chunk_id: 'chunk-1',
            chunk_code: 'CHUNK_001',
            page_number: 4,
            section: 'Annual Leave',
            score: 0.94,
            supporting_text: 'Eligible employees receive 20 days of paid annual leave.',
          },
        ],
        verdict: 'Verified',
        evidence_score: 94,
        latency_seconds: 1.1,
        retrieval_seconds: 0.22,
        model_name: 'gemini-2.5-flash',
        created_at: '2026-12-26T10:00:00Z',
      };
      const ssePayload =
        `event: meta\ndata: ${JSON.stringify({conversation_id: 'conv-1', model: 'gemini-2.5-flash'})}\n\n` +
        `event: token\ndata: ${JSON.stringify({text: 'Employees receive 20 days '})}\n\n` +
        `event: token\ndata: ${JSON.stringify({text: 'of annual leave [1].'})}\n\n` +
        `event: done\ndata: ${JSON.stringify(msg)}\n\n`;

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
          controller.close();
        },
      });
      return new Response(stream, {status: 200, headers: {'Content-Type': 'text/event-stream'}});
    }

    return new Response(JSON.stringify({detail: 'Not Found'}), {status: 404});
  };

  // 1. Login & token/org storage
  const loginRes = await apiRequest<TokenPayload>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({email: 'admin@acme.test', password: 'Password123!'}),
  });
  setStoredToken(loginRes.access_token);
  setStoredOrgId(loginRes.user.memberships[0].organization_id);
  assert.equal(getStoredToken(), 'jwt-test-token');
  assert.equal(getStoredOrgId(), 'org-1');

  // 2. Dashboard statistics include auth & org headers
  const stats = await apiRequest<AnalyticsOverview>('/analytics/overview?days=30');
  assert.equal(stats.documents.total, 12);
  assert.equal(stats.queries.verification_rate_percent, 92.0);
  const statsReq = requests.find((r) => r.url.includes('/analytics/overview'));
  assert.equal(statsReq?.headers?.Authorization, 'Bearer jwt-test-token');
  assert.equal(statsReq?.headers?.['X-Organization-Id'], 'org-1');

  // 3. Streaming chat & citations
  let streamed = '';
  let finalMsg: ChatMessageItem | null = null;
  await streamChatQuery(
    {question: 'What is the leave policy?'},
    {
      onToken: (t) => {
        streamed += t;
      },
      onDone: (m) => {
        finalMsg = m;
      },
    },
  );
  assert.equal(streamed, 'Employees receive 20 days of annual leave [1].');
  assert.ok(finalMsg);
  assert.equal((finalMsg as ChatMessageItem).citations[0].document_name, 'Leave_Policy.pdf');
  assert.equal((finalMsg as ChatMessageItem).citations[0].page_number, 4);
});

test('Frontend API client: document upload progress via XMLHttpRequest', async () => {
  setStoredToken('jwt-test-token');
  setStoredOrgId('org-1');

  class MockXHR {
    headers: Record<string, string> = {};
    upload: {onprogress?: (ev: {lengthComputable: boolean; loaded: number; total: number}) => void} = {};
    onload?: () => void;
    onerror?: () => void;
    status = 201;
    responseText = JSON.stringify([
      {
        id: 'doc-99',
        organization_id: 'org-1',
        filename: 'policy.pdf',
        mime_type: 'application/pdf',
        file_ext: '.pdf',
        file_size_bytes: 1024,
        file_size_display: '1 KB',
        sha256_hash: 'abc',
        category: 'HR Policies',
        description: '',
        status: 'Uploaded',
        page_count: 0,
        chunk_count: 0,
        access_policy: 'org_wide',
        version: 1,
        created_at: '2026-12-26T00:00:00Z',
        updated_at: '2026-12-26T00:00:00Z',
      },
    ]);
    open() {}
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    send() {
      this.upload.onprogress?.({lengthComputable: true, loaded: 512, total: 1024});
      this.onload?.();
    }
  }

  (globalThis as Record<string, unknown>).XMLHttpRequest = MockXHR;

  const progressValues: number[] = [];
  const file = new File(['hello'], 'policy.pdf', {type: 'application/pdf'});
  const uploaded = await uploadDocumentsWithProgress(
    [file],
    {category: 'HR Policies', access_policy: 'org_wide'},
    (p) => progressValues.push(p),
  );
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].id, 'doc-99');
  assert.deepEqual(progressValues, [50, 100]);
});
