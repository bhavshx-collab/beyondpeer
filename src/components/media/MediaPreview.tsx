import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Mic,
  MicOff,
  RefreshCw,
} from 'lucide-react';
import type { ConversationMode } from '../../types/domain';
import {
  classifyMediaError,
  MediaErrorDetails,
  requestUserMediaForMode,
} from '../../utils/mediaPermissions';

interface MediaPreviewProps {
  mode: ConversationMode;
  onReadyChange: (ready: boolean) => void;
  onSwitchToText?: () => void;
  onSwitchToAudio?: () => void;
}

export const MediaPreview: React.FC<MediaPreviewProps> = ({
  mode,
  onReadyChange,
  onSwitchToText,
  onSwitchToAudio,
}) => {
  const requestVersion = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const [checking, setChecking] = useState(false);
  const [ready, setReady] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [errorDetails, setErrorDetails] = useState<MediaErrorDetails | null>(null);

  const stopPreview = useCallback(() => {
    requestVersion.current++;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setReady(false);
    setMicLevel(0);
    onReadyChange(false);
  }, [onReadyChange]);

  const startPreview = useCallback(async () => {
    if (mode === 'text_chat') {
      stopPreview();
      setErrorDetails(null);
      onReadyChange(true);
      return;
    }

    stopPreview();
    const request = requestVersion.current;
    setChecking(true);
    setErrorDetails(null);

    try {
      const stream = await requestUserMediaForMode(mode, 'user');
      // Permission prompts can resolve after a mode switch or navigation.
      if (request !== requestVersion.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;

      if (mode === 'video_call' && videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx && stream.getAudioTracks().length > 0) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);

          const sample = () => {
            if (!streamRef.current) return;
            analyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            const avg = sum / data.length;
            setMicLevel(Math.min(100, Math.round((avg / 64) * 100)));
            rafRef.current = requestAnimationFrame(sample);
          };
          rafRef.current = requestAnimationFrame(sample);
        }
      } catch {
        // Optional mic level indicator; ignore WebAudio errors
      }

      setReady(true);
      setPreviewMuted(false);
      onReadyChange(true);
    } catch (err) {
      const classified = await classifyMediaError(err, mode);
      if (request !== requestVersion.current) return;
      setErrorDetails(classified);
      setReady(false);
      onReadyChange(false);
    } finally {
      if (request === requestVersion.current) setChecking(false);
    }
  }, [mode, onReadyChange, stopPreview]);

  useEffect(() => {
    void startPreview();
    return () => {
      stopPreview();
    };
  }, [startPreview, stopPreview]);

  const togglePreviewMute = () => {
    if (!streamRef.current) return;
    const nextMuted = !previewMuted;
    streamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setPreviewMuted(nextMuted);
  };

  if (mode === 'text_chat') return null;

  return (
    <div className="bp-panel overflow-hidden font-inter">
      <div className="px-4 py-3 border-b border-[var(--editorial-border)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-swiss font-medium text-[var(--editorial-ink)]">
          {mode === 'video_call' ? (
            <Camera className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
          ) : (
            <Mic className="w-3.5 h-3.5 text-[var(--editorial-cobalt)]" />
          )}
          <span>Pre-call check</span>
        </div>

        <div className="flex items-center gap-2 text-xs font-swiss">
          {checking && (
            <span className="text-[var(--editorial-ink-subtle)]">Checking permission...</span>
          )}
          {!checking && ready && (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
              <Check className="w-3.5 h-3.5" />
              Ready
            </span>
          )}
          {!checking && errorDetails && (
            <span className="inline-flex items-center gap-1 text-[var(--danger)] font-medium">
              <AlertTriangle className="w-3.5 h-3.5" />
              Access needed
            </span>
          )}
        </div>
      </div>

      {errorDetails ? (
        <div className="p-5 space-y-4 bg-[var(--editorial-bg)]">
          <div>
            <p className="font-swiss font-semibold text-sm text-[var(--editorial-ink)]">
              {errorDetails.title}
            </p>
            <p className="text-xs text-[var(--editorial-ink-muted)] mt-1 leading-relaxed">
              {errorDetails.message}
            </p>
          </div>

          <ol className="space-y-1.5 text-xs text-[var(--editorial-ink-muted)] border-l-2 border-[var(--editorial-cobalt)] pl-3">
            {errorDetails.guidance.map((step, i) => (
              <li key={i} className="leading-relaxed">
                {i + 1}. {step}
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void startPreview()}
              className="px-3.5 h-8 bg-[var(--editorial-cobalt)] hover:bg-[var(--editorial-cobalt-hover)] text-white font-swiss text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Device Access
            </button>
            {mode === 'video_call' && onSwitchToAudio && errorDetails.hasAudioDevice && (
              <button
                type="button"
                onClick={onSwitchToAudio}
                className="px-3 h-8 border border-[var(--editorial-border-strong)] font-swiss text-xs font-medium text-[var(--editorial-ink)] hover:border-[var(--editorial-cobalt)] cursor-pointer"
              >
                Use Audio Only
              </button>
            )}
            {onSwitchToText && (
              <button
                type="button"
                onClick={onSwitchToText}
                className="px-2.5 h-8 text-xs font-swiss text-[var(--editorial-ink-muted)] hover:text-[var(--editorial-ink)] cursor-pointer"
              >
                Switch to Text
              </button>
            )}
          </div>
        </div>
      ) : mode === 'video_call' ? (
        <div className="p-4 space-y-3 bg-[var(--editorial-bg)]">
          <div className="relative aspect-video overflow-hidden bg-[#0d1424] border border-[var(--editorial-border)]">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover -scale-x-100"
            />
            {!ready && (
              <div className="absolute inset-0 flex items-center justify-center text-xs font-swiss text-[#C8C4BA]">
                Starting camera preview...
              </div>
            )}
            <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
              <div className="px-2.5 py-1 bg-[#0d1424]/85 text-[#f3f6ff] text-[11px] flex items-center gap-2 border border-white/15">
                {previewMuted ? (
                  <MicOff className="w-3 h-3 text-rose-400" />
                ) : (
                  <Mic className="w-3 h-3 text-emerald-400" />
                )}
                <div className="w-16 h-1 bg-white/20 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400 transition-all duration-75"
                    style={{ width: `${previewMuted ? 0 : micLevel}%` }}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={togglePreviewMute}
                className="px-2.5 py-1 bg-[#0d1424]/85 hover:bg-[#0d1424] text-[#f3f6ff] text-[11px] font-swiss font-medium border border-white/15 cursor-pointer"
              >
                {previewMuted ? 'Unmute test' : 'Mute test'}
              </button>
            </div>
          </div>
          <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
            Only you see this preview until a match is mutually confirmed.
          </p>
        </div>
      ) : (
        <div className="p-5 bg-[var(--editorial-bg)] space-y-3">
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={togglePreviewMute}
              aria-label={previewMuted ? 'Unmute microphone test' : 'Mute microphone test'}
              className="w-9 h-9 border border-[var(--editorial-border-strong)] bg-[var(--editorial-surface)] flex items-center justify-center text-[var(--editorial-ink)] cursor-pointer shrink-0"
            >
              {previewMuted ? (
                <MicOff className="w-4 h-4 text-[var(--danger)]" />
              ) : (
                <Mic className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
            </button>
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-swiss">
                <span className="font-medium text-[var(--editorial-ink)]">
                  {previewMuted ? 'Microphone muted' : 'Microphone input'}
                </span>
                <span className="font-mono text-[11px] text-[var(--editorial-ink-subtle)] tabular-nums">
                  {previewMuted ? '0%' : `${micLevel}%`}
                </span>
              </div>
              <div className="w-full h-1.5 bg-[var(--editorial-surface)] overflow-hidden">
                <div
                  className="h-full bg-[var(--editorial-cobalt)] transition-all duration-75"
                  style={{ width: `${previewMuted ? 0 : micLevel}%` }}
                />
              </div>
            </div>
          </div>
          <p className="text-[11px] text-[var(--editorial-ink-subtle)]">
            Speak briefly to confirm your microphone picks up clearly.
          </p>
        </div>
      )}
    </div>
  );
};
