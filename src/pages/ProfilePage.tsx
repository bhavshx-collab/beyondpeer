import React, { useEffect, useRef, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Flag,
  Globe,
  MessageSquare,
  Settings,
  Upload,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { INTEREST_OPTIONS } from '../constants/appContent';
import { uploadAvatarApi } from '../services/authApi';
import type { AccountCategory, InterestTag, PresenceStatus, UserProfile } from '../types/domain';
import { extractApiErrorMessage, validateAvatarFile } from '../utils/apiError';

interface ProfilePageProps {
  profile: UserProfile;
  isOwnProfile: boolean;
  isConnected: boolean;
  isPending: boolean;
  isPendingIncoming?: boolean;
  pendingConnectionId?: string;
  showOnlineStatus?: boolean;
  onEditProfile: () => void;
  onOpenSettings?: () => void;
  onSaveProfile?: (updated: UserProfile) => Promise<void> | void;
  onUploadAvatar?: (
    file: File,
    onProgress: (percent: number) => void
  ) => Promise<UserProfile>;
  onConnect: () => void;
  onAcceptConnection?: (connectionId: string) => void;
  onBlock: (peer: UserProfile) => void;
  onReport: (peer: UserProfile, reason: string) => void;
  onMessage: () => void;
}

const REPORT_REASONS = [
  'Harassment or inappropriate behavior',
  'Spam or solicitation',
  'Fake or misleading profile',
  'Unsafe content',
];

const CATEGORIES: AccountCategory[] = [
  'Student',
  'Working Professional',
  'Entrepreneur',
  'Mentor',
];

function getAvailabilityText(
  status?: PresenceStatus,
  isOwnProfile?: boolean,
  showOnlineStatus?: boolean
): { label: string; isOnline: boolean; dotClass: string } {
  if (isOwnProfile && showOnlineStatus === false) {
    return {
      label: 'Online status hidden',
      isOnline: false,
      dotClass: 'bg-[var(--editorial-ink-subtle)]/60',
    };
  }
  switch (status) {
    case 'AVAILABLE':
      return { label: 'Open to talk', isOnline: true, dotClass: 'bg-emerald-500' };
    case 'ONLINE':
      return { label: 'Online', isOnline: true, dotClass: 'bg-emerald-500' };
    case 'MATCHING':
    case 'IN_CONVERSATION':
      return { label: 'In a conversation', isOnline: true, dotClass: 'bg-amber-500' };
    case 'BUSY':
      return { label: 'Busy', isOnline: true, dotClass: 'bg-amber-500' };
    default:
      return {
        label: isOwnProfile ? 'Visible when active' : 'Offline',
        isOnline: false,
        dotClass: 'bg-[var(--editorial-ink-subtle)]/50',
      };
  }
}

export const ProfilePage: React.FC<ProfilePageProps> = ({
  profile,
  isOwnProfile,
  isConnected,
  isPending,
  isPendingIncoming = false,
  pendingConnectionId,
  showOnlineStatus = true,
  onEditProfile,
  onOpenSettings,
  onSaveProfile,
  onUploadAvatar,
  onConnect,
  onAcceptConnection,
  onBlock,
  onReport,
  onMessage,
}) => {
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [category, setCategory] = useState<AccountCategory>(profile.category);
  const [headline, setHeadline] = useState(profile.headline);
  const [bio, setBio] = useState(profile.bio);
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(profile.avatarUrl);
  const [skillsText, setSkillsText] = useState(profile.skills.join(', '));
  const [languagesText, setLanguagesText] = useState(profile.languages.join(', '));
  const [interests, setInterests] = useState<InterestTag[]>(profile.interests);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [avatarNotice, setAvatarNotice] = useState<string | null>(null);
  const [failedAvatarFile, setFailedAvatarFile] = useState<File | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const [reportOpen, setReportOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEditing(false);
    setSavedNotice(false);
    setEditError(null);
    setAvatarNotice(null);
    setFailedAvatarFile(null);
  }, [profile.id]);

  useEffect(() => {
    setAvatarUrl(profile.avatarUrl);
  }, [profile.avatarUrl]);

  const startEditing = () => {
    if (!onSaveProfile) {
      onEditProfile();
      return;
    }
    setDisplayName(profile.displayName);
    setCategory(profile.category);
    setHeadline(profile.headline);
    setBio(profile.bio);
    setAvatarUrl(profile.avatarUrl);
    setSkillsText(profile.skills.join(', '));
    setLanguagesText(profile.languages.join(', '));
    setInterests(profile.interests);
    setEditError(null);
    setAvatarNotice(null);
    setFailedAvatarFile(null);
    setSavedNotice(false);
    setEditing(true);
  };

  const performAvatarUpload = async (file: File) => {
    const validationError = validateAvatarFile(file);
    if (validationError) {
      setFailedAvatarFile(null);
      setAvatarNotice(null);
      setEditError(validationError);
      return;
    }

    setUploadingAvatar(true);
    setUploadProgress(0);
    setEditError(null);
    setAvatarNotice(null);
    setFailedAvatarFile(null);

    try {
      const updatedProfile = onUploadAvatar
        ? await onUploadAvatar(file, (percent) => setUploadProgress(percent))
        : (await uploadAvatarApi(file, (percent) => setUploadProgress(percent))).profile;
      setAvatarUrl(updatedProfile.avatarUrl);
      setAvatarNotice('Profile photo updated.');
    } catch (err) {
      setFailedAvatarFile(file);
      setEditError(
        extractApiErrorMessage(err, 'Unable to upload profile photo. Please try again.')
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadingAvatar) return;
    await performAvatarUpload(file);
  };

  const toggleInterest = (tag: InterestTag) => {
    setInterests((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveProfile) return;
    if (displayName.trim().length < 2) {
      setEditError('Display name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const parsedSkills = skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedLanguages = languagesText
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean);

      await onSaveProfile({
        ...profile,
        displayName: displayName.trim(),
        category,
        headline: headline.trim(),
        bio: bio.trim(),
        avatarUrl,
        skills: parsedSkills,
        interests,
        languages: parsedLanguages.length > 0 ? parsedLanguages : ['English'],
      });
      setEditing(false);
      setSavedNotice(true);
    } catch (err) {
      setEditError(extractApiErrorMessage(err, 'Unable to save profile updates.'));
    } finally {
      setSaving(false);
    }
  };

  const availability = getAvailabilityText(
    profile.presenceStatus,
    isOwnProfile,
    showOnlineStatus
  );

  const inputClass =
    'w-full h-10 px-3.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none focus:border-[var(--editorial-cobalt)]';

  return (
    <div className="max-w-4xl space-y-8 font-inter">
      {/* Editorial Header */}
      <header className="bp-panel p-5 sm:p-7 flex flex-col md:flex-row md:items-start justify-between gap-6">
        <div className="flex items-start gap-5 min-w-0">
          <Avatar
            name={profile.displayName}
            src={profile.avatarUrl}
            size="xl"
            online={availability.isOnline}
          />
          <div className="min-w-0 space-y-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] font-swiss uppercase tracking-[0.12em] text-[var(--editorial-cobalt)]">
                {profile.category}
              </span>
              <span className="text-[var(--editorial-border-strong)]">·</span>
              <span className="inline-flex items-center gap-1.5 text-xs font-swiss text-[var(--editorial-ink-muted)]">
                <span className={`w-1.5 h-1.5 rounded-full ${availability.dotClass}`} />
                {availability.label}
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-swiss font-semibold text-2xl sm:text-3xl tracking-[-0.03em] text-[var(--editorial-ink)]">
                {profile.displayName}
              </h1>
              {profile.isVerified && (
                <CheckCircle2
                  className="w-4 h-4 text-[var(--editorial-cobalt)] shrink-0"
                  aria-label="Verified"
                />
              )}
            </div>

            <p className="text-sm sm:text-base text-[var(--editorial-ink-muted)] max-w-xl">
              {profile.headline || `${profile.category} on BeyondPeer`}
            </p>

            <div className="flex flex-wrap items-center gap-5 pt-1 text-xs font-swiss text-[var(--editorial-ink-subtle)]">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5" />
                <strong className="text-[var(--editorial-ink)] tabular-nums">
                  {profile.connectionCount}
                </strong>{' '}
                {profile.connectionCount === 1 ? 'connection' : 'connections'}
              </span>
              {profile.languages.length > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5" />
                  {profile.languages.join(', ')}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isOwnProfile ? (
            <>
              {!editing && (
                <button
                  type="button"
                  onClick={startEditing}
                  className="px-4 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Edit Profile
                </button>
              )}
              <button
                type="button"
                onClick={onOpenSettings || onEditProfile}
                className="px-3.5 h-9 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] text-[var(--editorial-ink)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                Privacy &amp; Settings
              </button>
            </>
          ) : (
            <>
              {isConnected ? (
                <>
                  <button
                    type="button"
                    onClick={onMessage}
                    className="px-4 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    Message
                  </button>
                  <span className="inline-flex items-center gap-1.5 px-3 h-9 border border-emerald-600/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-swiss text-xs font-medium">
                    <UserCheck className="w-3.5 h-3.5" />
                    Connected
                  </span>
                </>
              ) : isPendingIncoming && pendingConnectionId && onAcceptConnection ? (
                <button
                  type="button"
                  onClick={() => onAcceptConnection(pendingConnectionId)}
                  className="px-4 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  Accept Request
                </button>
              ) : isPending ? (
                <span className="inline-flex items-center gap-1.5 px-3 h-9 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-[var(--editorial-ink-muted)] font-swiss text-xs">
                  <Clock className="w-3.5 h-3.5" />
                  Request Sent
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onConnect}
                  className="px-4 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Request Connection
                </button>
              )}

              <button
                type="button"
                aria-label="Report user"
                title="Report user"
                onClick={() => setReportOpen(true)}
                className="w-9 h-9 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
              >
                <Flag className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Block user"
                title="Block user"
                onClick={() => setBlockOpen(true)}
                className="w-9 h-9 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-subtle)] hover:text-[var(--danger)] cursor-pointer"
              >
                <Ban className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </header>

      {savedNotice && !editing && (
        <div className="border border-emerald-600/30 bg-emerald-500/10 px-4 py-2.5 flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400">
          <span className="inline-flex items-center gap-1.5 font-swiss font-medium">
            <Check className="w-3.5 h-3.5" />
            Your profile changes have been saved.
          </span>
          <button
            type="button"
            onClick={() => setSavedNotice(false)}
            className="cursor-pointer opacity-75 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Personal Profile Editor */}
      {isOwnProfile && editing ? (
        <form
          onSubmit={handleSave}
          className="border border-[var(--editorial-border-strong)] bg-[var(--editorial-surface)] p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[var(--editorial-border)] pb-3">
            <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
              Edit personal profile
            </h2>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="text-xs font-swiss text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
            >
              Cancel
            </button>
          </div>

          {editError && (
            <div className="border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)] flex items-center justify-between gap-3">
              <span>{editError}</span>
              {failedAvatarFile && !uploadingAvatar && (
                <button
                  type="button"
                  onClick={() => void performAvatarUpload(failedAvatarFile)}
                  className="shrink-0 underline font-swiss font-medium cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {avatarNotice && !editError && (
            <div className="border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
              {avatarNotice}
            </div>
          )}

          <div className="flex items-center gap-4">
            <Avatar name={displayName || profile.displayName} src={avatarUrl} size="lg" />
            <div className="space-y-1.5 min-w-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleAvatarUpload}
                disabled={uploadingAvatar}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingAvatar}
                onClick={() => fileInputRef.current?.click()}
                className="px-3 h-8 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Upload className="w-3.5 h-3.5" />
                {uploadingAvatar ? `Uploading… ${uploadProgress}%` : 'Change photo'}
              </button>
              {uploadingAvatar ? (
                <div className="w-40 h-1 bg-[var(--editorial-border)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--editorial-cobalt)] transition-all duration-150"
                    style={{ width: `${Math.max(8, uploadProgress)}%` }}
                  />
                </div>
              ) : (
                <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
                  JPEG, PNG, or WebP · Max 2 MB
                </p>
              )}
            </div>
          </div>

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
                Background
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
              About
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
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
              Conversation Interests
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
                        : 'border-[var(--editorial-border)] bg-[var(--editorial-bg)] text-[var(--editorial-ink-muted)]'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--editorial-border)] flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-4 h-9 border border-[var(--editorial-border-strong)] text-xs font-swiss font-medium text-[var(--editorial-ink)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 h-9 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white text-xs font-swiss font-medium cursor-pointer disabled:opacity-55"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </form>
      ) : (
        /* Editorial Two-Column Read Layout */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Main Column */}
          <div className="lg:col-span-7 bp-panel p-5 sm:p-7 space-y-6 min-w-0 [overflow-wrap:anywhere]">
            <section className="space-y-2.5 border-b border-[var(--editorial-border)] pb-6">
              <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                About
              </p>
              <p className="text-sm sm:text-[15px] text-[var(--editorial-ink)] leading-[1.7] whitespace-pre-line">
                {profile.bio?.trim() ||
                  (isOwnProfile
                    ? 'Add a brief introduction so people know what you are studying, building, or open to talking about.'
                    : 'No introduction shared yet.')}
              </p>
            </section>

            <section className="space-y-3">
              <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                Background &amp; Focus
              </p>
              <div className="rounded-xl bg-[var(--editorial-surface)] p-5 space-y-1.5">
                <p className="font-swiss font-semibold text-sm text-[var(--editorial-ink)]">
                  {profile.category}
                </p>
                <p className="text-xs sm:text-sm text-[var(--editorial-ink-muted)] leading-relaxed">
                  {profile.headline || `${profile.category} on BeyondPeer`}
                </p>
              </div>
            </section>
          </div>

          {/* Metadata Column */}
          <aside className="lg:col-span-5 bp-panel divide-y divide-[var(--editorial-border)]">
            <div className="p-5 space-y-3">
              <h2 className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                Interests
              </h2>
              {profile.interests.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {profile.interests.map((interest) => (
                    <span
                      key={interest}
                      className="rounded-full px-3 py-1.5 bg-[var(--accent-soft)] text-xs font-swiss text-[var(--editorial-ink)]"
                    >
                      {interest}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--editorial-ink-subtle)]">No interests selected.</p>
              )}
            </div>

            <div className="p-5 space-y-3">
              <h2 className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                Skills
              </h2>
              {profile.skills.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {profile.skills.map((skill) => (
                    <span
                      key={skill}
                      className="rounded-full px-3 py-1.5 bg-[var(--accent-soft)] text-xs font-swiss text-[var(--editorial-ink-muted)]"
                    >
                      {skill}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--editorial-ink-subtle)]">No skills listed.</p>
              )}
            </div>

            <div className="p-5 space-y-2">
              <h2 className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-ink-subtle)]">
                Languages
              </h2>
              <p className="text-xs sm:text-sm text-[var(--editorial-ink)]">
                {profile.languages.length > 0 ? profile.languages.join(', ') : 'English'}
              </p>
            </div>
          </aside>
        </div>
      )}

      <Modal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title={`Report ${profile.displayName}`}
        description="Submit a moderation report for safety review."
      >
        <div className="space-y-4">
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
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReportOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                onReport(profile, reportReason);
                setReportOpen(false);
              }}
            >
              Submit Report
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        title={`Block ${profile.displayName}?`}
        description="Blocked members cannot message you or be matched with you."
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setBlockOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setBlockOpen(false);
              onBlock(profile);
            }}
          >
            Block User
          </Button>
        </div>
      </Modal>
    </div>
  );
};
