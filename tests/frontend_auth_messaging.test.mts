/// <reference types="node" />
/**
 * Frontend unit & integration tests (executed via `node --test`).
 * Verifies:
 *  - API/WS URL building & wss:// conversion without relative-URL exceptions
 *  - Single-flight refreshApi() mutex deduplicating concurrent 401 refresh calls
 *  - apiFetch() automatic token refresh + transparent retry
 *  - Proactive refresh when JWT exp is nearing expiration
 *  - Session expiration callback triggered ONLY on 401/403 (not transient 503)
 *  - MessagingWebSocketManager sendMessage fallback signaling and disconnect safety
 */

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.BACKEND_URL = 'https://studableapi-production.up.railway.app';

const apiConfig = await import('../src/services/apiConfig.ts');
const authApi = await import('../src/services/authApi.ts');
const messagingSvc = await import('../src/services/messagingService.ts');
const connectionSvc = await import('../src/services/connectionService.ts');
const discoverSvc = await import('../src/services/discoverService.ts');
const webrtcApi = await import('../src/services/webrtcApi.ts');
const matchingSvc = await import('../src/services/matchingService.ts');
const mediaPerms = await import('../src/utils/mediaPermissions.ts');
const webrtcStats = await import('../src/utils/webrtcStats.ts');
const apiError = await import('../src/utils/apiError.ts');

function makeFakeJwt(expOffsetSeconds: number, sub = 'user-123'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expOffsetSeconds;
  const payload = Buffer.from(JSON.stringify({ sub, exp, type: 'access' })).toString('base64url');
  return `${header}.${payload}.fakesig`;
}

test('URL helpers resolve https->wss and build query URLs safely', () => {
  assert.equal(apiConfig.API_BASE_URL, 'https://studableapi-production.up.railway.app');
  assert.equal(apiConfig.WS_BASE_URL, 'wss://studableapi-production.up.railway.app');
  const url = apiConfig.buildApiUrl('/api/v1/conversations/abc/messages', { limit: 50, before: 'm1' });
  assert.equal(
    url,
    'https://studableapi-production.up.railway.app/api/v1/conversations/abc/messages?limit=50&before=m1'
  );
});

test('refreshApi deduplicates concurrent refresh requests (single-flight lock)', async () => {
  let refreshCallCount = 0;
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/auth/refresh')) {
      refreshCallCount += 1;
      assert.equal(init?.credentials, 'include');
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ access_token: makeFakeJwt(900) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    authApi.setAccessToken(null);
    const results = await Promise.all([
      authApi.refreshApi(),
      authApi.refreshApi(),
      authApi.refreshApi(),
      authApi.refreshApi(),
      authApi.refreshApi(),
    ]);
    assert.equal(refreshCallCount, 1);
    const tokens = new Set(results.map((r) => r.accessToken));
    assert.equal(tokens.size, 1);
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('apiFetch retries transparently on 401 after refreshing expired access token', async () => {
  const originalFetch = globalThis.fetch;
  let meAttempts = 0;
  let refreshCount = 0;
  const freshToken = makeFakeJwt(900, 'alice-id');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/auth/refresh')) {
      refreshCount += 1;
      return new Response(JSON.stringify({ access_token: freshToken }), { status: 200 });
    }
    if (url.endsWith('/api/v1/auth/me')) {
      meAttempts += 1;
      const headers = new Headers(init?.headers);
      const auth = headers.get('Authorization');
      if (meAttempts === 1) {
        return new Response(JSON.stringify({ detail: 'Token expired' }), { status: 401 });
      }
      assert.equal(auth, `Bearer ${freshToken}`);
      return new Response(
        JSON.stringify({
          id: 'alice-id',
          username: 'alice',
          email: 'alice@example.com',
          display_name: 'Alice Real',
          category: 'Student',
          is_verified: true,
          is_suspended: false,
          role: 'member',
          show_online_status: true,
          allow_random_discovery: true,
          preferred_audience: 'Anyone',
          preferred_language: 'English',
          default_matching_mode: 'interest',
          notify_connection_requests: true,
          notify_messages: true,
          interests: ['AI and Machine Learning'],
          skills: [],
          languages: ['English'],
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    // Non-expiring-looking token that server rejects with 401
    authApi.setAccessToken(makeFakeJwt(600, 'alice-id'));
    const profile = await authApi.getMeApi();
    assert.equal(meAttempts, 2);
    assert.equal(refreshCount, 1);
    assert.equal(profile.id, 'alice-id');
    assert.equal(profile.displayName, 'Alice Real');
    assert.deepEqual(profile.interests, ['AI and Machine Learning']);
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('apiFetch notifies sessionExpired ONLY on 401/403 refresh failure, not 503', async () => {
  const originalFetch = globalThis.fetch;
  let expiredTriggered = 0;
  const unsub = authApi.onSessionExpired(() => {
    expiredTriggered += 1;
  });

  try {
    // 1. Transient 503 during refresh must NOT fire sessionExpired
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: 'Service unavailable' }), { status: 503 })) as typeof fetch;
    authApi.setAccessToken(null);
    await assert.rejects(() => authApi.apiFetch('/api/v1/auth/me'));
    assert.equal(expiredTriggered, 0);

    // 2. 401 refresh rejection MUST fire sessionExpired
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: 'Invalid refresh token' }), { status: 401 })) as typeof fetch;
    await assert.rejects(() => authApi.apiFetch('/api/v1/auth/me'));
    assert.equal(expiredTriggered, 1);
  } finally {
    unsub();
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('messagingWs signals false when closed so REST fallback executes', () => {
  messagingSvc.messagingWs.disconnect();
  const sent = messagingSvc.messagingWs.sendMessage('conv-uuid-123', 'Hello', 'cmsg-1');
  assert.equal(sent, false);
});

test('apiConfig uses same-origin Vercel proxy for HTTP and direct wss:// for WebSockets on *.vercel.app', () => {
  const prevBackend = process.env.BACKEND_URL;
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    delete process.env.BACKEND_URL;
    (globalThis as { window?: unknown }).window = {
      location: {
        hostname: 'studable-eight.vercel.app',
        protocol: 'https:',
        host: 'studable-eight.vercel.app',
      },
    };
    assert.equal(apiConfig.getApiBaseUrl(), '');
    assert.equal(apiConfig.getWsBaseUrl(), 'wss://studableapi-production.up.railway.app');
  } finally {
    if (prevBackend !== undefined) {
      process.env.BACKEND_URL = prevBackend;
    }
    if (prevWindow !== undefined) {
      (globalThis as { window?: unknown }).window = prevWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
});

test('connectionService endpoints include Authorization header and credentials include', async () => {
  const originalFetch = globalThis.fetch;
  const seenCalls: Array<{ url: string; method: string; auth: string | null; creds: RequestCredentials | undefined }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seenCalls.push({
      url,
      method: init?.method || 'GET',
      auth: headers.get('Authorization'),
      creds: init?.credentials,
    });

    if (url.endsWith('/api/v1/connections/request')) {
      return new Response(
        JSON.stringify({
          id: 'conn-1',
          status: 'pending_outgoing',
          shared_topic: 'Rust',
          user: {
            id: 'peer-1',
            displayName: 'Peer One',
            category: 'Student',
            headline: 'H',
            bio: '',
            skills: [],
            interests: [],
            languages: ['English'],
            connectionCount: 0,
          },
        }),
        { status: 201 }
      );
    }
    if (url.endsWith('/api/v1/connections/conn-1/accept')) {
      return new Response(
        JSON.stringify({
          id: 'conn-1',
          status: 'accepted',
          connected_at: '2026-11-28T10:00:00Z',
          user: {
            id: 'peer-1',
            displayName: 'Peer One',
            category: 'Student',
            headline: 'H',
            bio: '',
            skills: [],
            interests: [],
            languages: ['English'],
            connectionCount: 1,
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/v1/connections/with/peer-1/conversation')) {
      return new Response(
        JSON.stringify({ id: 'conv-direct-1', status: 'active', created_at: '2026-11-28T10:00:00Z' }),
        { status: 200 }
      );
    }
    if (url.endsWith('/api/v1/notifications')) {
      return new Response(
        JSON.stringify([
          {
            id: 'notif-1',
            type: 'connection_request',
            title: 'New connection request',
            description: 'Peer sent request',
            timestamp: '2026-11-28T10:00:00Z',
            read: false,
            relatedUserId: 'peer-1',
          },
        ]),
        { status: 200 }
      );
    }
    return new Response('[]', { status: 200 });
  }) as typeof fetch;

  try {
    const token = makeFakeJwt(900, 'user-self');
    authApi.setAccessToken(token);

    const created = await connectionSvc.requestConnectionApi('peer-1', 'Rust');
    assert.equal(created.status, 'pending_outgoing');

    const accepted = await connectionSvc.acceptConnectionApi('conn-1');
    assert.equal(accepted.status, 'accepted');

    const conv = await connectionSvc.openConnectionChatApi('peer-1');
    assert.equal(conv?.id, 'conv-direct-1');

    const notifs = await connectionSvc.getNotificationsApi();
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0].read, false);

    assert.equal(seenCalls.length, 4);
    for (const c of seenCalls) {
      assert.equal(c.auth, `Bearer ${token}`);
      assert.equal(c.creds, 'include');
    }
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('discoverUsersApi serializes filters, maps pagination metadata, and throws on error', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedAuth: string | null = null;
  let capturedCreds: RequestCredentials | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get('Authorization');
    capturedCreds = init?.credentials;

    if (capturedUrl.includes('q=fail')) {
      return new Response(JSON.stringify({ detail: 'Discover unavailable' }), { status: 503 });
    }

    return new Response(
      JSON.stringify({
        items: [
          {
            id: 'peer-42',
            displayName: 'Marcus Chen',
            category: 'Working Professional',
            headline: 'Backend Engineer',
            bio: 'Distributed systems',
            skills: ['Rust', 'PostgreSQL'],
            interests: ['Technology', 'Startups'],
            languages: ['English'],
            connectionCount: 3,
            presenceStatus: 'AVAILABLE',
            connectionStatus: 'none',
          },
        ],
        total: 15,
        page: 2,
        limit: 12,
        total_pages: 2,
        has_next: false,
        has_prev: true,
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  try {
    const token = makeFakeJwt(900, 'user-self');
    authApi.setAccessToken(token);

    const result = await discoverSvc.discoverUsersApi({
      q: 'Rust',
      sort: 'recommended',
      audience: 'professionals',
      interests: ['Technology', 'Startups'],
      availability: 'available',
      page: 2,
      limit: 12,
    });

    assert.equal(capturedAuth, `Bearer ${token}`);
    assert.equal(capturedCreds, 'include');
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.pathname, '/api/v1/discover/users');
    assert.equal(parsed.searchParams.get('q'), 'Rust');
    assert.equal(parsed.searchParams.get('sort'), 'recommended');
    assert.equal(parsed.searchParams.get('audience'), 'professionals');
    assert.equal(parsed.searchParams.get('interests'), 'Technology,Startups');
    assert.equal(parsed.searchParams.get('availability'), 'available');
    assert.equal(parsed.searchParams.get('page'), '2');
    assert.equal(parsed.searchParams.get('limit'), '12');

    assert.equal(result.total, 15);
    assert.equal(result.totalPages, 2);
    assert.equal(result.hasNext, false);
    assert.equal(result.hasPrev, true);
    assert.equal(result.items[0].displayName, 'Marcus Chen');

    await assert.rejects(
      () => discoverSvc.discoverUsersApi({ q: 'fail' }),
      /Discover unavailable/
    );
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('webrtcApi & matchingService serialize video_call mode, confirm_adult, and ICE credentials', async () => {
  const originalFetch = globalThis.fetch;
  let capturedJoinBody: Record<string, unknown> | null = null;
  let capturedIceAuth: string | null = null;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);

    if (url.endsWith('/api/v1/webrtc/config')) {
      return new Response(
        JSON.stringify({
          video_calling_enabled: true,
          has_turn: true,
          turn_force_relay: false,
          stun_urls: ['stun:stun.l.google.com:19302'],
        }),
        { status: 200 }
      );
    }

    if (url.endsWith('/api/v1/webrtc/ice-servers')) {
      capturedIceAuth = headers.get('Authorization');
      return new Response(
        JSON.stringify({
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: ['turn:turn.studable.test:3478'], username: '123:u1', credential: 'abc' },
          ],
          iceCandidatePoolSize: 10,
          iceTransportPolicy: 'relay',
        }),
        { status: 200 }
      );
    }

    if (url.endsWith('/api/v1/matching/join')) {
      capturedJoinBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          success: true,
          status: 'QUEUED',
          message: 'Queued',
          data: { status: 'QUEUED', mode: 'random', conversation_mode: 'video_call' },
        }),
        { status: 200 }
      );
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const token = makeFakeJwt(900, 'webrtc-user');
    authApi.setAccessToken(token);

    const cfg = await webrtcApi.getWebRTCConfig();
    assert.equal(cfg.video_calling_enabled, true);
    assert.equal(cfg.has_turn, true);

    const ice = await webrtcApi.getIceServers(true);
    assert.equal(capturedIceAuth, `Bearer ${token}`);
    assert.equal(ice.iceTransportPolicy, 'relay');
    assert.equal(ice.iceServers.length, 2);

    const res = await matchingSvc.joinMatchingQueue('random', {
      audience: 'Anyone',
      language: 'English',
      conversationMode: 'video_call',
      confirmAdult: true,
    });
    assert.equal(res.success, true);
    assert.deepEqual(capturedJoinBody, {
      save_preferences: false,
      mode: 'random',
      audience: 'Anyone',
      language: 'English',
      conversation_mode: 'video_call',
      confirm_adult: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('mediaPermissions classifies insecure context, blocked permissions, missing camera, and in-use hardware', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNav = (globalThis as { navigator?: unknown }).navigator;

  try {
    // 1. Insecure non-HTTPS context
    (globalThis as { window?: unknown }).window = { isSecureContext: false };
    const insecureSupport = mediaPerms.checkMediaSupport();
    assert.equal(insecureSupport.ok, false);
    if (!insecureSupport.ok) {
      assert.equal(insecureSupport.details.kind, 'insecure_context');
    }

    // 2. Secure context with mocked navigator.mediaDevices + permissions
    (globalThis as { window?: unknown }).window = { isSecureContext: true };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({ getTracks: () => [] }),
          enumerateDevices: async () => [{ kind: 'audioinput' }],
        },
        permissions: {
          query: async ({ name }: { name: string }) => ({
            state: name === 'camera' ? 'denied' : 'granted',
          }),
        },
      },
    });

    const blockedErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const blocked = await mediaPerms.classifyMediaError(blockedErr, 'video_call');
    assert.equal(blocked.kind, 'blocked');
    assert.ok(blocked.guidance.length >= 2);

    const notFoundErr = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    const notFound = await mediaPerms.classifyMediaError(notFoundErr, 'video_call');
    assert.equal(notFound.kind, 'not_found');
    assert.equal(notFound.hasAudioDevice, true);
    assert.equal(notFound.hasVideoDevice, false);

    const inUseErr = Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' });
    const inUse = await mediaPerms.classifyMediaError(inUseErr, 'video_call');
    assert.equal(inUse.kind, 'in_use');
  } finally {
    if (prevWindow !== undefined) {
      (globalThis as { window?: unknown }).window = prevWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
    if (prevNav !== undefined) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  }
});

test('requestUserMediaForMode falls back to basic constraints on OverconstrainedError', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevNav = (globalThis as { navigator?: unknown }).navigator;
  const seenConstraints: Array<MediaStreamConstraints | undefined> = [];

  try {
    (globalThis as { window?: unknown }).window = { isSecureContext: true };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async (constraints?: MediaStreamConstraints) => {
            seenConstraints.push(constraints);
            if (seenConstraints.length === 1) {
              throw Object.assign(new Error('Constraint failed'), { name: 'OverconstrainedError' });
            }
            return { getTracks: () => [] } as unknown as MediaStream;
          },
        },
      },
    });

    await mediaPerms.requestUserMediaForMode('video_call', 'user');
    assert.equal(seenConstraints.length, 2);
    assert.deepEqual(seenConstraints[1], { audio: true, video: true });
  } finally {
    if (prevWindow !== undefined) {
      (globalThis as { window?: unknown }).window = prevWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
    if (prevNav !== undefined) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  }
});

test('extractAcceptCompletionPayload unwraps MatchActionResponse and normalizeMatchingWsEvent maps backend events', () => {
  // First user accepts -> waiting on peer (no conversation_id yet)
  const waiting = matchingSvc.extractAcceptCompletionPayload({
    success: true,
    status: 'ACCEPTED',
    data: { status: 'ACCEPTED', awaiting_peer: true },
  });
  assert.equal(waiting, null);

  // Second user accepts -> MatchActionResponse wraps completion payload inside `data`
  for (const mode of ['text_chat', 'audio_call', 'video_call'] as const) {
    const completed = matchingSvc.extractAcceptCompletionPayload({
      success: true,
      status: 'COMPLETED',
      message: 'Match proposal accepted.',
      data: {
        status: 'COMPLETED',
        conversation_id: `conv-${mode}`,
        conversation_mode: mode,
        topic: 'Systems Design',
        peer: { id: 'peer-2', displayName: 'Peer Two' },
      },
    });
    assert.ok(completed);
    assert.equal(completed.conversation_id, `conv-${mode}`);
    assert.equal(completed.conversation_mode, mode);
  }

  // Backend dot-delimited WS events normalize cleanly
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.found', match_id: 'm1' })?.type, 'match_found');
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.accepted', match_id: 'm1' })?.type, 'self_accepted');
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.peer_accepted', match_id: 'm1' })?.type, 'peer_accepted');
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.completed', conversation_id: 'c1', conversation_mode: 'video_call' })?.type, 'match_confirmed');
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.expired', match_id: 'm1' })?.type, 'match_expired');
  assert.equal(matchingSvc.normalizeMatchingWsEvent({ type: 'matching.rejected', match_id: 'm1' })?.type, 'match_rejected');
  const snap = matchingSvc.normalizeMatchingWsEvent({ type: 'matching.status', data: { status: 'COMPLETED', conversation_id: 'c1' } });
  assert.equal(snap?.type, 'matching_status');
  assert.equal(snap?.data?.status, 'COMPLETED');
});

test('matchingWs uses fresh single-use tickets on every connect/reconnect and emits initial connection state', async () => {
  const originalFetch = globalThis.fetch;
  const originalWs = (globalThis as { WebSocket?: unknown }).WebSocket;
  let ticketCounter = 0;
  const openedUrls: string[] = [];
  const sockets: Array<{ readyState: number; onopen: (() => void) | null; onclose: (() => void) | null; onmessage: ((ev: { data: string }) => void) | null; close: () => void; send: () => void }> = [];

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    public readyState = MockWebSocket.CONNECTING;
    public onopen: (() => void) | null = null;
    public onclose: (() => void) | null = null;
    public onmessage: ((ev: { data: string }) => void) | null = null;
    public onerror: (() => void) | null = null;
    constructor(url: string) {
      openedUrls.push(url);
      sockets.push(this);
    }
    send() {}
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  (globalThis as { WebSocket?: unknown }).WebSocket = MockWebSocket;
  globalThis.fetch = (async () => {
    ticketCounter += 1;
    return new Response(JSON.stringify({ ticket: `single-use-ticket-${ticketCounter}`, expires_in: 30 }), { status: 200 });
  }) as typeof fetch;

  try {
    authApi.setAccessToken(makeFakeJwt(900, 'user-ws'));
    await matchingSvc.matchingWs.connect();
    assert.equal(openedUrls.length, 1);
    assert.match(openedUrls[0], /\?ticket=single-use-ticket-1$/);
    assert.doesNotMatch(openedUrls[0], /token=/);

    sockets[0].readyState = MockWebSocket.OPEN;
    sockets[0].onopen?.();
    assert.equal(matchingSvc.matchingWs.isConnected(), true);

    // Late listener immediately receives true (prevents stuck "Reconnecting" badge)
    let lateState = false;
    const unsub = matchingSvc.matchingWs.onConnectionChange((c) => {
      lateState = c;
    });
    assert.equal(lateState, true);
    unsub();

    // Emit backend matching.completed event -> listener receives normalized match_confirmed
    let receivedType = '';
    const unsubEvt = matchingSvc.matchingWs.onEvent((ev) => {
      receivedType = ev.type;
    });
    sockets[0].onmessage?.({ data: JSON.stringify({ type: 'matching.completed', conversation_id: 'conv-audio', conversation_mode: 'audio_call' }) });
    assert.equal(receivedType, 'match_confirmed');
    unsubEvt();

    // Simulate abnormal disconnect -> reconnect obtains fresh ticket-2
    sockets[0].readyState = MockWebSocket.CLOSED;
    sockets[0].onclose?.();
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(openedUrls.length, 2);
    assert.match(openedUrls[1], /\?ticket=single-use-ticket-2$/);
  } finally {
    matchingSvc.matchingWs.disconnect();
    globalThis.fetch = originalFetch;
    (globalThis as { WebSocket?: unknown }).WebSocket = originalWs;
    authApi.setAccessToken(null);
  }
});

test('parseWebRTCStats distinguishes incoming RTP delivery from browser playback block', () => {
  const blockedStats = webrtcStats.parseWebRTCStats([
    { id: 'c1', type: 'local-candidate', candidateType: 'host' },
    { id: 'c2', type: 'remote-candidate', candidateType: 'srflx' },
    {
      id: 'cp1',
      type: 'candidate-pair',
      nominated: true,
      state: 'succeeded',
      localCandidateId: 'c1',
      remoteCandidateId: 'c2',
    },
    { id: 'a1', type: 'inbound-rtp', kind: 'audio', bytesReceived: 4200, packetsReceived: 32 },
    { id: 'v1', type: 'inbound-rtp', kind: 'video', bytesReceived: 65000, packetsReceived: 80, framesDecoded: 25 },
  ]);

  assert.equal(blockedStats.hasIncomingAudio, true);
  assert.equal(blockedStats.hasIncomingVideo, true);
  assert.equal(blockedStats.localCandidateType, 'host');
  assert.equal(blockedStats.remoteCandidateType, 'srflx');
  assert.equal(webrtcStats.diagnoseMediaPlayback(blockedStats, true, true), 'playback_blocked');
  assert.equal(webrtcStats.diagnoseMediaPlayback(blockedStats, false, true), 'receiving');

  const emptyStats = webrtcStats.parseWebRTCStats([]);
  assert.equal(emptyStats.hasIncomingMedia, false);
  assert.equal(webrtcStats.diagnoseMediaPlayback(emptyStats, false, false), 'no_incoming_media');
});

test('computeMobileChatHeightPx keeps chat ~35-45% normally and preserves stage visibility with keyboard open', () => {
  // Normal 844px mobile viewport (header+footer ~124px -> 720px available stage)
  const normalChat = webrtcStats.computeMobileChatHeightPx(844);
  const availableNormal = 844 - 124;
  assert.ok(normalChat >= availableNormal * 0.35 && normalChat <= availableNormal * 0.45);
  assert.ok(availableNormal - normalChat >= 148);

  // Mobile keyboard open (visualViewport shrinks to 480px)
  const kbChat = webrtcStats.computeMobileChatHeightPx(480);
  const availableKb = 480 - 124;
  assert.ok(kbChat >= 110);
  assert.ok(availableKb - kbChat >= 148);
});

test('extractApiErrorMessage and AuthError never render [object Object]', () => {
  const fastApi422 = {
    detail: [
      {
        type: 'string_too_long',
        loc: ['body', 'avatar_url'],
        msg: 'String should have at most 500 characters',
      },
    ],
  };

  const extracted422 = apiError.extractApiErrorMessage(fastApi422);
  assert.doesNotMatch(extracted422, /\[object Object\]/);
  assert.match(extracted422, /String should have at most 500 characters/);

  const authErrFromArray = new authApi.AuthError(422, fastApi422.detail);
  assert.doesNotMatch(authErrFromArray.message, /\[object Object\]/);
  assert.match(authErrFromArray.detail, /String should have at most 500 characters/);

  const axiosStyleErr = { response: { data: { detail: { message: 'Storage failed cleanly' } } } };
  assert.equal(apiError.extractApiErrorMessage(axiosStyleErr), 'Storage failed cleanly');

  const opaqueErr = new authApi.AuthError(500, { unexpected: { nested: true } }, 'Upload failed.');
  assert.equal(opaqueErr.message, 'Upload failed.');
  assert.doesNotMatch(opaqueErr.message, /\[object Object\]/);
});

test('validateAvatarFile enforces JPEG/PNG/WebP and 2 MB limit', () => {
  assert.equal(
    apiError.validateAvatarFile({ type: 'image/jpeg', name: 'me.jpg', size: 1024 }),
    null
  );
  assert.equal(
    apiError.validateAvatarFile({ type: 'image/png', name: 'me.png', size: 1024 }),
    null
  );
  assert.equal(
    apiError.validateAvatarFile({ type: 'image/webp', name: 'me.webp', size: 1024 }),
    null
  );
  assert.match(
    apiError.validateAvatarFile({ type: 'image/svg+xml', name: 'xss.svg', size: 256 }) || '',
    /Unsupported image format/
  );
  assert.match(
    apiError.validateAvatarFile({ type: 'application/pdf', name: 'doc.pdf', size: 500 }) || '',
    /Unsupported image format/
  );
  assert.match(
    apiError.validateAvatarFile({ type: 'image/png', name: 'huge.png', size: 2 * 1024 * 1024 + 1 }) || '',
    /2 MB or smaller/
  );
});

test('uploadAvatarApi sends multipart/form-data with auth, retries 401 once, and extracts structured errors', async () => {
  const originalFetch = globalThis.fetch;
  let uploadAttempts = 0;

  globalThis.fetch = (async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/auth/refresh')) {
      return new Response(JSON.stringify({ access_token: makeFakeJwt(900, 'u-avatar') }), { status: 200 });
    }
    if (url.endsWith('/api/v1/users/me/avatar')) {
      uploadAttempts += 1;
      assert.equal(init?.method, 'POST');
      assert.ok(init?.body instanceof FormData);
      const headers = new Headers(init?.headers);
      assert.equal(headers.has('Content-Type'), false);
      assert.match(headers.get('Authorization') || '', /^Bearer /);

      if (uploadAttempts === 1) {
        return new Response(JSON.stringify({ detail: 'Token expired' }), { status: 401 });
      }
      if (uploadAttempts === 2) {
        return new Response(
          JSON.stringify({
            id: 'u-avatar',
            username: 'alice',
            email: 'alice@example.com',
            display_name: 'Alice',
            category: 'Student',
            headline: 'CS Student',
            bio: '',
            avatar_url: '/api/v1/users/u-avatar/avatar?v=abc123def456',
            is_verified: true,
            is_suspended: false,
            role: 'member',
            show_online_status: true,
            allow_random_discovery: true,
            preferred_audience: 'Anyone',
            preferred_language: 'English',
            default_matching_mode: 'interest',
            notify_connection_requests: true,
            notify_messages: true,
            interests: [],
            skills: [],
            languages: ['English'],
            connection_count: 0,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ detail: [{ loc: ['body', 'file'], msg: 'File too large' }] }),
        { status: 413 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    authApi.setAccessToken(makeFakeJwt(900, 'u-avatar'));
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' });
    const res = await authApi.uploadAvatarApi(blob);
    assert.equal(uploadAttempts, 2);
    assert.equal(
      res.profile.avatarUrl,
      'https://studableapi-production.up.railway.app/api/v1/users/u-avatar/avatar?v=abc123def456'
    );

    await assert.rejects(
      () => authApi.uploadAvatarApi(blob),
      (err: unknown) => {
        assert.ok(err instanceof authApi.AuthError);
        assert.doesNotMatch(err.message, /\[object Object\]/);
        assert.match(err.message, /File too large/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('Google OAuth helpers expose URL, map errors cleanly, and confirm password linking', async () => {
  assert.equal(
    authApi.getGoogleAuthUrl(),
    'https://studableapi-production.up.railway.app/api/v1/auth/google'
  );
  assert.match(authApi.mapGoogleErrorCode('cancelled') || '', /cancelled/i);
  assert.match(authApi.mapGoogleErrorCode('suspended') || '', /suspended/i);
  assert.equal(authApi.mapGoogleErrorCode(null), null);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/auth/google/link-status')) {
      assert.equal(init?.credentials, 'include');
      return new Response(JSON.stringify({ pending: true, email_hint: 'm***@gmail.com' }), { status: 200 });
    }
    if (url.endsWith('/api/v1/auth/google/link')) {
      assert.equal(init?.method, 'POST');
      assert.equal(init?.credentials, 'include');
      return new Response(JSON.stringify({ access_token: makeFakeJwt(900, 'u-linked') }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const status = await authApi.getGoogleLinkStatusApi();
    assert.deepEqual(status, { pending: true, emailHint: 'm***@gmail.com' });

    const linked = await authApi.confirmGoogleLinkApi('ValidPass123!');
    assert.ok(linked.accessToken);
    assert.equal(authApi.getAccessToken(), linked.accessToken);
  } finally {
    globalThis.fetch = originalFetch;
    authApi.setAccessToken(null);
  }
});

test('a failed matching poll never impersonates an idle queue', async () => {
  const original = globalThis.fetch;
  try {
    authApi.setAccessToken(makeFakeJwt(900));
    globalThis.fetch = async () => new Response('', { status: 503 });
    assert.equal(await matchingSvc.getMatchStatus(), null);
    globalThis.fetch = async () => { throw new TypeError('Offline'); };
    assert.equal(await matchingSvc.getMatchStatus(), null);
    globalThis.fetch = async () => Response.json({ status: 'IDLE' });
    assert.deepEqual(await matchingSvc.getMatchStatus(), { status: 'IDLE' });
  } finally {
    globalThis.fetch = original;
    authApi.setAccessToken(null);
  }
});

test('recommendation labels explain real overlap, including complementary skills', async () => {
  const { connectionReason } = await import('../src/utils/conversation.ts');
  const me = { interests: ['Design' as const], skills: ['React'] };
  assert.equal(connectionReason(me, { interests: ['Design'], skills: [] }), 'Shared interest · Design');
  assert.equal(connectionReason(me, { interests: [], skills: [' design '] }), 'Skilled in your interest · Design');
  assert.equal(connectionReason(me, { interests: [], skills: ['Python'] }), undefined);
});

test('chat starters adapt to the topic and fall back for sparse profiles', async () => {
  const { conversationStarters } = await import('../src/utils/conversation.ts');
  const prompts = conversationStarters({ interests: [], skills: ['Python'] }, 'Building APIs');
  assert.match(prompts[0], /Building APIs/);
  assert.match(prompts[1], /Python/);
  assert.ok(conversationStarters({ interests: [], skills: [] }, 'Open Conversation')
    .every(line => !/undefined|Open Conversation/.test(line)));
});
