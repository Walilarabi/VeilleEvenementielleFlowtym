/**
 * Bandeau d'environnement, visible sur tous les écrans (y compris la connexion) hors production.
 * Il dit sur quoi tourne la page : type de déploiement, branche, commit et base Supabase visée.
 * Aucune valeur n'est devinée : ce qui n'est pas connu au build est affiché comme inconnu.
 */
declare const __FLOWTYM_DEPLOY_ENV__: string;
declare const __FLOWTYM_GIT_REF__: string;
declare const __FLOWTYM_GIT_SHA__: string;

// Seul projet Supabase connu comme base réelle (supabase/config.toml).
const REAL_SUPABASE_REF = 'aliploqizujgovnlgjvg';

export function describeSupabaseTarget(url: string | undefined): { ref: string; isReal: boolean } {
  if (!url) return { ref: 'non configurée', isReal: false };
  try {
    const host = new URL(url).hostname;
    const ref = host.split('.')[0] || host;
    return { ref, isReal: ref === REAL_SUPABASE_REF };
  } catch {
    return { ref: 'URL invalide', isReal: false };
  }
}

export function EnvironmentBanner() {
  const env = typeof __FLOWTYM_DEPLOY_ENV__ === 'string' ? __FLOWTYM_DEPLOY_ENV__ : 'local';
  if (env === 'production') return null;

  const ref = typeof __FLOWTYM_GIT_REF__ === 'string' ? __FLOWTYM_GIT_REF__ : '';
  const sha = typeof __FLOWTYM_GIT_SHA__ === 'string' ? __FLOWTYM_GIT_SHA__ : '';
  const target = describeSupabaseTarget(import.meta.env.VITE_SUPABASE_URL as string | undefined);
  const synthetic = import.meta.env.VITE_DATA_MODE === 'synthetic';
  const label = env === 'preview' ? 'Préversion' : env === 'development' ? 'Développement' : 'Version locale';

  return (
    <div
      role="note"
      className={`w-full px-4 py-1.5 text-center text-[11px] font-semibold leading-snug ${
        target.isReal && !synthetic ? 'bg-red-600 text-white' : 'bg-amber-400 text-amber-950'
      }`}
    >
      {label} — pas la production
      {ref ? ` · branche ${ref}` : ''}
      {sha ? ` · commit ${sha}` : ''}
      {` · base Supabase : ${target.ref}`}
      {target.isReal ? ' (BASE RÉELLE : toute action écrit dans les données de l’hôtel)' : ' (base de test)'}
      {synthetic ? ' · DONNÉES SYNTHÉTIQUES, aucun chiffre réel' : ''}
    </div>
  );
}
