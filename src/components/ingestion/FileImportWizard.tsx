import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Download, FileUp, Info, Loader2, ShieldAlert, Sparkles, Upload } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { DATASETS, SOURCE_SYSTEMS, type DatasetId } from '../../domain/ingestion/datasets';
import { readTabularFile, detectSpecializedFormat, type RawTable } from '../../domain/ingestion/tabularReader';
import {
  applyTemplate, findMatchingTemplate, rankDatasets, suggestMapping, templateFromMapping,
  type ColumnMapping, type ImportTemplate, type MappingSuggestion,
  detectWideCompetitorColumns,
} from '../../domain/ingestion/columnMapping';
import { buildImportPreview, issuesToCsv, type ImportPreview, type RowStatus } from '../../domain/ingestion/importPreview';
import { DEFAULT_PARSE_OPTIONS, isBlank, type ParseOptions } from '../../domain/ingestion/valueParsers';
import { BUILTIN_IMPORT_TEMPLATES, isBuiltinTemplate } from '../../domain/ingestion/builtinTemplates';
import { FLOWTYM_MODEL_PUBLIC_PATH, pickInitialSheetIndex } from '../../domain/ingestion/flowtymModel';
import { listImportTemplates, runIngestion, saveImportTemplate, type IngestionHotel, type IngestionRunResult } from '../../services/manualIngestionRepository';
import { buttonPrimary, buttonSecondary, cardClass, inputClass } from '../planning/planningUi';
import { DATASET_LABEL, downloadText, observedAtFromFileName, toLocalInput } from './ingestionUi';

type Step = 'file' | 'mapping' | 'check' | 'done';

interface Props {
  hotel: IngestionHotel;
  canEdit: boolean;
  onImported: () => void;
  onOpenSpecialized: () => void;
  onShowToast?: (msg: string) => void;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;

export const FileImportWizard: React.FC<Props> = ({ hotel, canEdit, onImported, onOpenSpecialized, onShowToast }) => {
  const { supabase, user } = useAuth();
  const [step, setStep] = useState<Step>('file');
  const [fileName, setFileName] = useState<string | null>(null);
  const [table, setTable] = useState<RawTable | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [specialized, setSpecialized] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [sourceSystem, setSourceSystem] = useState('spreadsheet');
  const [observedAtLocal, setObservedAtLocal] = useState('');
  const [observedAtGuess, setObservedAtGuess] = useState<string>('');
  const [dataset, setDataset] = useState<DatasetId>('reservations');
  const [ranking, setRanking] = useState<{ dataset: DatasetId; score: number }[]>([]);
  const [suggestion, setSuggestion] = useState<MappingSuggestion | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [parse, setParse] = useState<ParseOptions>(DEFAULT_PARSE_OPTIONS);
  const [defaultStatus, setDefaultStatus] = useState<'' | 'confirmed' | 'tentative'>('');
  const [revenueBasis, setRevenueBasis] = useState<'unknown' | 'net_of_tax' | 'gross'>('unknown');
  const [wideColumns, setWideColumns] = useState<number[]>([]);
  const [templates, setTemplates] = useState<ImportTemplate[]>([]);
  const [appliedTemplate, setAppliedTemplate] = useState<string | null>(null);
  const [appliedBuiltin, setAppliedBuiltin] = useState(false);
  const [rowFilter, setRowFilter] = useState<'all' | RowStatus>('all');
  const [saveTemplate, setSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<IngestionRunResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!supabase) return;
    listImportTemplates(supabase, hotel.id).then(setTemplates).catch(() => setTemplates([]));
  }, [supabase, hotel.id]);

  const sheet = table?.sheets[sheetIndex] ?? null;

  const applyDataset = useCallback((ds: DatasetId, sh = sheet, tpl: ImportTemplate | null = null) => {
    if (!sh) return;
    setDataset(ds);
    const s = suggestMapping(sh.headers, sh.rows, ds, parse);
    setSuggestion(s);
    if (tpl) {
      setMapping(applyTemplate(tpl, sh.headers).mapping);
      setSourceSystem(tpl.sourceSystem);
      setParse({ ...DEFAULT_PARSE_OPTIONS, ...tpl.parseOptions } as ParseOptions);
      setDefaultStatus((tpl.parseOptions.defaultStatus as '' | 'confirmed' | 'tentative') ?? '');
      setRevenueBasis((tpl.parseOptions.revenueBasis as 'unknown' | 'net_of_tax' | 'gross') ?? 'unknown');
      const norm = (h: string) => h.trim().toLowerCase();
      setWideColumns((tpl.parseOptions.wideCompetitorColumns ?? []).map((h) => sh.headers.findIndex((x) => norm(x) === norm(h))).filter((i) => i >= 0));
      setAppliedTemplate(tpl.name);
      setAppliedBuiltin(isBuiltinTemplate(tpl));
      setTemplateName(tpl.name);
    } else {
      setAppliedTemplate(null);
      // Format large probable : une colonne par concurrent.
      const candidates = ds === 'competitor_rates' ? detectWideCompetitorColumns(sh.headers, sh.rows, parse) : [];
      setWideColumns(candidates);
      setMapping(candidates.length > 0 ? { ...s.mapping, competitor_name: null, rate_amount: null } : s.mapping);
    }
  }, [sheet, parse]);

  const handleFile = async (file: File) => {
    setReadError(null); setSpecialized(null); setResult(null); setRunError(null);
    if (file.size > MAX_FILE_BYTES) { setReadError('Fichier supérieur à 25 Mo : découpez-le par période.'); return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const t = readTabularFile(bytes, file.name);
      setFileName(file.name);
      setTable(t);
      // Modèles de l'hôtel d'abord : à égalité, ils l'emportent sur les modèles fournis.
      const allTemplates = [...templates, ...BUILTIN_IMPORT_TEMPLATES];
      // Classeur à plusieurs feuilles (modèle FLOWTYM) : ouvrir la première feuille remplie et reconnue.
      const initial = pickInitialSheetIndex(t, (h) => findMatchingTemplate(allTemplates, h) !== null);
      setSheetIndex(initial);
      const spec = detectSpecializedFormat(t);
      setSpecialized(spec);
      const guess = observedAtFromFileName(file.name);
      const at = guess ?? new Date(file.lastModified || Date.now());
      setObservedAtLocal(toLocalInput(at > new Date() ? new Date() : at));
      setObservedAtGuess(guess ? 'déduite du nom du fichier' : 'date de dernière modification du fichier : à vérifier');
      const sh = t.sheets[initial];
      const rank = rankDatasets(sh.headers, sh.rows, parse);
      setRanking(rank);
      const match = findMatchingTemplate(allTemplates, sh.headers);
      applyDataset(match?.template.dataset ?? rank[0].dataset, sh, match?.template ?? null);
    } catch (e) {
      setTable(null);
      setReadError(e instanceof Error ? e.message : String(e));
    }
  };

  const observedAtIso = useMemo(() => {
    if (!observedAtLocal) return '';
    const d = new Date(observedAtLocal);
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }, [observedAtLocal]);

  const preview: ImportPreview | null = useMemo(() => {
    if (!sheet || step === 'file' || !observedAtIso) return null;
    return buildImportPreview(sheet, dataset, mapping, {
      parse, observedAt: observedAtIso, defaultStatus: defaultStatus || null, revenueBasis,
      defaultCurrency: hotel.currency || 'EUR', wideCompetitorColumns: dataset === 'competitor_rates' ? wideColumns : [],
    });
  }, [sheet, step, dataset, mapping, parse, observedAtIso, defaultStatus, revenueBasis, wideColumns, hotel.currency]);

  const reset = () => {
    setStep('file'); setTable(null); setFileName(null); setSuggestion(null); setMapping({}); setResult(null);
    setRunError(null); setProgress(null); setSaveTemplate(false); setSpecialized(null); setAppliedTemplate(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const runImport = async () => {
    if (!supabase || !user || !preview || !sheet || !fileName) return;
    setRunning(true); setRunError(null); setProgress({ done: 0, total: preview.records.length });
    try {
      const res = await runIngestion(supabase, {
        hotel, userId: user.id, dataset, sourceSystem, transport: 'file', observedAt: observedAtIso,
        records: preview.records, fileName, templateName: saveTemplate ? templateName : appliedTemplate,
        rowsRead: preview.summary.rowsRead, rowsRejected: preview.summary.rowsRejected, issues: preview.issues,
        extraMetadata: { sheet: sheet.name, duplicatesInFile: preview.summary.duplicatesInFile, conflictsInFile: preview.summary.conflictsInFile, dateRange: preview.summary.dateRange },
      }, (done, total) => setProgress({ done, total }));
      if (saveTemplate && templateName.trim()) {
        const tpl = templateFromMapping(templateName.trim(), dataset, sourceSystem, sheet.headers, mapping, {
          dateOrder: parse.dateOrder, decimalSeparator: parse.decimalSeparator, defaultStatus: defaultStatus || undefined, revenueBasis,
          wideCompetitorColumns: dataset === 'competitor_rates' ? wideColumns.map((c) => sheet.headers[c]) : undefined,
        });
        await saveImportTemplate(supabase, hotel, user.id, tpl);
        setTemplates(await listImportTemplates(supabase, hotel.id));
      }
      setResult(res);
      setStep('done');
      onImported();
      onShowToast?.(res.alreadyImported ? 'Ce contenu avait déjà été importé : rien n\'a été réécrit.' : `${res.inserted} enregistrement(s) importé(s).`);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const def = DATASETS[dataset];
  const stepIndex = { file: 0, mapping: 1, check: 2, done: 3 }[step];

  return (
    <section className={`${cardClass} p-5 space-y-5`} aria-labelledby="file-import-title">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="file-import-title" className="text-sm font-bold text-slate-900 dark:text-slate-100">Importer un fichier</h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Excel, CSV ou JSON : réservations, performance journalière, tarifs concurrents, demande, objectifs. Rien n'est écrit avant l'étape de contrôle.</p>
        </div>
        <ol className="flex items-center gap-1 text-[11px] font-semibold" aria-label="Étapes">
          {['Fichier', 'Colonnes', 'Contrôle', 'Résultat'].map((label, i) => (
            <li key={label} className={`rounded-full px-2.5 py-1 ${i === stepIndex ? 'bg-violet-600 text-white' : i < stepIndex ? 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`} aria-current={i === stepIndex ? 'step' : undefined}>{i + 1}. {label}</li>
          ))}
        </ol>
      </header>

      {!canEdit && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">Lecture seule : seuls les administrateurs et revenue managers de l'hôtel peuvent importer des données.</p>
      )}

      {step === 'file' && (
        <div className="space-y-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => { e.preventDefault(); setDragActive(false); const f = e.dataTransfer.files?.[0]; if (f && canEdit) void handleFile(f); }}
            className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${dragActive ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/30' : 'border-slate-300 dark:border-slate-700'}`}
          >
            <Upload className="h-6 w-6 text-violet-600" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">Déposez un fichier ici</p>
            <p className="text-xs text-slate-500">.xlsx, .xls, .csv, .tsv, .json — 25 Mo maximum</p>
            <label className={`${buttonSecondary} mt-2 cursor-pointer ${!canEdit ? 'pointer-events-none opacity-50' : ''}`}>
              <FileUp className="h-4 w-4" aria-hidden="true" /> Choisir un fichier
              <input ref={inputRef} type="file" className="sr-only" accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt,.json" disabled={!canEdit} onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFile(f); }} />
            </label>
          </div>
          <p className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <Download className="h-4 w-4 text-violet-600" aria-hidden="true" />
            Pas d'export exploitable ?
            <a className="font-semibold text-violet-700 underline dark:text-violet-300" href={FLOWTYM_MODEL_PUBLIC_PATH} download>Télécharger le modèle Excel FLOWTYM à remplir</a>
            (performance journalière, budget, réservations, tarifs concurrents, demande marché ; mode d'emploi dans la feuille « Lisez-moi »).
          </p>
          {readError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{readError}</p>}
          {table && sheet && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-300"><strong>{fileName}</strong> — {sheet.rows.length} ligne(s), {sheet.headers.length} colonne(s). {table.notes.join(' ')}</p>
              {specialized && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-950 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
                  <span className="flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{specialized === 'topsys_planning' ? 'Ce fichier ressemble à un planning Topsys (matrice dates × typologies). Il a un import dédié qui conserve sa structure.' : 'Ce fichier ressemble à un export Lighthouse. Il a un import dédié, testé sur un vrai classeur.'}</span>
                  <button type="button" className={buttonSecondary} onClick={onOpenSpecialized}>Ouvrir l'import dédié</button>
                </div>
              )}
              <div className="grid gap-3 md:grid-cols-3">
                {table.sheets.length > 1 && (
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Feuille
                    <select className={`${inputClass} mt-1 w-full`} value={sheetIndex} onChange={(e) => { const i = Number(e.target.value); setSheetIndex(i); const sh = table.sheets[i]; const rank = rankDatasets(sh.headers, sh.rows, parse); setRanking(rank); const match = findMatchingTemplate([...templates, ...BUILTIN_IMPORT_TEMPLATES], sh.headers); applyDataset(match?.template.dataset ?? rank[0].dataset, sh, match?.template ?? null); }}>
                      {table.sheets.map((s, i) => <option key={s.name} value={i}>{s.name} ({s.rows.length} lignes)</option>)}
                    </select>
                  </label>
                )}
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Système d'origine des données
                  <select className={`${inputClass} mt-1 w-full`} value={sourceSystem} onChange={(e) => setSourceSystem(e.target.value)}>
                    {SOURCE_SYSTEMS.filter((s) => s.id !== 'manual').map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                  <span className="mt-1 block font-normal text-slate-500">L'outil qui a produit les données, pas le moyen de transport.</span>
                </label>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Date d'extraction du fichier
                  <input type="datetime-local" className={`${inputClass} mt-1 w-full`} value={observedAtLocal} max={toLocalInput(new Date())} onChange={(e) => setObservedAtLocal(e.target.value)} />
                  <span className="mt-1 block font-normal text-slate-500">Date d'observation de toutes les valeurs ({observedAtGuess}). Elle sert aux comparaisons J-1 / J-7.</span>
                </label>
              </div>
              <div className="flex justify-end">
                <button type="button" className={buttonPrimary} disabled={!observedAtIso || !canEdit} onClick={() => setStep('mapping')}>Continuer <ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 'mapping' && sheet && suggestion && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[1fr_2fr]">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Type de données
              <select className={`${inputClass} mt-1 w-full`} value={dataset} onChange={(e) => applyDataset(e.target.value as DatasetId)}>
                {ranking.map((r) => <option key={r.dataset} value={r.dataset}>{DATASET_LABEL[r.dataset]}{r === ranking[0] ? ' (suggéré)' : ''}</option>)}
              </select>
              <span className="mt-1 block font-normal text-slate-500">{def.description}</span>
            </label>
            <div className="space-y-2 text-xs">
              {appliedTemplate && <p className="flex items-center gap-2 rounded-lg bg-violet-50 px-3 py-2 text-violet-900 dark:bg-violet-950/40 dark:text-violet-200"><Sparkles className="h-4 w-4" aria-hidden="true" />Modèle « {appliedTemplate} » appliqué automatiquement ({appliedBuiltin ? 'format reconnu, modèle fourni par FLOWTYM : vérifiez le mapping avant d’importer' : 'mêmes colonnes que lors d’un import précédent'}).</p>}
              {suggestion.personalDataColumns.length > 0 && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />Colonnes de données personnelles détectées et <strong>jamais stockées</strong> : {suggestion.personalDataColumns.map((c) => sheet.headers[c]).join(', ')}.</p>
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Correspondance entre les champs FLOWTYM et les colonnes du fichier</caption>
              <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60">
                <tr><th className="px-3 py-2">Champ FLOWTYM</th><th className="px-3 py-2">Colonne du fichier</th><th className="px-3 py-2">Exemples lus</th><th className="px-3 py-2">Détection</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {def.fields.map((f) => {
                  const col = mapping[f.key];
                  const sug = suggestion.suggestions.find((s) => s.field === f.key);
                  const samples = col === null || col === undefined ? [] : sheet.rows.slice(0, 40).map((r) => r[col]).filter((v) => !isBlank(v)).slice(0, 3);
                  const auto = sug && sug.column === col && col !== null;
                  const disabled = dataset === 'competitor_rates' && wideColumns.length > 0 && (f.key === 'competitor_name' || f.key === 'rate_amount');
                  return (
                    <tr key={f.key} className={disabled ? 'opacity-50' : ''}>
                      <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">{f.label}{f.required && <span className="text-rose-600" aria-label="obligatoire"> *</span>}{f.help && <span className="block font-normal text-slate-500">{f.help}</span>}</td>
                      <td className="px-3 py-2">
                        <select aria-label={`Colonne pour ${f.label}`} className={`${inputClass} w-full min-w-40`} disabled={disabled} value={col ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}>
                          <option value="">— Non importé —</option>
                          {sheet.headers.map((h, i) => <option key={i} value={i} disabled={suggestion.personalDataColumns.includes(i)}>{h}{suggestion.personalDataColumns.includes(i) ? ' (données personnelles)' : ''}</option>)}
                        </select>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400">{samples.map((v) => (v instanceof Date ? v.toLocaleDateString('fr-FR') : String(v))).join(' · ') || '—'}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{col === null || col === undefined ? '' : auto ? `auto (${Math.round((sug?.confidence ?? 0) * 100)} %)` : appliedTemplate ? 'modèle' : 'manuel'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {dataset === 'competitor_rates' && (
            <fieldset className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
              <legend className="px-1 font-semibold text-slate-700 dark:text-slate-300">Format large : une colonne par concurrent</legend>
              <p className="mb-2 text-slate-500">Cochez les colonnes qui contiennent les tarifs d'un concurrent (l'intitulé devient le nom du concurrent). « Complet », « Fermé » sont reconnus ; une cellule vide n'est pas enregistrée.</p>
              <div className="flex flex-wrap gap-2">
                {sheet.headers.map((h, i) => (mapping.stay_date === i || suggestion.personalDataColumns.includes(i)) ? null : (
                  <label key={i} className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1 dark:border-slate-700">
                    <input type="checkbox" checked={wideColumns.includes(i)} onChange={(e) => setWideColumns(e.target.checked ? [...wideColumns, i] : wideColumns.filter((c) => c !== i))} /> {h}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="grid gap-3 md:grid-cols-4 text-xs">
            <label className="font-semibold text-slate-700 dark:text-slate-300">Ordre des dates
              <select className={`${inputClass} mt-1 w-full`} value={parse.dateOrder} onChange={(e) => setParse({ ...parse, dateOrder: e.target.value as ParseOptions['dateOrder'] })}>
                <option value="auto">Automatique (JJ/MM par défaut)</option><option value="dmy">JJ/MM/AAAA</option><option value="mdy">MM/JJ/AAAA</option>
              </select>
            </label>
            <label className="font-semibold text-slate-700 dark:text-slate-300">Séparateur décimal
              <select className={`${inputClass} mt-1 w-full`} value={parse.decimalSeparator} onChange={(e) => setParse({ ...parse, decimalSeparator: e.target.value as ParseOptions['decimalSeparator'] })}>
                <option value="auto">Automatique</option><option value=",">Virgule (1 234,56)</option><option value=".">Point (1,234.56)</option>
              </select>
            </label>
            {dataset === 'reservations' && (
              <>
                <label className="font-semibold text-slate-700 dark:text-slate-300">Si aucune colonne Statut
                  <select className={`${inputClass} mt-1 w-full`} value={defaultStatus} onChange={(e) => setDefaultStatus(e.target.value as '' | 'confirmed' | 'tentative')}>
                    <option value="">Bloquer l'import</option><option value="confirmed">Toutes confirmées (export des réservations actives)</option><option value="tentative">Toutes en option</option>
                  </select>
                </label>
                <label className="font-semibold text-slate-700 dark:text-slate-300">Montants
                  <select className={`${inputClass} mt-1 w-full`} value={revenueBasis} onChange={(e) => setRevenueBasis(e.target.value as 'unknown' | 'net_of_tax' | 'gross')}>
                    <option value="unknown">HT ou TTC : inconnu</option><option value="net_of_tax">Hors taxes</option><option value="gross">TTC</option>
                  </select>
                </label>
              </>
            )}
          </div>
          {suggestion.unmappedColumns.length > 0 && <p className="text-[11px] text-slate-500">Colonnes non importées (non stockées) : {suggestion.unmappedColumns.filter((c) => !Object.values(mapping).includes(c) && !wideColumns.includes(c)).map((c) => sheet.headers[c]).join(', ') || 'aucune'}.</p>}
          <div className="flex justify-between">
            <button type="button" className={buttonSecondary} onClick={() => setStep('file')}><ChevronLeft className="h-4 w-4" aria-hidden="true" /> Retour</button>
            <button type="button" className={buttonPrimary} onClick={() => setStep('check')}>Contrôler les données <ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        </div>
      )}

      {step === 'check' && preview && sheet && (
        <div className="space-y-4">
          {preview.blockingErrors.length > 0 && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              <p className="font-bold">Import impossible en l'état :</p>
              <ul className="mt-1 list-disc pl-5">{preview.blockingErrors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
          <dl className="grid grid-cols-2 gap-2 md:grid-cols-6">
            {[
              ['Lignes lues', preview.summary.rowsRead],
              ['Acceptées', preview.summary.rowsAccepted],
              ['Avec avertissement', preview.summary.rowsWithWarnings],
              ['Rejetées', preview.summary.rowsRejected],
              ['Doublons ignorés', preview.summary.duplicatesInFile],
              ['Enregistrements à écrire', preview.summary.recordsToWrite],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                <dt className="text-[11px] font-semibold uppercase text-slate-500">{label}</dt>
                <dd className="mt-1 text-lg font-black tabular-nums text-slate-900 dark:text-slate-100">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {preview.summary.dateRange ? <>Période : <strong>{preview.summary.dateRange.start}</strong> → <strong>{preview.summary.dateRange.end}</strong>. </> : null}
            Observé le {new Date(observedAtIso).toLocaleString('fr-FR')} · source : {SOURCE_SYSTEMS.find((s) => s.id === sourceSystem)?.label}.
            {preview.summary.emptyCellsIgnored > 0 && <> {preview.summary.emptyCellsIgnored} cellule(s) vide(s) non enregistrée(s).</>}
          </p>
          {preview.notes.map((n) => <p key={n} className="flex items-start gap-2 text-xs text-sky-800 dark:text-sky-300"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{n}</p>)}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1 text-[11px]" role="group" aria-label="Filtrer les lignes">
              {([['all', 'Toutes'], ['error', 'Erreurs'], ['warning', 'Avertissements'], ['duplicate', 'Doublons'], ['valid', 'Valides']] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={rowFilter === k} onClick={() => setRowFilter(k)} className={`rounded-lg px-2.5 py-1 font-semibold ${rowFilter === k ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{label}</button>
              ))}
            </div>
            <button type="button" className={buttonSecondary} disabled={preview.issues.length === 0} onClick={() => downloadText(`rapport-import-${(fileName ?? 'fichier').replace(/\.[^.]+$/, '')}.csv`, issuesToCsv(preview.issues))}>
              <Download className="h-4 w-4" aria-hidden="true" /> Rapport d'anomalies ({preview.issues.length})
            </button>
          </div>

          <div className="max-h-96 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-slate-50 uppercase text-slate-500 dark:bg-slate-800">
                <tr><th className="px-2 py-1.5">Ligne</th><th className="px-2 py-1.5">Statut</th>{def.fields.filter((f) => mapping[f.key] !== null && mapping[f.key] !== undefined).slice(0, 6).map((f) => <th key={f.key} className="px-2 py-1.5">{f.label}</th>)}<th className="px-2 py-1.5">Anomalies</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {preview.rows.filter((r) => rowFilter === 'all' || r.status === rowFilter).slice(0, 300).map((r) => {
                  const idx = sheet.rowNumbers.indexOf(r.rowNumber);
                  const raw = sheet.rows[idx] ?? [];
                  const badge = { valid: 'text-emerald-700 dark:text-emerald-400', warning: 'text-amber-700 dark:text-amber-400', error: 'text-rose-700 dark:text-rose-400', duplicate: 'text-slate-500' }[r.status];
                  const label = { valid: 'Valide', warning: 'Avertissement', error: 'Rejetée', duplicate: 'Doublon' }[r.status];
                  return (
                    <tr key={r.rowNumber} className={r.status === 'error' ? 'bg-rose-50/50 dark:bg-rose-950/20' : ''}>
                      <td className="px-2 py-1.5 tabular-nums text-slate-500">{r.rowNumber}</td>
                      <td className={`px-2 py-1.5 font-semibold ${badge}`}>{label}</td>
                      {def.fields.filter((f) => mapping[f.key] !== null && mapping[f.key] !== undefined).slice(0, 6).map((f) => { const v = raw[mapping[f.key] as number]; return <td key={f.key} className="px-2 py-1.5 text-slate-700 dark:text-slate-300">{v instanceof Date ? v.toLocaleDateString('fr-FR') : String(v ?? '')}</td>; })}
                      <td className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{r.issues.map((i) => i.message).join(' · ')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {preview.rows.filter((r) => rowFilter === 'all' || r.status === rowFilter).length > 300 && <p className="text-[11px] text-slate-500">Seules les 300 premières lignes sont affichées ; le rapport d'anomalies contient tout.</p>}

          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
            <label className="flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={saveTemplate} onChange={(e) => setSaveTemplate(e.target.checked)} /> Enregistrer ce mapping comme modèle
            </label>
            {saveTemplate && <input aria-label="Nom du modèle" className={`${inputClass} min-w-60`} placeholder="ex. Export réservations D-EDGE" value={templateName} onChange={(e) => setTemplateName(e.target.value)} maxLength={120} />}
          </div>

          {runError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{runError}</p>}
          <div className="flex justify-between">
            <button type="button" className={buttonSecondary} onClick={() => setStep('mapping')} disabled={running}><ChevronLeft className="h-4 w-4" aria-hidden="true" /> Corriger le mapping</button>
            <button type="button" className={buttonPrimary} disabled={running || !canEdit || preview.blockingErrors.length > 0 || preview.records.length === 0 || (saveTemplate && !templateName.trim())} onClick={() => void runImport()}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
              {running && progress ? `Écriture ${progress.done}/${progress.total}` : `Importer ${preview.records.length} enregistrement(s)`}
            </button>
          </div>
          {preview.summary.rowsRejected > 0 && preview.records.length > 0 && <p className="flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />Les {preview.summary.rowsRejected} ligne(s) rejetée(s) ne seront pas importées. Corrigez-les dans le fichier source puis réimportez : les lignes déjà importées ne seront pas dupliquées.</p>}
        </div>
      )}

      {step === 'done' && result && (
        <div className="space-y-3">
          <p className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {result.alreadyImported
              ? <>Ce contenu avait déjà été importé le {new Date(result.previousImportAt ?? '').toLocaleString('fr-FR')} : rien n'a été réécrit.</>
              : <>{result.inserted} enregistrement(s) écrit(s){result.alreadyPresent > 0 ? `, ${result.alreadyPresent} déjà présent(s) (non dupliqués)` : ''}. L'import est annulable depuis l'historique.</>}
          </p>
          <button type="button" className={buttonSecondary} onClick={reset}>Importer un autre fichier</button>
        </div>
      )}
    </section>
  );
};
