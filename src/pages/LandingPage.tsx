import { useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  BrainCircuit,
  BriefcaseBusiness,
  CheckCheck,
  Code2,
  Compass,
  Menu,
  MessageCircle,
  MessagesSquare,
  Moon,
  Palette,
  Radio,
  Rocket,
  ShieldCheck,
  Sun,
  UsersRound,
  Video,
  X,
} from 'lucide-react';
import heroPhoto from '../assets/images/editorial_hero.jpg';
import callPhoto from '../assets/images/editorial_conversation.jpg';
import { StudableLogo } from '../components/brand/StudableLogo';
import { useTheme } from '../utils/theme';
import './landing.css';

interface LandingPageProps {
  onStartConnecting: () => void;
  onLogin: () => void;
  signedIn: boolean;
}

const examples = [
  {
    label: 'Startups',
    icon: Rocket,
    question: 'How did you get your first user?',
    reply: 'I started with my campus club.',
  },
  {
    label: 'AI & ML',
    icon: BrainCircuit,
    question: 'What are you building with AI?',
    reply: 'A study buddy for my class!',
  },
  {
    label: 'Design',
    icon: Palette,
    question: 'Can I show you my portfolio?',
    reply: 'Sure! Which project was your favourite?',
  },
  {
    label: 'Engineering',
    icon: Code2,
    question: 'Want to pair up for a hackathon?',
    reply: 'I’m in! I can build the API.',
  },
  {
    label: 'Careers',
    icon: BriefcaseBusiness,
    question: 'Any tips for my first interview?',
    reply: 'Let’s do a practice round.',
  },
];

const steps = [
  {
    icon: Compass,
    title: 'Pick a topic',
    body: 'Bring a question, choose an interest or let a random match surprise you.',
  },
  {
    icon: Radio,
    title: 'Meet one person',
    body: 'Choose a format and review your match. The conversation starts when you both accept.',
  },
  {
    icon: UsersRound,
    title: 'Keep in touch',
    body: 'Send a connection request if you clicked. You can pick up the conversation later in Messages.',
  },
];

export function LandingPage({ onStartConnecting, onLogin, signedIn }: LandingPageProps) {
  const { theme, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [example, setExample] = useState(examples[0]);
  const action = signedIn ? 'Open dashboard' : 'Get started';

  return (
    <div
      id="top"
      className="welcome"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false);
      }}
    >
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--editorial-bg)]/95 backdrop-blur">
        <div className="wrap h-17 sm:h-20 flex items-center justify-between gap-2">
          <a href="#top" aria-label="BeyondPeer home" onClick={() => setOpen(false)}>
            <StudableLogo size="lg" />
          </a>
          <nav id="welcome-links" aria-label="Main" className={open ? 'expanded' : ''}>
            <a href="#inside-beyondpeer" onClick={() => setOpen(false)}>
              Topics
            </a>
            <a href="#how-it-works" onClick={() => setOpen(false)}>
              How it works
            </a>
            <a href="#safety" onClick={() => setOpen(false)}>
              Safety
            </a>
            <button type="button" className="md:hidden" onClick={toggleTheme}>
              Switch to {theme === 'dark' ? 'light' : 'dark'} mode
            </button>
          </nav>
          <div className="flex items-center gap-2 sm:gap-5">
            <button
              className="hidden md:grid place-items-center size-10 hover:bg-[var(--bg-subtle)]"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Use light mode' : 'Use dark mode'}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            {!signedIn && (
              <button className="text-sm font-semibold p-2 hover:text-[var(--accent)]" onClick={onLogin}>
                Log in
              </button>
            )}
            <button className="bp-primary max-sm:hidden!" onClick={onStartConnecting}>
              {action}
              <ArrowUpRight size={16} />
            </button>
            <button
              className="md:hidden size-10 grid place-items-center"
              aria-expanded={open}
              aria-label="Navigation menu"
              aria-controls="welcome-links"
              onClick={() => setOpen(!open)}
            >
              {open ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>

      <main>
        <section className="wrap welcome-hero">
          <div>
            <div className="bp-label">
              <Radio size={18} /> One-on-one networking
            </div>
            <h1>
              Find your people.
              <br />
              <span>Talk live.</span>
            </h1>
            <p className="hero-detail">
              Meet students, founders and professionals who share your interests. Go from a question to a
              real conversation in one match.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button className="bp-primary" onClick={onStartConnecting}>
                {signedIn ? action : 'Start connecting'} <ArrowRight size={19} />
              </button>
              <a className="bp-outline" href="#how-it-works">
                How it works
              </a>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 mt-6 text-sm text-[var(--text-secondary)]">
              <span className="flex gap-2 items-center">
                <MessageCircle size={17} />
                Text
              </span>
              <span className="flex gap-2 items-center">
                <AudioLines size={17} />
                Voice
              </span>
              <span className="flex gap-2 items-center">
                <Video size={17} />
                Video
              </span>
            </div>
          </div>

          <figure className="preview">
            <img src={heroPhoto} fetchPriority="high" alt="Two peers sharing ideas at a café" />
            <svg
              aria-hidden="true"
              className="sunburst"
              viewBox="0 0 70 64"
              fill="none"
              stroke="currentColor"
              strokeWidth="6"
              strokeLinecap="round"
            >
              <path d="M12 54 4 50M33 38 10 15M54 24 51 4" />
            </svg>
            <figcaption aria-label="Example conversation" aria-live="polite" key={example.label}>
              <span>{example.question}</span>
              <span>
                {example.reply}
                <CheckCheck size={16} aria-hidden="true" />
              </span>
            </figcaption>
          </figure>
        </section>

        <section className="wrap topics" id="inside-beyondpeer" aria-label="Conversation examples">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <MessagesSquare size={18} /> Preview a topic
          </div>
          <div className="flex flex-wrap gap-2 sm:gap-3">
            {examples.map((item) => (
              <button key={item.label} onClick={() => setExample(item)} aria-pressed={item === example}>
                <item.icon size={17} />
                {item.label}
              </button>
            ))}
          </div>
        </section>

        <section id="how-it-works" className="bg-[var(--editorial-surface)] py-16 sm:py-22">
          <div className="wrap">
            <p className="bp-label">How it works</p>
            <h2>From strangers to peers.</h2>
            <div className="grid md:grid-cols-3 gap-5 mt-8">
              {steps.map(({ icon: Icon, title, body }, i) => (
                <article className="bp-panel p-7" key={title}>
                  <div className="flex justify-between items-center mb-7 text-[var(--accent)]">
                    <Icon size={27} />
                    <span className="text-sm font-semibold">0{i + 1}</span>
                  </div>
                  <h3 className="bp-section-title">{title}</h3>
                  <p className="mt-2 leading-relaxed text-[var(--text-secondary)]">{body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section
          className="wrap grid md:grid-cols-2 gap-9 md:gap-18 items-center py-16 sm:py-22"
          id="safety"
        >
          <img
            src={callPhoto}
            loading="lazy"
            alt="A participant wearing headphones on a laptop call"
            className="rounded-3xl w-full"
          />
          <div>
            <div className="bp-label">
              <ShieldCheck size={17} />
              Your safety
            </div>
            <h2>You choose who to talk to.</h2>
            <p className="my-6 leading-relaxed text-[var(--text-secondary)]">
              Start with text or preview your camera and microphone before a call. You can decline a
              match, leave, block or report someone at any time. Voice and video require an adult account
              and may be unavailable.
            </p>
            <button className="bp-primary" onClick={onStartConnecting}>
              {action}
              <ArrowRight size={18} />
            </button>
          </div>
        </section>
      </main>
      <footer className="wrap border-t border-[var(--border-subtle)] py-7 flex justify-between items-center gap-3">
        <StudableLogo />
        <a className="bp-link" href="#top">
          Back to top ↑
        </a>
      </footer>
    </div>
  );
}
