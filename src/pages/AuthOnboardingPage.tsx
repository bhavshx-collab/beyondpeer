import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Moon,
  Plus,
  Shield,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import communityPhoto from '../assets/images/editorial_community.jpg';
import heroPhoto from '../assets/images/editorial_hero.jpg';
import { StudableLogo } from '../components/brand/StudableLogo';
import { INTEREST_OPTIONS } from '../constants/appContent';
import {
  AuthError,
  cancelGoogleLinkApi,
  confirmGoogleLinkApi,
  getGoogleAuthUrl,
  getGoogleLinkStatusApi,
  getMeFullApi,
  loginApi,
  mapGoogleErrorCode,
  registerApi,
  updateProfileApi,
  uploadAvatarApi,
} from '../services/authApi';
import type {
  AccountCategory,
  AudiencePreference,
  InterestTag,
  MatchingMode,
  OwnAccountSettings,
  UserProfile,
} from '../types/domain';
import { extractApiErrorMessage, validateAvatarFile } from '../utils/apiError';
import { useTheme } from '../utils/theme';

interface AuthOnboardingPageProps {
  initialMode?: 'login' | 'register';
  initialStage?: 'auth' | 'onboarding';
  initialProfile?: UserProfile;
  initialEmail?: string;
  onComplete: (profile: UserProfile, email: string, settings?: OwnAccountSettings) => void;
  onBackToLanding: () => void;
}

const CATEGORIES: { value: AccountCategory; subtitle: string }[] = [
  { value: 'Student', subtitle: 'University, graduate student, or independent learner' },
  { value: 'Working Professional', subtitle: 'Engineer, designer, researcher, or operator' },
  { value: 'Entrepreneur', subtitle: 'Founder building a company or independent project' },
  { value: 'Mentor', subtitle: 'Experienced peer sharing honest career & craft guidance' },
];

const LANGUAGES = ['English', 'Spanish', 'French', 'German', 'Hindi', 'Japanese', 'Mandarin'];

function deriveUsername(displayName: string, email: string): string {
  const raw = (displayName || email.split('@')[0] || 'member')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 18);
  const base = raw.length >= 3 ? raw : `user${raw}`;
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base}_${suffix}`;
}

export const AuthOnboardingPage: React.FC<AuthOnboardingPageProps> = ({
  initialMode = 'register',
  initialStage = 'auth',
  initialProfile,
  initialEmail = '',
  onComplete,
  onBackToLanding,
}) => {
  const { theme, toggleTheme } = useTheme();
  const [stage, setStage] = useState<'auth' | 'onboarding'>(initialStage);
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);

  // Auth form fields
  const [displayName, setDisplayName] = useState(initialProfile?.displayName || '');
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [ageInput, setAgeInput] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [googleRedirecting, setGoogleRedirecting] = useState(false);
  const [pendingGoogleLinkEmail, setPendingGoogleLinkEmail] = useState<string | null>(null);
  const [googleLinkPassword, setGoogleLinkPassword] = useState('');
  const [googleLinkSubmitting, setGoogleLinkSubmitting] = useState(false);

  // Onboarding wizard fields
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [category, setCategory] = useState<AccountCategory>(initialProfile?.category || 'Student');
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(initialProfile?.avatarUrl);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [headline, setHeadline] = useState(initialProfile?.headline || '');
  const [bio, setBio] = useState(initialProfile?.bio || '');
  const [interests, setInterests] = useState<InterestTag[]>(
    initialProfile?.interests && initialProfile.interests.length > 0
      ? initialProfile.interests
      : ['Technology', 'Career Development']
  );
  const [skills, setSkills] = useState<string[]>(initialProfile?.skills || []);
  const [skillInput, setSkillInput] = useState('');
  const [languages, setLanguages] = useState<string[]>(
    initialProfile?.languages && initialProfile.languages.length > 0
      ? initialProfile.languages
      : ['English']
  );
  const [preferredAudience, setPreferredAudience] = useState<AudiencePreference>('Anyone');
  const [preferredLanguage, setPreferredLanguage] = useState(
    initialProfile?.languages?.[0] || 'English'
  );
  const [defaultMatchingMode, setDefaultMatchingMode] = useState<MatchingMode>('interest');
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [savingOnboarding, setSavingOnboarding] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const needsAdultVerification = Boolean(initialProfile && !initialProfile.isAdultVerified);

  useEffect(() => {
    setStage(initialStage);
  }, [initialStage]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const gErr = params.get('google_error');
    const gLink = params.get('google_link');

    if (gErr) {
      setMode('login');
      setAuthError(mapGoogleErrorCode(gErr));
      params.delete('google_error');
      const nextQs = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}`
      );
    }

    if (gLink === 'pending') {
      setMode('login');
      void getGoogleLinkStatusApi().then((status) => {
        if (status.pending) {
          setPendingGoogleLinkEmail(status.emailHint || 'your existing email');
        } else {
          setAuthError('Your Google account linking session expired. Please try again.');
        }
      });
      params.delete('google_link');
      const nextQs = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}`
      );
    }
  }, []);

  const handleGoogleContinue = () => {
    if (googleRedirecting || authSubmitting) return;
    setAuthError(null);
    setGoogleRedirecting(true);
    window.location.assign(getGoogleAuthUrl());
  };

  const handleConfirmGoogleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!googleLinkPassword) {
      setAuthError('Please enter your existing account password to link Google.');
      return;
    }
    setGoogleLinkSubmitting(true);
    try {
      await confirmGoogleLinkApi(googleLinkPassword);
      const { profile, settings } = await getMeFullApi();
      setPendingGoogleLinkEmail(null);
      setGoogleLinkPassword('');
      onComplete(profile, settings.email || '', settings);
    } catch (err) {
      setAuthError(
        extractApiErrorMessage(err, 'Unable to verify password and link Google account.')
      );
    } finally {
      setGoogleLinkSubmitting(false);
    }
  };

  const handleCancelGoogleLink = async () => {
    await cancelGoogleLinkApi();
    setPendingGoogleLinkEmail(null);
    setGoogleLinkPassword('');
    setAuthError(null);
  };

  const passwordChecks = useMemo(
    () => ({
      length: password.length >= 8,
      upper: /[A-Z]/.test(password),
      digit: /[0-9]/.test(password),
    }),
    [password]
  );

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    const normalizedEmail = email.trim();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setAuthError('Please enter a valid email address.');
      return;
    }

    if (mode === 'login') {
      if (!password) {
        setAuthError('Please enter your password.');
        return;
      }
      setAuthSubmitting(true);
      try {
        await loginApi({ email: normalizedEmail, password });
        const { profile, settings } = await getMeFullApi();
        onComplete(profile, settings.email || normalizedEmail, settings);
      } catch (err) {
        setAuthError(
          err instanceof AuthError ? err.detail : 'Unable to sign in. Please check your credentials.'
        );
      } finally {
        setAuthSubmitting(false);
      }
      return;
    }

    if (displayName.trim().length < 2) {
      setAuthError('Please enter your full name (at least 2 characters).');
      return;
    }
    const parsedAge = Number(ageInput);
    if (!ageInput || Number.isNaN(parsedAge) || parsedAge < 18 || parsedAge > 120) {
      setAuthError('You must be 18 or older to create a BeyondPeer account.');
      return;
    }
    if (!passwordChecks.length || !passwordChecks.upper || !passwordChecks.digit) {
      setAuthError('Password needs 8+ characters, one uppercase letter, and one number.');
      return;
    }
    if (!acceptedTerms) {
      setAuthError('Please confirm that you are 18+ and agree to respectful conduct.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const username = deriveUsername(displayName, normalizedEmail);
      await registerApi({
        username,
        email: normalizedEmail,
        password,
        displayName: displayName.trim(),
        age: Math.floor(parsedAge),
      });
      setStage('onboarding');
      setStep(1);
    } catch (err) {
      setAuthError(
        err instanceof AuthError ? err.detail : 'Registration failed. Please verify your details.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadingAvatar) return;

    const validationError = validateAvatarFile(file);
    if (validationError) {
      setOnboardingError(validationError);
      return;
    }

    setUploadingAvatar(true);
    setUploadProgress(0);
    setOnboardingError(null);
    try {
      const { profile } = await uploadAvatarApi(file, (percent) => setUploadProgress(percent));
      setAvatarUrl(profile.avatarUrl);
    } catch (err) {
      setOnboardingError(
        extractApiErrorMessage(err, 'Unable to upload profile photo. Please try again.')
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const toggleInterest = (tag: InterestTag) => {
    setInterests((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const addSkill = () => {
    const trimmed = skillInput.trim();
    if (!trimmed) return;
    if (!skills.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setSkills((prev) => [...prev, trimmed]);
    }
    setSkillInput('');
  };

  const toggleLanguage = (lang: string) => {
    setLanguages((prev) => {
      if (prev.includes(lang)) {
        if (prev.length === 1) return prev;
        const next = prev.filter((l) => l !== lang);
        if (preferredLanguage === lang) {
          setPreferredLanguage(next[0]);
        }
        return next;
      }
      return [...prev, lang];
    });
  };

  const handleFinishOnboarding = async () => {
    setOnboardingError(null);
    if (interests.length === 0) {
      setOnboardingError('Select at least one interest so peers can discover you.');
      return;
    }
    const pendingSkill = skillInput.trim();
    const finalSkills =
      pendingSkill && !skills.some((s) => s.toLowerCase() === pendingSkill.toLowerCase())
        ? [...skills, pendingSkill]
        : skills;
    const finalLanguages = languages.length > 0 ? languages : [preferredLanguage];

    setSavingOnboarding(true);
    try {
      const parsedAge = needsAdultVerification ? Number(ageInput) : undefined;
      const { profile, settings } = await updateProfileApi({
        display_name: displayName.trim() || undefined,
        category,
        headline: headline.trim() || `${category} on BeyondPeer`,
        bio: bio.trim(),
        avatar_url:
          avatarUrl && !avatarUrl.toLowerCase().startsWith('data:')
            ? avatarUrl
            : undefined,
        interests,
        skills: finalSkills,
        languages: finalLanguages,
        preferred_audience: preferredAudience,
        preferred_language: preferredLanguage,
        default_matching_mode: defaultMatchingMode,
        ...(needsAdultVerification && parsedAge
          ? {
              age: Math.floor(parsedAge),
              accepted_terms: acceptedTerms,
              complete_onboarding: true,
            }
          : { complete_onboarding: true, accepted_terms: true }),
      });
      onComplete(profile, settings.email || email.trim(), settings);
    } catch (err) {
      setOnboardingError(
        extractApiErrorMessage(err, 'Failed to save your onboarding details.')
      );
    } finally {
      setSavingOnboarding(false);
    }
  };

  const inputClass =
    'w-full h-11 px-3.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none focus:border-[var(--editorial-cobalt)]';

  return (
    <div className="min-h-screen bg-[var(--editorial-bg)] text-[var(--editorial-ink)] font-inter grid grid-cols-1 lg:grid-cols-12">
      {/* Left Editorial Column */}
      <aside className="hidden lg:flex lg:col-span-5 border-r border-[var(--editorial-border)] bg-[var(--editorial-surface)] p-10 flex-col justify-between gap-8">
        <div className="flex items-center justify-between">
          <button type="button" onClick={onBackToLanding} className="cursor-pointer">
            <StudableLogo size="md" />
          </button>
          <button
            type="button"
            onClick={onBackToLanding}
            className="inline-flex items-center gap-1.5 text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Home
          </button>
        </div>

        <div className="space-y-6">
          <figure className="space-y-2.5">
            <div className="aspect-[4/3] rounded-3xl overflow-hidden border border-[var(--editorial-border)] bg-[var(--editorial-bg)]">
              <img
                src={stage === 'auth' ? communityPhoto : heroPhoto}
                alt={
                  stage === 'auth'
                    ? 'Two peers walking together through a sunlit courtyard in conversation'
                    : 'Two people having an open conversation beside a sunlit window'
                }
                className="w-full h-full object-cover object-center"
              />
            </div>
            <figcaption className="text-[11px] font-swiss uppercase tracking-[0.1em] text-[var(--editorial-ink-subtle)]">
              {stage === 'auth'
                ? 'BeyondPeer · Beyond connections. Beyond boundaries.'
                : 'A clear profile brings better conversations'}
            </figcaption>
          </figure>

          <div className="space-y-2">
            <h2 className="font-swiss font-semibold text-2xl leading-[1.15] tracking-[-0.025em] text-[var(--editorial-ink)]">
              {stage === 'auth' ? (
                <>
                  One question.{' '}
                  <span className="font-editorial italic font-normal text-[var(--editorial-cobalt)]">
                    A real conversation.
                  </span>
                </>
              ) : (
                <>
                  Tell people what you{' '}
                  <span className="font-editorial italic font-normal text-[var(--editorial-cobalt)]">
                    care about.
                  </span>
                </>
              )}
            </h2>
            <p className="text-sm text-[var(--editorial-ink-muted)] leading-relaxed">
              {stage === 'auth'
                ? 'Talk through a project, practice for an interview or ask someone about their first job.'
                : 'Your background, interests, and languages guide Discover results and help live matches start with real context.'}
            </p>
          </div>
        </div>

        <div className="pt-4 border-t border-[var(--editorial-border)] flex items-center gap-2 text-xs text-[var(--editorial-ink-subtle)]">
          <Shield className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
          <span>You choose who to meet and when to leave.</span>
        </div>
      </aside>

      {/* Right Interactive Form Column */}
      <div className="lg:col-span-7 flex flex-col min-h-screen">
        {/* Top Utility Strip */}
        <header className="h-14 px-5 sm:px-8 border-b border-[var(--editorial-border)] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="lg:hidden">
              <button type="button" onClick={onBackToLanding} className="cursor-pointer">
                <StudableLogo size="sm" />
              </button>
            </div>
            <button
              type="button"
              onClick={onBackToLanding}
              className="hidden lg:inline-flex items-center gap-1.5 text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to BeyondPeer
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackToLanding}
              className="lg:hidden px-2.5 h-8 text-xs font-swiss text-[var(--editorial-ink-muted)] cursor-pointer"
            >
              Home
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="w-8 h-8 inline-flex items-center justify-center border border-[var(--editorial-border)] text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-5 sm:p-8 lg:p-12">
          {stage === 'auth' ? (
            <div className="w-full max-w-md space-y-6">
              <div className="space-y-1.5">
                <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)]">
                  {mode === 'login' ? 'Welcome back' : 'Get started'}
                </p>
                <h1 className="font-swiss font-semibold text-2xl sm:text-3xl tracking-[-0.03em] text-[var(--editorial-ink)]">
                  {mode === 'login' ? 'Sign in to BeyondPeer' : 'Create your account'}
                </h1>
                <p className="text-sm text-[var(--editorial-ink-muted)]">
                  {mode === 'login'
                    ? 'Resume your conversations and explore peers.'
                    : 'Set up your profile to find people with shared interests.'}
                </p>
              </div>

              {/* Segmented Switch */}
              <div className="grid grid-cols-2 rounded-xl p-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)]">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setAuthError(null);
                  }}
                  className={`h-9 text-xs font-swiss font-medium cursor-pointer transition-colors ${
                    mode === 'login'
                      ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                      : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
                  }`}
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setAuthError(null);
                  }}
                  className={`h-9 text-xs font-swiss font-medium cursor-pointer transition-colors ${
                    mode === 'register'
                      ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                      : 'text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)]'
                  }`}
                >
                  Sign up
                </button>
              </div>

              {authError && (
                <div
                  role="alert"
                  className="border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--danger)]"
                >
                  {authError}
                </div>
              )}

              {pendingGoogleLinkEmail ? (
                <form
                  onSubmit={handleConfirmGoogleLink}
                  className="border border-[var(--editorial-border-strong)] bg-[var(--editorial-surface)] p-5 space-y-4"
                >
                  <div className="space-y-1">
                    <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[var(--editorial-cobalt)] font-semibold">
                      Secure Account Linking
                    </p>
                    <h2 className="font-swiss font-semibold text-base text-[var(--editorial-ink)]">
                      Verify your password to link Google
                    </h2>
                    <p className="text-xs text-[var(--editorial-ink-muted)] leading-relaxed">
                      An account already exists for{' '}
                      <strong className="text-[var(--editorial-ink)]">
                        {pendingGoogleLinkEmail}
                      </strong>
                      . Enter your BeyondPeer password once to securely connect Google Sign-In.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="google-link-password"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                    >
                      Account password
                    </label>
                    <input
                      id="google-link-password"
                      type="password"
                      autoComplete="current-password"
                      value={googleLinkPassword}
                      onChange={(e) => setGoogleLinkPassword(e.target.value)}
                      placeholder="Enter your existing password"
                      className={inputClass}
                      required
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="submit"
                      disabled={googleLinkSubmitting}
                      className="flex-1 h-10 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                    >
                      {googleLinkSubmitting ? 'Verifying...' : 'Verify & Link Google'}
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelGoogleLink}
                      className="px-4 h-10 border border-[var(--editorial-border-strong)] text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleGoogleContinue}
                    disabled={googleRedirecting || authSubmitting}
                    className="w-full h-12 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] hover:border-[var(--editorial-cobalt)] text-[var(--editorial-ink)] font-swiss text-sm font-medium inline-flex items-center justify-center gap-2.5 cursor-pointer transition-colors disabled:opacity-55"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.09.73-2.49 1.16-4.22 1.16-3.24 0-5.99-2.19-6.97-5.13H1.03v3.14C3.04 21.15 7.21 24 12 24Z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.03 14.02A7.18 7.18 0 0 1 4.65 12c0-.7.13-1.38.38-2.02V6.84H1.03A11.98 11.98 0 0 0 0 12c0 1.94.46 3.77 1.03 5.16l4-3.14Z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.79 0 3.4.62 4.67 1.82l3.5-3.5C18.07 1.19 15.3 0 12 0 7.21 0 3.04 2.85 1.03 6.84l4 3.14C6.01 6.94 8.76 4.75 12 4.75Z"
                      />
                    </svg>
                    {googleRedirecting ? 'Redirecting to Google...' : 'Continue with Google'}
                  </button>

                  <div className="flex items-center gap-3">
                    <span className="h-px flex-1 bg-[var(--editorial-border)]" />
                    <span className="text-[11px] font-swiss uppercase tracking-[0.12em] text-[var(--editorial-ink-subtle)]">
                      or with email
                    </span>
                    <span className="h-px flex-1 bg-[var(--editorial-border)]" />
                  </div>

              <form onSubmit={handleAuthSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="auth-display-name"
                        className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                      >
                        Full name
                      </label>
                      <input
                        id="auth-display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Maya Chen"
                        className={inputClass}
                        required
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="auth-age"
                        className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                      >
                        Age (18+)
                      </label>
                      <input
                        id="auth-age"
                        type="number"
                        min={18}
                        max={120}
                        value={ageInput}
                        onChange={(e) => setAgeInput(e.target.value)}
                        placeholder="21"
                        className={inputClass}
                        required
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                  >
                    Email address
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@domain.com"
                    className={inputClass}
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={mode === 'login' ? 'Enter your password' : 'Create a password'}
                      className={`${inputClass} pr-10`}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  {mode === 'register' && (
                    <div className="mt-2 flex flex-wrap gap-3 text-[11px] font-swiss">
                      <span
                        className={
                          passwordChecks.length
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-[var(--editorial-ink-subtle)]'
                        }
                      >
                        8+ characters
                      </span>
                      <span
                        className={
                          passwordChecks.upper
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-[var(--editorial-ink-subtle)]'
                        }
                      >
                        1 uppercase
                      </span>
                      <span
                        className={
                          passwordChecks.digit
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-[var(--editorial-ink-subtle)]'
                        }
                      >
                        1 number
                      </span>
                    </div>
                  )}
                </div>

                {mode === 'register' && (
                  <label className="flex items-start gap-2.5 text-xs text-[var(--editorial-ink-muted)] cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      className="mt-0.5 accent-[var(--editorial-cobalt)]"
                    />
                    <span>
                      I confirm I am at least 18 years old and agree to respectful 1-on-1 conduct.
                    </span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="group w-full h-11 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                >
                  {authSubmitting
                    ? mode === 'login'
                      ? 'Signing in...'
                      : 'Creating account...'
                    : mode === 'login'
                    ? 'Sign in'
                    : 'Continue to profile setup'}
                  {!authSubmitting && (
                    <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
                  )}
                </button>
              </form>
                </>
              )}
            </div>
          ) : (
            /* 4-Step Editorial Onboarding */
            <div className="w-full max-w-lg space-y-6">
              {/* Progress Bar */}
              <div className="space-y-3 border-b border-[var(--editorial-border)] pb-5">
                <div className="flex items-center justify-between text-xs font-swiss">
                  <span className="uppercase tracking-[0.14em] text-[var(--editorial-cobalt)] font-semibold">
                    Step {step} of 4
                  </span>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4].map((idx) => (
                      <span
                        key={idx}
                        className={`h-1 transition-all ${
                          idx <= step
                            ? 'w-7 bg-[var(--editorial-cobalt)]'
                            : 'w-3 bg-[var(--editorial-border)]'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                <h1 className="font-swiss font-semibold text-2xl tracking-[-0.025em] text-[var(--editorial-ink)]">
                  {step === 1 && 'Which describes you best?'}
                  {step === 2 && 'Introduce yourself'}
                  {step === 3 && 'Share your interests & skills'}
                  {step === 4 && 'Languages & matching defaults'}
                </h1>
                <p className="text-xs sm:text-[13px] text-[var(--editorial-ink-muted)] leading-relaxed">
                  {step === 1 &&
                    'Helps peers filter between students, practitioners, founders, and mentors.'}
                  {step === 2 &&
                    'A short headline and bio give matches natural context to start talking.'}
                  {step === 3 &&
                    'Used to surface relevant people in Discover and pair shared topics live.'}
                  {step === 4 &&
                    'Choose the languages you speak comfortably and who you prefer meeting first.'}
                </p>
              </div>

              {onboardingError && (
                <div
                  role="alert"
                  className="border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--danger)]"
                >
                  {onboardingError}
                </div>
              )}

              {step === 1 && (
                <div className="space-y-4">
                  {needsAdultVerification && (
                    <div className="border border-[var(--editorial-border)] bg-[var(--editorial-surface)] p-4 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label
                            htmlFor="onboard-display-name"
                            className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                          >
                            Full name
                          </label>
                          <input
                            id="onboard-display-name"
                            type="text"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            placeholder="Maya Chen"
                            className={inputClass}
                            required
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="onboard-age"
                            className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                          >
                            Age (18+)
                          </label>
                          <input
                            id="onboard-age"
                            type="number"
                            min={18}
                            max={120}
                            value={ageInput}
                            onChange={(e) => setAgeInput(e.target.value)}
                            placeholder="21"
                            className={inputClass}
                            required
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-2.5 text-xs text-[var(--editorial-ink-muted)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={acceptedTerms}
                          onChange={(e) => setAcceptedTerms(e.target.checked)}
                          className="mt-0.5 accent-[var(--editorial-cobalt)]"
                        />
                        <span>
                          I confirm I am at least 18 years old and agree to respectful 1-on-1 conduct.
                        </span>
                      </label>
                    </div>
                  )}

                  <div className="border border-[var(--editorial-border)] divide-y divide-[var(--editorial-border)]">
                  {CATEGORIES.map((item) => {
                    const selected = category === item.value;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => setCategory(item.value)}
                        className={`w-full px-4 py-3.5 flex items-center justify-between text-left cursor-pointer transition-colors ${
                          selected
                            ? 'bg-[var(--editorial-surface)] border-l-2 border-l-[var(--editorial-cobalt)]'
                            : 'hover:bg-[var(--editorial-surface)]/55'
                        }`}
                      >
                        <div>
                          <p className="font-swiss font-semibold text-sm text-[var(--editorial-ink)]">
                            {item.value}
                          </p>
                          <p className="text-xs text-[var(--editorial-ink-muted)] mt-0.5">
                            {item.subtitle}
                          </p>
                        </div>
                        <span
                          className={`w-5 h-5 border flex items-center justify-center shrink-0 ${
                            selected
                              ? 'bg-[var(--editorial-cobalt)] border-[var(--editorial-cobalt)] text-white'
                              : 'border-[var(--editorial-border-strong)]'
                          }`}
                        >
                          {selected && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })}
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <div className="flex items-center gap-4">
                    {avatarUrl ? (
                      <img
                        src={avatarUrl}
                        alt="Profile preview"
                        className="w-14 h-14 rounded-full object-cover border border-[var(--editorial-border-strong)]"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-full bg-[var(--editorial-surface)] border border-[var(--editorial-border-strong)] flex items-center justify-center font-swiss text-sm font-semibold text-[var(--editorial-ink-muted)]">
                        {(displayName || 'ST').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="space-y-1">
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
                        className="px-3 h-8 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] font-swiss text-xs font-medium text-[var(--editorial-ink)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {uploadingAvatar ? `Uploading… ${uploadProgress}%` : 'Upload photo'}
                      </button>
                      <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
                        Optional · PNG, JPG, or WebP up to 2 MB
                      </p>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-headline"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                    >
                      Headline
                    </label>
                    <input
                      id="onboard-headline"
                      type="text"
                      value={headline}
                      onChange={(e) => setHeadline(e.target.value)}
                      placeholder="e.g. Computer science undergrad exploring distributed systems"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-bio"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                    >
                      Short bio
                    </label>
                    <textarea
                      id="onboard-bio"
                      rows={3}
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      placeholder="What are you studying, building, or curious to talk about?"
                      className="w-full px-3.5 py-2.5 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-sm text-[var(--editorial-ink)] placeholder:text-[var(--editorial-ink-subtle)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
                    />
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="space-y-5">
                  <div className="space-y-2">
                    <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)]">
                      Interests ({interests.length} selected · pick at least 1)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {INTEREST_OPTIONS.map((tag) => {
                        const active = interests.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => toggleInterest(tag)}
                            className={`px-2.5 py-1.5 text-xs font-swiss border cursor-pointer transition-colors ${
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

                  <div className="space-y-2 pt-3 border-t border-[var(--editorial-border)]">
                    <label
                      htmlFor="onboard-skill-input"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)]"
                    >
                      Skills (optional — helps Discover searches find you)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="onboard-skill-input"
                        type="text"
                        value={skillInput}
                        onChange={(e) => setSkillInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addSkill();
                          }
                        }}
                        placeholder="e.g. Python, Figma, Product Strategy"
                        className={`flex-1 ${inputClass}`}
                      />
                      <button
                        type="button"
                        onClick={addSkill}
                        className="px-3.5 h-10 border border-[var(--editorial-border-strong)] hover:border-[var(--editorial-cobalt)] font-swiss text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>
                    {skills.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {skills.map((skill) => (
                          <span
                            key={skill}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-[var(--editorial-border)] bg-[var(--editorial-surface)] text-xs font-swiss text-[var(--editorial-ink)]"
                          >
                            {skill}
                            <button
                              type="button"
                              aria-label={`Remove ${skill}`}
                              onClick={() =>
                                setSkills((prev) => prev.filter((item) => item !== skill))
                              }
                              className="text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {step === 4 && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                      Languages you speak ({languages.length} selected)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {LANGUAGES.map((lang) => {
                        const active = languages.includes(lang);
                        return (
                          <button
                            key={lang}
                            type="button"
                            onClick={() => toggleLanguage(lang)}
                            className={`px-2.5 py-1 text-xs font-swiss border cursor-pointer ${
                              active
                                ? 'border-[var(--editorial-cobalt)] bg-[var(--editorial-cobalt)] text-white'
                                : 'border-[var(--editorial-border)] text-[var(--editorial-ink-muted)]'
                            }`}
                          >
                            {lang}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="onboard-language"
                      className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-1.5"
                    >
                      Primary language for Connect Live
                    </label>
                    <select
                      id="onboard-language"
                      value={preferredLanguage}
                      onChange={(e) => {
                        const next = e.target.value;
                        setPreferredLanguage(next);
                        setLanguages((prev) => (prev.includes(next) ? prev : [...prev, next]));
                      }}
                      className={inputClass}
                    >
                      {LANGUAGES.map((lang) => (
                        <option key={lang} value={lang}>
                          {lang}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                      Who would you prefer to connect with?
                    </label>
                    <div className="grid grid-cols-3 border border-[var(--editorial-border)]">
                      {(['Anyone', 'Students', 'Professionals'] as AudiencePreference[]).map(
                        (opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setPreferredAudience(opt)}
                            className={`h-9 text-xs font-swiss font-medium cursor-pointer ${
                              preferredAudience === opt
                                ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                                : 'text-[var(--editorial-ink-muted)]'
                            }`}
                          >
                            {opt}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-swiss font-medium text-[var(--editorial-ink-muted)] mb-2">
                      Default matching style
                    </label>
                    <div className="grid grid-cols-2 rounded-xl p-1 border border-[var(--editorial-border)]">
                      {(
                        [
                          { id: 'interest', label: 'Shared Interests' },
                          { id: 'random', label: 'Random Peer' },
                        ] as { id: MatchingMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDefaultMatchingMode(opt.id)}
                          className={`h-9 text-xs font-swiss font-medium cursor-pointer ${
                            defaultMatchingMode === opt.id
                              ? 'bg-[var(--editorial-ink)] text-[var(--editorial-bg)]'
                              : 'text-[var(--editorial-ink-muted)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-[var(--editorial-border)]">
                {step > 1 ? (
                  <button
                    type="button"
                    onClick={() => setStep((prev) => (prev - 1) as 1 | 2 | 3 | 4)}
                    className="px-3.5 h-9 border border-[var(--editorial-border-strong)] font-swiss text-xs font-medium text-[var(--editorial-ink)] cursor-pointer"
                  >
                    Back
                  </button>
                ) : (
                  <span />
                )}

                {step < 4 ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (step === 1 && needsAdultVerification) {
                        if (displayName.trim().length < 2) {
                          setOnboardingError('Please enter your full name (at least 2 characters).');
                          return;
                        }
                        const parsedAge = Number(ageInput);
                        if (!ageInput || Number.isNaN(parsedAge) || parsedAge < 18 || parsedAge > 120) {
                          setOnboardingError('You must be 18 or older to use BeyondPeer.');
                          return;
                        }
                        if (!acceptedTerms) {
                          setOnboardingError('Please confirm that you are 18+ and agree to respectful conduct.');
                          return;
                        }
                      }
                      if (step === 3 && interests.length === 0) {
                        setOnboardingError('Select at least one interest to continue.');
                        return;
                      }
                      setOnboardingError(null);
                      setStep((prev) => (prev + 1) as 1 | 2 | 3 | 4);
                    }}
                    className="px-5 h-10 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
                  >
                    Continue
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={savingOnboarding}
                    onClick={handleFinishOnboarding}
                    className="px-6 h-10 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer disabled:opacity-55"
                  >
                    {savingOnboarding ? 'Saving profile...' : 'Enter BeyondPeer'}
                    {!savingOnboarding && <ArrowRight className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
