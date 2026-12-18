import React from 'react';
import {
  Bell,
  CalendarClock,
  CheckCheck,
  MessageSquare,
  ShieldAlert,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import type { AppNotification } from '../types/domain';

interface NotificationsPageProps {
  notifications: AppNotification[];
  onMarkAllRead: () => void;
  onOpenNotification: (notification: AppNotification) => void;
}

function getNotificationMeta(type: AppNotification['type']) {
  switch (type) {
    case 'chat_plan':
      return { label: 'Chat plans', icon: <CalendarClock size={16} className="text-[var(--accent)]" /> };
    case 'connection_request':
      return {
        label: 'Invitation',
        icon: <UserPlus className="w-4 h-4 text-[var(--editorial-cobalt)]" />,
      };
    case 'connection_accepted':
      return {
        label: 'Connected',
        icon: <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
      };
    case 'new_message':
      return {
        label: 'Message',
        icon: <MessageSquare className="w-4 h-4 text-[var(--editorial-cobalt)]" />,
      };
    case 'moderation':
      return {
        label: 'Safety',
        icon: <ShieldAlert className="w-4 h-4 text-[var(--warning)]" />,
      };
    default:
      return {
        label: 'Update',
        icon: <Bell className="w-4 h-4 text-[var(--editorial-ink-muted)]" />,
      };
  }
}

export const NotificationsPage: React.FC<NotificationsPageProps> = ({
  notifications,
  onMarkAllRead,
  onOpenNotification,
}) => {
  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="max-w-3xl space-y-7 font-inter">
      <header className="border-b border-[var(--editorial-border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
            Inbox
          </p>
          <h1 className="font-swiss font-semibold text-3xl tracking-[-0.03em] text-[var(--editorial-ink)]">
            Notifications
          </h1>
          <p className="text-sm text-[var(--editorial-ink-muted)]">
            {unreadCount > 0 ? (
              <>
                <strong className="font-swiss text-[var(--editorial-ink)] tabular-nums">
                  {unreadCount}
                </strong>{' '}
                unread {unreadCount === 1 ? 'update' : 'updates'} from your conversations and peers.
              </>
            ) : (
              'Chat plans, connection requests, replies and account updates.'
            )}
          </p>
        </div>

        {unreadCount > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            className="self-start sm:self-auto px-3.5 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] hover:text-[var(--editorial-cobalt)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            Mark all read ({unreadCount})
          </button>
        )}
      </header>

      {notifications.length === 0 ? (
        <div className="rounded-2xl bg-[var(--editorial-bg)] border border-dashed border-[var(--editorial-border-strong)] p-8 text-center space-y-2">
          <Bell className="w-5 h-5 text-[var(--editorial-ink-subtle)] mx-auto" />
          <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
            All caught up
          </h2>
          <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)] max-w-md mx-auto leading-relaxed">
            New connection requests, accepted invitations, and unread direct messages will appear
            here.
          </p>
        </div>
      ) : (
        <div className="bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
          {notifications.map((item) => {
            const meta = getNotificationMeta(item.type);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onOpenNotification(item)}
                className={`w-full px-4 sm:px-5 py-4 flex items-start gap-4 text-left transition-colors cursor-pointer border-l-2 ${
                  !item.read
                    ? 'border-l-[var(--editorial-cobalt)] bg-[var(--editorial-surface)]/80 hover:bg-[var(--editorial-surface)]'
                    : 'border-l-transparent bg-[var(--editorial-bg)] hover:bg-[var(--editorial-surface)]/45'
                }`}
              >
                <div className="rounded-xl w-9 h-9 border border-[var(--editorial-border)] bg-[var(--editorial-bg)] flex items-center justify-center shrink-0 mt-0.5">
                  {meta.icon}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-swiss uppercase tracking-[0.1em] text-[var(--editorial-cobalt)]">
                        {meta.label}
                      </span>
                      {!item.read && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-[var(--editorial-cobalt)]"
                          aria-label="Unread"
                        />
                      )}
                    </div>
                    <span className="text-[11px] font-swiss text-[var(--editorial-ink-subtle)] tabular-nums shrink-0">
                      {item.timestamp}
                    </span>
                  </div>

                  <p className="font-swiss font-semibold text-sm text-[var(--editorial-ink)]">
                    {item.title}
                  </p>
                  <p className="text-xs sm:text-[13px] text-[var(--editorial-ink-muted)] leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
