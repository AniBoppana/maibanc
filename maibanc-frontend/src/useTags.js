import { useQuery } from '@tanstack/react-query';
import api from './api';

const NONE = [];

/** Every tag in the workspace, with how many transactions have it. */
export function useTags() {
  const { data } = useQuery({
    queryKey: ['transactions', 'tags'],
    queryFn: async () => (await api.get('/api/transactions/tags')).data.tags,
  });
  return data ?? NONE;
}
