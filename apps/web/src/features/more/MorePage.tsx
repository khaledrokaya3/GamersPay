import { ChevronLeft, ChevronRight, Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { moreLinks } from '../../app/shell/nav';
import { PageHeader } from '../../shared/ui/states';

export function MorePage() {
  const { t, i18n } = useTranslation();
  const Icon = i18n.dir() === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <section>
      <PageHeader title={t('more.title')} icon={Menu} />
      <ul className="overflow-hidden rounded-2xl bg-[#0c1222]/90 border border-slate-800/80 shadow-lg backdrop-blur-sm">
        {moreLinks.map((item) => (
          <li key={item.to} className="border-b border-slate-800/80 last:border-b-0">
            <Link
              to={item.to}
              className="flex h-14 items-center gap-3.5 px-4 font-semibold text-slate-200 touch-manipulation transition-colors duration-200 hover:bg-[#131d33] hover:text-white"
            >
              <item.icon className="h-5 w-5 text-purple-400" aria-hidden="true" />
              <span className="flex-1">{t(item.label)}</span>
              <Icon className="h-4 w-4 text-slate-400" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
