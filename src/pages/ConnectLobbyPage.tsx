import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Clock,
  Lock,
  MessageSquare,
  Mic,
  Radio,
  RefreshCw,
  Shield,
  Shuffle,
  SlidersHorizontal,
  Video,
  X,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { MediaPreview } from '../components/media/MediaPreview';
import { Avatar } from '../components/ui/Avatar';
import { INTEREST_OPTIONS, POPULAR_TOPICS } from '../constants/appContent';
import {
  acceptMatchProposal,
  cancelMatchingQueue,
  extractAcceptCompletionPayload,
  getMatchStatus,
  joinMatchingQueue,
  matchingWs,
  rejectMatchProposal,
} from '../services/matchingService';
import { goals, goalIds, type Goal, type PlanSeed } from '../services/plans';
import type { WebRTCConfig } from '../services/webrtcApi';
import type {
  AudiencePreference,
  ConversationMode,
  InterestTag,
  MatchLifecycleState,
  MatchProposal,
  MatchingMode,
  UserProfile,
} from '../types/domain';

export interface LobbyMatchPrefs {
  goal?: Goal;
  matchingMode: MatchingMode;
  conversationMode: ConversationMode;
  audience: AudiencePreference;
  language: string;
  interests: InterestTag[];
  topic: string;
  relayOnly?: boolean;
}

export type AutoSearchRequest = LobbyMatchPrefs & { nonce: number };

interface ConnectLobbyPageProps {
  defaultAudience: AudiencePreference;
  defaultTopic?: string;
  defaultGoal?: Goal;
  onPlan: (seed: PlanSeed) => void;
  defaultLanguage?: string;
  defaultInterests?: InterestTag[];
  liveOnlineCount?: number | null;
  webrtcConfig: WebRTCConfig | null;
  webrtcConfigLoading: boolean;
  isAdultVerified?: boolean;
  isMinor?: boolean;
  inActiveSession?: boolean;
  autoSearchRequest?: AutoSearchRequest | null;
  onEnterChat: (
    peer: UserProfile,
    topic: string,
    conversationId: string,
    mode?: ConversationMode,
    prefs?: LobbyMatchPrefs
  ) => void;
}

const LANGUAGES = ['English', 'Spanish', 'French', 'German', 'Hindi', 'Japanese', 'Mandarin'];

function mapBackendUser(raw: any): UserProfile {
  return {
    id: raw?.id || '',
    displayName: raw?.display_name || raw?.displayName || 'BeyondPeer Peer',
    avatarUrl: raw?.avatar_url || raw?.avatarUrl || undefined,
    category: raw?.category || 'Student',
    headline: raw?.headline || `${raw?.category || 'Member'} on BeyondPeer`,
    bio: raw?.bio || '',
    skills: Array.isArray(raw?.skills) ? raw.skills : [],
    interests: Array.isArray(raw?.interests) ? raw.interests : [],
    languages: Array.isArray(raw?.languages) ? raw.languages : ['English'],
    connectionCount: typeof raw?.connection_count === 'number' ? raw.connection_count : 0,
    isVerified: Boolean(raw?.is_verified),
  };
}

export const ConnectLobbyPage: React.FC<ConnectLobbyPageProps> = ({
  defaultAudience,
  defaultTopic = '',
  defaultGoal = 'open',
  onPlan,
  defaultLanguage = 'English',
  defaultInterests = [],
  webrtcConfig,
  webrtcConfigLoading,
  isAdultVerified = false,
  isMinor = false,
  inActiveSession = false,
  autoSearchRequest,
  onEnterChat,
}) => {
  const shouldReduceMotion = useReducedMotion();

  const [conversationMode, setConversationMode] = useState<ConversationMode>('text_chat');
  const [matchingMode, setMatchingMode] = useState<MatchingMode>(
    defaultTopic || defaultGoal !== 'open' ? 'interest' : 'random'
  );
  const [audience, setAudience] = useState<AudiencePreference>(defaultAudience);
  const [language, setLanguage] = useState(defaultLanguage || 'English');
  const [goal, setGoal] = useState<Goal>(defaultGoal);
  const [topic, setTopic] = useState(defaultTopic);
  const [selectedInterests, setSelectedInterests] = useState<InterestTag[]>(defaultInterests);
  const [relayOnly, setRelayOnly] = useState(Boolean(webrtcConfig?.turn_force_relay));

  const [mediaReady, setMediaReady] = useState(false);
  const [adultConsent, setAdultConsent] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const syncVersion = useRef(0);
  const lastApplied = useRef(0);
  const [lifecycle, setLifecycle] = useState<MatchLifecycleState>('idle');
  const [proposal, setProposal] = useState<MatchProposal | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(() => matchingWs.isConnected());
  const [queueSeconds, setQueueSeconds] = useState(0);
  const [proposalRemainingSec, setProposalRemainingSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [leavingQueue, setLeavingQueue] = useState(false);
  const [cancelledBanner, setCancelledBanner] = useState(false);

  const prefsRef = useRef<LobbyMatchPrefs>({
    matchingMode,
    conversationMode,
    audience,
    language,
    interests: selectedInterests,
    goal,
    topic,
    relayOnly,
  });
  prefsRef.current = {
    matchingMode,
    conversationMode,
    audience,
    language,
    interests: selectedInterests,
    goal,
    topic,
    relayOnly,
  };

  const enteredConvRef = useRef<string | null>(null);
  const enteredMatchRef = useRef<string | null>(null);
  const inActiveSessionRef = useRef<boolean>(inActiveSession);
  inActiveSessionRef.current = inActiveSession;
  const pendingPreview = useRef<AutoSearchRequest | null>(null);
  const handledAutoSearchNonceRef = useRef<number | null>(null);
  const proposalRef = useRef<MatchProposal | null>(null);
  proposalRef.current = proposal;
  const lifecycleRef = useRef<MatchLifecycleState>('idle');
  lifecycleRef.current = lifecycle;
  const avEnabled = Boolean(webrtcConfig?.video_calling_enabled);

  useEffect(() => {
    if (!inActiveSession && lifecycle === 'idle' && !proposal) {
      enteredConvRef.current = null;
      enteredMatchRef.current = null;
    }
  }, [inActiveSession, lifecycle, proposal]);

  useEffect(() => {
    if (defaultTopic) {
      setTopic(defaultTopic);
      setMatchingMode('interest');
    }
  }, [defaultTopic]);



  const handleSessionEntered = useCallback(
    (rawEvent: any) => {
      const convId = rawEvent.conversation_id || rawEvent.conversationId;
      const matchId = rawEvent.match_id || rawEvent.matchId || proposalRef.current?.matchId || null;
      if (!convId) return;
      if (matchId && enteredMatchRef.current === matchId && enteredConvRef.current === convId) return;
      if (!matchId && enteredConvRef.current === convId) return;
      enteredConvRef.current = convId;
      if (matchId) {
        enteredMatchRef.current = matchId;
      }

      const currentProposal = proposalRef.current;
      const peerRaw = rawEvent.peer || currentProposal?.peer;
      const peer = mapBackendUser(peerRaw);
      const activeMode = (rawEvent.conversation_mode ||
        currentProposal?.conversationMode ||
        prefsRef.current.conversationMode) as ConversationMode;
      const resolvedTopic =
        rawEvent.topic || currentProposal?.topic || prefsRef.current.topic || 'Open Conversation';

      setLifecycle('idle');
      setProposal(null);
      setCancelledBanner(false);
      onEnterChat(peer, resolvedTopic, convId, activeMode, prefsRef.current);
    },
    [onEnterChat]
  );

  const applyServerStatus = useCallback(
    (status: any) => {
      if (!status || !status.status) return;
      if (inActiveSessionRef.current) return;

      if ((status.status === 'COMPLETED' || status.status === 'ACCEPTED') && status.conversation_id) {
        handleSessionEntered(status);
        return;
      }

      const incomingMatchId = status.match_id || status.matchId;
      if (incomingMatchId && enteredMatchRef.current === incomingMatchId) {
        return;
      }

      if (status.status === 'EXPIRED') {
        setProposal(null);
        setLifecycle('timeout');
        return;
      }

      if (status.status === 'REJECTED') {
        setProposal(null);
        setLifecycle((prev) =>
          prev === 'match_found' || prev === 'awaiting_peer_acceptance' ? 'no_match' : prev
        );
        return;
      }

      if (status.status === 'IDLE' || status.status === 'CANCELLED') {
        const activeProposal = proposalRef.current;
        const expiredLocally =
          activeProposal &&
          new Date(activeProposal.expiresAtIso).getTime() <= Date.now() &&
          (lifecycleRef.current === 'match_found' || lifecycleRef.current === 'awaiting_peer_acceptance');

        setLifecycle((prev) => {
          if (expiredLocally) return 'timeout';
          return prev === 'queuing' || prev === 'match_found' || prev === 'awaiting_peer_acceptance'
            ? 'idle'
            : prev;
        });
        setProposal(null);
        return;
      }

      if (status.status === 'QUEUED') {
        setProposal(null);
        setLifecycle('queuing');
        return;
      }

      if (status.status === 'MATCH_FOUND') {
        const mapped: MatchProposal = {
          matchId: status.match_id,
          peer: mapBackendUser(status.peer),
          topic: status.topic || 'Open Conversation',
          mode: (status.mode || 'random') as MatchingMode,
          conversationMode: (status.conversation_mode ||
            prefsRef.current.conversationMode) as ConversationMode,
          expiresAtIso: status.expires_at || new Date(Date.now() + 30000).toISOString(),
          selfAccepted: Boolean(status.self_accepted),
          peerAccepted: Boolean(status.peer_accepted),
          score: status.score,
          conversationId: status.conversation_id,
        };
        setProposal(mapped);
        setLifecycle(mapped.selfAccepted ? 'awaiting_peer_acceptance' : 'match_found');
      }
    },
    [handleSessionEntered]
  );

  const syncFromServer = useCallback(async () => {
    const version = ++syncVersion.current;
    const status = await getMatchStatus();
    // Ignore old poll responses arriving after a newer response or live event.
    if (version <= lastApplied.current) return;
    if (!status) {
      setSyncNotice('Could not refresh your match. Check your connection and retry.');
      return;
    }
    lastApplied.current = version;
    setSyncNotice('');
    applyServerStatus(status);
    return status;
  }, [applyServerStatus]);

  const handleSessionEnteredRef = useRef(handleSessionEntered);
  handleSessionEnteredRef.current = handleSessionEntered;
  const applyServerStatusRef = useRef(applyServerStatus);
  applyServerStatusRef.current = applyServerStatus;

  // WebSocket lifecycle + initial sync (single stable subscription across proposal updates)
  useEffect(() => {
    matchingWs.connect();
    void syncFromServer();

    const unsubConn = matchingWs.onConnectionChange((connected) => {
      setWsConnected(connected);
      if (connected) {
        void syncFromServer();
      }
    });
    const unsubEvt = matchingWs.onEvent((event: any) => {
      if (!event?.type || inActiveSessionRef.current) return;
      if (event.match_id && proposalRef.current && event.match_id !== proposalRef.current.matchId
          && event.type !== 'match_found') return;
      lastApplied.current = ++syncVersion.current;
      setSyncNotice('');

      if (event.type === 'matching_status') {
        applyServerStatusRef.current(event.data);
      } else if (event.type === 'matching_queued') {
        setProposal(null);
        setLifecycle('queuing');
      } else if (event.type === 'match_found') {
        const mapped: MatchProposal = {
          matchId: event.match_id,
          peer: mapBackendUser(event.peer),
          topic: event.topic || 'Open Conversation',
          mode: (event.mode || 'random') as MatchingMode,
          conversationMode: (event.conversation_mode ||
            prefsRef.current.conversationMode) as ConversationMode,
          expiresAtIso: event.expires_at || new Date(Date.now() + 30000).toISOString(),
          selfAccepted: false,
          peerAccepted: false,
          score: event.score,
        };
        setCancelledBanner(false);
        setProposal(mapped);
        setLifecycle('match_found');
      } else if (event.type === 'self_accepted') {
        if (
          inActiveSessionRef.current ||
          (event.match_id && enteredMatchRef.current === event.match_id)
        ) {
          return;
        }
        setProposal((prev) => (prev ? { ...prev, selfAccepted: true } : prev));
        setLifecycle('awaiting_peer_acceptance');
      } else if (event.type === 'peer_accepted') {
        setProposal((prev) => (prev ? { ...prev, peerAccepted: true } : prev));
      } else if (event.type === 'match_confirmed') {
        handleSessionEnteredRef.current(event);
      } else if (event.type === 'match_rejected' || event.type === 'match_cancelled') {
        setProposal(null);
        setLifecycle('no_match');
      } else if (event.type === 'match_expired') {
        setProposal(null);
        setLifecycle('timeout');
      }
    });

    return () => {
      lastApplied.current = ++syncVersion.current;
      unsubConn();
      unsubEvt();
    };
  }, [syncFromServer]);

  // Reconcile immediately when mobile browser wakes from background or regains network
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      matchingWs.reconnectNow();
      void syncFromServer();
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleResume);
    };
  }, [syncFromServer]);

  // Fallback polling while active (faster during 30s mutual-acceptance window for mobile resilience)
  useEffect(() => {
    if (
      lifecycle !== 'queuing' &&
      lifecycle !== 'match_found' &&
      lifecycle !== 'awaiting_peer_acceptance'
    ) {
      return;
    }
    const pollMs = lifecycle === 'queuing' ? 2500 : 1500;
    const interval = setInterval(() => {
      void syncFromServer();
    }, pollMs);
    return () => clearInterval(interval);
  }, [lifecycle, syncFromServer]);

  useEffect(() => {
    if (lifecycle !== 'queuing') {
      setQueueSeconds(0);
      return;
    }
    const timer = setInterval(() => setQueueSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [lifecycle]);

  useEffect(() => {
    if (!proposal) {
      setProposalRemainingSec(0);
      return;
    }
    let expiredSyncTriggered = false;
    const tick = () => {
      const msLeft = new Date(proposal.expiresAtIso).getTime() - Date.now();
      const diff = Math.max(0, Math.ceil(msLeft / 1000));
      setProposalRemainingSec(diff);
      if (msLeft <= 0 && !expiredSyncTriggered) {
        expiredSyncTriggered = true;
        void syncFromServer();
      }
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [proposal, syncFromServer]);

  const startSearchWithPrefs = useCallback(
    async (prefs: LobbyMatchPrefs) => {
      if (isMinor) {
        setErrorMsg('Adults 18+ only may join live matching.');
        setLifecycle('error');
        return;
      }
      if (prefs.conversationMode !== 'text_chat' && !isAdultVerified && !adultConsent) {
        setSyncNotice('Confirm that you are 18 or older before starting a call.');
        return;
      }
      if (prefs.conversationMode !== 'text_chat' && !avEnabled) {
        setErrorMsg('Audio and video calling are currently disabled by server configuration.');
        setLifecycle('error');
        return;
      }

      setSubmitting(true);
      setCancelledBanner(false);
      setErrorMsg(null);
      enteredConvRef.current = null;
      try {
        await joinMatchingQueue(prefs.matchingMode, {
          goal: prefs.goal,
          topic: prefs.matchingMode === 'interest' ? prefs.topic.trim() || undefined : undefined,
          audience: prefs.audience,
          language: prefs.language,
          interests: prefs.matchingMode === 'interest' ? prefs.interests : undefined,
          conversationMode: prefs.conversationMode,
          confirmAdult: prefs.conversationMode !== 'text_chat' && adultConsent,
        });
        if (!proposalRef.current && !enteredConvRef.current) setLifecycle('queuing');
        void syncFromServer();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to join matching queue.');
        setLifecycle('error');
      } finally {
        setSubmitting(false);
      }
    },
    [adultConsent, avEnabled, isMinor, isAdultVerified, syncFromServer]
  );

  // Auto-search trigger from "Next Person"
  useEffect(() => {
    if (!autoSearchRequest) return;
    if (handledAutoSearchNonceRef.current === autoSearchRequest.nonce) return;
    handledAutoSearchNonceRef.current = autoSearchRequest.nonce;

    setMatchingMode(autoSearchRequest.matchingMode);
    setConversationMode(autoSearchRequest.conversationMode);
    setAudience(autoSearchRequest.audience);
    setLanguage(autoSearchRequest.language);
    setSelectedInterests(autoSearchRequest.interests);
    setGoal(autoSearchRequest.goal || 'open');
    setTopic(autoSearchRequest.topic);
    if (autoSearchRequest.relayOnly !== undefined) {
      setRelayOnly(autoSearchRequest.relayOnly);
    }

    if (autoSearchRequest.conversationMode === 'text_chat') {
      void startSearchWithPrefs(autoSearchRequest);
    } else if (isAdultVerified || adultConsent) {
      pendingPreview.current = autoSearchRequest;
    }
  }, [autoSearchRequest, adultConsent, isAdultVerified, startSearchWithPrefs]);

  useEffect(() => {
    const pending = pendingPreview.current;
    if (!pending || inActiveSession || !mediaReady || conversationMode !== pending.conversationMode) return;
    pendingPreview.current = null;
    void startSearchWithPrefs(pending);
  }, [conversationMode, inActiveSession, mediaReady, startSearchWithPrefs]);

  const planLater = () => onPlan(matchingMode === 'interest' ? { goal, topic } : {});

  const handleCancelQueue = async (openPlanner = false) => {
    if (leavingQueue) return;
    setLeavingQueue(true);
    const cancelled = await cancelMatchingQueue();
    setLeavingQueue(false);
    if (enteredConvRef.current) return;
    if (!cancelled) {
      setSyncNotice('Cancellation could not be confirmed. Please try again.');
      return;
    }
    lastApplied.current = ++syncVersion.current;
    setSyncNotice('');
    setProposal(null);
    setLifecycle('idle');
    setCancelledBanner(true);
    if (openPlanner) planLater();
  };

  const handleAcceptProposal = async () => {
    if (!proposal) return;
    const targetMatchId = proposal.matchId;
    setSubmitting(true);
    try {
      const res = await acceptMatchProposal(targetMatchId);
      lastApplied.current = ++syncVersion.current;
      const completedPayload = extractAcceptCompletionPayload(res);
      if (completedPayload) {
        handleSessionEntered({ match_id: targetMatchId, ...completedPayload });
      } else {
        if (enteredMatchRef.current === targetMatchId || inActiveSessionRef.current) {
          return;
        }
        setProposal((prev) =>
          prev && prev.matchId === targetMatchId ? { ...prev, selfAccepted: true } : prev
        );
        setLifecycle('awaiting_peer_acceptance');
        void syncFromServer();
      }
    } catch (err) {
      const status = await syncFromServer();
      if (!status || status.status === 'MATCH_FOUND') {
        if (!status?.self_accepted) setSyncNotice('Acceptance could not be confirmed. Check your match and try again.');
        return;
      }
      if (enteredMatchRef.current !== targetMatchId && !inActiveSessionRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to confirm match.');
        setLifecycle('error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRejectProposal = async () => {
    if (!proposal) return;
    if (!await rejectMatchProposal(proposal.matchId)) {
      setSyncNotice('Could not confirm that you passed. Please try again.');
      return;
    }
    lastApplied.current = ++syncVersion.current;
    setSyncNotice('');
    setProposal(null);
    setLifecycle('idle');
    setCancelledBanner(true);
  };

  const toggleInterest = (tag: InterestTag) => {
    setSelectedInterests((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const canStartMatching =
    !inActiveSession && !submitting &&
    !isMinor &&
    (conversationMode === 'text_chat' || (avEnabled && mediaReady && (isAdultVerified || adultConsent)));

  const formatLabel =
    conversationMode === 'video_call'
      ? 'Video Call'
      : conversationMode === 'audio_call'
      ? 'Audio Call'
      : 'Text Chat';

  return (
    <div className="space-y-8 font-inter">
      <header className="flex flex-wrap gap-3 items-center justify-between">
        <div className="space-y-2">
          <h1 className="font-swiss text-3xl sm:text-4xl">Connect live</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            {lifecycle === 'idle' ? 'Set up a one-on-one conversation. Your choices only apply to this search.' : 'Both people choose whether to join.'}
          </p>
        </div>
        <span className="inline-flex rounded-full items-center gap-2 px-3 py-2 border border-[var(--border-subtle)] bg-[var(--editorial-bg)] text-xs">
          <span className={wsConnected ? 'size-2 rounded-full bg-emerald-500' : 'size-2 rounded-full bg-amber-500'}/>
          {wsConnected ? 'Connected' : 'Reconnecting'}
        </span>
      </header>

      {syncNotice && (
        <div role="status" className="bp-panel p-4 text-sm flex items-center justify-between gap-4">
          {syncNotice}
          <button className="bp-link" onClick={() => void syncFromServer()}>Refresh</button>
        </div>
      )}

      {cancelledBanner && lifecycle === 'idle' && (
        <div className="border border-[var(--editorial-border)] bg-[var(--editorial-surface)] px-4 py-3 flex items-center justify-between gap-3 text-xs text-[var(--editorial-ink-muted)]">
          <span>Search cancelled. You are no longer in the matching queue.</span>
          <button
            type="button"
            onClick={() => setCancelledBanner(false)}
            className="text-[var(--editorial-ink)] hover:underline font-swiss cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Active Proposal State (Matched / Awaiting Peer Acceptance) */}
      {(lifecycle === 'match_found' || lifecycle === 'awaiting_peer_acceptance') && proposal ? (
        <section className="max-w-xl mx-auto bp-panel overflow-hidden">
          {/* Countdown progress strip */}
          <div className="h-1 w-full bg-[var(--editorial-surface)] overflow-hidden">
            <div
              className="h-full bg-[var(--editorial-cobalt)] transition-all duration-500"
              style={{ width: `${Math.min(100, (proposalRemainingSec / 30) * 100)}%` }}
            />
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            <div className="flex items-center justify-between border-b border-[var(--editorial-border)] pb-4">
              <div className="flex items-center gap-2 text-xs font-swiss font-semibold uppercase tracking-[0.1em] text-[var(--editorial-cobalt)]">
                <Radio className="w-3.5 h-3.5" />
                {lifecycle === 'awaiting_peer_acceptance'
                  ? 'Waiting for peer confirmation'
                  : 'Someone is ready to talk'}
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[var(--editorial-ink-muted)] tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                {proposalRemainingSec}s
              </span>
            </div>

            <div className="flex items-start gap-4">
              <Avatar
                name={proposal.peer.displayName}
                src={proposal.peer.avatarUrl}
                size="xl"
                online
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-swiss font-semibold text-xl text-[var(--editorial-ink)]">
                    {proposal.peer.displayName}
                  </h2>
                  <span className="px-2 py-0.5 text-[11px] font-swiss border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[var(--editorial-ink-muted)]">
                    {proposal.peer.category}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)]">
                  {proposal.peer.headline || proposal.peer.category}
                </p>
                {proposal.peer.bio && (
                  <p className="text-xs text-[var(--editorial-ink-subtle)] leading-relaxed pt-1">
                    {proposal.peer.bio}
                  </p>
                )}
              </div>
            </div>

            <div className="border-y border-[var(--editorial-border)] py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="text-[var(--editorial-ink-muted)]">
                Shared focus:{' '}
                <strong className="font-swiss text-[var(--editorial-ink)]">{proposal.topic}</strong>
              </span>
              <span className="font-swiss font-semibold uppercase tracking-[0.08em] text-[var(--editorial-cobalt)] text-[11px]">
                {proposal.conversationMode === 'video_call'
                  ? 'Video Call'
                  : proposal.conversationMode === 'audio_call'
                  ? 'Audio Call'
                  : 'Text Chat'}
              </span>
            </div>

            <p className="text-xs text-[var(--editorial-ink-subtle)] flex items-center gap-2">
              <Shield className="w-3.5 h-3.5 text-[var(--editorial-cobalt)] shrink-0" />
              Both people confirm before conversation or media begins.
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              {lifecycle === 'awaiting_peer_acceptance' ? (
                <button
                  type="button"
                  disabled
                  className="flex-1 h-11 bg-[var(--editorial-surface)] border border-[var(--editorial-border-strong)] text-[var(--editorial-ink-muted)] font-swiss text-xs font-medium inline-flex items-center justify-center gap-2"
                >
                  Waiting for {proposal.peer.displayName}...
                </button>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleAcceptProposal}
                  className="flex-1 h-11 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                  {submitting ? 'Confirming...' : 'Accept & Enter Conversation'}
                </button>
              )}

              <button
                type="button"
                onClick={handleRejectProposal}
                className="px-5 h-11 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-ink)] text-[var(--editorial-ink)] font-swiss text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Pass
              </button>
            </div>
          </div>
        </section>
      ) : lifecycle === 'queuing' ? (
        /* Searching State */
        <section className="max-w-xl mx-auto bp-panel p-8 sm:p-10 text-center space-y-6">
          <div className="relative w-14 h-14 mx-auto flex items-center justify-center">
            {!shouldReduceMotion && (
              <motion.span
                animate={{ scale: [1, 1.5, 1], opacity: [0.45, 0, 0.45] }}
                transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
                className="absolute inset-0 rounded-full border border-[var(--editorial-cobalt)]"
              />
            )}
            <span className="w-3.5 h-3.5 rounded-full bg-[var(--editorial-cobalt)]" />
          </div>

          <div className="space-y-2">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              Searching live queue
            </p>
            <h2 className="font-swiss font-semibold text-2xl text-[var(--editorial-ink)]">
              Looking for a{' '}
              <span className="font-editorial italic font-normal text-[var(--editorial-cobalt)]">
                {matchingMode === 'random' ? 'spontaneous match' : 'shared-interest match'}
              </span>
            </h2>
            <p className="text-xs text-[var(--editorial-ink-muted)] pt-1">
              {formatLabel} · {audience} · {language} ·{' '}
              <span className="font-mono text-[var(--editorial-ink)] tabular-nums">
                {formatTimer(queueSeconds)}
              </span>
            </p>
            {matchingMode === 'interest' && topic.trim() && (
              <p className="text-xs text-[var(--editorial-ink-subtle)] pt-1">
                Topic: &ldquo;{topic.trim()}&rdquo;
              </p>
            )}
          </div>

          {queueSeconds >= 15 && !isMinor && (
            <aside className="rounded-xl bg-[var(--accent-soft)] p-4 space-y-2">
              <p className="text-sm font-semibold">Short on time?</p>
              <p className="text-xs text-[var(--text-secondary)]">Find a peer for a later text chat. We’ll stop this live search first.</p>
              <button disabled={leavingQueue} className="bp-link" onClick={() => void handleCancelQueue(true)}>
                Leave queue and plan a chat <ArrowRight size={16} />
              </button>
            </aside>
          )}
          <div className="pt-2">
            <button
              type="button"
              disabled={leavingQueue}
              onClick={() => void handleCancelQueue()}
              className="px-5 h-10 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] hover:border-[var(--editorial-ink)] font-swiss text-xs font-medium text-[var(--editorial-ink)] cursor-pointer"
            >
              Cancel Search
            </button>
          </div>
        </section>
      ) : lifecycle === 'no_match' || lifecycle === 'timeout' || lifecycle === 'error' ? (
        /* Cancelled / Expired / Disconnected / Error State */
        <section className="max-w-xl mx-auto bp-panel p-7 sm:p-9 space-y-5">
          <div className="space-y-2">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              {lifecycle === 'timeout'
                ? 'Proposal timed out'
                : lifecycle === 'no_match'
                ? 'Match did not start'
                : 'Connection issue'}
            </p>
            <h2 className="font-swiss font-semibold text-xl text-[var(--editorial-ink)]">
              {lifecycle === 'timeout'
                ? 'The confirmation window closed before both sides joined.'
                : lifecycle === 'no_match'
                ? 'The other person passed or left the queue.'
                : 'Could not start matching right now.'}
            </h2>
            <p className="text-sm text-[var(--editorial-ink-muted)] leading-relaxed">
              {errorMsg ||
                'You can rejoin the queue immediately with the same settings or adjust your filters.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() =>
                void startSearchWithPrefs({
                  matchingMode,
                  conversationMode,
                  audience,
                  language,
                  goal,
                  interests: selectedInterests,
                  topic,
                  relayOnly,
                })
              }
              className="px-5 h-10 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Try Matching Again
            </button>
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setLifecycle('idle');
              }}
              className="px-4 h-10 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] font-swiss text-xs font-medium text-[var(--editorial-ink)] cursor-pointer"
            >
              Adjust Preferences
            </button>
            {!isMinor && <button type="button" className="bp-link" onClick={planLater}>Plan a chat instead</button>}
          </div>
        </section>
      ) : (
        /* Idle Studio Setup */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Studio Configuration */}
          <div className="lg:col-span-7 bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
            {/* 1. Conversation Mode */}
            <div className="p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                  Format
                </label>
                <span className="text-xs text-[var(--editorial-ink-muted)]">
                  How would you like to talk?
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    {
                      id: 'text_chat',
                      label: 'Text Chat',
                      icon: MessageSquare,
                      requiresFlag: false,
                    },
                    { id: 'audio_call', label: 'Audio Call', icon: Mic, requiresFlag: true },
                    { id: 'video_call', label: 'Video Call', icon: Video, requiresFlag: true },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const disabled = item.requiresFlag && (isMinor || webrtcConfigLoading || !avEnabled);
                  const active = conversationMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => {
                        if (!active) { pendingPreview.current = null; setMediaReady(false); }
                        setConversationMode(item.id);
                      }}
                      className={`h-17 sm:h-13 flex-col sm:flex-row px-1 border text-xs sm:text-[13px] font-swiss font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors ${
                        active
                          ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)] border-[var(--editorial-ink)]'
                          : 'bg-[var(--editorial-surface)]/50 border-[var(--editorial-border)] text-[var(--editorial-ink)] hover:border-[var(--editorial-border-strong)]'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {!webrtcConfigLoading && !avEnabled && (
                <p className="text-xs text-[var(--editorial-ink-subtle)] flex items-center gap-1.5 pt-1">
                  <Lock className="w-3.5 h-3.5" />
                  Audio and video calling are disabled in the current environment. Text Chat is open.
                </p>
              )}
            </div>

            {/* 2. Prominent Random vs Shared Interest Actions */}
            <div className="p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                  Match type
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setMatchingMode('random')}
                  className={`p-4 border text-left cursor-pointer transition-colors ${
                    matchingMode === 'random'
                      ? 'border-[var(--editorial-cobalt)] bg-[var(--accent-soft)]'
                      : 'border-[var(--editorial-border)] hover:border-[var(--editorial-border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-swiss font-semibold text-sm text-[var(--editorial-ink)] inline-flex items-center gap-2">
                      <Shuffle className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
                      Random Match
                    </span>
                    {matchingMode === 'random' && (
                      <Check className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
                    )}
                  </div>
                  <p className="text-xs text-[var(--editorial-ink-muted)] mt-1 leading-relaxed">
                    Meet someone in your chosen audience.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setMatchingMode('interest')}
                  className={`p-4 border text-left cursor-pointer transition-colors ${
                    matchingMode === 'interest'
                      ? 'border-[var(--editorial-cobalt)] bg-[var(--accent-soft)]'
                      : 'border-[var(--editorial-border)] hover:border-[var(--editorial-border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-swiss font-semibold text-sm text-[var(--editorial-ink)] inline-flex items-center gap-2">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
                      Interest Match
                    </span>
                    {matchingMode === 'interest' && (
                      <Check className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
                    )}
                  </div>
                  <p className="text-xs text-[var(--editorial-ink-muted)] mt-1 leading-relaxed">
                    Prioritize shared topics, interests and skills.
                  </p>
                </button>
              </div>
            </div>

            {/* 3. Audience & Language Preferences */}
            <div className="p-5 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                    Who to talk with
                  </label>
                  <div className="grid grid-cols-3 border border-[var(--editorial-border)]">
                    {(['Anyone', 'Students', 'Professionals'] as AudiencePreference[]).map(
                      (opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAudience(opt)}
                          className={`h-9 text-xs font-swiss font-medium cursor-pointer transition-colors ${
                            audience === opt
                              ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                              : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
                          }`}
                        >
                          {opt}
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="connect-language"
                    className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2"
                  >
                    Conversation language
                  </label>
                  <select
                    id="connect-language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full h-9 px-3 border border-[var(--editorial-border)] bg-[var(--editorial-bg)] text-xs font-swiss font-medium text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
                  >
                    {LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {matchingMode === 'interest' && (
                <div className="space-y-4 pt-4 border-t border-[var(--editorial-border)]">
                  <div>
                    <label className="block text-sm font-medium mb-4">
                      Conversation goal
                      <select value={goal} onChange={(e) => setGoal(e.target.value as Goal)}
                        className="block w-full h-11 px-3 mt-2 border border-[var(--border-subtle)] bg-[var(--editorial-bg)]">
                        {goalIds.map((id) => (
                          <option key={id} value={id}>{goals[id]}</option>
                        ))}
                      </select>
                    </label>
                    <label
                      htmlFor="connect-topic"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                    >
                      Topic or question (optional)
                    </label>
                    <input
                      id="connect-topic"
                      maxLength={255}
                      type="text"
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      placeholder="e.g. Early career advice, Portfolio review, AI projects..."
                      className="w-full h-10 px-3 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {POPULAR_TOPICS.slice(0, 3).map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTopic(preset)}
                          className="px-2.5 py-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[11px] text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] hover:border-[var(--editorial-border-strong)] cursor-pointer"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                      Interests ({selectedInterests.length} selected)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {INTEREST_OPTIONS.map((tag) => {
                        const active = selectedInterests.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleInterest(tag)}
                            className={`px-2.5 py-1 text-xs font-swiss border cursor-pointer transition-colors ${
                              active
                                ? 'border-[var(--editorial-cobalt)] bg-[var(--editorial-cobalt)] text-white'
                                : 'border-[var(--editorial-border)] text-[var(--editorial-ink-muted)] hover:border-[var(--editorial-border-strong)]'
                            }`}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {conversationMode !== 'text_chat' && !isAdultVerified && (
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={adultConsent} className="mt-1"
                    onChange={e => setAdultConsent(e.target.checked)}/>
                  I’m 18 or older. I agree to respect my peer’s privacy and consent.
                </label>
              )}
              {conversationMode !== 'text_chat' && webrtcConfig?.has_turn && (
                <label className="flex items-center gap-2 text-xs text-[var(--editorial-ink-muted)] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={relayOnly}
                    onChange={(e) => setRelayOnly(e.target.checked)}
                    className="accent-[var(--editorial-cobalt)]"
                  />
                  Relay call through TURN server (keeps direct IP hidden)
                </label>
              )}
            </div>

            {/* 4. Launch Action Bar */}
            <div className="p-5 sm:p-6 bg-[var(--editorial-surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <p className="text-xs text-[var(--editorial-ink-muted)]">
                {isMinor ? 'Live matching is for adults aged 18 and over.' : conversationMode !== 'text_chat' && !mediaReady
                  ? 'Allow microphone or camera access in the preview to begin.'
                  : 'Both sides confirm before opening · Leave anytime.'}
              </p>

              <button
                type="button"
                disabled={!canStartMatching}
                onClick={() =>
                  void startSearchWithPrefs({
                    matchingMode,
                    conversationMode,
                    audience,
                    language,
                    goal,
                    interests: selectedInterests,
                    topic,
                    relayOnly,
                  })
                }
                className="group px-6 h-11 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-sm font-medium inline-flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
              >
                {submitting
                  ? 'Entering queue...'
                  : matchingMode === 'random'
                  ? 'Start Random Match'
                  : 'Find Interest Match'}
                <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              </button>
            </div>
          </div>

          {/* Right Column: Hardware Check + Friendly Guidance */}
          <div className="lg:col-span-5 space-y-5">
            {conversationMode !== 'text_chat' && !inActiveSession && (
              <MediaPreview
                mode={conversationMode}
                onReadyChange={setMediaReady}
                onSwitchToAudio={() => { pendingPreview.current = null; setConversationMode('audio_call'); }}
                onSwitchToText={() => { pendingPreview.current = null; setConversationMode('text_chat'); }}
              />
            )}

            <aside className="bp-panel p-5 sm:p-6 space-y-4">
              <div className="bp-label"><Radio size={16}/>Your search</div>
              <h2 className="bp-section-title">{formatLabel} · {matchingMode === 'random' ? 'Random' : 'By interest'}</h2>
              <p className="text-sm text-[var(--text-secondary)]">{audience} · {language}</p>
              {matchingMode === 'interest' && (
                <div className="space-y-3">
                  <p className="text-sm font-semibold text-[var(--accent)]">{goals[goal]}</p>
                  {topic.trim() && <p className="font-medium [overflow-wrap:anywhere]">{topic.trim()}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {selectedInterests.map(tag => (
                      <span key={tag} className="rounded-full px-3 py-1 text-xs bg-[var(--accent-soft)] text-[var(--accent)]">{tag}</span>
                    ))}
                  </div>
                </div>
              )}
              <p className="border-t pt-4 border-[var(--border-subtle)] text-[13px] leading-relaxed text-[var(--text-secondary)]">
                Review the profile and topic before accepting. Keep contact details private. You can leave, block or report a peer at any time.
              </p>
              {!isMinor && (
                <button className="bp-link" onClick={planLater}>Plan a chat for later <ArrowRight size={16}/></button>
              )}
            </aside>
          </div>
        </div>
      )}
    </div>
  );
};
