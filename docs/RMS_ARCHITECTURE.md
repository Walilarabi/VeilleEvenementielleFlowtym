# FLOWTYM RMS — Architecture technique (état au 11/12/2026)

Branche : `feat/flowtym-rms-next-generation`. Ce document décrit ce qui existe dans le code, pas une cible. Les détails par domaine sont dans les documents cités ; ils ne sont pas recopiés ici.

## 1. Vue d'ensemble

```
Navigateur (SPA React 19 + Vite, hébergée sur Vercel)
   │  supabase-js : session Supabase Auth (JWT utilisateur), lectures/écritures PostgREST sous RLS
   │  fetch : Edge Function revenue-api (JWT obligatoire)
   ▼
Supabase
   ├─ Auth (e-mail + mot de passe)
   ├─ PostgreSQL 15+ : schéma public (RLS sur chaque table), schéma flowtym_private (fonctions de contrôle d'accès)
   │     écritures sensibles uniquement par RPC versionnées et auditées (décisions, planning, ingestion, publication d'événements)
   └─ Edge Function revenue-api (Deno) : moteur, KPI, prévisions, API d'intégration /v1
         n'utilise que le client de l'appelant (pas de clé service_role) → la RLS s'applique à chaque requête
   ▲
n8n (hors FLOWTYM, chez l'hôtel ou l'intégrateur) → API /v1 avec un compte de rôle `integration`
```

Aucun composant ne pousse de tarif vers un PMS ou un channel manager. Le serveur Express `server.ts` hérité de `main` n'est pas servi par Vercel (SPA statique) et ne fait pas partie de l'architecture cible (`SECURITY_AUDIT.md` §8).

## 2. Frontend (`src/`)

| Couche | Emplacement | Rôle |
|---|---|---|
| Écrans | `src/components/<domaine>/` | 12 écrans du menu + guide d'utilisation (`help/UserGuideView.tsx`), chargés à la demande (`React.lazy`) |
| Primitives UI | `src/components/ui/primitives.tsx` | Panneaux, tuiles KPI, badges, états vides et squelettes partagés |
| Domaine pur | `src/domain/` | Règles testées sans réseau : grille du planning, règles tarifaires, cockpit, libellés du moteur, ingestion de fichiers, calendrier officiel. Réexporte les modules partagés de l'Edge Function (jamais de seconde formule) |
| Accès aux données | `src/services/` | Lectures/écritures Supabase par domaine (`ratePlanningRepository`, `manualIngestionRepository`, …) |

Pas de gestionnaire d'état global : état local par écran, rechargement explicite après écriture. Variables d'environnement : `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_GOOGLE_MAPS_API_KEY` (clé à restreindre par référent HTTP).

## 3. Backend

### 3.1 Edge Function `revenue-api` (`supabase/functions/revenue-api/`)

`verify_jwt = true` (`supabase/config.toml`) et `withSupabase({ auth: "user" })`. Modules partagés dans `_shared/`, importés tels quels par le frontend et les tests Node :

| Module | Rôle | Document |
|---|---|---|
| `kpi.ts` | Référentiel unique des indicateurs (ADR, RevPAR, TO, pickup brut/net, J-1/J-3/J-7 par photos horodatées) | `KPI_DICTIONARY.md` |
| `pricingEngine.ts` | Moteur pur et rejouable `pricing_v3_4_room_type` | `RECOMMENDATION_ENGINE.md` |
| `importedData.ts` | Choix de la source de référence, carnet reconstruit des réservations, dédoublonnage PMS/D-EDGE, budget, réalisé | `IMPORTED_DATA_IN_ENGINE.md` |
| `eventSignal.ts`, calendrier officiel | Signal événement, vacances et jours fériés FR | `EVENT_INTELLIGENCE.md` |
| `connectivity/` | Connectivity Hub : modèle canonique, registre, priorité des sources, réconciliation, état des flux, API v1, adaptateur Apaleo (simulé) | `CONNECTIVITY_ARCHITECTURE.md`, `API_REFERENCE.md` |

Contraintes de la plateforme : 2 s de temps CPU et 256 Mo par worker (https://supabase.com/docs/guides/functions/limits, consulté le 11/12/2026). Mesures au §6.

### 3.2 Base de données (`supabase/migrations/`, 32 fichiers)

- 26 migrations du socle (13 et 15/11/2026), dont 24 constatées appliquées sur la base réelle le 15/11 (liste exacte à confirmer, voir `DEPLOYMENT_GUIDE.md` §2).
- 6 migrations du 11/12/2026, **aucune appliquée** : planning (`120000`), reproposition après décision (`150000`), ingestion manuelle (`170000`), expiration des propositions remplacées (`190000`), publication d'événements (`213000`), durcissement sécurité et rôle `integration` (`230000`).
- Isolation : chaque table métier porte `organization_id` et `hotel_id` ; lecture par `flowtym_private.can_access_hotel`, écriture par `can_manage_hotel` ou par RPC. Rôles : `super_admin`, `admin`, `revenue_manager`, `analyst`, `viewer`, `integration`. Preuve : `supabase/tests/multi_hotel_isolation.sql` (`SECURITY_AUDIT.md`).
- Toutes les migrations sont additives et idempotentes (rejouées deux fois en CI locale sans erreur).

## 4. Flux de données

1. **Entrée** : import de fichiers et saisie manuelle (UI), imports dédiés Lighthouse et planning Topsys, API `/v1` (n8n, scripts). Tout passe par `data_ingestion_jobs` (historique, annulation, limitation de débit) et la RPC `ingest_normalized_rows`. Les colonnes de données personnelles sont refusées.
2. **Stockage** : observations horodatées, jamais écrasées (`hotel_reservation_events`, `hotel_rate_plan_observations`, `hotel_reservation_snapshots`, `hotel_competitor_rate_observations`…). L'inconnu reste `NULL`.
3. **Calcul** : à la demande, dans l'Edge Function (génération de recommandations, `performance-summary`, prévisions baseline). Pas de tâche planifiée.
4. **Décision** : `daily_rate_intelligence` (propositions) → RPC `record_rm_decision` (seul chemin d'écriture d'une décision depuis `230000`) → `rm_decision_audit_logs`.
5. **Sortie** : aucune vers un système tiers.

## 5. Qualité et CI

`.github/workflows/revenue-backend-ci.yml`, sur la branche de travail et les PR : `npm audit --audit-level=high`, tests métier Node (`npm test`), `tsc`, `deno check` de l'Edge Function, build Vite ; job `sql-migrations` : PostgreSQL 16 jetable, fondation + toutes les migrations, 6 suites SQL. La CI ne déploie rien.

## 6. Performance mesurée (synthétique, conteneur Linux, 11/12/2026)

Commandes : `npx tsx scripts/perf/computeBench.ts`, `node scripts/perf/planningGridBench.mjs`. Détail : `TEST_REPORT.md` §12.

| Mesure | Résultat |
|---|---|
| Moteur, 365 nuits × 8 typologies × 15 concurrents | 82 ms |
| Carnet reconstruit, 8 000 réservations × 30 exports | 589 ms (2 551 ms avant le correctif du 11/12) |
| Planning : rendu de 365 nuits × 10 typologies × 4 plans (14 600 cellules) | 398 ms jusqu'au premier affichage, 52 893 nœuds DOM |
| JS initial | 302 kB (92,7 kB gzip) + CSS 155 kB (21 kB gzip) ; plus gros morceau différé 445 kB (module d'analyse Lighthouse, inclut SheetJS) |

## 7. Limites d'architecture connues

1. **Volume des réservations** (mis à jour le 12/12/2026) : la lecture est corrigée (fonction `reservation_events_engine_window`, migration `20261212090000`, et pagination explicite partout, `TEST_REPORT.md` §13) ; le stockage, lui, croît toujours en réservations × exports, ce qui coûte ≈ 0,85 s pour 154 000 observations parcourues en local et croît linéairement. Texte d'origine, désormais dépassé pour la lecture : chaque export est conservé ligne par ligne (`unique (hotel_id, source_system, reservation_key, observed_at)`). La génération lit tout l'historique des observations des séjours de la période et refuse au-delà de 10 000 lignes (HTTP 413). Estimation (non mesurée sur données réelles) : avec un export quotidien qui reliste toutes les réservations à venir, un hôtel de 45 chambres franchit ce plafond en 2 à 4 semaines sur un horizon de 90 jours (≈ 1 400 réservations × ≈ 25 exports chacune). Correctif recommandé : matérialiser le carnet par export à l'import (`hotel_reservation_snapshots`, que le moteur lit déjà) et ne relire que les exports de la fenêtre de pickup. Bloquant pour un usage quotidien.
2. **Planning** : toutes les observations PMS de la période sont chargées, pas seulement la dernière par cellule ; horizon limité à 60 jours dans l'interface (le rendu de 365 jours est mesuré, le chargement non).
3. **Droits** : les rôles RM et admin portent sur toute l'organisation (pas de revenue manager limité à certains hôtels d'un groupe).
4. **Pas de traitement asynchrone** : génération synchrone dans la requête ; pas de file ni de planification côté FLOWTYM (n8n joue ce rôle).
