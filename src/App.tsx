/**
 * Studable — Root Application
 *
 * Authentication & Session Management:
 * - On mount, verifies session via refreshApi() + GET /api/v1/auth/me.
 * - All private routes require a verified session and redirect to /login otherwise.
 * - Protected routes never render before session verification finishes.
 * - Real-time WebSockets (presence, matching, messaging) connect after authentication
 *   using short-lived single-use tickets and auto-reconnect on transient drops.
 * - Conversations & messages are keyed by their real PostgreSQL conversation UUID.
 */

import { lazy, Suspense, useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { AppShell, AppRoute } from './components/layout/AppShell';
import { StudableLogo } from './components/brand/StudableLogo';
import {
  AppNotification,
  AudiencePreference,
  ChatMessage,
  ConnectionRecord,
  ConversationMode,
  OwnAccountSettings,
  UserProfile,
} from './types/domain';
import type { Goal, PlanSeed } from './services/plans';
import { LandingPage } from './pages/LandingPage';
import type { AutoSearchRequest, LobbyMatchPrefs } from './pages/ConnectLobbyPage';
import type { ActiveCallInfo } from './pages/VideoCallPage';
import { StateView } from './components/ui/StateView';
import { BrowserRouter, useRouter } from './router/Router';
import { AdminGuard } from './router/AdminGuard';

const AuthOnboardingPage = lazy(() =>
  import('./pages/AuthOnboardingPage').then((m) => ({ default: m.AuthOnboardingPage }))
);
const PlansPage = lazy(() => import('./pages/PlansPage'));
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const DiscoverPage = lazy(() =>
  import('./pages/DiscoverPage').then((m) => ({ default: m.DiscoverPage }))
);
const ConnectLobbyPage = lazy(() =>
  import('./pages/ConnectLobbyPage').then((m) => ({ default: m.ConnectLobbyPage }))
);
const VideoCallPage = lazy(() =>
  import('./pages/VideoCallPage').then((m) => ({ default: m.VideoCallPage }))
);
const ChatPage = lazy(() =>
  import('./pages/ChatPage').then((m) => ({ default: m.ChatPage }))
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage }))
);
const ConnectionsPage = lazy(() =>
  import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage }))
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const AdminDashboardPage = lazy(() =>
  import('./pages/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage }))
);
import {
  AuthError,
  getAccessToken,
  getMeFullApi,
  logoutApi,
  onSessionExpired,
  refreshApi,
  updateProfileApi,
  uploadAvatarApi,
} from './services/authApi';
import { getLiveOnlineCount, presenceWs } from './services/presenceService';
import { matchingWs } from './services/matchingService';
import { signalingService } from './services/signalingService';
import { getWebRTCConfig, WebRTCConfig } from './services/webrtcApi';
import {
  blockUserApi,
  endConversationApi,
  formatMessageTimestamp,
  getConversationMessagesApi,
  getConversationsApi,
  markConversationReadApi,
  messagingWs,
  reportUserApi,
  sendMessageApi,
  unblockUserApi,
} from './services/messagingService';
import {
  acceptConnectionApi,
  getBlockedUsersApi,
  getConnectionsApi,
  getNotificationsApi,
  pollNotificationsApi,
  markAllNotificationsReadApi,
  markNotificationReadApi,
  openConnectionChatApi,
  rejectConnectionApi,
  removeConnectionApi,
  requestConnectionApi,
} from './services/connectionService';

// ── Types ─────────────────────────────────────────────────────────────────────

type AuthStatus = 'pending' | 'authenticated' | 'unauthenticated' | 'network_error';

const PRIVATE_ROUTES: AppRoute[] = [
  'dashboard',
  'discover',
  'connect',
  'connections',
  'messages',
  'notifications',
  'plans',
  'profile',
  'settings',
];

const VALID_APP_ROUTES: AppRoute[] = [...PRIVATE_ROUTES];

function generateClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Reconcile incoming or server-fetched messages with local optimistic state.
 * Matches by server `id` OR `clientMessageId` so no duplicates appear.
 */
function upsertMessage(existing: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const byIdIdx = existing.findIndex((m) => m.id === incoming.id);
  if (byIdIdx >= 0) {
    const next = [...existing];
    next[byIdIdx] = { ...next[byIdIdx], ...incoming };
    return next;
  }

  if (incoming.clientMessageId) {
    const byClientIdx = existing.findIndex(
      (m) =>
        m.clientMessageId === incoming.clientMessageId ||
        m.id === incoming.clientMessageId
    );
    if (byClientIdx >= 0) {
      const next = [...existing];
      next[byClientIdx] = incoming;
      return next;
    }
  }

  return [...existing, incoming];
}

function mergeMessageHistory(
  existing: ChatMessage[],
  serverMessages: ChatMessage[]
): ChatMessage[] {
  let merged = [...serverMessages];
  // Preserve any pending/failed local optimistic messages not yet on server
  for (const localMsg of existing) {
    if (localMsg.status === 'sending' || localMsg.status === 'failed') {
      const alreadyPresent = merged.some((s) => s.id === localMsg.id);
      if (!alreadyPresent) {
        merged.push(localMsg);
      }
    }
  }
  return merged;
}

// ── Helpers / Guards ──────────────────────────────────────────────────────────

function AuthLoadingScreen() {
  return (
    <div className="min-h-screen bg-[var(--editorial-bg)] flex flex-col justify-center items-center gap-4 text-[var(--editorial-ink)] font-inter">
      <StudableLogo variant="symbol" size="md" />
      <div className="flex items-center gap-2.5 text-xs font-swiss text-[var(--editorial-ink-muted)]">
        <span className="h-3.5 w-3.5 rounded-full border-2 border-[var(--editorial-cobalt)] border-t-transparent animate-spin" />
        <span>Verifying session…</span>
      </div>
    </div>
  );
}

function Redirect({ to, replace = true }: { to: string; replace?: boolean }) {
  const { navigate } = useRouter();
  useEffect(() => {
    navigate(to, { replace });
  }, [navigate, to, replace]);
  return <AuthLoadingScreen />;
}

// ── Main App Routes ───────────────────────────────────────────────────────────

function AppRoutes() {
  const { pathname, searchParams, navigate } = useRouter();

  // ── Auth state ─────────────────────────────────────────────────────────────
  const [authStatus, setAuthStatus] = useState<AuthStatus>('pending');
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [accountSettings, setAccountSettings] = useState<OwnAccountSettings>({
    email: '',
    preferredAudience: 'Anyone',
    preferredLanguage: 'English',
    preferredTopics: [],
    defaultMatchingMode: 'interest',
    allowRandomDiscovery: true,
    showOnlineStatus: true,
    notifyConnectionRequests: true,
    notifyMessages: true,
  });

  // ── Messaging & Conversation State (keyed by real conversation UUID) ───────
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeChatPeer, setActiveChatPeer] = useState<UserProfile | null>(null);
  const [activeChatTopic, setActiveChatTopic] = useState('');
  const [messagesByConversation, setMessagesByConversation] = useState<
    Record<string, ChatMessage[]>
  >({});
  const [typingByConversation, setTypingByConversation] = useState<
    Record<string, boolean>
  >({});
  const [endedConversations, setEndedConversations] = useState<Record<string, boolean>>({});
  const [liveOnlineCount, setLiveOnlineCount] = useState<number | null>(null);
  const [webrtcConfig, setWebrtcConfig] = useState<WebRTCConfig | null>(null);
  const [webrtcConfigLoading, setWebrtcConfigLoading] = useState<boolean>(true);
  const [activeCall, setActiveCall] = useState<ActiveCallInfo | null>(null);
  const [lastMatchPrefs, setLastMatchPrefs] = useState<LobbyMatchPrefs | null>(null);
  const [autoSearchRequest, setAutoSearchRequest] = useState<AutoSearchRequest | null>(null);

  // ── Navigation, Connections & Notification State ───────────────────────────
  const [planSeed, setPlanSeed] = useState<PlanSeed>({});
  const [lobbyGoal, setLobbyGoal] = useState<Goal>('open');
  const [lobbyAudience, setLobbyAudience] = useState<AudiencePreference>('Anyone');
  const [lobbyTopic, setLobbyTopic] = useState('');
  const [inspectedPeer, setInspectedPeer] = useState<UserProfile | null>(null);
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<UserProfile[]>([]);
  const [authErrorMessage, setAuthErrorMessage] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    kind: 'error' | 'success';
    text: string;
  } | null>(null);

  // Refs for real-time WebSocket event handlers (prevents stale closures)
  const currentUserRef = useRef<UserProfile | null>(null);
  currentUserRef.current = currentUser;
  const activeConversationIdRef = useRef<string | null>(null);
  activeConversationIdRef.current = activeConversationId;
  const pathnameRef = useRef<string>(pathname);
  pathnameRef.current = pathname;
  const webrtcConfigRef = useRef<WebRTCConfig | null>(null);
  webrtcConfigRef.current = webrtcConfig;

  useEffect(() => {
    if (!actionBanner) return;
    const t = setTimeout(() => setActionBanner(null), 4000);
    return () => clearTimeout(t);
  }, [actionBanner]);

  // ── WebSocket lifecycle helpers ────────────────────────────────────────────

  const refreshWebRTCConfig = useCallback(async () => {
    setWebrtcConfigLoading(true);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const cfg = await getWebRTCConfig();
        setWebrtcConfig(cfg);
        webrtcConfigRef.current = cfg;
        if (cfg.video_calling_enabled && getAccessToken()) {
          void signalingService.connect();
        }
        setWebrtcConfigLoading(false);
        return cfg;
      } catch {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
    setWebrtcConfigLoading(false);
    return null;
  }, []);

  const connectRealTimeServices = useCallback(() => {
    presenceWs.connect();
    matchingWs.connect();
    messagingWs.connect();
    if (webrtcConfigRef.current?.video_calling_enabled) {
      void signalingService.connect();
    }
  }, []);

  const disconnectRealTimeServices = useCallback(() => {
    presenceWs.disconnect();
    matchingWs.disconnect();
    messagingWs.disconnect();
    signalingService.disconnect();
  }, []);

  const syncConversationMessages = useCallback(async (conversationId: string) => {
    if (!conversationId) return;
    const msgs = await getConversationMessagesApi(conversationId);
    setMessagesByConversation((prev) => ({
      ...prev,
      [conversationId]: mergeMessageHistory(prev[conversationId] ?? [], msgs),
    }));
  }, []);

  const refreshSocialState = useCallback(async () => {
    const [conns, notifs, blocked] = await Promise.all([
      getConnectionsApi(),
      getNotificationsApi(),
      getBlockedUsersApi(),
    ]);
    setConnections(conns);
    setNotifications(notifs);
    setBlockedUsers(blocked);
  }, []);

  const hydrateUser = useCallback(
    async (profile: UserProfile, settings?: OwnAccountSettings) => {
      setCurrentUser(profile);
      currentUserRef.current = profile;
      if (settings) {
        setAccountSettings(settings);
      }
      setAuthStatus('authenticated');
      setAuthErrorMessage(null);
      if (profile.onboardingCompleted === false) {
        return;
      }
      connectRealTimeServices();
      if (!webrtcConfigRef.current) {
        void refreshWebRTCConfig();
      }

      getLiveOnlineCount().then((count) => {
        if (count !== null) setLiveOnlineCount(count);
      });

      // Restore active conversation, connections, notifications, and blocks from PostgreSQL
      const [convs, conns, notifs, blocked] = await Promise.all([
        getConversationsApi(),
        getConnectionsApi(),
        getNotificationsApi(),
        getBlockedUsersApi(),
      ]);
      if (currentUserRef.current?.id !== profile.id) return;
      setConnections(conns);
      setNotifications(notifs);
      setBlockedUsers(blocked);

      const activeConv = convs.find((c) => c.status === 'active');

      if (activeConv && !activeConversationIdRef.current) {
        setActiveConversationId(activeConv.id);
        activeConversationIdRef.current = activeConv.id;
        setActiveChatTopic(activeConv.topic || 'Matched Conversation');
        setEndedConversations((prev) => ({ ...prev, [activeConv.id]: false }));
        if (activeConv.peer) {
          setActiveChatPeer(activeConv.peer);
        }
        await syncConversationMessages(activeConv.id);
      }
    },
    [connectRealTimeServices, refreshWebRTCConfig, syncConversationMessages]
  );

  const clearAuthState = useCallback(() => {
    disconnectRealTimeServices();
    setCurrentUser(null);
    currentUserRef.current = null;
    setAuthStatus('unauthenticated');
    setAuthErrorMessage(null);
    setMessagesByConversation({});
    setTypingByConversation({});
    setEndedConversations({});
    setActiveConversationId(null);
    activeConversationIdRef.current = null;
    setActiveChatPeer(null);
    setActiveCall(null);
    setAutoSearchRequest(null);
    setLobbyTopic('');
    setLobbyAudience('Anyone');
    setPlanSeed({});
    setLobbyGoal('open');
    setLiveOnlineCount(null);
    setConnections([]);
    setNotifications([]);
    setBlockedUsers([]);
    setInspectedPeer(null);
    setActionBanner(null);
  }, [disconnectRealTimeServices]);

  const restoreSession = useCallback(async () => {
    setAuthStatus('pending');
    setAuthErrorMessage(null);
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await refreshApi(); // single-flight cookie rotation -> sets in-memory access token
        const { profile, settings } = await getMeFullApi();
        await hydrateUser(profile, settings);
        return;
      } catch (err) {
        const isDefinitiveAuthRejection =
          err instanceof AuthError && (err.status === 401 || err.status === 403);
        if (isDefinitiveAuthRejection) {
          setCurrentUser(null);
          currentUserRef.current = null;
          setAuthStatus('unauthenticated');
          return;
        }
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
          continue;
        }
        setAuthErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to reach BeyondPeer authentication servers.'
        );
        setAuthStatus('network_error');
        return;
      }
    }
  }, [hydrateUser]);

  // ── Session restore + Global WS Subscriptions on Mount ────────────────────
  useEffect(() => {
    let mounted = true;

    restoreSession();
    void refreshWebRTCConfig();

    const unsubSessionExpired = onSessionExpired(() => {
      if (mounted) {
        clearAuthState();
      }
    });

    const pollInterval = setInterval(() => {
      const owner = currentUserRef.current?.id;
      if (owner && !document.hidden && getAccessToken()) {
        pollNotificationsApi().then((rows) => {
          if (rows && mounted && currentUserRef.current?.id === owner) setNotifications(rows);
        });
      }
      if (getAccessToken()) {
        getLiveOnlineCount().then((count) => {
          if (mounted && count !== null) setLiveOnlineCount(count);
        });
      }
    }, 30_000);

    // Real-time messaging WebSocket event handler
    const unsubMessaging = messagingWs.subscribe((evt) => {
      if (!mounted) return;

      if (evt.type === 'message.new' && evt.message) {
        const m = evt.message;
        const convId = evt.conversation_id || m.conversation_id;
        if (!convId) return;

        const chatMsg: ChatMessage = {
          id: m.id,
          conversationId: convId,
          senderId: m.sender_id || '',
          content: m.content,
          createdAt: formatMessageTimestamp(m.created_at),
          status: m.status || 'sent',
          clientMessageId: m.client_message_id,
        };

        setMessagesByConversation((prev) => ({
          ...prev,
          [convId]: upsertMessage(prev[convId] ?? [], chatMsg),
        }));

        // Clear typing indicator when peer sends a message
        if (m.sender_id !== currentUserRef.current?.id) {
          setTypingByConversation((prev) => ({ ...prev, [convId]: false }));
          // Acknowledge delivery & mark read if currently viewing this conversation
          messagingWs.markDelivered(convId, m.id);
          const onMessagesRoute =
            pathnameRef.current.replace(/^\//, '').toLowerCase() === 'messages';
          if (onMessagesRoute && activeConversationIdRef.current === convId) {
            messagingWs.markRead(convId);
          }
        }
      } else if (evt.type === 'message.sent' && evt.message) {
        const m = evt.message;
        const convId = evt.conversation_id || m.conversation_id;
        if (!convId) return;

        const ackMsg: ChatMessage = {
          id: m.id,
          conversationId: convId,
          senderId: m.sender_id || currentUserRef.current?.id || '',
          content: m.content,
          createdAt: formatMessageTimestamp(m.created_at),
          status: m.status || 'sent',
          clientMessageId: evt.client_message_id || m.client_message_id,
        };

        setMessagesByConversation((prev) => ({
          ...prev,
          [convId]: upsertMessage(prev[convId] ?? [], ackMsg),
        }));
      } else if (evt.type === 'message.delivered' && evt.conversation_id && evt.message_id) {
        const convId = evt.conversation_id;
        setMessagesByConversation((prev) => ({
          ...prev,
          [convId]: (prev[convId] ?? []).map((m) =>
            m.id === evt.message_id && m.status === 'sent'
              ? { ...m, status: 'delivered' }
              : m
          ),
        }));
      } else if (evt.type === 'message.read' && evt.conversation_id) {
        const convId = evt.conversation_id;
        const readerId = evt.reader_id;
        setMessagesByConversation((prev) => ({
          ...prev,
          [convId]: (prev[convId] ?? []).map((m) =>
            m.senderId !== readerId && m.status !== 'failed' && m.status !== 'sending'
              ? { ...m, status: 'read' }
              : m
          ),
        }));
      } else if (
        (evt.type === 'typing.start' || evt.type === 'typing.stop') &&
        evt.conversation_id
      ) {
        if (evt.user_id !== currentUserRef.current?.id) {
          setTypingByConversation((prev) => ({
            ...prev,
            [evt.conversation_id]: evt.type === 'typing.start',
          }));
        }
      } else if (evt.type === 'conversation.ended' && evt.conversation_id) {
        setEndedConversations((prev) => ({ ...prev, [evt.conversation_id]: true }));
        setTypingByConversation((prev) => ({ ...prev, [evt.conversation_id]: false }));
      } else if (
        evt.type === 'error' &&
        evt.code === 'SEND_FAILED' &&
        evt.conversation_id &&
        evt.client_message_id
      ) {
        const convId = evt.conversation_id;
        setMessagesByConversation((prev) => ({
          ...prev,
          [convId]: (prev[convId] ?? []).map((m) =>
            m.clientMessageId === evt.client_message_id ||
            m.id === evt.client_message_id
              ? { ...m, status: 'failed' }
              : m
          ),
        }));
      } else if (evt.type === 'auth.session_revoked') {
        clearAuthState();
      } else if (
        evt.type === 'connection.requested' ||
        evt.type === 'connection.accepted' ||
        evt.type === 'connection.removed' ||
        evt.type === 'notification.new'
      ) {
        refreshSocialState();
        if (evt.type === 'connection.accepted' || evt.type === 'connection.removed') {
          getMeFullApi()
            .then(({ profile }) => {
              if (mounted) {
                setCurrentUser(profile);
                currentUserRef.current = profile;
              }
            })
            .catch(() => {});
        }
      }
    });

    // Re-sync messages on WebSocket reconnect
    const unsubMsgConn = messagingWs.onConnectionChange((connected) => {
      if (mounted && connected) {
        if (activeConversationIdRef.current) {
          syncConversationMessages(activeConversationIdRef.current);
        }
        refreshSocialState();
      }
    });

    return () => {
      mounted = false;
      clearInterval(pollInterval);
      unsubSessionExpired();
      unsubMessaging();
      unsubMsgConn();
      disconnectRealTimeServices();
    };
  }, [
    clearAuthState,
    disconnectRealTimeServices,
    refreshSocialState,
    refreshWebRTCConfig,
    restoreSession,
    syncConversationMessages,
  ]);

  // Sync messages & mark read whenever opening /messages on an active conversation,
  // and ensure WebRTC config is loaded when entering /connect.
  useEffect(() => {
    const seg = pathname.replace(/^\//, '').toLowerCase();
    if (seg === 'connect' && authStatus === 'authenticated' && !webrtcConfigRef.current) {
      void refreshWebRTCConfig();
    }
    if (seg === 'messages' && activeConversationId && authStatus === 'authenticated') {
      syncConversationMessages(activeConversationId);
      if (!messagingWs.markRead(activeConversationId)) {
        markConversationReadApi(activeConversationId);
      }
    }
  }, [pathname, activeConversationId, authStatus, refreshWebRTCConfig, syncConversationMessages]);

  // ── Logout ────────────────────────────────────────────────────────────────
  const handleLogout = useCallback(async () => {
    disconnectRealTimeServices();
    await logoutApi().catch(() => {});
    clearAuthState();
    navigate('/', { replace: true });
  }, [clearAuthState, disconnectRealTimeServices, navigate]);

  // ── Computed route ─────────────────────────────────────────────────────────
  const currentRouteName = useMemo<AppRoute | null>(() => {
    const segment = pathname.replace(/^\//, '').toLowerCase();
    if (VALID_APP_ROUTES.includes(segment as AppRoute)) {
      return segment as AppRoute;
    }
    return null;
  }, [pathname]);

  // ── Navigation & Action helpers ────────────────────────────────────────────
  const openPlans = (seed: PlanSeed = {}) => {
    setPlanSeed(seed);
    navigate(seed.inbox ? '/plans?view=upcoming' : '/plans');
  };

  const openLobbyWith = (audience: AudiencePreference, topic?: string, goal: Goal = 'open') => {
    setAutoSearchRequest(null);
    setLobbyGoal(goal);
    setLobbyAudience(audience);
    setLobbyTopic(topic ?? '');
    navigate('/connect');
  };

  // The /messages effect loads history and sends the read receipt once.
  function selectConversation(peer: UserProfile, topic: string, id: string, ended?: boolean) {
    setActiveConversationId(id);
    activeConversationIdRef.current = id;
    setActiveChatPeer(peer);
    setActiveChatTopic(topic);
    if (ended !== undefined) setEndedConversations(prev => ({ ...prev, [id]: ended }));
  }

  const viewPeerProfile = (peer: UserProfile) => {
    setInspectedPeer(peer);
    navigate('/profile');
  };

  const handleEnterMatchedChat = useCallback(
    async (
      peer: UserProfile,
      topic: string,
      conversationId: string,
      conversationMode: ConversationMode = 'text_chat',
      prefs?: LobbyMatchPrefs
    ) => {
      setActiveConversationId(conversationId);
      activeConversationIdRef.current = conversationId;
      setActiveChatPeer(peer);
      setActiveChatTopic(topic);
      setEndedConversations((prev) => ({ ...prev, [conversationId]: false }));
      setAutoSearchRequest(null);
      if (prefs) {
        setLastMatchPrefs(prefs);
      }

      if (conversationMode === 'audio_call' || conversationMode === 'video_call') {
        void signalingService.connect();
        setActiveCall({
          conversationId,
          peer,
          topic,
          mode: conversationMode,
          relayOnly: prefs?.relayOnly ?? Boolean(webrtcConfigRef.current?.turn_force_relay),
        });
        await syncConversationMessages(conversationId);
        return;
      }

      setActiveCall(null);
      navigate('/messages');
      await syncConversationMessages(conversationId);
      messagingWs.markRead(conversationId);
    },
    [navigate, syncConversationMessages]
  );

  const handleBlockUser = async (peer: UserProfile) => {
    const ok = await blockUserApi(peer.id);
    if (!ok) {
      setActionBanner({ kind: 'error', text: `Could not block ${peer.displayName}.` });
      return;
    }
    setBlockedUsers((prev) =>
      prev.some((u) => u.id === peer.id) ? prev : [...prev, peer]
    );
    setConnections((prev) => prev.filter((c) => c.user.id !== peer.id));
    if (activeChatPeer?.id === peer.id || activeCall?.peer.id === peer.id) {
      if (activeConversationId) {
        setEndedConversations((prev) => ({ ...prev, [activeConversationId]: true }));
      }
      setActiveCall(null);
      setActiveChatPeer(null);
      setActiveConversationId(null);
      navigate('/connect');
    }
    setActionBanner({ kind: 'success', text: `${peer.displayName} has been blocked.` });
  };

  const handleUnblockUser = async (userId: string) => {
    const ok = await unblockUserApi(userId);
    if (!ok) {
      setActionBanner({ kind: 'error', text: 'Failed to unblock user.' });
      return;
    }
    setBlockedUsers((prev) => prev.filter((u) => u.id !== userId));
    setActionBanner({ kind: 'success', text: 'User unblocked.' });
  };

  const handleReportUser = async (peer: UserProfile, reason: string, details = '') => {
    const ok = await reportUserApi(
      peer.id,
      reason,
      details,
      activeConversationId || undefined
    );
    setActionBanner(
      ok
        ? { kind: 'success', text: 'Report submitted to BeyondPeer safety review.' }
        : { kind: 'error', text: 'Could not submit report. Please try again.' }
    );
  };

  const handleRequestConnection = async (peer: UserProfile, sharedTopic?: string) => {
    try {
      const record = await requestConnectionApi(peer.id, sharedTopic);
      setConnections((prev) => {
        const filtered = prev.filter((c) => c.user.id !== peer.id);
        return [record, ...filtered];
      });
      if (record.status === 'accepted') {
        getMeFullApi()
          .then(({ profile }) => {
            setCurrentUser(profile);
            currentUserRef.current = profile;
          })
          .catch(() => {});
        setActionBanner({
          kind: 'success',
          text: `You and ${peer.displayName} are now connected!`,
        });
      } else {
        setActionBanner({
          kind: 'success',
          text: `Connection request sent to ${peer.displayName}.`,
        });
      }
    } catch (err) {
      setActionBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to send connection request.',
      });
    }
  };

  const handleAcceptConnection = async (connectionId: string) => {
    try {
      const updated = await acceptConnectionApi(connectionId);
      setConnections((prev) =>
        prev.map((c) => (c.id === connectionId ? updated : c))
      );
      getMeFullApi()
        .then(({ profile }) => {
          setCurrentUser(profile);
          currentUserRef.current = profile;
        })
        .catch(() => {});
      getNotificationsApi().then(setNotifications);
      setActionBanner({
        kind: 'success',
        text: `Connected with ${updated.user.displayName}.`,
      });
    } catch (err) {
      setActionBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to accept connection.',
      });
    }
  };

  const handleRejectOrRemoveConnection = async (connectionId: string) => {
    const target = connections.find((c) => c.id === connectionId);
    const ok =
      target?.status === 'pending_incoming'
        ? await rejectConnectionApi(connectionId)
        : await removeConnectionApi(connectionId);
    if (!ok) {
      setActionBanner({ kind: 'error', text: 'Could not update connection.' });
      return;
    }
    setConnections((prev) => prev.filter((c) => c.id !== connectionId));
    getMeFullApi()
      .then(({ profile }) => {
        setCurrentUser(profile);
        currentUserRef.current = profile;
      })
      .catch(() => {});
  };

  const handleOpenConnectionChat = async (peer: UserProfile) => {
    const conv = await openConnectionChatApi(peer.id);
    if (!conv) {
      setActionBanner({
        kind: 'error',
        text: `Could not open chat with ${peer.displayName}.`,
      });
      return;
    }
    await handleEnterMatchedChat(
      conv.peer || peer,
      conv.topic || 'Direct Connection',
      conv.id
    );
  };

  const handleSkipToLobby = async () => {
    const convId = activeConversationId;
    if (convId && !endedConversations[convId]) {
      setEndedConversations((prev) => ({ ...prev, [convId]: true }));
      await endConversationApi(convId).catch(() => {});
    }
    setActiveConversationId(null);
    activeConversationIdRef.current = null;
    setActiveChatPeer(null);
    navigate('/connect');
  };

  const handleMarkAllNotificationsRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    await markAllNotificationsReadApi();
  };

  const handleOpenNotification = async (notification: AppNotification) => {
    if (!notification.read) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === notification.id ? { ...n, read: true } : n))
      );
      markNotificationReadApi(notification.id);
    }
    if (
      notification.type === 'connection_request' ||
      notification.type === 'connection_accepted'
    ) {
      navigate('/connections');
      return;
    }
    if (notification.type === 'chat_plan') {
      openPlans({ inbox: true });
      return;
    }
    if (notification.type === 'new_message') {
      if (notification.relatedUserId) {
        const acceptedConn = connections.find(
          (c) => c.user.id === notification.relatedUserId && c.status === 'accepted'
        );
        if (acceptedConn) {
          await handleOpenConnectionChat(acceptedConn.user);
          return;
        }
      }
      navigate('/messages');
    }
  };

  const handleSendMessage = async (
    _peerId: string,
    content: string,
    retryClientMsgId?: string
  ) => {
    const convId = activeConversationIdRef.current;
    const uid = currentUserRef.current?.id;
    if (!convId || !uid) return;

    const clientMsgId = retryClientMsgId || generateClientMessageId();

    const optimisticMsg: ChatMessage = {
      id: clientMsgId,
      conversationId: convId,
      senderId: uid,
      content,
      createdAt: formatMessageTimestamp(),
      status: 'sending',
      clientMessageId: clientMsgId,
    };

    setMessagesByConversation((prev) => ({
      ...prev,
      [convId]: upsertMessage(prev[convId] ?? [], optimisticMsg),
    }));

    // Primary transport: WebSocket; Fallback: REST API when WS isn't open
    const sentOverWs = messagingWs.sendMessage(convId, content, clientMsgId);
    if (!sentOverWs) {
      // Ensure WS starts reconnecting for subsequent messages
      messagingWs.connect();
      const persisted = await sendMessageApi(convId, content, clientMsgId);
      setMessagesByConversation((prev) => ({
        ...prev,
        [convId]: persisted
          ? upsertMessage(prev[convId] ?? [], persisted)
          : (prev[convId] ?? []).map((m) =>
              m.clientMessageId === clientMsgId ? { ...m, status: 'failed' } : m
            ),
      }));
    }
  };

  const handleTypingChange = useCallback((isTyping: boolean) => {
    const convId = activeConversationIdRef.current;
    if (convId) {
      messagingWs.sendTyping(convId, isTyping);
    }
  }, []);

  // The public page can render during session recovery. Protected routes still wait.
  if (pathname === '/' || pathname === '/home') {
    const signedIn = authStatus === 'authenticated';
    return (
      <LandingPage
        signedIn={signedIn}
        onStartConnecting={() => navigate(signedIn ? '/dashboard' : '/register')}
        onLogin={() => navigate('/login')}
      />
    );
  }

  if (authStatus === 'pending') return <AuthLoadingScreen />;

  // ── 3. Auth & Onboarding Route ─────────────────────────────────────────────
  if (
    authStatus === 'authenticated' &&
    currentUser &&
    currentUser.onboardingCompleted === false
  ) {
    return (
      <AuthOnboardingPage
        initialStage="onboarding"
        initialProfile={currentUser}
        initialEmail={accountSettings.email}
        onBackToLanding={() => navigate('/')}
        onComplete={async (profile, email, settings) => {
          const nextSettings: OwnAccountSettings = settings ?? {
            ...accountSettings,
            email,
          };
          await hydrateUser(profile, nextSettings);
          navigate('/dashboard', { replace: true });
        }}
      />
    );
  }

  if (pathname === '/onboarding') {
    if (authStatus !== 'authenticated' || !currentUser) {
      return <Redirect to="/login" replace />;
    }
    return <Redirect to="/dashboard" replace />;
  }

  if (pathname === '/auth' || pathname === '/login' || pathname === '/register') {
    if (authStatus === 'authenticated') {
      return <Redirect to="/dashboard" replace />;
    }
    const isLogin = pathname === '/login' || searchParams.get('mode') === 'login';
    return (
      <AuthOnboardingPage
        initialMode={isLogin ? 'login' : 'register'}
        onBackToLanding={() => navigate('/')}
        onComplete={async (profile, email, settings) => {
          const nextSettings: OwnAccountSettings = settings ?? {
            ...accountSettings,
            email,
          };
          await hydrateUser(profile, nextSettings);
          navigate(profile.onboardingCompleted === false ? '/onboarding' : '/dashboard', {
            replace: true,
          });
        }}
      />
    );
  }

  // ── 4. Admin Route ────────────────────────────────────────────────────────
  if (pathname === '/admin') {
    if (authStatus === 'network_error') {
      return (
        <div className="min-h-screen bg-[var(--bg-canvas)] flex flex-col justify-center items-center px-4 py-12 text-[var(--text-primary)]">
          <StateView
            kind="error"
            title="Connection Interrupted"
            description={
              authErrorMessage ||
              'Unable to reach BeyondPeer servers right now. Your session was not cleared.'
            }
            actionLabel="Retry Session Check"
            onAction={restoreSession}
          />
        </div>
      );
    }
    if (authStatus !== 'authenticated' || !currentUser) {
      return <Redirect to="/login" replace />;
    }
    return (
      <AdminGuard currentUser={currentUser} onNavigateHome={() => navigate('/')}>
        <AdminDashboardPage onExitAdmin={() => navigate('/')} />
      </AdminGuard>
    );
  }

  // ── 5. Protected In-App Routes ─────────────────────────────────────────────
  if (currentRouteName) {
    if (authStatus === 'network_error') {
      return (
        <div className="min-h-screen bg-[var(--bg-canvas)] flex flex-col justify-center items-center px-4 py-12 text-[var(--text-primary)]">
          <StateView
            kind="error"
            title="Connection Interrupted"
            description={
              authErrorMessage ||
              'Unable to reach BeyondPeer servers right now. Your session was not cleared.'
            }
            actionLabel="Retry Session Check"
            onAction={restoreSession}
          />
        </div>
      );
    }
    if (authStatus !== 'authenticated' || !currentUser) {
      return <Redirect to="/login" replace />;
    }

    const activeMessages = activeConversationId
      ? messagesByConversation[activeConversationId] ?? []
      : [];

    const activePeerConn = activeChatPeer
      ? connections.find((c) => c.user.id === activeChatPeer.id)
      : undefined;
    const isChatPeerConnected = activePeerConn?.status === 'accepted';
    const isChatPeerPending =
      activePeerConn?.status === 'pending_incoming' ||
      activePeerConn?.status === 'pending_outgoing';

    const viewedProfile = inspectedPeer ?? currentUser;
    const viewedPeerConn = connections.find((c) => c.user.id === viewedProfile.id);
    const isViewedPeerConnected = viewedPeerConn?.status === 'accepted';
    const isViewedPeerPending =
      viewedPeerConn?.status === 'pending_incoming' ||
      viewedPeerConn?.status === 'pending_outgoing';

    const unreadNotificationCount = notifications.filter((n) => !n.read).length;

    return (
      <AppShell
        activeRoute={currentRouteName}
        onNavigate={(next) => {
          if (next === 'plans' && currentRouteName !== 'plans') setPlanSeed({});
          if (next === 'connect' && currentRouteName !== 'connect') {
            setAutoSearchRequest(null);
            setLobbyGoal('open');
            setLobbyTopic('');
            setLobbyAudience(accountSettings.preferredAudience);
          }
          if (next === 'profile') setInspectedPeer(null);
          navigate(`/${next}`);
        }}
        currentUser={currentUser}
        unreadNotifications={unreadNotificationCount}
      >
        {actionBanner && (
          <div
            role="status"
            className={`mb-5 border px-4 py-2.5 text-xs font-swiss flex items-center justify-between gap-3 ${
              actionBanner.kind === 'error'
                ? 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
                : 'border-[var(--success-border)] bg-[var(--success-soft)] text-[var(--success)]'
            }`}
          >
            <span>{actionBanner.text}</span>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="opacity-75 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <Suspense
          fallback={
            <div className="py-12 text-center text-xs font-swiss text-[var(--editorial-ink-muted)]">
              Loading...
            </div>
          }
        >

        {currentRouteName === 'dashboard' && (
          <DashboardPage
            currentUser={currentUser}
            onResume={conversation => {
              if (!conversation.peer) return;
              selectConversation(conversation.peer, conversation.topic || 'Conversation',
                conversation.id, conversation.status === 'ended');
              navigate('/messages');
            }}
            recentConnections={connections.filter((c) => c.status === 'accepted')}
            onPlan={openPlans}
            onStartRandomConnect={() => openLobbyWith('Anyone')}
            onExploreInterests={(topic) => openLobbyWith('Anyone', topic)}
            onFindProfessionals={() => openLobbyWith('Professionals')}
            onViewProfile={viewPeerProfile}
          />
        )}

        {currentRouteName === 'discover' && (
          <DiscoverPage
            currentUser={currentUser}
            connections={connections}
            blockedUserIds={blockedUsers.map((u) => u.id)}
            liveOnlineCount={liveOnlineCount}
            onViewProfile={viewPeerProfile}
            onRequestConnection={(peer) => handleRequestConnection(peer)}
            onAcceptConnection={handleAcceptConnection}
            onOpenChat={handleOpenConnectionChat}
            onPlan={(peerId) => openPlans({ peerId })}
            onOpenConnectLobby={() => openLobbyWith(accountSettings.preferredAudience)}
          />
        )}

        {currentRouteName === 'plans' && (
          <PlansPage
            key={currentUser.id}
            seed={planSeed}
            onJoin={(peer, topic, id) => {
              selectConversation(peer, topic, id, false);
              navigate('/messages');
            }}
            onLive={(goal, topic) => openLobbyWith(accountSettings.preferredAudience, topic, goal)}
          />
        )}

        {currentRouteName === 'connect' && (
          <ConnectLobbyPage
            onPlan={openPlans}
            defaultGoal={lobbyGoal}
            defaultAudience={lobbyAudience}
            defaultTopic={lobbyTopic}
            defaultLanguage={accountSettings.preferredLanguage}
            defaultInterests={currentUser.interests}
            liveOnlineCount={liveOnlineCount}
            webrtcConfig={webrtcConfig}
            webrtcConfigLoading={webrtcConfigLoading}
            isAdultVerified={currentUser.isAdultVerified}
            isMinor={currentUser.isMinor}
            inActiveSession={Boolean(activeCall)}
            autoSearchRequest={autoSearchRequest}
            onEnterChat={handleEnterMatchedChat}
          />
        )}

        {activeCall && (
          <VideoCallPage
            callInfo={activeCall}
            currentUserId={currentUser.id}
            messages={messagesByConversation[activeCall.conversationId] ?? []}
            isTyping={Boolean(typingByConversation[activeCall.conversationId])}
            isConnected={connections.some(
              (c) => c.user.id === activeCall.peer.id && c.status === 'accepted'
            )}
            isConnectionPending={connections.some(
              (c) =>
                c.user.id === activeCall.peer.id &&
                (c.status === 'pending_incoming' || c.status === 'pending_outgoing')
            )}
            conversationEnded={Boolean(endedConversations[activeCall.conversationId])}
            hasTurn={Boolean(webrtcConfig?.has_turn)}
            onSendMessage={handleSendMessage}
            onRetryMessage={(failedMsg) =>
              handleSendMessage(
                activeCall.peer.id,
                failedMsg.content,
                failedMsg.clientMessageId || failedMsg.id
              )
            }
            onTypingChange={handleTypingChange}
            onRequestConnection={(peer) => handleRequestConnection(peer, activeCall.topic)}
            onBlockUser={handleBlockUser}
            onReportUser={handleReportUser}
            onEndCall={() => {
              const convId = activeCall.conversationId;
              setEndedConversations((prev) => ({ ...prev, [convId]: true }));
              endConversationApi(convId).catch(() => {});
              setAutoSearchRequest(null);
              setActiveCall(null);
              setActiveChatPeer(null);
              setActiveConversationId(null);
              activeConversationIdRef.current = null;
              navigate('/connect');
            }}
            onNextPerson={() => {
              const convId = activeCall.conversationId;
              const fallbackPrefs: LobbyMatchPrefs = lastMatchPrefs ?? {
                matchingMode: accountSettings.defaultMatchingMode || 'random',
                conversationMode: activeCall.mode,
                audience: lobbyAudience,
                language: accountSettings.preferredLanguage || 'English',
                interests: currentUser.interests,
                topic: activeCall.topic,
                relayOnly: Boolean(activeCall.relayOnly),
              };
              setEndedConversations((prev) => ({ ...prev, [convId]: true }));
              endConversationApi(convId).catch(() => {});
              setActiveCall(null);
              setActiveChatPeer(null);
              setActiveConversationId(null);
              activeConversationIdRef.current = null;
              setAutoSearchRequest({ ...fallbackPrefs, nonce: Date.now() });
              navigate('/connect');
            }}
          />
        )}

        {currentRouteName === 'messages' && (
          <ChatPage
            peer={activeChatPeer}
            topic={activeChatTopic}
            conversationId={activeConversationId}
            currentUserId={currentUser.id}
            initialMessages={activeMessages}
            connections={connections}
            isConnected={isChatPeerConnected}
            isConnectionPending={isChatPeerPending}
            isTyping={
              activeConversationId
                ? Boolean(typingByConversation[activeConversationId])
                : false
            }
            conversationEnded={
              activeConversationId
                ? Boolean(endedConversations[activeConversationId])
                : false
            }
            onSendMessage={handleSendMessage}
            onRetryMessage={(failedMsg) => {
              if (!activeChatPeer) return;
              handleSendMessage(
                activeChatPeer.id,
                failedMsg.content,
                failedMsg.clientMessageId || failedMsg.id
              );
            }}
            onLoadOlderMessages={async (convId, beforeMessageId) => {
              const older = await getConversationMessagesApi(convId, 50, beforeMessageId);
              if (older.length > 0) {
                setMessagesByConversation((prev) => {
                  const current = prev[convId] ?? [];
                  const seen = new Set(current.map((m) => m.id));
                  const uniqueOlder = older.filter((m) => !seen.has(m.id));
                  return {
                    ...prev,
                    [convId]: [...uniqueOlder, ...current],
                  };
                });
              }
              return older.length;
            }}
            onTypingChange={handleTypingChange}
            onSelectConversation={selectConversation}
            onOpenConnectionChat={handleOpenConnectionChat}
            onRequestConnection={() => {
              if (activeChatPeer) {
                handleRequestConnection(activeChatPeer, activeChatTopic);
              }
            }}
            onBlockUser={handleBlockUser}
            onReportUser={handleReportUser}
            onViewPeerProfile={viewPeerProfile}
            onSkipToLobby={handleSkipToLobby}
            onGoToDiscover={() => navigate('/discover')}
            onEndConversation={() => {
              const convId = activeConversationId;
              if (convId) {
                setEndedConversations((prev) => ({ ...prev, [convId]: true }));
                endConversationApi(convId).catch(() => {});
              }
            }}
          />
        )}

        {currentRouteName === 'connections' && (
          <ConnectionsPage
            connections={connections}
            onAccept={handleAcceptConnection}
            onRejectOrRemove={handleRejectOrRemoveConnection}
            onOpenProfile={viewPeerProfile}
            onOpenChat={handleOpenConnectionChat}
            onExploreMatches={() => navigate('/connect')}
          />
        )}

        {currentRouteName === 'notifications' && (
          <NotificationsPage
            notifications={notifications}
            onMarkAllRead={handleMarkAllNotificationsRead}
            onOpenNotification={handleOpenNotification}
          />
        )}

        {currentRouteName === 'profile' && (
          <ProfilePage
            profile={viewedProfile}
            isOwnProfile={!inspectedPeer || inspectedPeer.id === currentUser.id}
            isConnected={isViewedPeerConnected}
            isPending={isViewedPeerPending}
            isPendingIncoming={viewedPeerConn?.status === 'pending_incoming'}
            pendingConnectionId={viewedPeerConn?.id}
            showOnlineStatus={accountSettings.showOnlineStatus}
            onEditProfile={() => navigate('/settings')}
            onOpenSettings={() => navigate('/settings')}
            onSaveProfile={async (updatedProfile) => {
              const { profile, settings } = await updateProfileApi({
                display_name: updatedProfile.displayName,
                category: updatedProfile.category,
                headline: updatedProfile.headline,
                bio: updatedProfile.bio,
                avatar_url:
                  updatedProfile.avatarUrl &&
                  !updatedProfile.avatarUrl.toLowerCase().startsWith('data:')
                    ? updatedProfile.avatarUrl
                    : undefined,
                skills: updatedProfile.skills,
                interests: updatedProfile.interests,
                languages: updatedProfile.languages,
              });
              setCurrentUser(profile);
              currentUserRef.current = profile;
              setAccountSettings(settings);
            }}
            onUploadAvatar={async (file, onProgress) => {
              const { profile, settings } = await uploadAvatarApi(file, onProgress);
              setCurrentUser(profile);
              currentUserRef.current = profile;
              setAccountSettings(settings);
              return profile;
            }}
            onConnect={() => handleRequestConnection(viewedProfile)}
            onAcceptConnection={handleAcceptConnection}
            onBlock={handleBlockUser}
            onReport={(peer, reason) => handleReportUser(peer, reason)}
            onMessage={async () => {
              if (
                inspectedPeer &&
                activeChatPeer?.id === inspectedPeer.id &&
                activeConversationId
              ) {
                navigate('/messages');
              } else if (inspectedPeer && isViewedPeerConnected) {
                await handleOpenConnectionChat(inspectedPeer);
              } else {
                navigate('/connect');
              }
            }}
          />
        )}

        {currentRouteName === 'settings' && (
          <SettingsPage
            profile={currentUser}
            settings={accountSettings}
            blockedUsers={blockedUsers}
            onSaveProfileAndSettings={async (updatedProfile, updatedSettings) => {
              const { profile, settings } = await updateProfileApi({
                display_name: updatedProfile.displayName,
                category: updatedProfile.category,
                headline: updatedProfile.headline,
                bio: updatedProfile.bio,
                skills: updatedProfile.skills,
                interests: updatedProfile.interests,
                languages: updatedProfile.languages,
                preferred_audience: updatedSettings.preferredAudience,
                preferred_language: updatedSettings.preferredLanguage,
                default_matching_mode: updatedSettings.defaultMatchingMode,
                allow_random_discovery: updatedSettings.allowRandomDiscovery,
                show_online_status: updatedSettings.showOnlineStatus,
                notify_connection_requests: updatedSettings.notifyConnectionRequests,
                notify_messages: updatedSettings.notifyMessages,
              });
              setCurrentUser(profile);
              currentUserRef.current = profile;
              setAccountSettings(settings);
            }}
            onUnblockUser={handleUnblockUser}
            onLogout={handleLogout}
          />
        )}
        </Suspense>
      </AppShell>
    );
  }

  // ── 6. 404 Fallback ────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] flex flex-col justify-center items-center px-4 py-12 text-[var(--text-primary)]">
      <StateView
        kind="empty"
        title="Page Not Found"
        description={`The route "${pathname}" does not exist on BeyondPeer.`}
        actionLabel="Go to Home"
        onAction={() => navigate('/')}
      />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<AuthLoadingScreen />}>
        <AppRoutes />
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
