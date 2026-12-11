/**
 * Primitives d'interface partagées (design system FLOWTYM) : panneau, en-tête de page,
 * tuile d'indicateur, état vide et pastille. Elles reprennent l'ADN visuel existant
 * (cartes blanches arrondies, bordures ardoise, accent violet) pour que tous les
 * écrans parlent la même langue au lieu de quatre variantes de cartes KPI.
 */
import React from 'react';
import { Database } from 'lucide-react';

export const cx = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ');

export const Panel: React.FC<{
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, subtitle, actions, className, bodyClassName, children }) => (
  <section className={cx('flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-slate-800 dark:bg-slate-900', className)}>
    {(title || actions) && (
      <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
        <div className="min-w-0">
          {title && <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h2>}
          {subtitle && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
    )}
    <div className={cx('min-w-0 flex-1', bodyClassName ?? 'p-5')}>{children}</div>
  </section>
);

export const PageHeader: React.FC<{ eyebrow: string; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }> = ({ eyebrow, title, description, actions }) => (
  <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-violet-600 dark:text-violet-400">{eyebrow}</p>
      <h1 className="mt-1 truncate text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{title}</h1>
      {description && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </header>
);

export type Tone = 'neutral' | 'positive' | 'negative' | 'warning' | 'accent';
const toneText: Record<Tone, string> = {
  neutral: 'text-slate-600 dark:text-slate-300',
  positive: 'text-emerald-700 dark:text-emerald-300',
  negative: 'text-rose-700 dark:text-rose-300',
  warning: 'text-amber-700 dark:text-amber-300',
  accent: 'text-violet-700 dark:text-violet-300',
};
const toneBadge: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700',
  positive: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-900',
  negative: 'bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-200 dark:ring-rose-900',
  warning: 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-900',
  accent: 'bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/50 dark:text-violet-200 dark:ring-violet-900',
};

/**
 * Tuile d'indicateur. `value === null` affiche « Indisponible » et la raison : une donnée
 * absente n'est jamais remplacée par 0 ni par un exemple.
 */
export const KpiTile: React.FC<{
  label: string;
  value: React.ReactNode | null;
  unavailableReason?: string;
  hint?: React.ReactNode;
  delta?: { text: string; tone: Tone } | null;
  icon?: React.ReactNode;
  onClick?: () => void;
}> = ({ label, value, unavailableReason, hint, delta, icon, onClick }) => {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
        {icon && <span className="text-slate-400">{icon}</span>}
      </div>
      {value === null ? (
        <>
          <p className="mt-2 text-sm font-semibold text-slate-400 dark:text-slate-500">Indisponible</p>
          {unavailableReason && <p className="mt-1 text-[11px] leading-snug text-slate-500">{unavailableReason}</p>}
        </>
      ) : (
        <>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
            <p className="whitespace-nowrap text-2xl font-semibold tabular-nums tracking-tight text-slate-900 dark:text-white">{value}</p>
            {delta && <span className={cx('whitespace-nowrap text-xs font-semibold tabular-nums', toneText[delta.tone])}>{delta.text}</span>}
          </div>
          {hint && <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">{hint}</p>}
        </>
      )}
    </>
  );
  const cls = 'min-w-0 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-slate-800 dark:bg-slate-900';
  return onClick
    ? <button type="button" onClick={onClick} className={cx(cls, 'transition hover:border-violet-300 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-violet-500')}>{body}</button>
    : <div className={cls}>{body}</div>;
};

export const Badge: React.FC<{ tone?: Tone; children: React.ReactNode; title?: string }> = ({ tone = 'neutral', children, title }) => (
  <span title={title} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', toneBadge[tone])}>{children}</span>
);

export const EmptyState: React.FC<{ title: string; description?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode; compact?: boolean }> = ({ title, description, action, icon, compact }) => (
  <div className={cx('text-center', compact ? 'px-4 py-6' : 'px-6 py-10')}>
    <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-slate-800">{icon ?? <Database size={18} />}</div>
    <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">{title}</h3>
    {description && <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">{description}</p>}
    {action && <div className="mt-4 flex justify-center">{action}</div>}
  </div>
);

export const Skeleton: React.FC<{ className?: string }> = ({ className }) => (
  <div aria-hidden className={cx('animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800', className)} />
);

export const buttonClass = {
  primary: 'inline-flex items-center gap-2 rounded-xl bg-violet-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50',
  secondary: 'inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
  link: 'inline-flex items-center gap-1 text-xs font-semibold text-violet-700 hover:underline dark:text-violet-300',
};
