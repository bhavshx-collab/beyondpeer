import { useRef, type ReactNode } from 'react';
import {
  Bell,
  CalendarClock,
  Compass,
  House,
  Menu,
  MessagesSquare,
  Moon,
  Radio,
  Settings,
  ShieldCheck,
  Sun,
  UserRound,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import { StudableLogo } from '../brand/StudableLogo';
import { Avatar } from '../ui/Avatar';
import { useTheme } from '../../utils/theme';
import type { UserProfile } from '../../types/domain';

export type AppRoute =
  | 'dashboard'
  | 'discover'
  | 'connect'
  | 'connections'
  | 'messages'
  | 'plans'
  | 'notifications'
  | 'profile'
  | 'settings'
  | 'admin';

interface AppShellProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  currentUser: UserProfile;
  unreadNotifications: number;
  children: ReactNode;
}

const primary: [AppRoute, string, LucideIcon][] = [
  ['dashboard', 'Home', House],
  ['discover', 'Discover', Compass],
  ['connect', 'Connect Live', Radio],
  ['messages', 'Messages', MessagesSquare],
  ['connections', 'Connections', UsersRound],
];

export function AppShell({
  activeRoute,
  onNavigate,
  currentUser,
  unreadNotifications,
  children,
}: AppShellProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  const { theme, toggleTheme } = useTheme();
  const go = (route: AppRoute) => {
    drawer.current?.close();
    onNavigate(route);
  };
  const brand = (
    <button className="flex" onClick={() => go('dashboard')}>
      <StudableLogo size="md" />
    </button>
  );
  const badge = unreadNotifications > 0 && (
    <span className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white bg-[#3159e8]">
      {unreadNotifications > 99 ? '99+' : unreadNotifications}
    </span>
  );
  function item(id: AppRoute, label: string, Icon: LucideIcon) {
    return (
      <button
        key={id}
        onClick={() => go(id)}
        aria-current={id === activeRoute ? 'page' : undefined}
        className="flex w-full gap-3 items-center text-sm font-medium px-3.5 py-3 text-[var(--text-secondary)] hover:bg-[var(--editorial-surface)] aria-[current=page]:bg-[var(--accent-soft)] aria-[current=page]:text-[var(--accent)] aria-[current=page]:font-semibold"
      >
        <Icon size={19} />
        {label}
        {id === 'notifications' && badge}
      </button>
    );
  }

  const rail = (
    <div className="flex flex-col h-full p-4 pt-6 bg-[var(--editorial-bg)]">
      <div className="flex items-center justify-between pl-2 mb-9">
        {brand}
        <button
          className="lg:hidden grid place-items-center size-10"
          onClick={() => drawer.current?.close()}
          aria-label="Close menu"
        >
          <X size={18} />
        </button>
      </div>
      <nav className="space-y-1 overflow-y-auto flex-1" aria-label="Main">
        {primary.map((args) => item(...args))}
        {!currentUser.isMinor && item('plans', 'Chat plans', CalendarClock)}
        {item('notifications', 'Notifications', Bell)}
        <div className="border-t border-[var(--border-subtle)] mt-6 pt-6" />
        {item('profile', 'My profile', UserRound)}
        {item('settings', 'Settings', Settings)}
        {currentUser.role === 'admin' && item('admin', 'Safety desk', ShieldCheck)}
      </nav>
      <button
        onClick={toggleTheme}
        className="flex gap-3 items-center p-3 text-[var(--text-secondary)] hover:bg-[var(--editorial-surface)] text-sm"
      >
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        {theme === 'dark' ? 'Light mode' : 'Dark mode'}
      </button>
      <button
        onClick={() => go('profile')}
        className="flex items-center gap-3 text-left mt-3 p-3 bg-[var(--editorial-surface)]"
      >
        <Avatar name={currentUser.displayName} src={currentUser.avatarUrl} size="sm" />
        <span className="min-w-0">
          <strong className="block truncate text-sm">{currentUser.displayName}</strong>
          <span className="block text-xs truncate text-[var(--text-secondary)]">
            {currentUser.category}
          </span>
        </span>
      </button>
    </div>
  );

  return (
    <div className="min-h-dvh">
      <header className="lg:hidden sticky top-0 z-30 h-15 flex items-center justify-between px-3 border-b border-[var(--border-subtle)] bg-[var(--editorial-bg)]">
        <button
          className="size-11 grid place-items-center"
          onClick={() => drawer.current?.showModal()}
          aria-label="Open menu"
        >
          <Menu size={21} />
        </button>
        {brand}
        <button
          className="relative size-11 grid place-items-center"
          onClick={() => go('notifications')}
          aria-label="Notifications"
        >
          <Bell size={20} />
          <span className="absolute right-0 -top-1">{badge}</span>
        </button>
      </header>
      <dialog
        ref={drawer}
        className="fixed m-0 w-72 max-w-[88vw] h-dvh max-h-dvh backdrop:bg-black/40 text-[var(--text-primary)]"
        aria-label="Navigation"
        onClick={(e) => {
          if (e.target === drawer.current) drawer.current.close();
        }}
      >
        {rail}
      </dialog>
      <aside className="hidden lg:block w-60 fixed inset-y-0 left-0 border-r border-[var(--border-subtle)]">
        {rail}
      </aside>
      <div className="lg:pl-60">
        <main
          className={
            'mx-auto w-full max-w-[1250px] lg:px-9 lg:py-9 ' +
            (activeRoute === 'messages' ? '' : 'px-4 sm:px-7 pt-6 pb-28')
          }
        >
          {children}
        </main>
      </div>
      {activeRoute !== 'messages' && (
        <nav
          aria-label="Quick navigation"
          className="fixed lg:hidden bottom-0 inset-x-0 z-20 border-t border-[var(--border-subtle)] bg-[var(--editorial-bg)] grid grid-cols-5 pb-[env(safe-area-inset-bottom)]"
        >
          {primary.map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => go(id)}
              aria-current={id === activeRoute ? 'page' : undefined}
              className="flex flex-col gap-1 items-center justify-center h-16 font-medium text-[10px] text-[var(--text-secondary)] aria-[current=page]:text-[var(--accent)]"
            >
              <Icon size={21} />
              {id === 'connect' ? 'Live' : id === 'connections' ? 'Network' : label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
