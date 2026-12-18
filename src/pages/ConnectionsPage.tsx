import React, { useMemo, useState } from 'react';
import { Check, Clock, MessageSquare, Radio, Search, UserMinus, X } from 'lucide-react';
import { Avatar } from '../components/ui/Avatar';
import type { ConnectionRecord, UserProfile } from '../types/domain';

interface ConnectionsPageProps {
  connections: ConnectionRecord[];
  onAccept: (connectionId: string) => Promise<void> | void;
  onRejectOrRemove: (connectionId: string) => Promise<void> | void;
  onOpenProfile: (user: UserProfile) => void;
  onOpenChat: (user: UserProfile) => Promise<void> | void;
  onExploreMatches: () => void;
}

export const ConnectionsPage: React.FC<ConnectionsPageProps> = ({
  connections,
  onAccept,
  onRejectOrRemove,
  onOpenProfile,
  onOpenChat,
  onExploreMatches,
}) => {
  const [tab, setTab] = useState<'accepted' | 'pending'>(() =>
    connections.some((c) => c.status === 'pending_incoming') ? 'pending' : 'accepted'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const accepted = useMemo(
    () => connections.filter((c) => c.status === 'accepted'),
    [connections]
  );
  const pendingIncoming = useMemo(
    () => connections.filter((c) => c.status === 'pending_incoming'),
    [connections]
  );
  const pendingOutgoing = useMemo(
    () => connections.filter((c) => c.status === 'pending_outgoing'),
    [connections]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filterList = (list: ConnectionRecord[]) => {
    if (!normalizedQuery) return list;
    return list.filter(
      (c) =>
        c.user.displayName.toLowerCase().includes(normalizedQuery) ||
        (c.user.headline || '').toLowerCase().includes(normalizedQuery) ||
        (c.sharedTopic || '').toLowerCase().includes(normalizedQuery)
    );
  };

  const filteredAccepted = useMemo(() => filterList(accepted), [accepted, normalizedQuery]);
  const filteredIncoming = useMemo(
    () => filterList(pendingIncoming),
    [pendingIncoming, normalizedQuery]
  );
  const filteredOutgoing = useMemo(
    () => filterList(pendingOutgoing),
    [pendingOutgoing, normalizedQuery]
  );

  const totalPending = pendingIncoming.length + pendingOutgoing.length;

  const isOnline = (user: UserProfile) =>
    user.presenceStatus === 'ONLINE' ||
    user.presenceStatus === 'AVAILABLE' ||
    user.presenceStatus === 'MATCHING';

  const runAction = async (id: string, fn: () => Promise<void> | void) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const renderPersonRow = (conn: ConnectionRecord) => {
    const busy = busyId === conn.id;
    return (
      <div
        key={conn.id}
        className="px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[var(--editorial-surface)]/45 transition-colors"
      >
        <button
          type="button"
          onClick={() => onOpenProfile(conn.user)}
          className="flex items-start gap-3.5 min-w-0 text-left group cursor-pointer"
        >
          <Avatar
            name={conn.user.displayName}
            src={conn.user.avatarUrl}
            size="md"
            online={isOnline(conn.user)}
          />
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="font-swiss font-semibold text-sm text-[var(--editorial-ink)] group-hover:text-[var(--editorial-cobalt)] truncate">
                {conn.user.displayName}
              </p>
              <span className="rounded-full px-2 py-0.5 text-[11px] font-swiss border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[var(--editorial-ink-muted)]">
                {conn.user.category}
              </span>
            </div>
            <p className="text-xs text-[var(--editorial-ink-muted)] truncate">
              {conn.user.headline || conn.user.category}
            </p>
            {(conn.sharedTopic || conn.connectedAt) && (
              <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
                {conn.sharedTopic ? `Topic: ${conn.sharedTopic}` : ''}
                {conn.sharedTopic && conn.connectedAt ? ' · ' : ''}
                {conn.connectedAt ? `Connected ${conn.connectedAt}` : ''}
              </p>
            )}
          </div>
        </button>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
          {conn.status === 'accepted' ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(conn.id, () => onOpenChat(conn.user))}
                className="px-3.5 h-8 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                {busy ? 'Opening...' : 'Message'}
              </button>
              <button
                type="button"
                disabled={busy}
                title="Remove connection"
                aria-label={`Remove ${conn.user.displayName}`}
                onClick={() => void runAction(conn.id, () => onRejectOrRemove(conn.id))}
                className="w-8 h-8 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-subtle)] hover:text-[var(--danger)] cursor-pointer disabled:opacity-50"
              >
                <UserMinus className="w-3.5 h-3.5" />
              </button>
            </>
          ) : conn.status === 'pending_incoming' ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(conn.id, () => onAccept(conn.id))}
                className="px-3.5 h-8 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {busy ? 'Accepting...' : 'Accept'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(conn.id, () => onRejectOrRemove(conn.id))}
                className="px-3 h-8 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-ink)] font-swiss text-xs font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <X className="w-3.5 h-3.5" />
                Decline
              </button>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1 px-2.5 h-8 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[11px] font-swiss text-[var(--editorial-ink-muted)]">
                <Clock className="w-3 h-3" />
                Awaiting response
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(conn.id, () => onRejectOrRemove(conn.id))}
                className="px-3 h-8 border border-[var(--editorial-border)] text-xs font-swiss text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-4xl space-y-7 font-inter">
      <header className="border-b border-[var(--editorial-border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
            Your Circle
          </p>
          <h1 className="font-swiss font-semibold text-3xl tracking-[-0.03em] text-[var(--editorial-ink)]">
            Connections
          </h1>
          <p className="text-sm text-[var(--editorial-ink-muted)]">
            Manage your network and invitations.
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-xl p-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setTab('accepted')}
            className={`px-3.5 h-9 text-xs font-swiss font-medium cursor-pointer transition-colors ${
              tab === 'accepted'
                ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
            }`}
          >
            Connected ({accepted.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('pending')}
            className={`px-3.5 h-9 text-xs font-swiss font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
              tab === 'pending'
                ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
            }`}
          >
            Requests ({totalPending})
            {pendingIncoming.length > 0 && tab !== 'pending' && (
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--editorial-cobalt)]" />
            )}
          </button>
        </div>
      </header>

      {connections.length > 0 && (
        <div className="relative rounded-xl border border-[var(--editorial-border)] bg-[var(--editorial-bg)] focus-within:border-[var(--editorial-cobalt)]">
          <Search
            className="w-4 h-4 text-[var(--editorial-ink-subtle)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter connections by name, headline, or shared topic..."
            className="w-full h-10 pl-10 pr-8 bg-transparent text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear filter"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {tab === 'accepted' ? (
        filteredAccepted.length === 0 ? (
          <div className="rounded-2xl bg-[var(--editorial-bg)] border border-dashed border-[var(--editorial-border-strong)] p-8 text-center space-y-3">
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              {normalizedQuery ? 'No matching connections' : 'No accepted connections yet'}
            </h2>
            <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)] max-w-md mx-auto leading-relaxed">
              {normalizedQuery
                ? `No connected peers match "${searchQuery}".`
                : 'Send a connection request during a session or browse Discover to connect with peers.'}
            </p>
            {!normalizedQuery && (
              <button
                type="button"
                onClick={onExploreMatches}
                className="px-4 h-9 bg-[var(--editorial-cobalt)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5" />
                Open Connect Live
              </button>
            )}
          </div>
        ) : (
          <div className="bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
            {filteredAccepted.map(renderPersonRow)}
          </div>
        )
      ) : filteredIncoming.length === 0 && filteredOutgoing.length === 0 ? (
        <div className="rounded-2xl bg-[var(--editorial-bg)] border border-dashed border-[var(--editorial-border-strong)] p-8 text-center space-y-2">
          <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
            {normalizedQuery ? 'No matching requests' : 'No pending invitations'}
          </h2>
          <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)] max-w-md mx-auto leading-relaxed">
            Incoming invitations to stay connected and requests you have sent will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {filteredIncoming.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
                Incoming Requests ({filteredIncoming.length})
              </h2>
              <div className="bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
                {filteredIncoming.map(renderPersonRow)}
              </div>
            </section>
          )}

          {filteredOutgoing.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                Sent Requests ({filteredOutgoing.length})
              </h2>
              <div className="bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
                {filteredOutgoing.map(renderPersonRow)}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};
