/**
 * FLOWTYM Revenue — point d'entrée frontend du référentiel KPI.
 *
 * Une seule implémentation existe : `supabase/functions/revenue-api/_shared/kpi.ts`,
 * partagée avec l'Edge Function. Ne pas réécrire de formule ici ni dans un
 * composant : importer depuis ce module. Définitions : docs/KPI_DICTIONARY.md.
 */
export * from "../../supabase/functions/revenue-api/_shared/kpi.ts";
