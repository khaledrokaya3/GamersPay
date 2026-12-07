import type { SettingsDto, UpdateSettingsInput } from '../../contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api, queryClient } from '../../shared/api/client';

export function SettingsSync() {
  const synced = useRef(false);
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api<SettingsDto>('/settings'),
  });
  const { mutate } = useMutation({
    mutationFn: (patch: UpdateSettingsInput) =>
      api<SettingsDto>('/settings', { method: 'PATCH', body: patch }),
    onSuccess: (data) => queryClient.setQueryData(['settings'], data),
  });

  useEffect(() => {
    if (!settings.data || synced.current) return;
    synced.current = true;
    const patch: UpdateSettingsInput = {};
    const language = localStorage.getItem('mt.lang');
    const theme = localStorage.getItem('mt.theme');
    if ((language === 'ar' || language === 'en') && language !== settings.data.language)
      patch.language = language;
    if (
      (theme === 'light' || theme === 'dark' || theme === 'system') &&
      theme !== settings.data.theme
    ) {
      patch.theme = theme;
    }
    if (Object.keys(patch).length > 0) mutate(patch);
  }, [settings.data, mutate]);

  return null;
}
