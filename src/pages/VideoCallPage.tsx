import React, { useEffect, useRef, useState } from 'react';
import {
  Ban,
  Camera,
  CameraOff,
  ChevronDown,
  ChevronUp,
  Flag,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  RefreshCw,
  Send,
  Shield,
  SkipForward,
  UserCheck,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { StudableLogo } from '../components/brand/StudableLogo';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { useWebRTC, WebRTCConnectionState } from '../hooks/useWebRTC';
import { formatMessageTimestamp } from '../services/messagingService';
import { signalingService } from '../services/signalingService';
import {
  computeMobileChatHeightPx,
  diagnoseMediaPlayback,
} from '../utils/webrtcStats';
import type { ChatMessage, ConversationMode, UserProfile } from '../types/domain';

export interface ActiveCallInfo {
  conversationId: string;
  peer: UserProfile;
  topic: string;
  mode: ConversationMode;
  relayOnly?: boolean;
}

interface VideoCallPageProps {
  callInfo: ActiveCallInfo;
  currentUserId: string;
  messages: ChatMessage[];
  isTyping?: boolean;
  isConnected: boolean;
  isConnectionPending: boolean;
  conversationEnded?: boolean;
  hasTurn?: boolean;
  onSendMessage: (peerId: string, content: string, clientMessageId?: string) => void;
  onRetryMessage?: (failedMessage: ChatMessage) => void;
  onTypingChange?: (isTyping: boolean) => void;
  onRequestConnection: (peer: UserProfile) => void;
  onBlockUser: (peer: UserProfile) => void;
  onReportUser: (peer: UserProfile, reason: string, details: string) => void;
  onEndCall: () => void;
  onNextPerson: () => void;
}

const REPORT_REASONS = [
  'Harassment or inappropriate behavior',
  'Nudity or unsafe video/audio conduct',
  'Spam or solicitation',
  'Misleading identity',
];

function stateLabel(state: WebRTCConnectionState): string {
  switch (state) {
    case 'initializing':
      return 'Preparing devices';
    case 'waiting_for_peer':
      return 'Waiting for peer';
    case 'connecting':
      return 'Connecting';
    case 'connected':
      return 'Connected';
    case 'reconnecting':
      return 'Reconnecting';
    case 'failed':
      return 'Disconnected';
    case 'ended':
      return 'Call ended';
    default:
      return 'Ready';
  }
}

export const VideoCallPage: React.FC<VideoCallPageProps> = ({
  callInfo,
  currentUserId,
  messages,
  isTyping = false,
  isConnected,
  isConnectionPending,
  conversationEnded = false,
  hasTurn = false,
  onSendMessage,
  onRetryMessage,
  onTypingChange,
  onRequestConnection,
  onBlockUser,
  onReportUser,
  onEndCall,
  onNextPerson,
}) => {
  const {
    localStream,
    remoteStream,
    remoteTrackTick,
    connectionState,
    mediaStats,
    isMuted,
    isCameraOff,
    hasMultipleCameras,
    toggleMute,
    toggleCamera,
    switchCamera,
    hangup,
    startCall,
    permissionError,
  } = useWebRTC({
    conversationId: callInfo.conversationId,
    mode: callInfo.mode,
    relayOnly: callInfo.relayOnly,
    signalingService,
  });

  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const [chatOpen, setChatOpen] = useState(false);
  const [chatMinimized, setChatMinimized] = useState(false);
  const [unreadChat, setUnreadChat] = useState(0);
  const [draft, setDraft] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [elementPaused, setElementPaused] = useState(false);
  const [mediaStallHint, setMediaStallHint] = useState(false);
  const [viewportMetrics, setViewportMetrics] = useState<{
    height: number;
    offsetTop: number;
    isMobile: boolean;
  }>(() => ({
    height: typeof window !== 'undefined' ? window.visualViewport?.height ?? window.innerHeight : 800,
    offsetTop: typeof window !== 'undefined' ? window.visualViewport?.offsetTop ?? 0 : 0,
    isMobile: typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  }));
  const [reportOpen, setReportOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetails, setReportDetails] = useState('');
  const seenMsgCountRef = useRef(messages.length);

  // Track mobile VisualViewport so keyboard open/close resizes smoothly without full-screen shift
  useEffect(() => {
    const updateViewport = () => {
      const vv = window.visualViewport;
      setViewportMetrics({
        height: vv ? Math.round(vv.height) : window.innerHeight,
        offsetTop: vv ? Math.round(vv.offsetTop) : 0,
        isMobile: window.innerWidth < 640,
      });
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
    };
  }, []);

  useEffect(() => {
    setElapsedSec(0);
    setAutoplayBlocked(false);
    setElementPaused(false);
    setMediaStallHint(false);
    void startCall();
    return () => {
      hangup();
    };
  }, [callInfo.conversationId, startCall, hangup]);

  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    if (el.srcObject !== localStream) {
      el.srcObject = localStream;
    }
    if (localStream) {
      void el.play().catch(() => {});
    }
  }, [localStream]);

  const attemptRemotePlayback = React.useCallback(async (el: HTMLMediaElement | null) => {
    if (!el || !el.srcObject) return;
    el.muted = false;
    el.volume = 1;
    try {
      await el.play();
      setAutoplayBlocked(false);
      setElementPaused(false);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === 'NotAllowedError') {
        setAutoplayBlocked(true);
        setElementPaused(true);
      }
    }
  }, []);

  useEffect(() => {
    const activeRemoteEl =
      callInfo.mode === 'video_call' ? remoteVideoRef.current : remoteAudioRef.current;
    if (!activeRemoteEl) return;

    if (activeRemoteEl.srcObject !== remoteStream) {
      activeRemoteEl.srcObject = remoteStream;
    }
    if (remoteStream && remoteStream.getTracks().length > 0) {
      void attemptRemotePlayback(activeRemoteEl);
    }
  }, [attemptRemotePlayback, callInfo.mode, remoteStream, remoteTrackTick]);

  // Detect stalled incoming media when transport is connected but 0 RTP bytes arrive
  useEffect(() => {
    if (connectionState !== 'connected' || mediaStats.hasIncomingMedia || conversationEnded) {
      setMediaStallHint(false);
      return;
    }
    const timer = setTimeout(() => {
      if (!mediaStats.hasIncomingMedia) {
        setMediaStallHint(true);
      }
    }, 8000);
    return () => clearTimeout(timer);
  }, [connectionState, conversationEnded, mediaStats.hasIncomingMedia]);

  const unlockRemotePlayback = () => {
    const targets = [remoteVideoRef.current, remoteAudioRef.current].filter(
      (el): el is HTMLMediaElement => Boolean(el && el.srcObject)
    );
    for (const el of targets) {
      el.muted = false;
      el.volume = 1;
      void el.play().then(
        () => {
          setAutoplayBlocked(false);
          setElementPaused(false);
        },
        () => {}
      );
    }
  };

  useEffect(() => {
    if (connectionState !== 'connected' || conversationEnded) return;
    const timer = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [connectionState, conversationEnded]);

  useEffect(() => {
    if (chatOpen && !chatMinimized) {
      setUnreadChat(0);
      seenMsgCountRef.current = messages.length;
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    } else if (messages.length > seenMsgCountRef.current) {
      setUnreadChat((prev) => prev + (messages.length - seenMsgCountRef.current));
      seenMsgCountRef.current = messages.length;
    }
  }, [chatMinimized, chatOpen, messages.length]);

  const formatDuration = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || conversationEnded) return;
    setDraft('');
    onTypingChange?.(false);
    onSendMessage(callInfo.peer.id, content);
  };

  const handleEnd = () => {
    hangup();
    onEndCall();
  };

  const handleNext = () => {
    hangup();
    onNextPerson();
  };

  const statusToneDot =
    connectionState === 'connected'
      ? 'bg-emerald-400'
      : connectionState === 'failed' || connectionState === 'ended'
      ? 'bg-rose-400'
      : 'bg-amber-400';

  const hasRemoteTracks = Boolean(remoteStream && remoteStream.getTracks().length > 0);
  const playbackDiagnosis = diagnoseMediaPlayback(mediaStats, elementPaused, hasRemoteTracks);
  const showPlayUnlockBanner =
    !conversationEnded &&
    (autoplayBlocked || (playbackDiagnosis === 'playback_blocked' && hasRemoteTracks));
  const mobileChatHeightPx = computeMobileChatHeightPx(viewportMetrics.height);

  return (
    <div
      style={
        viewportMetrics.isMobile
          ? { height: `${viewportMetrics.height}px`, top: `${viewportMetrics.offsetTop}px` }
          : undefined
      }
      className="fixed inset-x-0 top-0 sm:inset-0 h-[100dvh] z-50 bg-[#0d1424] text-[#f3f6ff] flex flex-col font-inter overflow-hidden"
    >
      {/* Slim Editorial Studio Bar */}
      <header className="h-14 px-4 sm:px-6 border-b border-white/12 bg-[#0d1424] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="hidden sm:flex items-center pr-3 border-r border-white/15">
            <StudableLogo variant="symbol" size="sm" tone="dark" />
          </div>

          <Avatar
            name={callInfo.peer.displayName}
            src={callInfo.peer.avatarUrl}
            size="sm"
            online={connectionState === 'connected'}
          />

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-swiss font-semibold text-sm text-[#f3f6ff] truncate">
                {callInfo.peer.displayName}
              </h2>
              <span className="hidden md:inline px-2 py-0.5 border border-white/15 bg-white/5 text-[11px] font-swiss text-[#c0cce2] truncate max-w-[210px]">
                {callInfo.topic}
              </span>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[#a3b3d0]">
              <span className={`w-1.5 h-1.5 rounded-full ${statusToneDot}`} />
              <span>{conversationEnded ? 'Session ended' : stateLabel(connectionState)}</span>
              <span>·</span>
              <span className="font-mono tabular-nums">{formatDuration(elapsedSec)}</span>
              {hasTurn && (
                <span className="hidden lg:inline-flex items-center gap-1 text-[#a3b3d0]">
                  · <Shield className="w-3 h-3" /> Relay available
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {isConnected ? (
            <span className="inline-flex items-center gap-1 px-2.5 h-8 border border-emerald-400/35 bg-emerald-500/10 text-emerald-300 font-swiss text-xs font-medium">
              <UserCheck className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Connected</span>
            </span>
          ) : isConnectionPending ? (
            <span className="inline-flex items-center px-2.5 h-8 border border-white/15 bg-white/5 text-[#c0cce2] font-swiss text-xs">
              Request Sent
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onRequestConnection(callInfo.peer)}
              className="inline-flex items-center gap-1.5 px-3 h-8 border border-[#6F95FF] text-[#f3f6ff] hover:bg-[#244FC5] hover:border-[#244FC5] font-swiss text-xs font-medium cursor-pointer transition-colors"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Request Connection</span>
              <span className="sm:hidden">Connect</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleNext}
            className="inline-flex items-center gap-1.5 px-3 h-8 bg-[#244FC5] hover:bg-[#1C3FA3] text-white font-swiss text-xs font-medium cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Next Person</span>
          </button>

          <button
            type="button"
            title="Report participant"
            aria-label="Report participant"
            onClick={() => setReportOpen(true)}
            className="w-8 h-8 inline-flex items-center justify-center border border-white/15 text-[#a3b3d0] hover:text-white cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            title="Block participant"
            aria-label="Block participant"
            onClick={() => setBlockOpen(true)}
            className="w-8 h-8 inline-flex items-center justify-center border border-white/15 text-[#a3b3d0] hover:text-rose-400 cursor-pointer"
          >
            <Ban className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Call Stage + Collapsible Side/Bottom Chat */}
      <div className="flex-1 flex flex-col sm:flex-row min-h-0 relative overflow-hidden">
        <div className="flex-1 relative flex items-center justify-center p-2 sm:p-6 min-w-0 min-h-[140px] sm:min-h-0">
          {permissionError ? (
            <div className="max-w-md rounded-3xl border border-white/15 bg-[#19253f] p-6 sm:p-7 space-y-4">
              <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[#6F95FF]">
                Device access required
              </p>
              <h3 className="font-swiss font-semibold text-lg text-[#f3f6ff]">
                Could not start microphone or camera
              </h3>
              <p className="text-xs text-[#c0cce2] leading-relaxed">{permissionError}</p>
              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void startCall()}
                  className="px-4 h-9 bg-[#244FC5] hover:bg-[#1C3FA3] text-white font-swiss text-xs font-medium cursor-pointer"
                >
                  Retry Device Access
                </button>
                <button
                  type="button"
                  onClick={handleEnd}
                  className="px-4 h-9 border border-white/20 text-[#f3f6ff] font-swiss text-xs font-medium cursor-pointer"
                >
                  Leave Call
                </button>
              </div>
            </div>
          ) : callInfo.mode === 'video_call' ? (
            <div className="relative w-full h-full max-w-5xl border border-white/12 bg-[#1A1A18] flex items-center justify-center overflow-hidden">
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                onLoadedMetadata={() => void attemptRemotePlayback(remoteVideoRef.current)}
                onCanPlay={() => void attemptRemotePlayback(remoteVideoRef.current)}
                onPlaying={() => {
                  setAutoplayBlocked(false);
                  setElementPaused(false);
                }}
                onPause={() => {
                  if (remoteVideoRef.current?.srcObject && !conversationEnded) {
                    setElementPaused(true);
                  }
                }}
                className={`w-full h-full object-cover transition-opacity duration-200 ${
                  hasRemoteTracks ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
              />

              {connectionState === 'reconnecting' && hasRemoteTracks && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 bg-[#0d1424]/90 border border-amber-400/40 text-amber-200 text-xs font-swiss z-10">
                  Reconnecting media stream...
                </div>
              )}

              {showPlayUnlockBanner && (
                <button
                  type="button"
                  onClick={unlockRemotePlayback}
                  className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-4 py-2 bg-[#244FC5] hover:bg-[#1C3FA3] text-white text-xs font-swiss font-medium border border-white/25 shadow-lg inline-flex items-center gap-2 cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  Tap to enable audio &amp; video
                </button>
              )}

              {mediaStallHint && !showPlayUnlockBanner && !conversationEnded && (
                <div className="absolute bottom-3 left-3 z-10 px-3 py-1.5 bg-[#0d1424]/90 border border-white/20 text-[#c0cce2] text-[11px] font-swiss flex items-center gap-2">
                  <span>Waiting for peer media stream</span>
                  <button
                    type="button"
                    onClick={() => void startCall()}
                    className="text-[#6F95FF] hover:underline cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              {!hasRemoteTracks && (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center space-y-3 px-6">
                  <Avatar name={callInfo.peer.displayName} src={callInfo.peer.avatarUrl} size="xl" />
                  <div className="space-y-1 max-w-sm">
                    <p className="font-swiss font-semibold text-base text-[#f3f6ff]">
                      {callInfo.peer.displayName}
                    </p>
                    <p className="text-xs text-[#a3b3d0]">
                      {conversationEnded
                        ? 'This session has ended.'
                        : connectionState === 'failed'
                        ? 'Peer connection interrupted.'
                        : `${stateLabel(connectionState)}...`}
                    </p>
                  </div>
                  {connectionState === 'failed' && !conversationEnded && (
                    <button
                      type="button"
                      onClick={() => void startCall()}
                      className="px-4 h-8 bg-[#244FC5] text-white font-swiss text-xs font-medium cursor-pointer"
                    >
                      Reconnect
                    </button>
                  )}
                </div>
              )}

              {/* Local Camera PiP */}
              <div className="absolute bottom-3 right-3 sm:bottom-4 sm:right-4 w-24 sm:w-44 aspect-video rounded-xl border border-white/25 bg-[#0d1424] overflow-hidden shadow-lg z-10">
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover -scale-x-100 ${
                    localStream && !isCameraOff ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                />
                {(!localStream || isCameraOff) && (
                  <div className="absolute inset-0 flex items-center justify-center text-[11px] font-swiss text-[#a3b3d0]">
                    Camera off
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Audio Call Stage */
            <div className="w-full max-w-md rounded-3xl border border-white/15 bg-[#19253f] p-5 sm:p-10 text-center space-y-4 sm:space-y-5 relative">
              <audio
                ref={remoteAudioRef}
                autoPlay
                playsInline
                onLoadedMetadata={() => void attemptRemotePlayback(remoteAudioRef.current)}
                onCanPlay={() => void attemptRemotePlayback(remoteAudioRef.current)}
                onPlaying={() => {
                  setAutoplayBlocked(false);
                  setElementPaused(false);
                }}
                onPause={() => {
                  if (remoteAudioRef.current?.srcObject && !conversationEnded) {
                    setElementPaused(true);
                  }
                }}
                className="sr-only w-px h-px opacity-0 pointer-events-none"
              />

              <div className="flex justify-center">
                <div
                  className={`p-1.5 sm:p-2 rounded-full border ${
                    connectionState === 'connected'
                      ? 'border-emerald-400/50'
                      : 'border-white/15'
                  }`}
                >
                  <Avatar
                    name={callInfo.peer.displayName}
                    src={callInfo.peer.avatarUrl}
                    size={chatOpen && viewportMetrics.isMobile ? 'lg' : 'xl'}
                    online={connectionState === 'connected'}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[11px] font-swiss uppercase tracking-[0.12em] text-[#6F95FF]">
                  {callInfo.topic}
                </p>
                <h3 className="font-swiss font-semibold text-lg sm:text-xl text-[#f3f6ff]">
                  {callInfo.peer.displayName}
                </h3>
                <p className="text-xs text-[#c0cce2] hidden sm:block">
                  {callInfo.peer.headline || callInfo.peer.category}
                </p>
                <p className="text-xs font-mono text-[#a3b3d0] pt-1">
                  {conversationEnded
                    ? 'Conversation ended'
                    : `${stateLabel(connectionState)} · ${formatDuration(elapsedSec)}`}
                </p>
              </div>

              {showPlayUnlockBanner && (
                <button
                  type="button"
                  onClick={unlockRemotePlayback}
                  className="px-4 h-9 bg-[#244FC5] hover:bg-[#1C3FA3] text-white font-swiss text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  Tap to enable audio
                </button>
              )}

              {mediaStallHint && !showPlayUnlockBanner && !conversationEnded && (
                <p className="text-[11px] text-[#a3b3d0]">
                  Waiting for peer audio stream...{' '}
                  <button
                    type="button"
                    onClick={() => void startCall()}
                    className="text-[#6F95FF] hover:underline cursor-pointer"
                  >
                    Retry
                  </button>
                </p>
              )}

              {connectionState === 'failed' && !conversationEnded && (
                <button
                  type="button"
                  onClick={() => void startCall()}
                  className="px-4 h-9 bg-[#244FC5] text-white font-swiss text-xs font-medium cursor-pointer"
                >
                  Retry Connection
                </button>
              )}
            </div>
          )}

          {/* Post-Conversation Summary Overlay */}
          {conversationEnded && (
            <div className="absolute inset-0 bg-[#0d1424]/85 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="max-w-md w-full border border-white/20 bg-[#19253f] p-7 space-y-5">
                <div className="space-y-1.5">
                  <p className="text-[11px] font-swiss uppercase tracking-[0.14em] text-[#6F95FF]">
                    Session finished
                  </p>
                  <h3 className="font-swiss font-semibold text-xl text-[#f3f6ff]">
                    You talked with {callInfo.peer.displayName}
                  </h3>
                  <p className="text-xs text-[#c0cce2]">
                    Topic: {callInfo.topic} · Duration: {formatDuration(elapsedSec)}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2.5 pt-2 border-t border-white/12">
                  {!isConnected && !isConnectionPending && (
                    <button
                      type="button"
                      onClick={() => onRequestConnection(callInfo.peer)}
                      className="px-4 h-9 border border-[#6F95FF] text-[#f3f6ff] hover:bg-[#244FC5] font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Request Connection
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleNext}
                    className="px-4 h-9 bg-[#244FC5] hover:bg-[#1C3FA3] text-white font-swiss text-xs font-medium cursor-pointer"
                  >
                    Next Person
                  </button>
                  <button
                    type="button"
                    onClick={handleEnd}
                    className="px-4 h-9 border border-white/20 text-[#c0cce2] hover:text-white font-swiss text-xs font-medium cursor-pointer"
                  >
                    Back to Connect Live
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Desktop Side Drawer / Mobile Compact Collapsible Bottom Sheet */}
        {chatOpen && (
          <aside
            style={
              viewportMetrics.isMobile && !chatMinimized
                ? { height: `${mobileChatHeightPx}px` }
                : undefined
            }
            className="w-full sm:w-88 sm:h-full bg-[var(--editorial-bg)] text-[var(--editorial-ink)] border-t sm:border-t-0 sm:border-l border-[var(--editorial-border)] flex flex-col shrink-0 z-20"
          >
            <div className="px-4 py-2.5 sm:py-3 border-b border-[var(--editorial-border)] flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={() => viewportMetrics.isMobile && setChatMinimized((m) => !m)}
                className="flex items-center gap-2 font-swiss text-xs font-semibold text-[var(--editorial-ink)] cursor-pointer sm:cursor-default"
              >
                <span>In-call messages</span>
                {chatMinimized && unreadChat > 0 && (
                  <span className="px-1.5 py-0.5 bg-[var(--editorial-cobalt)] text-white text-[10px]">
                    {unreadChat}
                  </span>
                )}
              </button>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={chatMinimized ? 'Expand in-call chat' : 'Minimize in-call chat'}
                  onClick={() => setChatMinimized((m) => !m)}
                  className="sm:hidden p-1 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
                >
                  {chatMinimized ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  aria-label="Close in-call chat"
                  onClick={() => {
                    setChatOpen(false);
                    setChatMinimized(false);
                  }}
                  className="p-1 text-[var(--editorial-ink-subtle)] hover:text-[var(--editorial-ink)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {!chatMinimized && (
              <>
                <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5 sm:p-4 space-y-2.5 sm:space-y-3">
                  {messages.length === 0 ? (
                    <p className="text-xs text-[var(--editorial-ink-subtle)] text-center py-4 sm:py-8">
                      Share links or quick notes while talking.
                    </p>
                  ) : (
                    messages.map((m) => {
                      const self = m.senderId === currentUserId;
                      return (
                        <div key={m.id} className={`flex flex-col ${self ? 'items-end' : 'items-start'}`}>
                          <div
                            className={`max-w-[85%] px-3 py-1.5 sm:py-2 text-xs leading-relaxed ${
                              self
                                ? 'bg-[var(--editorial-cobalt)] text-white'
                                : 'bg-[var(--editorial-surface)] border border-[var(--editorial-border)] text-[var(--editorial-ink)]'
                            }`}
                          >
                            {m.content}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--editorial-ink-subtle)]">
                            <span>{formatMessageTimestamp(m.createdAt)}</span>
                            {self && m.status === 'failed' && onRetryMessage && (
                              <button
                                type="button"
                                onClick={() => onRetryMessage(m)}
                                className="text-[var(--danger)] hover:underline cursor-pointer"
                              >
                                Retry
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                  {isTyping && (
                    <p className="text-[11px] text-[var(--editorial-ink-subtle)] italic">
                      {callInfo.peer.displayName} is typing...
                    </p>
                  )}
                  <div ref={chatBottomRef} />
                </div>

                <form
                  onSubmit={handleSendChat}
                  className="px-3 py-2 sm:p-3 border-t border-[var(--editorial-border)] flex items-center gap-2 shrink-0 bg-[var(--editorial-bg)]"
                >
                  <input
                    type="text"
                    value={draft}
                    onFocus={() => {
                      setTimeout(() => {
                        chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
                      }, 120);
                    }}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      onTypingChange?.(e.target.value.trim().length > 0);
                    }}
                    placeholder="Write a note..."
                    className="flex-1 h-9 px-3 border border-[var(--editorial-border-strong)] bg-[var(--editorial-bg)] text-base sm:text-xs text-[var(--editorial-ink)] focus:outline-none focus:border-[var(--editorial-cobalt)]"
                  />
                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    aria-label="Send message"
                    className="w-9 h-9 bg-[var(--editorial-cobalt)] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Studio Controls */}
      <footer className="min-h-16 px-3 sm:px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-white/12 bg-[#0d1424] flex items-center justify-center gap-2 sm:gap-2.5 shrink-0">
        <button
          type="button"
          onClick={toggleMute}
          className={`h-10 px-4 border text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer transition-colors ${
            isMuted
              ? 'border-rose-400/50 bg-rose-500/15 text-rose-300'
              : 'border-white/15 bg-white/5 hover:bg-white/10 text-[#f3f6ff]'
          }`}
        >
          {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          <span className="hidden sm:inline">{isMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        {callInfo.mode === 'video_call' && (
          <button
            type="button"
            onClick={toggleCamera}
            className={`h-10 px-4 border text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer transition-colors ${
              isCameraOff
                ? 'border-rose-400/50 bg-rose-500/15 text-rose-300'
                : 'border-white/15 bg-white/5 hover:bg-white/10 text-[#f3f6ff]'
            }`}
          >
            {isCameraOff ? <CameraOff className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            <span className="hidden sm:inline">{isCameraOff ? 'Camera Off' : 'Camera'}</span>
          </button>
        )}

        {callInfo.mode === 'video_call' && hasMultipleCameras && (
          <button
            type="button"
            onClick={() => void switchCamera()}
            title="Switch camera"
            className="h-10 px-3.5 border border-white/15 bg-white/5 hover:bg-white/10 text-[#f3f6ff] text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span className="hidden sm:inline">Flip</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (!chatOpen) {
              setChatOpen(true);
              setChatMinimized(false);
            } else if (chatMinimized) {
              setChatMinimized(false);
            } else {
              setChatOpen(false);
            }
          }}
          className={`relative h-10 px-4 border text-xs font-swiss font-medium inline-flex items-center gap-2 cursor-pointer transition-colors ${
            chatOpen
              ? 'border-[#244FC5] bg-[#244FC5] text-white'
              : 'border-white/15 bg-white/5 hover:bg-white/10 text-[#f3f6ff]'
          }`}
        >
          <MessageSquare className="w-4 h-4" />
          <span className="hidden sm:inline">Chat</span>
          {unreadChat > 0 && !chatOpen && (
            <span className="px-1.5 py-0.5 bg-[#244FC5] text-white text-[10px] font-bold">
              {unreadChat}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={handleEnd}
          className="h-10 px-4 bg-rose-600 hover:bg-rose-500 text-white font-swiss text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <PhoneOff className="w-4 h-4" />
          <span>End Call</span>
        </button>
      </footer>

      {/* Safety Modals */}
      <Modal
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title={`Report ${callInfo.peer.displayName}`}
        description="Submit a moderation report for unsafe or abusive call conduct."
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
          <textarea
            rows={3}
            value={reportDetails}
            onChange={(e) => setReportDetails(e.target.value)}
            placeholder="Optional context..."
            className="w-full px-3 py-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)]"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReportOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                onReportUser(callInfo.peer, reportReason, reportDetails);
                setReportDetails('');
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
        title={`Block ${callInfo.peer.displayName}?`}
        description="Blocking ends this call immediately and prevents future matching."
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setBlockOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setBlockOpen(false);
              hangup();
              onBlockUser(callInfo.peer);
            }}
          >
            Block User
          </Button>
        </div>
      </Modal>
    </div>
  );
};
