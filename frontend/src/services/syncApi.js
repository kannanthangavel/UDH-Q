import { request } from './apiClient';

export const syncApi = {
  getSyncState: (sinceSeq = 0) => request(`/sync/state?since=${encodeURIComponent(sinceSeq)}`),
  getDraft: () => request('/sync/draft'),
  saveDraft: (draft, expectedVersion = null) =>
    request('/sync/draft', {
      method: 'PUT',
      body: JSON.stringify({
        draft,
        ...(expectedVersion != null ? { expected_version: expectedVersion } : {})
      })
    }),
  clearDraft: () => request('/sync/draft', { method: 'DELETE' })
};
