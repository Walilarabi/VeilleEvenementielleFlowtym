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
