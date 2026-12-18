import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  BriefcaseBusiness,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronRight,
  Code2,
  Globe2,
  Handshake,
  Lightbulb,
  MessageCircle,
  Mic,
  Radio,
  RefreshCw,
  Rocket,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Avatar } from '../components/ui/Avatar';
import { useRouter } from '../router/Router';
import {
  goals,
  goalIds,
  plans,
  type Goal,
  type Overview,
  type PlanSeed,
  type Suggestion,
  type ChatPlan,
} from '../services/plans';
import { calendarFile, duration, localTimeValue, parseSlot } from '../utils/planTime';
import type { UserProfile } from '../types/domain';
import './plans.css';

const icons: Record<Goal, LucideIcon> = {
  cofounder: Rocket,
  project: Code2,
  career: BriefcaseBusiness,
  mentor: Handshake,
  practice: Mic,
  study: BookOpen,
  feedback: Lightbulb,
  open: MessageCircle,
};
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const displayDate = (value: string) =>
  new Date(value).toLocaleString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
const issue = (err: unknown) => (err instanceof Error ? err.message : 'Please try again.');

function addToCalendar(plan: ChatPlan) {
  const blob = new Blob([calendarFile(plan.id, plan.starts_at, window.location.origin)], {
    type: 'text/calendar;charset=utf-8',
  });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = 'BeyondPeer-chat.ics';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

interface Props {
  seed: PlanSeed;
  onJoin: (peer: UserProfile, topic: string, id: string) => void;
  onLive: (goal: Goal, topic: string) => void;
}

export default function PlansPage({ seed, onJoin, onLive }: Props) {
  const { navigate, searchParams } = useRouter();
  const inbox = searchParams.get('view') === 'upcoming';
  const [goal, setGoal] = useState<Goal>(seed.goal || 'open');
  const [topic, setTopic] = useState((seed.topic || '').slice(0, 255));
  const [peerId, setPeerId] = useState(seed.peerId);
  const [overview, setOverview] = useState<Overview>();
  const [loadError, setLoadError] = useState('');
  const [results, setResults] = useState<Suggestion[]>();
  const [searchError, setSearchError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Suggestion>();
  const [time, setTime] = useState('');
  const [inviteTopic, setInviteTopic] = useState('');
  const [now, setNow] = useState(Date.now());
  const clockDiff = useRef(0);
  const version = useRef(0);
  const modal = useRef<HTMLDialogElement>(null);

  const reload = useCallback(async () => {
    const key = ++version.current;
    try {
      const data = await plans.load();
      if (key !== version.current) return;
      if (!Array.isArray(data.items)) throw new Error('Chat plans are unavailable on this server.');
      clockDiff.current = Date.parse(data.server_time) - Date.now();
      setNow(Date.now() + clockDiff.current);
      setOverview(data);
      setLoadError('');
    } catch (err) {
      if (key === version.current) setLoadError(issue(err));
    }
  }, []);

  useEffect(() => {
    void reload();
    const tick = setInterval(() => setNow(Date.now() + clockDiff.current), 10000);
    const refresh = setInterval(() => {
      if (!document.hidden) void reload();
    }, 30000);
    const resume = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      version.current++;
      clearInterval(tick);
      clearInterval(refresh);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [reload]);

  const ready = !!overview;
  useEffect(() => {
    if (!ready || inbox) return;
    const controller = new AbortController();
    setResults(undefined);
    setSearchError('');
    const timer = setTimeout(() => {
      plans
        .suggest(goal, topic.trim(), peerId, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setResults(data);
        })
        .catch((err) => {
          if (!controller.signal.aborted) setSearchError(issue(err));
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [goal, topic, peerId, ready, inbox, retry]);

  const act = async (fn: () => Promise<unknown>, success: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await fn();
      if (success) {
        setMessage(success);
        await reload();
      }
    } catch (err) {
      setError(issue(err));
      await reload();
    } finally {
      setBusy(false);
    }
  };
  const switchTab = (next: boolean) => {
    navigate(next ? '/plans?view=upcoming' : '/plans', { replace: true });
    setError('');
    setMessage('');
  };
  const invite = (item: Suggestion) => {
    setTime(localTimeValue(new Date(Math.ceil((now + 3600000) / 900000) * 900000)));
    setSelected(item);
    setInviteTopic(topic.trim() || goals[goal]);
    setError('');
    setMessage('');
  };
  useEffect(() => {
    if (selected) modal.current?.showModal();
  }, [selected]);
  const preferences = (accepting: boolean, next: Goal | null) =>
    void act(
      () => plans.setPreferences(accepting, next),
      !accepting
        ? 'New invitations paused.'
        : next
          ? 'Your goal is visible for seven days.'
          : 'Your goal is private. You can receive invitations.'
    );
  const upcoming = (overview?.items ?? []).filter(
    (plan) => Date.parse(plan.starts_at) + (plan.status === 'pending' ? 0 : duration) > now
  );
  const incoming = upcoming.filter((p) => p.status === 'pending' && p.incoming).length;
  const retryButton = (
    <button className="bp-link" onClick={() => void reload()}>
      <RefreshCw size={15} />
      Retry
    </button>
  );
  return (
    <div className="plans space-y-6">
      <header className="flex flex-wrap gap-4 justify-between items-center">
        <div>
          <h1 className="font-swiss text-3xl sm:text-4xl">Chat plans</h1>
          <p className="text-sm mt-2 text-[var(--text-secondary)]">
            Arrange a 30-minute text chat, even when your peer is offline.
          </p>
        </div>
        <div className="plan-tabs">
          <button aria-pressed={!inbox} onClick={() => switchTab(false)}>
            Find a peer
          </button>
          <button aria-pressed={!!inbox} onClick={() => switchTab(true)}>
            My plans {incoming > 0 && <b>{incoming}</b>}
          </button>
        </div>
      </header>
      {loadError && (
        <div className="bp-panel p-4 flex items-center gap-3" role="alert">
          {loadError} {retryButton}
        </div>
      )}
      {!overview && !loadError && <p role="status">Loading your plans…</p>}
      {message && (
        <div className="notice" role="status">
          <Check size={16} />
          {message}
        </div>
      )}
      {error && !selected && <p role="alert">{error}</p>}
      {overview &&
        (inbox ? (
          <section className="space-y-4">
            <div className="flex gap-2 items-center justify-between flex-wrap">
              <span className="text-sm inline-flex items-center gap-2 text-[var(--text-secondary)]">
                <Globe2 size={16} />
                Times shown in {timezone}
              </span>
              <button className="bp-link" onClick={() => void reload()}>
                <RefreshCw size={15} />
                Refresh
              </button>
            </div>
            {!upcoming.length && (
              <div className="bp-panel p-10 text-center">
                <CalendarClock className="mx-auto text-[var(--accent)]" size={32} />
                <h2 className="bp-section-title mt-4 mb-2">No upcoming chats</h2>
                <p className="text-sm mb-5 text-[var(--text-secondary)]">
                  Your invitations and confirmed chats will appear here.
                </p>
                <button className="bp-primary" onClick={() => switchTab(false)}>
                  Find a peer <ChevronRight size={16} />
                </button>
              </div>
            )}
            {upcoming.map((plan) => {
              const start = Date.parse(plan.starts_at);
              const accepted = plan.status === 'accepted';
              const active = accepted && now >= start;
              const action = (op: 'accept' | 'decline' | 'cancel') =>
                void act(
                  () => plans.respond(plan.id, op),
                  op === 'accept'
                    ? 'Chat confirmed. Come back here at the scheduled time.'
                    : op === 'cancel'
                      ? 'Plan cancelled. Remove any saved calendar event.'
                      : 'Invitation declined.'
                );
              return (
                <article className="bp-panel p-5 sm:p-6 plan-item" key={plan.id}>
                  <div className="flex gap-3 items-start min-w-0">
                    <Avatar name={plan.peer.displayName} src={plan.peer.avatarUrl} size="md" />
                    <div className="min-w-0 space-y-1.5">
                      <p className="bp-label">
                        {active
                          ? 'Ready to join'
                          : accepted
                            ? 'Confirmed'
                            : plan.incoming
                              ? 'Invitation received'
                              : 'Awaiting reply'}
                      </p>
                      <h2 className="text-lg font-bold">{plan.peer.displayName}</h2>
                      <p className="text-sm">{plan.topic}</p>
                      <p className="text-xs text-[var(--text-secondary)]">
                        {plan.incoming ? 'Their goal' : 'Your goal'} · {goals[plan.goal]}
                      </p>
                      <time
                        className="text-sm font-semibold flex items-center gap-2 pt-1"
                        dateTime={plan.starts_at}
                      >
                        <CalendarClock size={16} />
                        {displayDate(plan.starts_at)}
                      </time>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-3 items-center">
                    {active ? (
                      <button
                        disabled={busy}
                        className="bp-primary"
                        onClick={() =>
                          void act(async () => {
                            const chat = await plans.join(plan.id);
                            onJoin(chat.peer, chat.topic, chat.id);
                          }, '')
                        }
                      >
                        {plan.opened ? 'Open chat' : 'Join chat'} <ArrowUpRight size={16} />
                      </button>
                    ) : accepted ? (
                      <button className="bp-outline" onClick={() => addToCalendar(plan)}>
                        <CalendarPlus size={16} />
                        Add to calendar
                      </button>
                    ) : (
                      plan.incoming && (
                        <button className="bp-primary" disabled={busy} onClick={() => action('accept')}>
                          Accept
                        </button>
                      )
                    )}
                    {!active &&
                      (plan.incoming && !accepted ? (
                        <button disabled={busy} className="bp-outline" onClick={() => action('decline')}>
                          Decline
                        </button>
                      ) : (
                        <button
                          disabled={busy}
                          className="bp-link"
                          onClick={() => {
                            if (window.confirm('Cancel this chat plan?')) action('cancel');
                          }}
                        >
                          Cancel
                        </button>
                      ))}
                  </div>
                </article>
              );
            })}
            {upcoming.length > 0 && (
              <p className="text-xs text-[var(--text-secondary)]">
                Join here at the agreed time. Your chat history stays in Messages. Calendar downloads are
                one-time copies.
              </p>
            )}
          </section>
        ) : (
          <div className="planner-grid">
            <div className="space-y-5 min-w-0">
              <section className="bp-panel p-5 sm:p-6">
                <h2 className="bp-section-title">What’s your goal?</h2>
                <div className="goal-grid" role="group" aria-label="Chat goal">
                  {goalIds.map((id) => {
                    const Icon = icons[id];
                    return (
                      <button
                        key={id}
                        aria-pressed={goal === id}
                        onClick={() => {
                          setGoal(id);
                          setMessage('');
                        }}
                      >
                        <Icon size={18} />
                        {goals[id]}
                      </button>
                    );
                  })}
                </div>
                <label className="plan-field">
                  Topic or question
                  <span className="relative block">
                    <Search size={17} className="absolute top-3.5 left-3 text-[var(--text-muted)]" />
                    <input
                      placeholder="Try a skill, idea or challenge"
                      maxLength={255}
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      className="pl-10!"
                    />
                  </span>
                </label>
                <p className="text-xs leading-relaxed mt-2 text-[var(--text-secondary)]">
                  We compare this with profile text and skills. Only an invited peer sees your question.
                </p>
              </section>
              <aside className="bp-panel p-5 space-y-3">
                <h3 className="font-bold text-lg">Get found this week</h3>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  {overview.goal && overview.visible_until ? (
                    <>
                      Showing <b>{goals[overview.goal]}</b> to eligible peers until{' '}
                      {displayDate(overview.visible_until)}.
                    </>
                  ) : (
                    'Share just your goal with eligible peers for seven days. Your schedule stays private.'
                  )}
                </p>
                <div className="flex items-center gap-3 flex-wrap">
                  {overview.accepting && overview.goal !== goal && (
                    <button
                      className="bp-outline"
                      disabled={busy}
                      onClick={() => preferences(true, goal)}
                    >
                      {overview.goal ? 'Update shared goal' : 'Share goal for 7 days'}
                    </button>
                  )}
                  {overview.goal && (
                    <button className="bp-link" disabled={busy} onClick={() => preferences(true, null)}>
                      Hide goal
                    </button>
                  )}
                </div>
                <label className="flex gap-2 items-center border-t border-[var(--border-subtle)] pt-4 text-sm">
                  <input
                    type="checkbox"
                    checked={overview.accepting}
                    disabled={busy}
                    onChange={(e) => preferences(e.target.checked, null)}
                  />
                  Allow new chat invitations
                </label>
              </aside>
            </div>
            <section className="min-w-0 space-y-4">
              <div className="flex items-center gap-3 justify-between flex-wrap">
                <h2 className="bp-section-title">{peerId ? 'Selected peer' : 'Suggested peers'}</h2>
                {peerId ? (
                  <button className="bp-link" onClick={() => setPeerId(undefined)}>
                    Show everyone
                  </button>
                ) : (
                  <button className="bp-link" onClick={() => onLive(goal, topic)}>
                    <Radio size={16} />
                    Try live matching
                  </button>
                )}
              </div>
              {searchError ? (
                <div role="alert">
                  {searchError}{' '}
                  <button className="bp-link" onClick={() => setRetry((n) => n + 1)}>
                    Retry
                  </button>
                </div>
              ) : !results ? (
                <p className="text-sm" role="status">
                  Finding peers…
                </p>
              ) : !results.length ? (
                <div className="bp-panel p-6 space-y-3">
                  <h3 className="font-bold">
                    {peerId ? 'This person isn’t taking invitations.' : 'No eligible peers yet'}
                  </h3>
                  <p className="text-sm text-[var(--text-secondary)]">
                    {peerId
                      ? 'Try a different peer or review your audience settings.'
                      : 'Share your goal for a week so new members can find you while you’re offline.'}
                  </p>
                  <button className="bp-link" onClick={() => navigate('/settings')}>
                    Review preferences <ArrowUpRight size={16} />
                  </button>
                </div>
              ) : (
                results.map((item) => {
                  const existing = upcoming.find((p) => p.peer.id === item.peer.id);
                  return (
                    <article key={item.peer.id} className="bp-panel p-5 space-y-4">
                      <div className="flex gap-3 items-center">
                        <Avatar name={item.peer.displayName} src={item.peer.avatarUrl} size="lg" />
                        <div className="min-w-0">
                          <h3 className="font-bold text-base">{item.peer.displayName}</h3>
                          <p className="text-[13px] text-[var(--text-secondary)]">
                            {item.peer.headline || item.peer.category}
                          </p>
                        </div>
                      </div>
                      <div className="flex gap-2 flex-wrap items-center text-xs">
                        <span className="plan-reason">{item.reason}</span>
                        {item.goal && <span className="plan-reason">{goals[item.goal]}</span>}
                        {item.skills.length > 0 && (
                          <span className="text-[var(--text-secondary)]">{item.skills.join(' · ')}</span>
                        )}
                      </div>
                      {existing ? (
                        <button className="bp-link" onClick={() => switchTab(true)}>
                          View current plan <ChevronRight size={16} />
                        </button>
                      ) : (
                        <button className="bp-link" onClick={() => invite(item)}>
                          <CalendarPlus size={16} />
                          Propose a time
                        </button>
                      )}
                    </article>
                  );
                })
              )}
            </section>
          </div>
        ))}
      <dialog
        ref={modal}
        className="plan-dialog"
        aria-labelledby="invite-title"
        onClose={() => {
          setSelected(undefined);
          setError('');
        }}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        {selected && (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await plans.invite(
                  selected.peer.id,
                  goal,
                  inviteTopic.trim(),
                  parseSlot(time, Date.now() + clockDiff.current)
                );
                modal.current?.close();
                switchTab(true);
                window.scrollTo(0, 0);
              }, 'Invitation sent. The chat is confirmed when your peer accepts.');
            }}
          >
            <div className="flex gap-3 justify-between items-start">
              <div>
                <p className="bp-label">{goals[goal]}</p>
                <h2 id="invite-title" className="bp-section-title mt-1">
                  Invite {selected.peer.displayName}
                </h2>
              </div>
              <button
                type="button"
                disabled={busy}
                aria-label="Close invitation"
                onClick={() => modal.current?.close()}
              >
                <X size={20} />
              </button>
            </div>
            <label className="plan-field">
              Private topic
              <input
                required
                maxLength={255}
                value={inviteTopic}
                onChange={(e) => setInviteTopic(e.target.value)}
              />
            </label>
            <label className="plan-field">
              Start time in {timezone}
              <input
                type="datetime-local"
                required
                value={time}
                min={localTimeValue(new Date(now + 300000))}
                max={localTimeValue(new Date(now + 30 * 86400000))}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <div className="notice">
              <CalendarClock size={18} />
              30 minutes · Text chat on BeyondPeer
            </div>
            <p className="text-sm text-[var(--text-secondary)]">
              Your peer sees your goal, topic and proposed time in their local timezone.
            </p>
            {error && <p role="alert">{error}</p>}
            <button type="submit" disabled={busy || !inviteTopic.trim()} className="bp-primary w-full">
              {busy ? 'Sending…' : 'Send invitation'}
            </button>
          </form>
        )}
      </dialog>
    </div>
  );
}
