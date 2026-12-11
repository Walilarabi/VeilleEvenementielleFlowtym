# FLOWTYM RMS — Rapport de tests

Ce rapport ne contient que des résultats réellement exécutés. Chaque section indique la commande, l'environnement et le commit.

## 1. État de référence avant modification (11/12/2026)

Environnement : conteneur Linux, Node 22.23.5, npm 10.9.9, Bun 1.4.4. Deno indisponible.

### Socle `integration/google-ai-studio-consolidation` @ `a849c3c`

| Contrôle | Commande | Résultat |
|---|---|---|
| Installation | `npm install` | Échec local : `cdn.sheetjs.com` est bloqué par le réseau de ce conteneur. Contournement **local uniquement** (non commité) : `xlsx` 0.18.5 pour exécuter les tests. La CI GitHub, elle, installe 0.20.3 et le vérifie |
| Tests métier | `npm test` (`tsx --test src/domain/*.test.ts`) | **30/30 réussis** |
| TypeScript | `npm run lint` (`tsc --noEmit`) | **0 erreur** |
| Build | `npm run build` (Vite) | **OK**, avertissement : 2 chunks > 500 kB (`LighthouseCompetitiveIntelligenceView` 527 kB, `lighthouseAnalysisEngine` 448 kB) |
| Edge Function | `deno check supabase/functions/revenue-api/index.ts` | **Non exécuté** (Deno absent). Dernier succès connu en CI : 15/11 sur `ba67f7e` |
| Tests SQL RLS | `supabase/tests/*.sql` | **Non exécutés** : nécessitent une base Postgres/Supabase isolée, non disponible ici |

### `main` @ `b1f38ad` (dernier état Google AI Studio)

| Contrôle | Commande | Résultat |
|---|---|---|
| Installation | `npm install` | **Échec** : `ERESOLVE`, `esbuild@^0.25` en devDependency contre le peer `^0.27 \|\| ^0.28` de `vite@8.4` |
| Installation | `bun install --frozen-lockfile` | OK |
| Tests | `vitest run src/services/__tests__` | **24/24 réussis** (4 fichiers) |
| Recette tarifaire | `tsx scripts/run-tariff-tests.ts` | **13/20** : tests 01, 02, 08, 10, 11, 14, 19 en échec (`Cannot read properties of undefined (reading 'currentRateEur')`, cellule non matérialisée, recommandation absente, copie de période). Cette recette n'est appelée ni par `npm test` ni par une CI |
| Suite connecteurs/import | `runUniversalConnectorsAndImportSuite()` | **6/8** : les 2 échecs exigent le serveur Express lancé (`fetch failed`), ce n'est pas une preuve de défaut fonctionnel |
| TypeScript | `tsc --noEmit` | 0 erreur |
| Build | `vite build` | OK |

## 2. Après le lot de consolidation (branche `feat/flowtym-rms-next-generation`)

| Contrôle | Résultat |
|---|---|
| `npm test` | 30/30 réussis |
| `npm run lint` | 0 erreur |
| `npm run build` | OK |
| CI GitHub, run 48840965540 sur `1792127` | **Succès** : npm install (SheetJS 0.20.3 vérifié), `npm audit --audit-level=high`, 30 tests métier, `tsc`, `deno check` de l'Edge Function `revenue-api`, build Vite |

Aucun test n'a été supprimé ni désactivé.

## 3. Reconstruction du planning tarifaire, de la configuration tarifaire et de l'inventaire (11/12/2026)

Toutes les vérifications ci-dessous ont été exécutées localement le 11/12/2026, sur données **synthétiques** (aucune donnée hôtelière réelle). La migration n'a **pas** été appliquée au projet Supabase réel.

| Contrôle | Résultat |
|---|---|
| `npm test` | 50/50 réussis (30 existants + 20 nouveaux : règles tarifaires, assemblage de la grille, propagation des modifications) |
| `tsc --noEmit` | OK |
| `npm run build` | OK |
| Base vierge PostgreSQL 16 + les 27 migrations | Appliquées sans erreur ; la nouvelle migration rejouée une seconde fois est idempotente |
| `supabase/tests/rate_planning_rls.sql` | `RATE_PLANNING_RLS_OK` |
| Contre-test : politique de lecture remplacée par `USING (true)` | Détecté : « T3 fuite planning inter-organisation » |
| Contre-test : contrôle de cycle retiré de `save_rate_plan_rule` | Détecté : « T1 cycle non détecté » |
| Appel RPC direct (PostgREST) avec un rôle viewer | Refusé : `HOTEL_SCOPE_FORBIDDEN` |
| Appel RPC direct en anonyme | Refusé : `permission denied for function` |

### Parcours navigateur (Playwright, PostgREST 12.2.3 local, pagination serveur volontairement limitée à 100 lignes)

- Revenue manager : règles saisies dans l'UI, cycle refusé ; BAR passé à 200 en édition directe → NRF recalculé à 180, BB à 198 ; modification de masse +10 % → 120 cellules écrites, 2 ignorées (pas de base connue) ; indicateurs sur 60 jours (720 cellules, 120 Flowtym, 160 import PMS, 440 sans tarif) identiques aux comptages SQL ; inventaire à 25 refusé (« supérieur au parc physique (18) »), 16 enregistré ; lignes d'audit présentes en base. Aucune erreur console.
- Viewer : pas de bouton de modification de masse, mention « Lecture seule ».

### Défauts trouvés et corrigés pendant ces tests

- Pagination : avec un plafond serveur inférieur à la taille de page, la lecture s'arrêtait trop tôt et les tarifs Flowtym disparaissaient après une modification de masse. Corrigé (avance au nombre de lignes reçues, arrêt sur page vide).
- Panneau de cellule : état de formulaire périmé après enregistrement. Corrigé.
- Propagation en masse : un plan dérivé pouvait être recalculé par un chemin caché au lieu de la valeur explicite. Corrigé et couvert par un test.

CI GitHub verte sur `228a389` (run 48846372785) : jobs `validate` et `sql-migrations` réussis, le log affiche `RATE_PLANNING_RLS_OK`.

Non vérifié : comportement sur le projet Supabase réel, données réelles.
