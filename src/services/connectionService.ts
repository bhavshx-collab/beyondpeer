/**
 * Studable — Connections, Notifications & Blocked Users API Service
 */

import type { AppNotification, ConnectionRecord, UserProfile } from '../types/domain';
import { apiFetch, getAccessToken } from './authApi.ts';
import type { BackendConversation } from './messagingService.ts';
import { extractApiErrorMessage } from '../utils/apiError.ts';

// ── Connections ───────────────────────────────────────────────────────────────

export async function getConnectionsApi(): Promise<ConnectionRecord[]> {
  if (!getAccessToken()) return [];
  try {
    const res = await apiFetch('/api/v1/connections', { method: 'GET' });
    if (!res.ok) return [];
    const rows = await res.json();
    return rows.map((r: any) => ({
      id: r.id,
      user: r.user,
      status: r.status,
      connectedAt: r.connected_at
        ? new Date(r.connected_at).toLocaleDateString()
        : undefined,
      sharedTopic: r.shared_topic || undefined,
    }));
  } catch {
    return [];
  }
}

export async function requestConnectionApi(
  targetUserId: string,
  sharedTopic?: string
): Promise<ConnectionRecord> {
  const res = await apiFetch('/api/v1/connections/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_user_id: targetUserId,
      ...(sharedTopic ? { shared_topic: sharedTopic } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractApiErrorMessage(data, 'Could not send connection request.'));
  }
  return {
    id: data.id,
    user: data.user,
    status: data.status,
    connectedAt: data.connected_at
      ? new Date(data.connected_at).toLocaleDateString()
      : undefined,
    sharedTopic: data.shared_topic || undefined,
  };
}

export async function acceptConnectionApi(connectionId: string): Promise<ConnectionRecord> {
  const res = await apiFetch(
    `/api/v1/connections/${encodeURIComponent(connectionId)}/accept`,
    { method: 'POST' }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractApiErrorMessage(data, 'Could not accept connection request.'));
  }
  return {
    id: data.id,
    user: data.user,
    status: data.status,
    connectedAt: data.connected_at
      ? new Date(data.connected_at).toLocaleDateString()
      : 'Just now',
    sharedTopic: data.shared_topic || undefined,
  };
}

export async function rejectConnectionApi(connectionId: string): Promise<boolean> {
  if (!getAccessToken()) return false;
  try {
    const res = await apiFetch(
      `/api/v1/connections/${encodeURIComponent(connectionId)}/reject`,
      { method: 'POST' }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function removeConnectionApi(connectionId: string): Promise<boolean> {
  if (!getAccessToken()) return false;
  try {
    const res = await apiFetch(
      `/api/v1/connections/${encodeURIComponent(connectionId)}`,
      { method: 'DELETE' }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function openConnectionChatApi(
  peerId: string
): Promise<BackendConversation | null> {
  if (!getAccessToken() || !peerId) return null;
  try {
    const res = await apiFetch(
      `/api/v1/connections/with/${encodeURIComponent(peerId)}/conversation`,
      { method: 'POST' }
    );
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

// ── Notifications ─────────────────────────────────────────────────────────────

export async function getNotificationsApi(): Promise<AppNotification[]> {
  return (await pollNotificationsApi()) ?? [];
}

// A failed background refresh should leave the current inbox intact.
export async function pollNotificationsApi(): Promise<AppNotification[] | null> {
  if (!getAccessToken()) return null;
  try {
    const res = await apiFetch('/api/v1/notifications', { method: 'GET' });
    if (!res.ok) return null;
    const rows = await res.json();
    return rows.map((n: any) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      description: n.description || '',
      timestamp: n.timestamp
        ? new Date(n.timestamp).toLocaleString([], {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '',
      read: Boolean(n.read),
      relatedUserId: n.relatedUserId || undefined,
    }));
  } catch {
    return null;
  }
}

export async function markAllNotificationsReadApi(): Promise<boolean> {
  if (!getAccessToken()) return false;
  try {
    const res = await apiFetch('/api/v1/notifications/read-all', {
      method: 'POST',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function markNotificationReadApi(notificationId: string): Promise<boolean> {
  if (!getAccessToken()) return false;
  try {
    const res = await apiFetch(
      `/api/v1/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'POST' }
    );
    return res.ok;
  } catch {
    return false;
  }
}

// ── Blocked Users ─────────────────────────────────────────────────────────────

export async function getBlockedUsersApi(): Promise<UserProfile[]> {
  if (!getAccessToken()) return [];
  try {
    const res = await apiFetch('/api/v1/blocks', { method: 'GET' });
    if (!res.ok) return [];
    const rows = await res.json();
    return rows
      .filter((r: any) => r.user)
      .map((r: any) => r.user as UserProfile);
  } catch {
    return [];
  }
}
