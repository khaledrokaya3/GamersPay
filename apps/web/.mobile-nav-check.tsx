import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { AppShell } from './src/app/shell/AppShell';
import en from './src/locales/en.json';
import ar from './src/locales/ar.json';
import './src/index.css';
const language = new URLSearchParams(location.search).get('lang') || 'en';
document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
document.documentElement.lang = language;
const i18n = createInstance();
await i18n.init({ lng: language, resources: { en: { translation: en }, ar: { translation: ar } } });
const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={i18n}>
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AppShell />
      </MemoryRouter>
    </QueryClientProvider>
  </I18nextProvider>,
);
