import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  MessageSquare,
  Radio,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import { Avatar } from '../components/ui/Avatar';
import { INTEREST_OPTIONS } from '../constants/appContent';
import {
  DiscoverAudienceFilter,
  DiscoverAvailabilityFilter,
  discoverUsersApi,
} from '../services/discoverService';
import type {
  ConnectionRecord,
  DiscoverConnectionState,
  DiscoverUserProfile,
  DiscoverUsersResult,
  PresenceStatus,
  UserProfile,
} from '../types/domain';

import { connectionReason } from '../utils/conversation';

interface DiscoverPageProps {
  currentUser: UserProfile;
  connections: ConnectionRecord[];
  blockedUserIds: string[];
  liveOnlineCount?: number | null;
  onViewProfile: (peer: UserProfile) => void;
  onRequestConnection: (peer: UserProfile) => Promise<void> | void;
  onAcceptConnection: (connectionId: string) => Promise<void> | void;
  onOpenChat: (peer: UserProfile) => Promise<void> | void;
  onOpenConnectLobby: () => void;
  onPlan: (peerId: string) => void;
}

const PAGE_LIMIT = 12;

const CATEGORY_OPTIONS = ['Student', 'Working Professional', 'Entrepreneur', 'Mentor'] as const;

function getPresenceMeta(status?: PresenceStatus): {
  label: string;
  isOnline: boolean;
  dotClass: string;
} {
  switch (status) {
    case 'AVAILABLE':
      return { label: 'Open to talk', isOnline: true, dotClass: 'bg-emerald-500' };
    case 'ONLINE':
      return { label: 'Online', isOnline: true, dotClass: 'bg-emerald-500' };
    case 'MATCHING':
    case 'IN_CONVERSATION':
      return { label: 'In session', isOnline: true, dotClass: 'bg-amber-500' };
    case 'BUSY':
      return { label: 'Busy', isOnline: true, dotClass: 'bg-amber-500' };
    default:
      return {
        label: 'Offline',
        isOnline: false,
        dotClass: 'bg-[var(--editorial-ink-subtle)]/50',
      };
  }
}

export const DiscoverPage: React.FC<DiscoverPageProps> = ({
  currentUser,
  connections,
  blockedUserIds,
  onViewProfile,
  onRequestConnection,
  onAcceptConnection,
  onOpenChat,
  onOpenConnectLobby,
  onPlan,
}) => {
  const [sort, setSort] = useState<'directory' | 'recommended'>('recommended');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [audience, setAudience] = useState<DiscoverAudienceFilter>('all');
  const [category, setCategory] = useState<string>('');
  const [availability, setAvailability] = useState<DiscoverAvailabilityFilter>('all');
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [showAllTopics, setShowAllTopics] = useState(false);
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<DiscoverUsersResult>({
    items: [],
    total: 0,
    page: 1,
    limit: PAGE_LIMIT,
    totalPages: 0,
    hasNext: false,
    hasPrev: false,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingActionUserId, setPendingActionUserId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 260);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadUsers = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const data = await discoverUsersApi(
          {
            sort,
            q: debouncedQuery || undefined,
            audience,
            category: category || undefined,
            availability,
            interests: selectedInterests,
            page,
            limit: PAGE_LIMIT,
          },
          signal
        );
        if (!signal?.aborted) {
          setResult(data);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load directory.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [sort, audience, availability, category, debouncedQuery, page, selectedInterests]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadUsers(controller.signal);
    return () => controller.abort();
  }, [loadUsers]);

  const connectionLookup = useMemo(() => {
    const map = new Map<string, ConnectionRecord>();
    for (const c of connections) {
      map.set(c.user.id, c);
    }
    return map;
  }, [connections]);

  const visibleItems = useMemo(
    () => result.items.filter((u) => !blockedUserIds.includes(u.id)),
    [blockedUserIds, result.items]
  );

  const toggleInterest = (tag: string) => {
    setPage(1);
    setSelectedInterests((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setAudience('all');
    setCategory('');
    setAvailability('all');
    setSelectedInterests([]);
    setPage(1);
  };

  const hasActiveFilters =
    Boolean(debouncedQuery) ||
    audience !== 'all' ||
    Boolean(category) ||
    availability !== 'all' ||
    selectedInterests.length > 0;

  const resolveState = (
    user: DiscoverUserProfile
  ): { status: DiscoverConnectionState; connectionId?: string } => {
    const live = connectionLookup.get(user.id);
    if (live) {
      return { status: live.status, connectionId: live.id };
    }
    return {
      status: user.connectionStatus ?? 'none',
      connectionId: user.connectionId,
    };
  };

  const renderConnectionAction = (user: DiscoverUserProfile) => {
    const { status, connectionId } = resolveState(user);
    const busy = pendingActionUserId === user.id;

    if (status === 'accepted') {
      return (
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-swiss font-medium text-emerald-700 dark:text-emerald-400">
            <Check className="w-3 h-3" />
            Connected
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setPendingActionUserId(user.id);
              try {
                await onOpenChat(user);
              } finally {
                setPendingActionUserId(null);
              }
            }}
            className="px-3 h-8 bg-[var(--editorial-ink)] hover:opacity-90 text-[var(--editorial-bg)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <MessageSquare className="w-3 h-3" />
            {busy ? 'Opening...' : 'Message'}
          </button>
        </div>
      );
    }

    if (status === 'pending_incoming' && connectionId) {
      return (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setPendingActionUserId(user.id);
            try {
              await onAcceptConnection(connectionId);
            } finally {
              setPendingActionUserId(null);
            }
          }}
          className="px-3.5 h-8 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Check className="w-3.5 h-3.5" />
          {busy ? 'Accepting...' : 'Accept Request'}
        </button>
      );
    }

    if (status === 'pending_outgoing') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 h-8 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[11px] font-swiss font-medium text-[var(--editorial-ink-muted)]">
          <Clock className="w-3 h-3" />
          Request Sent
        </span>
      );
    }

    return (
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setPendingActionUserId(user.id);
          try {
            await onRequestConnection(user);
          } finally {
            setPendingActionUserId(null);
          }
        }}
        className="px-3.5 h-8 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
      >
        <UserPlus className="w-3.5 h-3.5" />
        {busy ? 'Sending...' : 'Request Connection'}
      </button>
    );
  };

  const displayedTopics = showAllTopics ? INTEREST_OPTIONS : INTEREST_OPTIONS.slice(0, 7);

  const startIndex = result.total === 0 ? 0 : (result.page - 1) * result.limit + 1;
  const endIndex = Math.min(result.page * result.limit, result.total);

  return (
    <div className="space-y-7 font-inter">
      {/* Editorial Header */}
      <header className="border-b border-[var(--editorial-border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="font-swiss text-3xl sm:text-4xl">Discover people</h1>
          <p className="text-sm text-[var(--text-secondary)]">Find a peer, a collaborator or someone a step ahead.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select className="bp-outline text-sm!" aria-label="Order members" value={sort}
            onChange={e => { setSort(e.target.value === 'recommended' ? 'recommended' : 'directory'); setPage(1); }}>
            <option value="recommended">Recommended</option>
            <option value="directory">Directory order</option>
          </select>
          <button
            type="button"
            onClick={onOpenConnectLobby}
            className="px-3.5 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] hover:text-[var(--editorial-cobalt)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-2 cursor-pointer"
          >
            <Radio className="w-3.5 h-3.5" />
            Connect Live
          </button>
        </div>
      </header>

      {/* Prominent Search & Compact Editorial Filter Bar */}
      <section aria-label="Search and filter members" className="bp-panel p-4 sm:p-5 space-y-3">
        {/* Search Input */}
        <div className="relative rounded-xl border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] focus-within:border-[var(--editorial-cobalt)] transition-colors">
          <Search
            className="w-4 h-4 text-[var(--editorial-ink-subtle)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search members by name, role, skill, or interest"
            placeholder="Search people or skills" maxLength={100}
            className="w-full h-11 pl-10 pr-10 bg-transparent text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none"
          />
          {searchInput && (
            <button
              type="button"
              aria-label="Clear search query"
              onClick={() => setSearchInput('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Compact Filter Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {/* User Type Segmented Strip */}
            <div
              role="group"
              aria-label="Filter by member group"
              className="inline-flex flex-wrap rounded-xl p-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]"
            >
              {(
                [
                  { id: 'all', label: 'Everyone' },
                  { id: 'students', label: 'Students' },
                  { id: 'professionals', label: 'Professionals' },
                ] as { id: DiscoverAudienceFilter; label: string }[]
              ).map((opt) => {
                const active = audience === opt.id && !category;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setAudience(opt.id);
                      setCategory('');
                      setPage(1);
                    }}
                    className={`px-3 h-8 text-xs font-swiss font-medium cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                        : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Specific Category Select */}
            <select
              aria-label="Filter by exact background"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                if (e.target.value) setAudience('all');
                setPage(1);
              }}
              className="h-8 px-2.5 border border-[var(--editorial-border)] bg-[var(--editorial-bg)] text-xs font-swiss font-medium text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)] cursor-pointer"
            >
              <option value="">All backgrounds</option>
              {CATEGORY_OPTIONS.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            {/* Availability Select */}
            <select
              aria-label="Filter by availability"
              value={availability}
              onChange={(e) => {
                setAvailability(e.target.value as DiscoverAvailabilityFilter);
                setPage(1);
              }}
              className="h-8 px-2.5 border border-[var(--editorial-border)] bg-[var(--editorial-bg)] text-xs font-swiss font-medium text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)] cursor-pointer"
            >
              <option value="all">Any availability</option>
              <option value="online">Online now</option>
              <option value="available">Open to connect</option>
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs font-swiss font-medium text-[var(--editorial-cobalt)] hover:underline cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>

        {/* Interests Strip */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--editorial-border)]">
          <span className="text-[11px] font-swiss uppercase tracking-[0.1em] text-[var(--editorial-ink-subtle)] mr-1">
            Interests:
          </span>
          <button
            type="button"
            onClick={() => {
              setSelectedInterests([]);
              setPage(1);
            }}
            className={`px-2.5 py-1 text-xs font-swiss border cursor-pointer transition-colors ${
              selectedInterests.length === 0
                ? 'border-[var(--editorial-ink)] bg-[var(--editorial-ink)] text-[var(--editorial-bg)] font-medium'
                : 'border-[var(--editorial-border)] text-[var(--editorial-ink-muted)] hover:border-[var(--editorial-border-strong)] hover:text-[var(--editorial-ink)]'
            }`}
          >
            All
          </button>
          {displayedTopics.map((tag) => {
            const active = selectedInterests.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => toggleInterest(tag)}
                className={`px-2.5 py-1 text-xs font-swiss border cursor-pointer transition-colors ${
                  active
                    ? 'border-[var(--editorial-cobalt)] bg-[var(--editorial-cobalt)] text-white font-medium'
                    : 'border-[var(--editorial-border)] text-[var(--editorial-ink-muted)] hover:border-[var(--editorial-border-strong)] hover:text-[var(--editorial-ink)]'
                }`}
              >
                {tag}
              </button>
            );
          })}
          {INTEREST_OPTIONS.length > 7 && (
            <button
              type="button"
              onClick={() => setShowAllTopics((prev) => !prev)}
              className="px-2 py-1 text-[11px] font-swiss text-[var(--editorial-cobalt)] hover:underline cursor-pointer"
            >
              {showAllTopics ? 'Less' : `+${INTEREST_OPTIONS.length - 7} more`}
            </button>
          )}
        </div>
      </section>

      {/* Results Area */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="min-w-0 bp-panel p-6 space-y-4 animate-pulse"
            >
              <div className="flex items-start gap-3.5">
                <div className="w-12 h-12 rounded-full bg-[var(--editorial-surface)] shrink-0" />
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-full max-w-36 bg-[var(--editorial-surface)]" />
                  <div className="h-3 w-full max-w-52 bg-[var(--editorial-surface)]" />
                </div>
              </div>
              <div className="h-3 w-full bg-[var(--editorial-surface)]" />
              <div className="h-3 w-3/4 bg-[var(--editorial-surface)]" />
              <div className="pt-3 border-t border-[var(--editorial-border)] flex justify-between">
                <div className="h-7 w-24 bg-[var(--editorial-surface)]" />
                <div className="h-7 w-32 bg-[var(--editorial-surface)]" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="border border-[var(--editorial-border)] bg-[var(--editorial-surface)] p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              Could not load directory
            </h2>
            <p className="text-sm text-[var(--editorial-ink-muted)]">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => void loadUsers()}
            className="px-4 h-9 bg-[var(--editorial-cobalt)] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer self-start sm:self-auto shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Try again
          </button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="border border-[var(--editorial-border)] bg-[var(--editorial-surface)] p-7 sm:p-10 space-y-5">
          <div className="space-y-2 max-w-xl">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              {hasActiveFilters ? 'No matching profiles' : 'Quiet right now'}
            </p>
            <h2 className="font-swiss font-semibold text-xl sm:text-2xl text-[var(--editorial-ink)]">
              {hasActiveFilters
                ? 'No members match all of your current filters.'
                : 'No registered members are visible at the moment.'}
            </h2>
            <p className="text-sm text-[var(--editorial-ink-muted)] leading-relaxed">
              {hasActiveFilters
                ? 'Try clearing an interest tag, switching availability back to Any availability, or searching with a broader term.'
                : 'You can step into Connect Live to pair with someone available for a real-time conversation right now.'}
            </p>
          </div>

          {hasActiveFilters && (
            <ul className="text-xs text-[var(--editorial-ink-muted)] space-y-1 border-l-2 border-[var(--editorial-cobalt)] pl-3">
              {debouncedQuery && (
                <li>
                  Search keyword: <strong className="text-[var(--editorial-ink)]">{debouncedQuery}</strong>
                </li>
              )}
              {audience !== 'all' && (
                <li>
                  Group: <strong className="text-[var(--editorial-ink)]">{audience}</strong>
                </li>
              )}
              {category && (
                <li>
                  Background: <strong className="text-[var(--editorial-ink)]">{category}</strong>
                </li>
              )}
              {availability !== 'all' && (
                <li>
                  Availability: <strong className="text-[var(--editorial-ink)]">{availability}</strong>
                </li>
              )}
              {selectedInterests.length > 0 && (
                <li>
                  Interests:{' '}
                  <strong className="text-[var(--editorial-ink)]">
                    {selectedInterests.join(', ')}
                  </strong>
                </li>
              )}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium cursor-pointer"
              >
                Reset all filters
              </button>
            )}
            <button
              type="button"
              onClick={onOpenConnectLobby}
              className="px-4 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] text-[var(--editorial-ink)] font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
            >
              <Radio className="w-3.5 h-3.5" />
              Try Connect Live
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex items-center justify-between text-xs text-[var(--editorial-ink-subtle)]">
            <span>
              Showing{' '}
              <strong className="text-[var(--editorial-ink)] font-swiss tabular-nums">
                {startIndex}–{endIndex}
              </strong>{' '}
              of{' '}
              <strong className="text-[var(--editorial-ink)] font-swiss tabular-nums">
                {result.total}
              </strong>{' '}
              {result.total === 1 ? 'person' : 'people'}
            </span>
            <span className="font-swiss text-[11px] uppercase tracking-[0.08em]">
              Click any skill to search
            </span>
          </div>

          {/* Profile grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleItems.map((user) => {
              const presence = getPresenceMeta(user.presenceStatus);
              const reason = connectionReason(currentUser, user);
              const skills = (user.skills || []).slice(0, 3);
              const interests = (user.interests || []).slice(0, 3);

              return (
                <article
                  key={user.id}
                  className="min-w-0 bp-panel bg-[var(--editorial-bg)] hover:bg-[var(--editorial-surface)]/50 transition-colors p-5 sm:p-6 flex flex-col justify-between gap-5"
                >
                  <div className="space-y-3.5">
                    {/* Profile Header */}
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => onViewProfile(user)}
                        className="flex items-start gap-3.5 min-w-0 text-left group cursor-pointer"
                      >
                        <Avatar
                          name={user.displayName}
                          src={user.avatarUrl}
                          size="lg"
                          online={presence.isOnline}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)] group-hover:text-[var(--editorial-cobalt)] transition-colors truncate">
                              {user.displayName}
                            </h2>
                            <span className="rounded-full px-2 py-0.5 text-[11px] font-swiss border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[var(--editorial-ink-muted)]">
                              {user.category}
                            </span>
                          </div>
                          <p className="text-xs sm:text-[13px] text-[var(--editorial-ink-muted)] mt-0.5 line-clamp-1">
                            {user.headline || user.category}
                          </p>
                        </div>
                      </button>

                      {/* Accurate Presence Pill */}
                      <span
                        title={`Availability: ${presence.label}`}
                        className="inline-flex items-center gap-1.5 text-[11px] font-swiss text-[var(--editorial-ink-subtle)] shrink-0 pt-0.5"
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${presence.dotClass}`} />
                        {presence.label}
                      </span>
                    </div>

                    {reason && <p className="text-xs font-semibold text-[var(--accent)] break-words">{reason}</p>}
                    {/* Bio */}
                    {user.bio ? (
                      <p className="text-xs sm:text-[13px] text-[var(--editorial-ink-muted)] leading-relaxed line-clamp-2">
                        {user.bio}
                      </p>
                    ) : (
                      <p className="text-xs text-[var(--editorial-ink-subtle)] italic">
                        Open to thoughtful conversations on BeyondPeer.
                      </p>
                    )}

                    {/* Shared Interests & Clickable Skills */}
                    {(interests.length > 0 || skills.length > 0) && (
                      <div className="space-y-2 pt-1">
                        {interests.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {interests.map((interest) => {
                              const isSelected = selectedInterests.includes(interest);
                              return (
                                <button
                                  key={interest}
                                  type="button"
                                  onClick={() => toggleInterest(interest)}
                                  className={`px-2 py-0.5 text-[11px] font-swiss border cursor-pointer transition-colors ${
                                    isSelected
                                      ? 'border-[var(--editorial-cobalt)] bg-[var(--editorial-cobalt)] text-white'
                                      : 'border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[var(--editorial-ink)] hover:border-[var(--editorial-cobalt)]'
                                  }`}
                                >
                                  {interest}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {skills.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--editorial-ink-subtle)]">
                            <span className="font-swiss uppercase tracking-[0.08em]">Skills:</span>
                            {skills.map((skill, idx) => (
                              <React.Fragment key={skill}>
                                <button
                                  type="button"
                                  onClick={() => setSearchInput(skill)}
                                  className="hover:text-[var(--editorial-cobalt)] hover:underline cursor-pointer"
                                >
                                  {skill}
                                </button>
                                {idx < skills.length - 1 && <span>·</span>}
                              </React.Fragment>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Actions Row */}
                  <div className="pt-3.5 border-t border-[var(--editorial-border)] flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onViewProfile(user)}
                      className="group inline-flex items-center gap-1.5 text-xs font-swiss font-medium text-[var(--editorial-ink)] hover:text-[var(--editorial-cobalt)] cursor-pointer"
                    >
                      View Profile
                      <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                    </button>

                    {!currentUser.isMinor && (
                      <button className="bp-link" onClick={() => onPlan(user.id)}>
                        <CalendarPlus size={15} /> Plan a chat
                      </button>
                    )}
                    {renderConnectionAction(user)}
                  </div>
                </article>
              );
            })}
          </div>

          {/* Pagination */}
          {result.totalPages > 1 && (
            <nav
              aria-label="Directory pagination"
              className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--editorial-border)]"
            >
              <span className="text-xs font-swiss text-[var(--editorial-ink-subtle)] tabular-nums">
                Page <strong className="text-[var(--editorial-ink)]">{result.page}</strong> of{' '}
                <strong className="text-[var(--editorial-ink)]">{result.totalPages}</strong>
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!result.hasPrev}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 h-8 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!result.hasNext}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 h-8 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </nav>
          )}
        </div>
      )}
    </div>
  );
};
