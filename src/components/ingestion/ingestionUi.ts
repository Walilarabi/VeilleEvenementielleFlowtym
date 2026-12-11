import type { DatasetId } from '../../domain/ingestion/datasets';
import { DATASETS, SOURCE_SYSTEMS } from '../../domain/ingestion/datasets';

export const DATASET_LABEL: Record<DatasetId, string> = Object.fromEntries(
  (Object.keys(DATASETS) as DatasetId[]).map((id) => [id, DATASETS[id].label]),
) as Record<DatasetId, string>;

export function sourceLabel(id: string): string {
  return SOURCE_SYSTEMS.find((s) => s.id === id)?.label ?? id;
}

export const JOB_STATUS: Record<string, { label: string; className: string }> = {
  completed: { label: 'Terminé', className: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900' },
  partial: { label: 'Partiel', className: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900' },
  failed: { label: 'Échec', className: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900' },
  running: { label: 'En cours', className: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900' },
  queued: { label: 'En attente', className: 'bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  cancelled: { label: 'Annulé', className: 'bg-slate-100 text-slate-600 border-slate-300 line-through dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700' },
};

export function jobDatasetLabel(jobType: string, metadata: Record<string, unknown>): string {
  const ds = (metadata.dataset as string | undefined) ?? jobType.split(':')[1];
  if (ds && ds in DATASET_LABEL) return DATASET_LABEL[ds as DatasetId];
  if (jobType === 'pms_planning_import') return 'Planning PMS (Topsys)';
  if (jobType === 'rate_shop_import') return 'Export Lighthouse';
  return jobType;
}

export function jobTransportLabel(jobType: string): string {
  if (jobType.startsWith('manual_entry')) return 'Saisie manuelle';
  if (jobType.startsWith('n8n_import')) return 'n8n';
  if (jobType.startsWith('api_import')) return 'API';
  if (jobType.startsWith('file_import') || jobType === 'pms_planning_import' || jobType === 'rate_shop_import') return 'Fichier';
  return '—';
}

export function downloadText(fileName: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Valeur pour un champ <input type="datetime-local"> à partir d'une date (heure locale). */
export function toLocalInput(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** Date d'extraction déduite du nom de fichier (« export_2026-12-10.csv », « 10122026 »…), sinon null. */
export function observedAtFromFileName(name: string): Date | null {
  let m = name.match(/(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[-_T ]?(\d{2})[-_:h]?(\d{2}))?/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
    if (d.getMonth() === Number(m[2]) - 1) return d;
  }
  m = name.match(/(\d{2})[-_.](\d{2})[-_.](20\d{2})/);
  if (m) {
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    if (d.getMonth() === Number(m[2]) - 1) return d;
  }
  return null;
}
