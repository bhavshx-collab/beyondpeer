import type { UserProfile } from '../types/domain';
import { apiFetch } from './authApi.ts';
import { extractApiErrorMessage } from '../utils/apiError.ts';

export const goals = {
  project: 'Build a project',
  cofounder: 'Find a co-founder',
  career: 'Get career advice',
  mentor: 'Offer mentorship',
  practice: 'Practice speaking',
  study: 'Study together',
  feedback: 'Discuss an idea',
  open: 'Open conversation',
};
export type Goal = keyof typeof goals;
export const goalIds = Object.keys(goals) as Goal[];
export type PlanSeed = { topic?: string; goal?: Goal; peerId?: string; inbox?: boolean };
type Peer = Pick<UserProfile, 'id' | 'displayName' | 'avatarUrl' | 'headline' | 'category'>;
export type Suggestion = { peer: Peer; reason: string; goal: Goal | null; skills: string[] };
export type ChatPlan = {
  id: string;
  peer: Peer;
  goal: Goal;
  incoming: boolean;
  opened: boolean;
  topic: string;
  starts_at: string;
  status: 'pending' | 'accepted';
};
export type Overview = {
  accepting: boolean;
  goal: Goal | null;
  visible_until: string | null;
  items: ChatPlan[];
  server_time: string;
};

async function request<T>(
  path: string,
  method: string,
  body?: object,
  signal?: AbortSignal
): Promise<T> {
  const response = await apiFetch('/api/v1/plans' + path, {
    method,
    signal,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (response.status === 404 && !path && method === 'GET') {
    throw new Error(
      'Chat plans are not available on this server yet. You can still use Discover or Connect Live.'
    );
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new Error(extractApiErrorMessage(data, 'Could not load chat plans. Please retry.'));
  return data;
}

export const plans = {
  load: () => request<Overview>('', 'GET'),
  suggest: (goal: Goal, topic: string, peerId: string | undefined, signal: AbortSignal) =>
    request<Suggestion[]>('/suggestions', 'POST', { goal, topic, peer_id: peerId }, signal),
  setPreferences: (accepting: boolean, goal: Goal | null) =>
    request('/preferences', 'PUT', { accepting, goal }),
  invite: (peerId: string, goal: Goal, topic: string, starts_at: string) =>
    request('', 'POST', { peer_id: peerId, goal, topic, starts_at }),
  respond: (id: string, action: 'accept' | 'decline' | 'cancel') =>
    request('/' + encodeURIComponent(id) + '/' + action, 'POST'),
  join: (id: string) =>
    request<{ id: string; peer: UserProfile; topic: string }>(
      '/' + encodeURIComponent(id) + '/join',
      'POST'
    ),
};
