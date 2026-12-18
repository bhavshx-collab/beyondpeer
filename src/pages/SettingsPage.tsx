import React, { useState } from 'react';
import { Check, LogOut, Moon, Shield, Sun, Trash2 } from 'lucide-react';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { INTEREST_OPTIONS } from '../constants/appContent';
import { AuthError, changePasswordApi } from '../services/authApi';
import { deleteAccountApi } from '../services/messagingService';
import type {
  AccountCategory,
  AudiencePreference,
  InterestTag,
  MatchingMode,
  OwnAccountSettings,
  UserProfile,
} from '../types/domain';
import { useTheme } from '../utils/theme';

interface SettingsPageProps {
  profile: UserProfile;
  settings: OwnAccountSettings;
  blockedUsers: UserProfile[];
  onSaveProfileAndSettings: (
    updatedProfile: UserProfile,
    updatedSettings: OwnAccountSettings
  ) => Promise<void> | void;
  onUnblockUser: (userId: string) => void;
  onLogout: () => void;
}

const CATEGORIES: AccountCategory[] = [
  'Student',
  'Working Professional',
  'Entrepreneur',
  'Mentor',
];
const LANGUAGES = ['English', 'Spanish', 'French', 'German', 'Hindi', 'Japanese', 'Mandarin'];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  profile,
  settings,
  blockedUsers,
  onSaveProfileAndSettings,
  onUnblockUser,
  onLogout,
}) => {
  const { theme, setTheme } = useTheme();

  // Account & profile fields
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [category, setCategory] = useState<AccountCategory>(profile.category);
  const [headline, setHeadline] = useState(profile.headline);
  const [bio, setBio] = useState(profile.bio);
  const [skillsText, setSkillsText] = useState(profile.skills.join(', '));
  const [interests, setInterests] = useState<InterestTag[]>(profile.interests);
  const [languagesText, setLanguagesText] = useState(profile.languages.join(', '));

  // Matching, privacy & notification fields
  const [preferredAudience, setPreferredAudience] = useState<AudiencePreference>(
    settings.preferredAudience
  );
  const [preferredLanguage, setPreferredLanguage] = useState(settings.preferredLanguage);
  const [defaultMatchingMode, setDefaultMatchingMode] = useState<MatchingMode>(
    settings.defaultMatchingMode
  );
  const [allowRandomDiscovery, setAllowRandomDiscovery] = useState(
    settings.allowRandomDiscovery
  );
  const [showOnlineStatus, setShowOnlineStatus] = useState(settings.showOnlineStatus);
  const [notifyConnectionRequests, setNotifyConnectionRequests] = useState(
    settings.notifyConnectionRequests
  );
  const [notifyMessages, setNotifyMessages] = useState(settings.notifyMessages);

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  // Password form
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordStatus, setPasswordStatus] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);

  // Deletion dialog
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const toggleInterest = (tag: InterestTag) => {
    setInterests((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (displayName.trim().length < 2) {
      setSaveMessage({ kind: 'error', text: 'Display name must be at least 2 characters.' });
      return;
    }
    setSaving(true);
    setSaveMessage(null);
    try {
      const parsedSkills = skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedLanguages = languagesText
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean);

      await onSaveProfileAndSettings(
        {
          ...profile,
          displayName: displayName.trim(),
          category,
          headline: headline.trim(),
          bio: bio.trim(),
          skills: parsedSkills,
          interests,
          languages: parsedLanguages.length > 0 ? parsedLanguages : [preferredLanguage],
        },
        {
          ...settings,
          preferredAudience,
          preferredLanguage,
          defaultMatchingMode,
          allowRandomDiscovery,
          showOnlineStatus,
          notifyConnectionRequests,
          notifyMessages,
        }
      );
      setSaveMessage({ kind: 'success', text: 'Your settings have been saved.' });
    } catch (err) {
      setSaveMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save settings. Please retry.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordStatus(null);
    if (!currentPassword || newPassword.length < 8) {
      setPasswordStatus({
        kind: 'error',
        text: 'Enter your current password and a new password of at least 8 characters.',
      });
      return;
    }
    setChangingPassword(true);
    try {
      await changePasswordApi(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPasswordStatus({ kind: 'success', text: 'Password updated successfully.' });
    } catch (err) {
      setPasswordStatus({
        kind: 'error',
        text: err instanceof AuthError ? err.detail : 'Failed to update password.',
      });
    } finally {
      setChangingPassword(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteError(null);
    setDeleting(true);
    const ok = await deleteAccountApi();
    setDeleting(false);
    if (ok) {
      setDeleteOpen(false);
      onLogout();
    } else {
      setDeleteError('Could not delete account right now. Please try again.');
    }
  };

  const inputClass =
    'w-full h-10 px-3.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)]';

  return (
    <div className="max-w-4xl space-y-6 pb-10 font-inter">
      {/* Page Header */}
      <header className="border-b border-[var(--editorial-border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
            Preferences
          </p>
          <h1 className="font-swiss font-semibold text-3xl tracking-[-0.03em] text-[var(--editorial-ink)]">
            Settings &amp; Privacy
          </h1>
          <p className="text-sm text-[var(--editorial-ink-muted)]">
            {settings.email || 'Control your profile details, visibility, appearance, and account.'}
          </p>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="self-start sm:self-auto px-3.5 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-ink)] text-xs font-swiss font-medium text-[var(--editorial-ink)] inline-flex items-center gap-2 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </button>
      </header>

      {/* Main Synced Form: Account Profile + Privacy & Safety + Notifications */}
      <form onSubmit={handleSave} className="space-y-5">
        {/* Section 1: Account */}
        <section className="bp-panel p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 space-y-1.5">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              01 / Account
            </p>
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              Identity &amp; matching defaults
            </h2>
            <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
              Update how people see you in Discover and your default Connect Live preferences.
            </p>
          </div>

          <div className="lg:col-span-8 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Display name
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as AccountCategory)}
                  className={inputClass}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                Headline
              </label>
              <input
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                Bio
              </label>
              <textarea
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Skills (comma separated)
                </label>
                <input
                  type="text"
                  value={skillsText}
                  onChange={(e) => setSkillsText(e.target.value)}
                  placeholder="TypeScript, Python, Design"
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Languages (comma separated)
                </label>
                <input
                  type="text"
                  value={languagesText}
                  onChange={(e) => setLanguagesText(e.target.value)}
                  placeholder="English, Spanish"
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                Interests
              </label>
              <div className="flex flex-wrap gap-1.5">
                {INTEREST_OPTIONS.map((tag) => {
                  const active = interests.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleInterest(tag)}
                      className={`px-2.5 py-1 text-xs font-swiss border cursor-pointer ${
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

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--editorial-border)]">
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Preferred audience
                </label>
                <select
                  value={preferredAudience}
                  onChange={(e) => setPreferredAudience(e.target.value as AudiencePreference)}
                  className={inputClass}
                >
                  <option value="Anyone">Anyone</option>
                  <option value="Students">Students</option>
                  <option value="Professionals">Professionals</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Preferred language
                </label>
                <select
                  value={preferredLanguage}
                  onChange={(e) => setPreferredLanguage(e.target.value)}
                  className={inputClass}
                >
                  {LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Default match mode
                </label>
                <select
                  value={defaultMatchingMode}
                  onChange={(e) => setDefaultMatchingMode(e.target.value as MatchingMode)}
                  className={inputClass}
                >
                  <option value="interest">Shared Interests</option>
                  <option value="random">Random Peer</option>
                </select>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Privacy and Safety */}
        <section className="bp-panel p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 space-y-1.5">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              02 / Privacy &amp; Safety
            </p>
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              Visibility &amp; availability
            </h2>
            <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
              Choose whether peers can pair with you in random matching or see your online status.
            </p>
          </div>

          <div className="lg:col-span-8 space-y-3">
            <label className="flex items-start gap-3 p-3.5 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/45 cursor-pointer">
              <input
                type="checkbox"
                checked={allowRandomDiscovery}
                onChange={(e) => setAllowRandomDiscovery(e.target.checked)}
                className="mt-0.5 accent-[var(--editorial-cobalt)]"
              />
              <div>
                <p className="font-swiss font-medium text-sm text-[var(--editorial-ink)]">
                  Allow random matching discovery
                </p>
                <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                  Include your profile when pairing open random sessions in Connect Live.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/45 cursor-pointer">
              <input
                type="checkbox"
                checked={showOnlineStatus}
                onChange={(e) => setShowOnlineStatus(e.target.checked)}
                className="mt-0.5 accent-[var(--editorial-cobalt)]"
              />
              <div>
                <p className="font-swiss font-medium text-sm text-[var(--editorial-ink)]">
                  Show live online status
                </p>
                <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                  Let peers in Discover and Connections see when you are online.
                </p>
              </div>
            </label>
          </div>
        </section>

        {/* Section 3: Notifications */}
        <section className="bp-panel p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-4 space-y-1.5">
            <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
              03 / Notifications
            </p>
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              Conversation alerts
            </h2>
            <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
              Decide which activity updates appear in your Notifications inbox.
            </p>
          </div>

          <div className="lg:col-span-8 space-y-3">
            <label className="flex items-start gap-3 p-3.5 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/45 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyConnectionRequests}
                onChange={(e) => setNotifyConnectionRequests(e.target.checked)}
                className="mt-0.5 accent-[var(--editorial-cobalt)]"
              />
              <div>
                <p className="font-swiss font-medium text-sm text-[var(--editorial-ink)]">
                  Connection requests and chat plans
                </p>
                <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                  Notify me about connection requests, chat invitations and changes to my plans.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/45 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyMessages}
                onChange={(e) => setNotifyMessages(e.target.checked)}
                className="mt-0.5 accent-[var(--editorial-cobalt)]"
              />
              <div>
                <p className="font-swiss font-medium text-sm text-[var(--editorial-ink)]">
                  New messages
                </p>
                <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                  Notify when an accepted connection sends you a direct message.
                </p>
              </div>
            </label>
          </div>
        </section>

        {/* Save Bar */}
        <div className="bp-panel px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {saveMessage ? (
            <span
              role="status"
              className={`text-xs font-swiss font-medium inline-flex items-center gap-1.5 ${
                saveMessage.kind === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-[var(--danger)]'
              }`}
            >
              {saveMessage.kind === 'success' && <Check className="w-3.5 h-3.5" />}
              {saveMessage.text}
            </span>
          ) : (
            <span className="text-xs text-[var(--editorial-ink-subtle)]">
              Save to persist profile, privacy, and notification preferences.
            </span>
          )}

          <button
            type="submit"
            disabled={saving}
            className="px-5 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium cursor-pointer disabled:opacity-55 shrink-0"
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* Section 4: Appearance */}
      <section className="bp-panel p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-1.5">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
            04 / Appearance
          </p>
          <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
            Theme preference
          </h2>
          <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
            Choose how BeyondPeer looks on this device.
          </p>
        </div>

        <div className="lg:col-span-8 flex items-center">
          <div className="inline-flex flex-wrap rounded-xl p-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`px-4 h-9 text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer ${
                theme === 'light'
                  ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                  : 'text-[var(--editorial-ink-muted)]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              Light
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`px-4 h-9 text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer ${
                theme === 'dark'
                  ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                  : 'text-[var(--editorial-ink-muted)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              Dark
            </button>
          </div>
        </div>
      </section>

      {/* Section 5: Blocked Users */}
      <section className="bp-panel p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-1.5">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
            05 / Blocked Users
          </p>
          <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
            Blocked accounts ({blockedUsers.length})
          </h2>
          <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
            Blocked members cannot view your profile in Discover, match with you, or send messages.
          </p>
        </div>

        <div className="lg:col-span-8">
          {blockedUsers.length === 0 ? (
            <div className="rounded-2xl bg-[var(--editorial-bg)] border border-dashed border-[var(--editorial-border-strong)] p-5 text-xs text-[var(--editorial-ink-subtle)]">
              You have not blocked anyone.
            </div>
          ) : (
            <div className="bp-panel overflow-hidden divide-y divide-[var(--editorial-border)]">
              {blockedUsers.map((user) => (
                <div key={user.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={user.displayName} src={user.avatarUrl} size="sm" />
                    <div className="min-w-0">
                      <p className="font-swiss text-xs font-semibold text-[var(--editorial-ink)] truncate">
                        {user.displayName}
                      </p>
                      <p className="text-[11px] text-[var(--editorial-ink-subtle)] truncate">
                        {user.headline || user.category}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onUnblockUser(user.id)}
                    className="px-3 h-8 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] font-swiss text-xs font-medium text-[var(--editorial-ink)] cursor-pointer shrink-0"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 6: Account Management (Password + Delete) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-1.5">
          <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
            06 / Security &amp; Account
          </p>
          <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
            Password &amp; closure
          </h2>
          <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
            Changing your password revokes older active refresh sessions.
          </p>
        </div>

        <div className="lg:col-span-8 space-y-6">
          <form
            onSubmit={handlePasswordChange}
            className="border border-[var(--editorial-border)] bg-[var(--editorial-surface)]/45 p-5 space-y-4"
          >
            <div className="flex items-center gap-2 font-swiss text-xs font-semibold text-[var(--editorial-ink)]">
              <Shield className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
              Update password
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  Current password
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5">
                  New password (8+ chars)
                </label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {passwordStatus ? (
                <p
                  className={`text-xs font-swiss ${
                    passwordStatus.kind === 'success'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-[var(--danger)]'
                  }`}
                >
                  {passwordStatus.text}
                </p>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={changingPassword}
                className="px-4 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] font-swiss text-xs font-medium text-[var(--editorial-ink)] cursor-pointer disabled:opacity-55"
              >
                {changingPassword ? 'Updating...' : 'Update Password'}
              </button>
            </div>
          </form>

          <div className="border border-[var(--danger-border)] bg-[var(--danger-soft)]/50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="font-swiss font-semibold text-sm text-[var(--danger)]">
                Delete account
              </h3>
              <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                Permanently remove your profile, connections, and active sessions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setDeleteOpen(true);
              }}
              className="px-4 h-9 border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-auto"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Account
            </button>
          </div>
        </div>
      </section>

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete your BeyondPeer account?"
        description="This permanently deletes your account, messages, and connections. It cannot be undone."
      >
        <div className="space-y-4">
          {deleteError && (
            <p className="text-xs text-[var(--danger)]">{deleteError}</p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={handleDeleteAccount}>
              Confirm Deletion
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
