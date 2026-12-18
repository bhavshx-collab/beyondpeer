import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  ArrowUpRight,
  ChevronRight,
  MessageCircle,
  Mic,
  Radio,
  Shuffle,
  Video,
} from 'lucide-react';
import { plans, type PlanSeed, type ChatPlan } from '../services/plans';
import { Avatar } from '../components/ui/Avatar';
import { POPULAR_TOPICS } from '../constants/appContent';
import { useRouter } from '../router/Router';
import { discoverUsersApi } from '../services/discoverService';
import {
  formatMessageTimestamp,
  getConversationsApi,
  type BackendConversation,
} from '../services/messagingService';
import type { ConnectionRecord, DiscoverUserProfile, UserProfile } from '../types/domain';
import { connectionReason } from '../utils/conversation';

interface DashboardPageProps {
  currentUser: UserProfile;
  recentConnections: ConnectionRecord[];
  onPlan: (seed: PlanSeed) => void;
  onStartRandomConnect: () => void;
  onExploreInterests: (topic: string) => void;
  onFindProfessionals: () => void;
  onViewProfile: (peer: UserProfile) => void;
  onResume: (conversation: BackendConversation) => void;
}

export function DashboardPage({
  currentUser,
  recentConnections,
  onStartRandomConnect,
  onPlan,
  onExploreInterests,
  onFindProfessionals,
  onViewProfile,
  onResume,
}: DashboardPageProps) {
  const { navigate } = useRouter();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const [topic, setTopic] = useState('');
  const [peers, setPeers] = useState<DiscoverUserProfile[] | null>(null);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [chats, setChats] = useState<BackendConversation[] | null>(null);
  const [nextPlan, setNextPlan] = useState<ChatPlan>();
  useEffect(() => {
    setNextPlan(undefined);
    if (currentUser.isMinor) return;
    let active = true;
    const refresh = () => {
      if (document.hidden) return;
      plans.load().then((data) => {
        if (active) setNextPlan(data.items?.find((p) => p.status === 'accepted' || p.incoming));
      }).catch(() => { /* The dashboard remains available while scheduling is offline. */ });
    };
    refresh();
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [currentUser.id, currentUser.isMinor]);
  const [showChats, setShowChats] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    discoverUsersApi({ sort: 'recommended', limit: 4 }, signal)
      .then((data) => {
        if (!signal.aborted) setPeers(data.items.filter((p) => p.id !== currentUser.id));
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [currentUser.id, retry]);

  useEffect(() => {
    let active = true;
    getConversationsApi()
      .then((data) => {
        if (active) setChats(data.filter((c) => c.peer).slice(0, 4));
      })
      .catch(() => {
        if (active) setChats([]);
      });
    return () => {
      active = false;
    };
  }, [currentUser.id]);

  const prompts = [...new Set([...currentUser.interests.slice(0, 2), ...POPULAR_TOPICS])].slice(0, 4);

  return (
    <div className="space-y-7">
      <header className="flex flex-wrap justify-between items-center gap-3">
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-[-.05em] [overflow-wrap:anywhere]">
          {greeting}, {currentUser.displayName.trim().split(/\s+/)[0] || 'there'}
        </h1>
        <button className="bp-link" onClick={() => navigate('/connections')}>
          {recentConnections.length} connections <ArrowUpRight size={16} />
        </button>
      </header>
      <section className="live-banner">
        <div aria-hidden="true" className="orbit">
          <MessageCircle />
          <Video />
          <Mic />
        </div>
        <div className="relative max-w-xl">
          <span className="bp-label text-white!">
            <Radio size={17} />
            Connect live
          </span>
          <h2 className="mt-3 text-2xl sm:text-3xl font-bold tracking-[-.04em]">What’s on your mind?</h2>
          <p className="mt-2 mb-5 text-sm text-blue-50">
            Bring a topic or go random. Review your match before you join.
          </p>
          <form
            className="flex items-center rounded-2xl p-1.5 bg-white max-w-lg"
            onSubmit={(e) => {
              e.preventDefault();
              if (topic.trim()) onExploreInterests(topic.trim());
              else onStartRandomConnect();
            }}
          >
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              maxLength={255}
              className="flex-1 min-w-0 px-3 h-11 text-sm text-slate-900 placeholder:text-slate-500"
              aria-label="Conversation topic"
              placeholder="Ask a question or pick a topic"
            />
            <button className="bp-primary px-3!" type="submit" aria-label="Set up match">
              <span className="hidden sm:inline">Set up match</span>
              <ArrowRight size={18} />
            </button>
          </form>
          <div className="flex flex-wrap gap-x-6 gap-y-3 mt-4 text-sm font-medium">
            <button className="flex gap-2 items-center hover:underline" onClick={onStartRandomConnect}>
              <Shuffle size={16} />
              Random match
            </button>
            <button className="flex gap-1 items-center hover:underline" onClick={onFindProfessionals}>
              Meet professionals <ArrowUpRight size={16} />
            </button>
          </div>
        </div>
      </section>

      {!currentUser.isMinor && (
        <section className="bp-panel flex flex-wrap justify-between gap-4 p-5 items-center">
          <button className="flex text-left items-center gap-4 min-w-0" onClick={() => onPlan({ inbox: true })}>
            <span className="p-3 bg-[var(--accent-soft)] text-[var(--accent)] rounded-2xl"><CalendarClock size={22}/></span>
            <div className="min-w-0">
              <h2 className="font-bold text-lg">{nextPlan ? nextPlan.status === 'accepted' ? 'Upcoming chat' : 'New chat invitation' : 'Chat plans'}</h2>
              <p className="text-sm text-[var(--text-secondary)] mt-1 [overflow-wrap:anywhere]">
                {nextPlan ? nextPlan.peer.displayName + ' · ' + new Date(nextPlan.starts_at).toLocaleString([], { weekday:'short', month:'short', day:'numeric', hour:'numeric',minute:'2-digit'}) : 'Choose a goal and invite someone, even if they’re offline.'}
              </p>
            </div>
          </button>
          <div className="flex flex-wrap items-center gap-4">
            <button className="bp-link" onClick={() => onPlan({ inbox: true })}>My plans</button>
            <button className="bp-outline" onClick={() => onPlan({ topic })}>Plan a chat <ArrowRight size={16}/></button>
          </div>
        </section>
      )}

      <div className="grid xl:grid-cols-[1.45fr_1fr] gap-6 items-start">
        <section className="bp-panel min-w-0 p-5 sm:p-6">
          <div className="flex flex-wrap justify-between gap-2 items-center">
            <h2 className="bp-section-title">People for you</h2>
            <button className="bp-link" onClick={() => navigate('/discover')}>
              Discover all <ArrowRight size={15} />
            </button>
          </div>
          <p className="text-sm text-[var(--text-secondary)] mt-1 mb-3">
            Shared interests and skills come first.
          </p>
          {failed ? (
            <p role="alert">
              Couldn’t load profiles.{' '}
              <button className="bp-link" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            </p>
          ) : !peers ? (
            <p role="status">Loading profiles…</p>
          ) : !peers.length ? (
            <p className="text-sm">No profiles to show yet. Try a live match.</p>
          ) : (
            peers.map((peer) => {
              const reason = connectionReason(currentUser, peer);
              return (
                <button
                  key={peer.id}
                  onClick={() => onViewProfile(peer)}
                  className="w-full flex gap-3 items-center text-left py-4 border-b last:border-none rounded-none! border-[var(--border-subtle)] hover:text-[var(--accent)]"
                >
                  <Avatar
                    name={peer.displayName}
                    src={peer.avatarUrl}
                    size="lg"
                    online={['ONLINE', 'AVAILABLE', 'MATCHING'].includes(peer.presenceStatus ?? '')}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-[15px] font-semibold truncate">{peer.displayName}</p>
                    <p className="truncate text-sm text-[var(--text-secondary)]">
                      {peer.headline || peer.category}
                    </p>
                    {reason && (
                      <p className="truncate text-xs font-medium text-[var(--accent)]">{reason}</p>
                    )}
                  </div>
                  <ChevronRight size={16} className="shrink-0" />
                </button>
              );
            })
          )}
        </section>

        <div className="space-y-5 min-w-0">
          <section className="bp-panel p-5">
            <div className="flex gap-4 mb-4">
              {['Recent chats', 'Connections'].map((label, index) => (
                <button
                  key={label}
                  aria-pressed={showChats === (index === 0)}
                  onClick={() => setShowChats(index === 0)}
                  className="font-semibold text-sm text-[var(--text-secondary)] aria-pressed:text-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] p-2"
                >
                  {label}
                </button>
              ))}
            </div>
            {showChats ? (
              !chats ? (
                <p role="status">Loading chats…</p>
              ) : chats.length ? (
                chats.map((chat) => (
                  <button
                    key={chat.id}
                    onClick={() => onResume(chat)}
                    className="flex items-center gap-3 py-2 text-left w-full hover:text-[var(--accent)]"
                  >
                    <Avatar name={chat.peer!.displayName} src={chat.peer!.avatarUrl} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-sm">{chat.peer!.displayName}</p>
                      <p className="truncate text-xs text-[var(--text-secondary)]">
                        {chat.topic || 'Conversation'} · {formatMessageTimestamp(chat.created_at)}
                      </p>
                    </div>
                    <ChevronRight size={16} />
                  </button>
                ))
              ) : (
                <p className="text-sm text-[var(--text-secondary)]">
                  Your recent conversations will appear here.
                </p>
              )
            ) : recentConnections.length ? (
              recentConnections.slice(0, 4).map(({ user }) => (
                <button
                  className="flex items-center gap-3 py-2 w-full hover:text-[var(--accent)]"
                  key={user.id}
                  onClick={() => onViewProfile(user)}
                >
                  <Avatar name={user.displayName} src={user.avatarUrl} size="sm" />
                  <span className="text-sm font-semibold truncate">{user.displayName}</span>
                </button>
              ))
            ) : (
              <button className="bp-link" onClick={() => navigate('/discover')}>
                Find your first connection <ArrowRight size={14} />
              </button>
            )}
          </section>
          <section className="bp-panel p-5">
            <h2 className="bp-section-title mb-4">Pick a topic</h2>
            <div className="flex flex-wrap gap-2">
              {prompts.map((label) => (
                <button
                  key={label}
                  className="rounded-full! text-left bg-[var(--editorial-surface)] hover:text-[var(--accent)] px-3 py-2 text-[13px] font-medium"
                  onClick={() => onExploreInterests(label)}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
