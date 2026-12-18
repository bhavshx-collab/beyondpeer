/**
 * Studable — Community Discovery API Service
 */

import type { DiscoverUsersResult } from '../types/domain';
import { buildApiUrl } from './apiConfig.ts';
import { apiFetch, getAccessToken } from './authApi.ts';
import { extractApiErrorMessage } from '../utils/apiError.ts';

export type DiscoverAudienceFilter = 'all' | 'students' | 'professionals';
export type DiscoverAvailabilityFilter = 'all' | 'online' | 'available';

export interface DiscoverUsersParams {
  sort?: 'directory' | 'recommended';
  q?: string;
  audience?: DiscoverAudienceFilter;
  category?: string;
  interests?: string[];
  availability?: DiscoverAvailabilityFilter;
  page?: number;
  limit?: number;
}

export async function discoverUsersApi(
  params: DiscoverUsersParams = {},
  signal?: AbortSignal
): Promise<DiscoverUsersResult> {
  if (!getAccessToken()) {
    throw new Error('Authentication required to browse BeyondPeer members.');
  }

  const url = buildApiUrl('/api/v1/discover/users', {
    sort: params.sort,
    q: params.q?.trim() || undefined,
    audience: params.audience && params.audience !== 'all' ? params.audience : undefined,
    category: params.category || undefined,
    interests:
      params.interests && params.interests.length > 0
        ? params.interests.join(',')
        : undefined,
    availability:
      params.availability && params.availability !== 'all'
        ? params.availability
        : undefined,
    page: params.page ?? 1,
    limit: params.limit ?? 12,
  });

  const res = await apiFetch(url, { method: 'GET', signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractApiErrorMessage(data, 'Could not load BeyondPeer members.'));
  }

  return {
    items: Array.isArray(data.items) ? data.items : [],
    total: typeof data.total === 'number' ? data.total : 0,
    page: typeof data.page === 'number' ? data.page : 1,
    limit: typeof data.limit === 'number' ? data.limit : 12,
    totalPages: typeof data.total_pages === 'number' ? data.total_pages : 0,
    hasNext: Boolean(data.has_next),
    hasPrev: Boolean(data.has_prev),
  };
}
