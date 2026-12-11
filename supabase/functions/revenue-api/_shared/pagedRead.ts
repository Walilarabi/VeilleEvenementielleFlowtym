/**
 * Lecture complète d'une requête PostgREST, page par page, sans troncature silencieuse.
 *
 * Pourquoi : Supabase plafonne chaque réponse PostgREST au réglage « Max rows » du projet
 * (1 000 lignes par défaut). Un `.limit(10000)` ne renvoie donc que 1 000 lignes, sans erreur,
 * et un contrôle du type `rows.length >= 10000` ne se déclenche jamais. Ce module :
 * - pagine avec `.range()` et avance du nombre de lignes réellement reçues (si le serveur
 *   plafonne plus bas que la page demandée, on continue jusqu'à une page vide) ;
 * - dédoublonne par `id` (une insertion concurrente décale les pages : on relit une ligne,
 *   on ne la compte pas deux fois) ;
 * - s'arrête au plafond `maxRows` explicite et le dit (`status: "truncated"`) : l'appelant
 *   doit refuser de calculer, jamais travailler sur un sous-ensemble.
 *
 * Contrat d'appel : `build()` renvoie une requête neuve, triée de façon totale (dernier
 * critère de tri : `id`), sans `.limit()`.
 */

export const POSTGREST_PAGE_SIZE = 1000;

export interface PagedReadResult<T> {
  rows: T[];
  status: "ok" | "truncated" | "error";
  error: { message: string; code?: string } | null;
  /** Requêtes envoyées (pour la mesure de performance). */
  pages: number;
  /** Plafond appliqué, rappelé dans les messages d'erreur. */
  maxRows: number;
}

export async function readAllPages<T = any>(
  build: () => any,
  options: { maxRows: number; pageSize?: number; idColumn?: string },
): Promise<PagedReadResult<T>> {
  const pageSize = options.pageSize ?? POSTGREST_PAGE_SIZE;
  const idColumn = options.idColumn ?? "id";
  const rows: T[] = [];
  const seen = new Set<unknown>();
  let offset = 0, pages = 0;
  for (;;) {
    const { data, error } = await build().range(offset, offset + pageSize - 1);
    pages++;
    if (error) return { rows, status: "error", error, pages, maxRows: options.maxRows };
    if (!data || data.length === 0) return { rows, status: "ok", error: null, pages, maxRows: options.maxRows };
    for (const row of data as any[]) {
      const id = row?.[idColumn];
      if (id !== undefined && id !== null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      rows.push(row);
    }
    if (rows.length > options.maxRows) {
      return { rows: [], status: "truncated", error: null, pages, maxRows: options.maxRows };
    }
    offset += data.length;
  }
}

/** Message unique pour une lecture qui dépasse son plafond : jamais de calcul partiel. */
export function truncatedReadMessage(source: string, maxRows: number): string {
  return `${source} : plus de ${maxRows.toLocaleString("fr-FR")} lignes pour la période ; calcul refusé plutôt que fait sur une partie des données. Réduisez l'intervalle de dates.`;
}
