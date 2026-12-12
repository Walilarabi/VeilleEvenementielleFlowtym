import type { PlanNature } from '../../domain/tariffRules';

export const MANAGER_ROLES = ['super_admin', 'admin', 'revenue_manager'];

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function datesBetween(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDaysIso(from, i));
}

const WEEKDAY_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const MONTH_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export function dayHeader(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  const wd = d.getUTCDay();
  return { weekday: WEEKDAY_SHORT[wd], day: d.getUTCDate(), month: MONTH_SHORT[d.getUTCMonth()], isWeekend: wd === 5 || wd === 6 };
}

export function formatDateLong(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return `${WEEKDAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function formatDateTime(ts: string | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatMoney(value: number | null | undefined, currency = 'EUR', fractionDigits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const digits = fractionDigits ?? (Number.isInteger(value) ? 0 : 2);
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

export function compactRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

export function parseOptionalNumber(raw: string): number | null | 'invalid' {
  const t = raw.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : 'invalid';
}

export function parseOptionalInt(raw: string): number | null | 'invalid' {
  const n = parseOptionalNumber(raw);
  if (n === null || n === 'invalid') return n;
  return Number.isInteger(n) ? n : 'invalid';
}

export const NATURE_BADGE: Record<PlanNature, string> = {
  reference: 'border-violet-400 bg-violet-600 text-white',
  derived: 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200',
  independent: 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300',
};

export const NATURE_LABEL: Record<PlanNature, string> = {
  reference: 'Référence',
  derived: 'Dérivé',
  independent: 'Indépendant',
};

export const ORIGIN_LABEL: Record<string, string> = {
  manual: 'Saisie manuelle',
  bulk: 'Modification en masse',
  derived: 'Calcul automatique (plan dérivé)',
  recommendation: 'Recommandation reprise',
};

export const AVAILABILITY_LABEL: Record<string, string> = {
  available: 'Disponible',
  zero: 'Tarif à 0',
  sold_out: 'Complet',
  closed: 'Fermé',
  unknown_marker: 'Marqueur inconnu',
  missing: 'Valeur absente',
  invalid: 'Valeur invalide',
};

export const DERIVATION_FAILURE_LABEL: Record<string, string> = {
  not_derived: 'plan non dérivé',
  invalid_reference_rate: 'tarif de référence invalide',
  non_positive: 'résultat nul ou négatif',
  below_floor: 'sous le plancher du plan',
  rounding_cancels_variation: "l'arrondi annule l'écart avec le plan de référence",
  above_ceiling: 'au-dessus du plafond du plan',
};

export const inputClass =
  'w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500/40 focus:border-violet-500 disabled:opacity-50';

export const buttonPrimary =
  'px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

export const buttonSecondary =
  'px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

export const cardClass = 'bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800';
