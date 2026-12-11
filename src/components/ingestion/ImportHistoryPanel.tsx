import React, { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, Undo2 } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { issuesToCsv, type RowIssue } from '../../domain/ingestion/importPreview';
import { listIngestionJobs, revertIngestionJob, type IngestionJobSummary } from '../../services/manualIngestionRepository';
import { buttonSecondary, cardClass, inputClass } from '../planning/planningUi';
import { JOB_STATUS, downloadText, jobDatasetLabel, jobTransportLabel, sourceLabel } from './ingestionUi';

interface Props {
  hotelId: string;
  canEdit: boolean;
  refreshKey: number;
  onReverted: () => void;
  onShowToast?: (msg: string) => void;
}

export const ImportHistoryPanel: React.FC<Props> = ({ hotelId, canEdit, refreshKey, onReverted, onShowToast }) => {
  const { supabase } = useAuth();
  const [jobs, setJobs] = useState<IngestionJobSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reverting, setReverting] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    try { setJobs(await listIngestionJobs(supabase, hotelId)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [supabase, hotelId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const revert = async (job: IngestionJobSummary) => {
    if (!supabase) return;
    setReverting(true);
    try {
      const deleted = await revertIngestionJob(supabase, job.id, reason.trim() || null);
      const total = Object.values(deleted).reduce((s, n) => s + (Number(n) || 0), 0);
      onShowToast?.(`Import annulé : ${total} enregistrement(s) retiré(s).`);
      setConfirming(null); setReason('');
      await load();
      onReverted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReverting(false);
    }
  };

  return (
    <section className={`${cardClass} p-5 space-y-4`} aria-labelledby="ingestion-history-title">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h3 id="ingestion-history-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">Historique des imports et saisies</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Chaque import ou session de saisie est tracé et peut être annulé : ses enregistrements sont retirés, l'historique et le motif sont conservés.</p>
        </div>
        <button type="button" className={buttonSecondary} onClick={() => void load()} disabled={loading} aria-label="Actualiser l'historique">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
        </button>
      </header>
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{error}</p>}
      {!error && !loading && jobs.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500 dark:border-slate-700">Aucun import ni saisie enregistré pour cet hôtel.</p>}
      {jobs.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60">
              <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Données</th><th className="px-3 py-2">Mode</th><th className="px-3 py-2">Origine</th><th className="px-3 py-2">Fichier</th><th className="px-3 py-2 text-right">Lues / écrites / rejetées</th><th className="px-3 py-2">Statut</th><th className="px-3 py-2"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {jobs.map((job) => {
                const st = JOB_STATUS[job.status] ?? JOB_STATUS.queued;
                const issues = (job.metadata.issues as RowIssue[] | undefined) ?? [];
                // Seules les 500 premières anomalies sont conservées avec le job : le dire plutôt que livrer un rapport incomplet en silence.
                const issuesTotal = typeof job.metadata.issuesTotal === 'number' ? job.metadata.issuesTotal : issues.length;
                const issuesLabel = issuesTotal > issues.length
                  ? `Télécharger le rapport d'anomalies (${issues.length} premières sur ${issuesTotal} ; le rapport complet est celui téléchargé à l'étape de contrôle)`
                  : "Télécharger le rapport d'anomalies";
                const observedAt = job.metadata.observedAt as string | undefined;
                return (
                  <React.Fragment key={job.id}>
                    <tr>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-700 dark:text-slate-300">{new Date(job.createdAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}{observedAt && <span className="block text-[10px] text-slate-500">données du {new Date(observedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span>}</td>
                      <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">{jobDatasetLabel(job.jobType, job.metadata)}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{jobTransportLabel(job.jobType)}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{sourceLabel(job.sourceSystem)}</td>
                      <td className="px-3 py-2 max-w-48 truncate text-slate-600 dark:text-slate-400" title={(job.metadata.fileName as string) ?? ''}>{(job.metadata.fileName as string) ?? '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700 dark:text-slate-300">{job.recordsRead} / {job.recordsWritten} / {job.recordsRejected}</td>
                      <td className="px-3 py-2"><span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${st.className}`}>{st.label}</span>{job.errorSummary && <span className="block max-w-56 text-[10px] text-rose-700 dark:text-rose-400">{job.errorSummary}</span>}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        {issues.length > 0 && (
                          <button type="button" className="mr-1 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" title={issuesLabel} aria-label={issuesLabel} onClick={() => downloadText(`rapport-import-${job.id.slice(0, 8)}.csv`, issuesToCsv(issues))}>
                            <Download className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                        {canEdit && ['completed', 'partial', 'failed'].includes(job.status) && (
                          <button type="button" className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40" title="Annuler cet import" aria-label="Annuler cet import" onClick={() => { setConfirming(job.id); setReason(''); }}>
                            <Undo2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </td>
                    </tr>
                    {confirming === job.id && (
                      <tr className="bg-rose-50/60 dark:bg-rose-950/20">
                        <td colSpan={8} className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-rose-900 dark:text-rose-200">Retirer les {job.recordsWritten} enregistrement(s) de cet import ?</span>
                            <input aria-label="Motif de l'annulation" className={`${inputClass} min-w-64 flex-1`} placeholder="Motif (facultatif), ex. mauvaise date d'extraction" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                            <button type="button" className="rounded-xl bg-rose-600 px-3 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50" disabled={reverting} onClick={() => void revert(job)}>{reverting ? 'Annulation…' : 'Confirmer l\'annulation'}</button>
                            <button type="button" className={buttonSecondary} onClick={() => setConfirming(null)} disabled={reverting}>Garder</button>
                          </div>
                          {job.jobType === 'pms_planning_import' && <p className="mt-2 text-[11px] text-slate-600 dark:text-slate-400">Les typologies et plans tarifaires créés par cet import Topsys sont conservés ; seuls les snapshots d'inventaire et de tarifs sont retirés.</p>}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
