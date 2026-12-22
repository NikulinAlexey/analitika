import { CalendarDays, LogOut, Menu } from 'lucide-react';
import type { Period } from '../types/sales';
import type { RegionDefinition } from '../types';
import { periodLabel, periodShortLabel } from '../data/periods';
import { ALL_REGIONS } from '../data/regions';
import { useIsMobile } from '../hooks/use-mobile';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

interface Props {
  regions: RegionDefinition[];
  regionSlug: string;
  onRegionChange: (slug: string) => void;
  tab: 'map' | 'data';
  onTabChange: (tab: 'map' | 'data') => void;
  period: Period;
  periods: string[];
  onPeriodChange: (period: Period) => void;
  showPharmacies: boolean;
  showClinics: boolean;
  onTogglePharmacies: () => void;
  onToggleClinics: () => void;
  onLogout: () => void;
}

export default function AppHeader({
  regions,
  regionSlug,
  onRegionChange,
  tab,
  onTabChange,
  period,
  periods,
  onPeriodChange,
  showPharmacies,
  showClinics,
  onTogglePharmacies,
  onToggleClinics,
  onLogout,
}: Props) {
  const isMobile = useIsMobile();
  return (
    <header className="topbar">
      <div className="topbar__brand">
        <span className="topbar__logo" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none">
            <path d="M13 2a11 11 0 1 0 0 22 11 11 0 0 0 0-22z" fill="#173f4d" />
            <path d="M13 6.2l1.6 4.6 4.9.1-3.9 2.9 1.4 4.7L13 15.5l-4 2.9 1.4-4.7-3.9-2.9 4.9-.1L13 6.2z" fill="#e9c46a" />
          </svg>
        </span>
        <div>
          <h1>Медицинская аналитика</h1>
          <p>Аналитика по регионам</p>
        </div>
      </div>

      <div className="topbar__controls">
        <div className="tabs" role="tablist" aria-label="Раздел приложения">
          <button type="button" role="tab" aria-selected={tab === 'map'} className={`tab ${tab === 'map' ? 'is-active' : ''}`} onClick={() => onTabChange('map')}>Карта</button>
          <button type="button" role="tab" aria-selected={tab === 'data'} className={`tab ${tab === 'data' ? 'is-active' : ''}`} onClick={() => onTabChange('data')}>Данные</button>
        </div>

        <label className="field topbar__region">
          <span>Регион</span>
          <select
            value={regionSlug}
            onChange={(event) => onRegionChange(event.target.value)}
            className="field__select"
            aria-label="Выбрать регион"
          >
            {tab === 'data' && <option value={ALL_REGIONS}>Все регионы</option>}
            {regions.map((region) => (
              <option key={region.slug} value={region.slug}>{region.name}</option>
            ))}
          </select>
        </label>

        <label className="field topbar__period">
          <span>Период</span>
          <CalendarDays className="topbar__period-icon" size={14} aria-hidden="true" />
          <select
            value={period}
            onChange={(event) => onPeriodChange(event.target.value)}
            className="field__select"
            aria-label={isMobile ? 'Глобальный период' : undefined}
          >
            <option value="all">{isMobile ? 'Весь' : 'Весь период'}</option>
            {periods.map((value) => (
              <option key={value} value={value}>{isMobile ? periodShortLabel(value) : periodLabel(value)}</option>
            ))}
          </select>
        </label>

        <button type="button" className="chip topbar__logout" onClick={onLogout}>Выйти</button>

        {isMobile && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="topbar__menu-trigger" aria-label="Дополнительные настройки">
                <Menu size={20} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={7} className="z-[1100] mobile-menu">
              <DropdownMenuLabel>Медицинская аналитика</DropdownMenuLabel>
              {tab === 'map' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Показывать на карте</DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    checked={showPharmacies}
                    onCheckedChange={onTogglePharmacies}
                    onSelect={(event) => event.preventDefault()}
                  >
                    Аптеки
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={showClinics}
                    onCheckedChange={onToggleClinics}
                    onSelect={(event) => event.preventDefault()}
                  >
                    Поликлиники
                  </DropdownMenuCheckboxItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onLogout}>
                <LogOut aria-hidden="true" />
                Выйти
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </header>
  );
}
