import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Check,
  CheckCheck,
  Compass,
  Flag,
  MessageSquare,
  PhoneOff,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { conversationStarters } from '../utils/conversation';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import {
  BackendConversation,
  formatMessageTimestamp,
  getConversationsApi,
} from '../services/messagingService';
import type { ChatMessage, ConnectionRecord, UserProfile } from '../types/domain';

interface ChatPageProps {
  peer: UserProfile | null;
  topic: string;
  conversationId: string | null;
  currentUserId: string;
  initialMessages: ChatMessage[];
  connections?: ConnectionRecord[];
  isConnected: boolean;
  isConnectionPending: boolean;
  isTyping?: boolean;
  conversationEnded?: boolean;
  onSendMessage: (peerId: string, content: string, clientMessageId?: string) => void;
  onRetryMessage?: (failedMessage: ChatMessage) => void;
  onLoadOlderMessages?: (conversationId: string, beforeMessageId: string) => Promise<number>;
  onTypingChange?: (isTyping: boolean) => void;
  onSelectConversation?: (
    peer: UserProfile,
    topic: string,
    conversationId: string,
    isEnded?: boolean
  ) => void;
  onOpenConnectionChat?: (peer: UserProfile) => Promise<void> | void;
  onRequestConnection: () => void;
  onBlockUser: (peer: UserProfile) => void;
  onReportUser: (peer: UserProfile, reason: string, details: string) => void;
  onViewPeerProfile: (peer: UserProfile) => void;
  onSkipToLobby: () => void;
  onEndConversation: () => void;
  onGoToDiscover?: () => void;
}

const REPORT_REASONS = [
  'Harassment or disrespectful behavior',
  'Spam or unsolicited promotion',
  'Inappropriate or unsafe content',
  'Impersonation or misleading profile',
];

function isPeerOnline(peer?: UserProfile | null): boolean {
  if (!peer?.presenceStatus) return false;
  return (
    peer.presenceStatus === 'ONLINE' ||
    peer.presenceStatus === 'AVAILABLE' ||
    peer.presenceStatus === 'MATCHING'
  );
}

export const ChatPage: React.FC<ChatPageProps> = ({
  peer,
  topic,
  conversationId,
  currentUserId,
  initialMessages,
  connections = [],
  isConnected,
  isConnectionPending,
  isTyping = false,
  conversationEnded = false,
  onSendMessage,
  onRetryMessage,
  onLoadOlderMessages,
  onTypingChange,
  onSelectConversation,
  onOpenConnectionChat,
  onRequestConnection,
  onBlockUser,
  onReportUser,
  onViewPeerProfile,
  onSkipToLobby,
  onEndConversation,
  onGoToDiscover,
}) => {
  // Drafts stay in memory and never cross conversations.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = conversationId ? drafts[conversationId] ?? '' : '';
  const setDraft = (value: string) => {
    if (conversationId) setDrafts(prev => ({ ...prev, [conversationId]: value }));
  };
  const composer = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [conversations, setConversations] = useState<BackendConversation[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [convsError, setConvsError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlderMap, setHasOlderMap] = useState<Record<string, boolean>>({});
  const [mobileShowList, setMobileShowList] = useState(() => !conversationId);

  const [reportOpen, setReportOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetails, setReportDetails] = useState('');

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActiveRef = useRef(false);

  const loadConversations = useCallback(async () => {
    setConvsLoading(true);
    setConvsError(null);
    try {
      const list = await getConversationsApi();
      setConversations(Array.isArray(list) ? list : []);
    } catch {
      setConvsError('Unable to load your conversation history.');
    } finally {
      setConvsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations, conversationId]);

  useEffect(() => {
    if (conversationId) {
      setMobileShowList(false);
    } else {
      setMobileShowList(true);
    }
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [initialMessages.length, isTyping, conversationId]);

  useEffect(() => {
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (typingActiveRef.current) {
        typingActiveRef.current = false;
        onTypingChange?.(false);
      }
    };
  }, [conversationId, onTypingChange]);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    if (!onTypingChange || conversationEnded || !conversationId) return;

    if (val.trim().length > 0 && !typingActiveRef.current) {
      typingActiveRef.current = true;
      onTypingChange(true);
    }

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      if (typingActiveRef.current) {
        typingActiveRef.current = false;
        onTypingChange(false);
      }
    }, 1800);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || conversationEnded || !peer) return;

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    if (typingActiveRef.current) {
      typingActiveRef.current = false;
      onTypingChange?.(false);
    }

    setDraft('');
    onSendMessage(peer.id, content);
  };

  const handleLoadOlder = async () => {
    if (!conversationId || !onLoadOlderMessages || initialMessages.length === 0) return;
    const oldest = initialMessages[0];
    setLoadingOlder(true);
    try {
      const count = await onLoadOlderMessages(conversationId, oldest.id);
      if (count < 50) {
        setHasOlderMap((prev) => ({ ...prev, [conversationId]: false }));
      }
    } finally {
      setLoadingOlder(false);
    }
  };

  const canShowLoadOlder =
    Boolean(conversationId && onLoadOlderMessages) &&
    initialMessages.length >= 50 &&
    (conversationId ? hasOlderMap[conversationId] !== false : false);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredConversations = useMemo(() => {
    const withPeer = conversations.filter((c) => Boolean(c.peer));
    if (!normalizedQuery) return withPeer;
    return withPeer.filter((c) => {
      const name = c.peer?.displayName?.toLowerCase() || '';
      const t = c.topic?.toLowerCase() || '';
      const headline = c.peer?.headline?.toLowerCase() || '';
      return (
        name.includes(normalizedQuery) ||
        t.includes(normalizedQuery) ||
        headline.includes(normalizedQuery)
      );
    });
  }, [conversations, normalizedQuery]);

  const existingPeerIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      if (c.peer?.id) set.add(c.peer.id);
    }
    return set;
  }, [conversations]);

  const acceptedConnectionsToStart = useMemo(() => {
    const list = connections.filter(
      (c) => c.status === 'accepted' && !existingPeerIds.has(c.user.id)
    );
    if (!normalizedQuery) return list;
    return list.filter(
      (c) =>
        c.user.displayName.toLowerCase().includes(normalizedQuery) ||
        (c.user.headline || '').toLowerCase().includes(normalizedQuery)
    );
  }, [connections, existingPeerIds, normalizedQuery]);

  return (
    <div className="h-[calc(100dvh-3.75rem)] lg:h-[calc(100dvh-4.5rem)] lg:rounded-2xl pb-[env(safe-area-inset-bottom)] border border-[var(--editorial-border)] bg-[var(--editorial-bg)] flex overflow-hidden font-inter">
      {/* Left Conversation Sidebar */}
      <aside
        aria-label="Conversations list"
        className={`${
          mobileShowList ? 'flex' : 'hidden md:flex'
        } w-full md:w-72 lg:w-80 shrink-0 border-r border-[var(--editorial-border)] bg-[var(--editorial-bg)] flex-col min-h-0`}
      >
        <div className="p-4 border-b border-[var(--editorial-border)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h1 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
                Messages
              </h1>
              <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
                {conversations.filter((c) => Boolean(c.peer)).length} conversations
              </p>
            </div>
            <button
              type="button"
              onClick={onSkipToLobby}
              title="Find someone new in Connect Live"
              className="px-2.5 h-7 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] text-[11px] font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Radio className="w-3 h-3 text-[var(--editorial-cobalt)]" />
              New Match
            </button>
          </div>

          <div className="relative border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/50 focus-within:border-[var(--editorial-cobalt)]">
            <Search
              className="w-3.5 h-3.5 text-[var(--editorial-ink-subtle)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search people or topics..."
              aria-label="Search conversations"
              className="w-full h-8 pl-8 pr-7 bg-transparent text-xs text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear conversation search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--editorial-border)]">
          {convsLoading ? (
            <div className="p-4 space-y-3 animate-pulse">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-[var(--editorial-surface)]" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 w-28 bg-[var(--editorial-surface)]" />
                    <div className="h-2.5 w-40 bg-[var(--editorial-surface)]" />
                  </div>
                </div>
              ))}
            </div>
          ) : convsError ? (
            <div className="p-4 space-y-2.5 text-xs text-[var(--editorial-ink-muted)]">
              <p>{convsError}</p>
              <button
                type="button"
                onClick={() => void loadConversations()}
                className="inline-flex items-center gap-1.5 font-swiss font-medium text-[var(--editorial-cobalt)] hover:underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
            </div>
          ) : filteredConversations.length === 0 && acceptedConnectionsToStart.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
                {normalizedQuery
                  ? `No conversations matching "${searchQuery}".`
                  : 'No conversations yet. Match with someone live or message a connection.'}
              </p>
              {!normalizedQuery && (
                <button
                  type="button"
                  onClick={onSkipToLobby}
                  className="px-3 h-8 bg-[var(--editorial-cobalt)] text-white font-swiss text-xs font-medium cursor-pointer"
                >
                  Open Connect Live
                </button>
              )}
            </div>
          ) : (
            <>
              {filteredConversations.map((conv) => {
                const cPeer = conv.peer!;
                const isSelected = conv.id === conversationId;
                const online = isPeerOnline(cPeer);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => {
                      onSelectConversation?.(
                        cPeer,
                        conv.topic || 'Matched Conversation',
                        conv.id,
                        conv.status === 'ended'
                      );
                      setMobileShowList(false);
                    }}
                    className={`w-full px-4 py-3 flex items-start gap-3 text-left transition-colors cursor-pointer border-l-2 ${
                      isSelected
                        ? 'border-[var(--editorial-cobalt)] bg-[var(--editorial-surface)]'
                        : 'border-transparent hover:bg-[var(--editorial-surface)]/55'
                    }`}
                  >
                    <Avatar name={cPeer.displayName} src={cPeer.avatarUrl} size="sm" online={online} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-swiss font-semibold text-xs text-[var(--editorial-ink)] truncate">
                          {cPeer.displayName}
                        </p>
                        <span className="text-[10px] text-[var(--editorial-ink-subtle)] shrink-0">
                          {formatMessageTimestamp(conv.created_at)}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--editorial-ink-muted)] truncate mt-0.5">
                        {conv.topic || cPeer.headline || cPeer.category}
                      </p>
                      <span
                        className={`inline-block mt-1 text-[10px] font-swiss ${
                          conv.status === 'active'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-[var(--editorial-ink-subtle)]'
                        }`}
                      >
                        {conv.status === 'active' ? 'Active chat' : 'Ended'}
                      </span>
                    </div>
                  </button>
                );
              })}

              {acceptedConnectionsToStart.length > 0 && (
                <div className="pt-2">
                  <div className="px-4 py-2 text-[10px] font-swiss uppercase tracking-[0.12em] text-[var(--editorial-ink-subtle)] bg-[var(--editorial-surface)]/50">
                    Connected Peers
                  </div>
                  {acceptedConnectionsToStart.map((conn) => (
                    <button
                      key={conn.id}
                      type="button"
                      onClick={() => {
                        void onOpenConnectionChat?.(conn.user);
                        setMobileShowList(false);
                      }}
                      className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[var(--editorial-surface)]/55 cursor-pointer border-t border-[var(--editorial-border)]"
                    >
                      <Avatar
                        name={conn.user.displayName}
                        src={conn.user.avatarUrl}
                        size="sm"
                        online={isPeerOnline(conn.user)}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="font-swiss font-semibold text-xs text-[var(--editorial-ink)] truncate">
                          {conn.user.displayName}
                        </p>
                        <p className="text-[11px] text-[var(--editorial-ink-subtle)] truncate">
                          Start direct conversation
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Right Active Thread Canvas */}
      <section
        aria-label="Active conversation"
        className={`${
          mobileShowList ? 'hidden md:flex' : 'flex'
        } flex-1 flex-col min-w-0 min-h-0 bg-[var(--editorial-bg)]`}
      >
        {peer && conversationId ? (
          <>
            {/* Thread Header */}
            <header className="px-4 sm:px-5 py-3 border-b border-[var(--editorial-border)] flex flex-wrap items-center justify-between gap-3 bg-[var(--editorial-bg)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileShowList(true)}
                  aria-label="Back to conversations list"
                  className="md:hidden w-8 h-8 -ml-1 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink)] cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => onViewPeerProfile(peer)}
                  className="flex items-center gap-3 min-w-0 text-left group cursor-pointer"
                >
                  <Avatar
                    name={peer.displayName}
                    src={peer.avatarUrl}
                    size="md"
                    online={!conversationEnded || isPeerOnline(peer)}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="font-swiss font-semibold text-sm text-[var(--editorial-ink)] group-hover:text-[var(--editorial-cobalt)] truncate">
                        {peer.displayName}
                      </h2>
                      <span className="hidden sm:inline px-2 py-0.5 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[11px] font-swiss text-[var(--editorial-ink-muted)] truncate max-w-[220px]">
                        {topic}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--editorial-ink-subtle)] truncate">
                      {peer.headline || peer.category}
                    </p>
                  </div>
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {isConnected ? (
                  <span className="inline-flex items-center gap-1 px-2.5 h-8 border border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs font-swiss font-medium">
                    <UserCheck className="w-3.5 h-3.5" />
                    Connected
                  </span>
                ) : isConnectionPending ? (
                  <span className="inline-flex items-center px-2.5 h-8 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-xs font-swiss text-[var(--editorial-ink-muted)]">
                    Request Sent
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={onRequestConnection}
                    className="px-3 h-8 border border-[var(--editorial-cobalt)] text-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt)] hover:text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Request Connection
                  </button>
                )}

                <button
                  type="button"
                  onClick={onSkipToLobby}
                  className="px-2.5 h-8 border border-[var(--editorial-border)] hover:border-[var(--editorial-border-strong)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Next</span>
                </button>

                <button
                  type="button"
                  title="Report user"
                  aria-label="Report user"
                  onClick={() => setReportOpen(true)}
                  className="w-8 h-8 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  title="Block user"
                  aria-label="Block user"
                  onClick={() => setBlockOpen(true)}
                  className="w-8 h-8 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-subtle)] hover:text-[var(--danger)] cursor-pointer"
                >
                  <Ban className="w-3.5 h-3.5" />
                </button>

                {!conversationEnded && (
                  <button
                    type="button"
                    onClick={onEndConversation}
                    className="px-3 h-8 border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    End
                  </button>
                )}
              </div>
            </header>

            {/* Message History */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-3.5 bg-[var(--editorial-bg)]">
              <div className="text-center pb-2 space-y-2">
                {canShowLoadOlder && (
                  <div>
                    <button
                      type="button"
                      disabled={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                      className="px-3 py-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[11px] font-swiss text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer disabled:opacity-50"
                    >
                      {loadingOlder ? 'Loading earlier messages...' : 'Load earlier messages'}
                    </button>
                  </div>
                )}
                <span className="inline-block px-3 py-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-xs text-[var(--editorial-ink-muted)]">
                  Topic: <strong className="font-swiss text-[var(--editorial-ink)]">{topic}</strong>
                </span>
              </div>

              {initialMessages.length === 0 ? (
                <div className="py-12 text-center text-xs text-[var(--editorial-ink-subtle)]">
                  {conversationEnded ? 'No messages in this conversation.' : (
                    <>
                      <p className="text-sm font-medium">Say hello to {peer.displayName}</p>
                      <p className="mt-1 mb-4">Choose a starter to edit before sending.</p>
                      {!draft && conversationStarters(peer, topic).map(line => (
                        <button key={line} className="block mx-auto max-w-full break-words text-sm mb-2 bg-[var(--accent-soft)] text-[var(--accent)] px-4 py-2"
                          onClick={() => { setDraft(line); composer.current?.focus(); }}>
                          {line}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              ) : (
                initialMessages.map((msg) => {
                  const isSelf = msg.senderId === currentUserId;
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`rounded-2xl max-w-[82%] sm:max-w-[68%] px-4 py-2.5 text-sm leading-relaxed break-words ${
                          isSelf
                            ? 'rounded-br-sm! bg-[var(--editorial-cobalt)] text-white'
                            : 'rounded-bl-sm! bg-[var(--editorial-surface)] border border-[var(--editorial-border)] text-[var(--editorial-ink)]'
                        }`}
                      >
                        {msg.content}
                      </div>

                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--editorial-ink-subtle)] px-0.5">
                        <span className="tabular-nums">{formatMessageTimestamp(msg.createdAt)}</span>
                        {isSelf && msg.status === 'sending' && <span>Sending...</span>}
                        {isSelf && msg.status === 'read' && (
                          <span className="inline-flex items-center gap-0.5 text-[var(--editorial-cobalt)]">
                            <CheckCheck className="w-3 h-3" aria-label="Read" />
                            <span>Read</span>
                          </span>
                        )}
                        {isSelf && msg.status === 'delivered' && (
                          <CheckCheck className="w-3 h-3" aria-label="Delivered" />
                        )}
                        {isSelf && msg.status === 'sent' && (
                          <Check className="w-3 h-3" aria-label="Sent" />
                        )}
                        {isSelf && msg.status === 'failed' && onRetryMessage && (
                          <button
                            type="button"
                            onClick={() => onRetryMessage(msg)}
                            className="inline-flex items-center gap-1 text-[var(--danger)] font-swiss font-medium hover:underline cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Failed · Retry
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {isTyping && !conversationEnded && (
                <div className="text-xs text-[var(--editorial-ink-subtle)] italic">
                  {peer.displayName} is typing...
                </div>
              )}

              <div ref={bottomRef} />
            </div>

            {/* Footer Composer / Ended Banner */}
            {conversationEnded ? (
              <div className="px-4 sm:px-5 py-4 border-t border-[var(--editorial-border)] bg-[var(--editorial-surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-[var(--editorial-ink-muted)]">
                  This conversation has ended. Keep in touch with {peer.displayName} or start a new
                  session.
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!isConnected && !isConnectionPending && (
                    <button
                      type="button"
                      onClick={onRequestConnection}
                      className="px-3.5 h-8 border border-[var(--editorial-cobalt)] text-[var(--editorial-cobalt)] font-swiss text-xs font-medium cursor-pointer"
                    >
                      Request Connection
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onSkipToLobby}
                    className="px-4 h-8 bg-[var(--editorial-cobalt)] text-white font-swiss text-xs font-medium cursor-pointer"
                  >
                    Find Someone New
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="px-4 sm:px-5 py-3 border-t border-[var(--editorial-border)] bg-[var(--editorial-bg)] flex items-center gap-2.5"
              >
                <input
                  type="text"
                  ref={composer}
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value)}
                  placeholder={`Message ${peer.displayName}...`}
                  aria-label={`Message ${peer.displayName}`}
                  className="flex-1 min-w-0 h-10 px-3.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
                />
                <button
                  type="submit"
                  aria-label="Send message"
                  disabled={!draft.trim()}
                  className="px-4 h-10 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            )}

            {/* Report Modal */}
            <Modal
              open={reportOpen}
              onClose={() => setReportOpen(false)}
              title={`Report ${peer.displayName}`}
              description="Reports go directly to BeyondPeer moderation review."
            >
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Reason
                  </label>
                  <select
                    value={reportReason}
                    onChange={(e) => setReportReason(e.target.value)}
                    className="w-full h-9 px-3 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)]"
                  >
                    {REPORT_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                    Details (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={reportDetails}
                    onChange={(e) => setReportDetails(e.target.value)}
                    placeholder="Share brief context for safety reviewers..."
                    className="w-full px-3 py-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)]"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setReportOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      onReportUser(peer, reportReason, reportDetails);
                      setReportDetails('');
                      setReportOpen(false);
                    }}
                  >
                    Submit Report
                  </Button>
                </div>
              </div>
            </Modal>

            {/* Block Modal */}
            <Modal
              open={blockOpen}
              onClose={() => setBlockOpen(false)}
              title={`Block ${peer.displayName}?`}
              description="This immediately ends the chat and prevents future matching or messages."
            >
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setBlockOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    setBlockOpen(false);
                    onBlockUser(peer);
                  }}
                >
                  Block User
                </Button>
              </div>
            </Modal>
          </>
        ) : (
          /* Empty Selection State */
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="w-11 h-11 border border-[var(--editorial-border-strong)] bg-[var(--editorial-surface)] flex items-center justify-center">
              <MessageSquare className="w-5 h-5 text-[var(--editorial-cobalt)]" />
            </div>
            <div className="space-y-1.5 max-w-sm">
              <h2 className="font-swiss font-semibold text-lg text-[var(--editorial-ink)]">
                Select a conversation
              </h2>
              <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)] leading-relaxed">
                Pick an existing chat from the left, or meet someone new right now in Connect Live
                or Discover.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onSkipToLobby}
                className="px-4 h-9 bg-[var(--editorial-cobalt)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5" />
                Connect Live
              </button>
              {onGoToDiscover && (
                <button
                  type="button"
                  onClick={onGoToDiscover}
                  className="px-4 h-9 border border-[var(--editorial-border-strong)] text-[var(--editorial-ink)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Compass className="w-3.5 h-3.5" />
                  Browse Discover
                </button>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
