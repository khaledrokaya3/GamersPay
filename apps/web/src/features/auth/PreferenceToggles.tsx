import type { Language, UpdateSettingsInput } from '../../contract';
import { useTranslation } from 'react-i18next';
import { cn } from '../../shared/lib/cn';

export function PreferenceToggles({
  onPersist,
}: {
  onPersist?: (patch: UpdateSettingsInput) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'en' ? 'en' : 'ar';

  return (
    <div className="flex items-center justify-between gap-3">
      <div
        className="flex rounded-xl bg-[#090e1c] p-1 border border-slate-800/80 shadow-inner"
        role="group"
        aria-label={t('settings.language')}
      >
        {(['ar', 'en'] as Language[]).map((code) => (
          <button
            key={code}
            type="button"
            className={cn(
              'min-h-10 rounded-lg px-3.5 text-sm font-semibold transition-all duration-200 touch-manipulation',
              language === code
                ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-[0_0_12px_rgba(147,51,234,0.45)]'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50',
            )}
            onClick={() => {
              void i18n.changeLanguage(code);
              onPersist?.({ language: code });
            }}
          >
            {t(`language.${code}`)}
          </button>
        ))}
      </div>
    </div>
  );
}
