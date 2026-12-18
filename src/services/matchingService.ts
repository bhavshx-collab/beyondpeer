/**
 * Studable — Real-Time Matching Service (Phase 5)
 *
 * REST client and WebSocket manager for the real-time matching engine.
 * Connects to FastAPI backend (/api/v1/matching/* and /api/v1/ws/matching).
 */

import type { Goal } from './plans';
import type { ConversationMode, MatchingMode } from '../types/domain';
import { WS_BASE_URL } from './apiConfig.ts';
import { apiFetch, ensureValidAccessToken, getAccessToken } from './authApi.ts';
import { extractApiErrorMessage } from '../utils/apiError.ts';

// ── REST API Functions ────────────────────────────────────────────────────────

/**
 * Request a short-lived single-use WebSocket ticket.
 * Automatically refreshes expired access tokens via apiFetch.
 */
export async function getWsTicket(): Promise<string | null> {
  const token = await ensureValidAccessToken();
  if (!token) return null;

  try {
    const res = await apiFetch('/api/v1/ws/ticket', { method: 'POST' });
    if (!res.ok) return null;
    const data = await res.json();
    return data.ticket || null;
  } catch {
    return null;
  }
}

/**
 * Join the matching queue ('random' or 'interest').
 */
export async function joinMatchingQueue(
  mode: MatchingMode,
  options?: {
    goal?: Goal;
    topic?: string;
    audience?: string;
    language?: string;
    interests?: string[];
    conversationMode?: ConversationMode;
    confirmAdult?: boolean;
  }
): Promise<{ success: boolean; detail?: string }> {
  const res = await apiFetch('/api/v1/matching/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode,
      save_preferences: false,
      ...(mode === 'interest' && options?.goal ? { goal: options.goal } : {}),
      ...(options?.topic ? { topic: options.topic } : {}),
      ...(options?.audience ? { audience: options.audience } : {}),
      ...(options?.language ? { language: options.language } : {}),
      ...(options?.interests ? { interests: options.interests } : {}),
      ...(options?.conversationMode ? { conversation_mode: options.conversationMode } : {}),
      ...(options?.confirmAdult !== undefined ? { confirm_adult: options.confirmAdult } : {}),
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Failed to join queue' }));
    throw new Error(extractApiErrorMessage(err, 'Failed to join matching queue'));
  }

  const data = await res.json();
  return { success: true, detail: data.message };
}

/**
 * Leave the matching queue.
 */
export async function cancelMatchingQueue(): Promise<boolean> {
  if (!getAccessToken()) return false;

  try {
    const res = await apiFetch('/api/v1/matching/cancel', { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch current matching queue / proposal status.
 */
export async function getMatchStatus(): Promise<any> {
  if (!getAccessToken()) return null;

  // A failed poll is not evidence of leaving the queue.
  try {
    const res = await apiFetch('/api/v1/matching/status', { method: 'GET' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Accept an active match proposal.
 */
export async function acceptMatchProposal(matchId: string): Promise<any> {
  const res = await apiFetch(`/api/v1/matching/${matchId}/accept`, {
    method: 'POST',
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Failed to accept match' }));
    throw new Error(extractApiErrorMessage(err, 'Failed to accept match proposal'));
  }

  return await res.json();
}

/**
 * Decline an active match proposal.
 */
export async function rejectMatchProposal(matchId: string): Promise<boolean> {
  if (!getAccessToken()) return false;

  try {
    const res = await apiFetch(`/api/v1/matching/${matchId}/reject`, {
      method: 'POST',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch match history.
 */
export async function getMatchHistory(limit = 20, offset = 0): Promise<any> {
  if (!getAccessToken()) return { items: [], count: 0 };

  try {
    const res = await apiFetch(
      `/api/v1/matching/history?limit=${limit}&offset=${offset}`,
      { method: 'GET' }
    );
    if (!res.ok) return { items: [], count: 0 };
    return await res.json();
  } catch {
    return { items: [], count: 0 };
  }
}

/**
 * Extract completed conversation payload from either MatchActionResponse (`data.conversation_id`)
 * or a flat completion payload (`conversation_id`). Returns null when waiting on peer.
 */
export function extractAcceptCompletionPayload(res: any): any | null {
  if (!res || typeof res !== 'object') return null;
  const candidate = res.data && typeof res.data === 'object' ? res.data : res;
  const convId = candidate.conversation_id || candidate.conversationId;
  if (!convId) return null;
  if (candidate.status && candidate.status !== 'COMPLETED' && candidate.status !== 'ACCEPTED') {
    return null;
  }
  return candidate;
}

/**
 * Normalize backend WebSocket matching events (`matching.*`) and legacy aliases
 * into canonical frontend matching event objects.
 */
export function normalizeMatchingWsEvent(raw: any): any | null {
  if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string') return null;
  switch (raw.type) {
    case 'matching.status':
      return { type: 'matching_status', data: raw.data, user_id: raw.user_id };
    case 'matching.queued':
      return { ...raw, type: 'matching_queued' };
    case 'matching.found':
    case 'match_found':
      return { ...raw, type: 'match_found' };
    case 'matching.accepted':
      return { ...raw, type: 'self_accepted' };
    case 'matching.peer_accepted':
    case 'peer_accepted':
      return { ...raw, type: 'peer_accepted' };
    case 'matching.completed':
    case 'match_confirmed':
      return { ...raw, type: 'match_confirmed' };
    case 'matching.rejected':
    case 'match_rejected':
      return { ...raw, type: 'match_rejected' };
    case 'matching.cancelled':
    case 'match_cancelled':
      return { ...raw, type: 'match_cancelled' };
    case 'matching.expired':
    case 'match_expired':
      return { ...raw, type: 'match_expired' };
    default:
      return raw;
  }
}

// ── WebSocket Matching Client ─────────────────────────────────────────────────

export type MatchingEventListener = (event: any) => void;
export type MatchingConnectionListener = (connected: boolean) => void;

class MatchingWebSocketManager {
  private ws: WebSocket | null = null;
  private isConnecting = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private isExplicitlyClosed = false;
  private listeners: Set<MatchingEventListener> = new Set();
  private connectionListeners: Set<MatchingConnectionListener> = new Set();

  public isConnected(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  public reconnectNow(): void {
    if (this.isExplicitlyClosed || this.isConnected() || this.isConnecting) return;
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    void this.connect();
  }

  public async connect(): Promise<void> {
    if (this.isConnecting) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.notifyConnection(true);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return;
    }

    const token = await ensureValidAccessToken();
    if (!token) return;

    this.isExplicitlyClosed = false;
    this.isConnecting = true;

    try {
      const ticket = await getWsTicket();
      if (this.isExplicitlyClosed) {
        this.isConnecting = false;
        return;
      }
      if (!ticket) {
        this.isConnecting = false;
        this.notifyConnection(false);
        this.scheduleReconnect();
        return;
      }

      const wsUrl = `${WS_BASE_URL}/api/v1/ws/matching?ticket=${encodeURIComponent(ticket)}`;

      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.startHeartbeat();
        this.notifyConnection(true);
      };

      this.ws.onmessage = (event: MessageEvent) => {
        try {
          const data = JSON.parse(event.data);
          const normalized = normalizeMatchingWsEvent(data);
          if (normalized) {
            this.emit(normalized);
          }
        } catch {
          // Ignore invalid frames
        }
      };

      this.ws.onclose = () => {
        this.isConnecting = false;
        this.ws = null;
        this.stopHeartbeat();
        this.notifyConnection(false);
        this.scheduleReconnect();
      };

      this.ws.onerror = () => {
        // Handled via onclose
      };
    } catch {
      this.isConnecting = false;
      this.scheduleReconnect();
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.isExplicitlyClosed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 15000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }

  public disconnect(): void {
    this.isExplicitlyClosed = true;
    this.isConnecting = false;
    this.reconnectAttempts = 0;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.notifyConnection(false);
  }

  public onEvent(listener: MatchingEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onConnectionChange(listener: MatchingConnectionListener): () => void {
    this.connectionListeners.add(listener);
    try {
      listener(this.isConnected());
    } catch {
      // Listener error swallowed
    }
    return () => this.connectionListeners.delete(listener);
  }

  private emit(eventData: any): void {
    this.listeners.forEach((fn) => {
      try {
        fn(eventData);
      } catch {
        // Listener error swallowed
      }
    });
  }

  private notifyConnection(connected: boolean): void {
    this.connectionListeners.forEach((fn) => {
      try {
        fn(connected);
      } catch {
        // Listener error swallowed
      }
    });
  }
}

export const matchingWs = new MatchingWebSocketManager();
