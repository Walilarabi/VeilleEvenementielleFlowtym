# Import de fichiers et saisie manuelle (phase 10, modes 3 et 4)

État au 11/12/2026. Écran : **Données & Inventaire → Import de fichiers et saisie manuelle**.

Ce mode est aujourd'hui **le seul canal réaliste** pour alimenter le RMS en données réelles : les API Lighthouse (usage commercial soumis à accord écrit), D-EDGE (partenariat obligatoire) et des PMS français (Topsys, Medialog, THAÏS…) ne sont pas accessibles sans accord (voir `LIGHTHOUSE_INTEGRATION.md`, `DEDGE_INTEGRATION.md`, `PMS_INTEGRATION_MATRIX.md`).

## 1. Ce qui est livré, et ce qui ne l'est pas

| Exigence (section 13 du brief) | État | Où |
|---|---|---|
| Import Excel (xlsx/xls/xlsm/ods), CSV/TSV, JSON | Fait | `src/domain/ingestion/tabularReader.ts` |
| Détection et mapping des colonnes | Fait (intitulé + contenu) | `columnMapping.ts` |
| Aperçu, validation avant écriture | Fait : rien n'est écrit avant l'étape « Contrôle » | `importPreview.ts`, `FileImportWizard.tsx` |
| Doublons | Fait : dans le fichier (ignorés) et en base (contraintes uniques, réimport sans effet) | |
| Incohérences | Fait : voir §4 | |
| Modèles d'import réutilisables | Fait : enregistrés par hôtel, réappliqués automatiquement si les colonnes correspondent | table `ingestion_import_templates` |
| Rapport d'erreurs | Fait : CSV téléchargeable (aperçu et historique) | `issuesToCsv` |
| Annulation / correction d'un import | Fait : annulation complète d'un import (RPC auditée) ; correction = annuler puis réimporter le fichier corrigé | `revert_ingestion_job` |
| Historique des imports | Fait | `ImportHistoryPanel.tsx` |
| Exports PMS, D-EDGE | D-EDGE « BookingExport » : **format réel validé le 11/12/2026**, modèle fourni appliqué automatiquement (`REAL_EXPORTS_VALIDATION.md`). Liste des réservations Topsys : générique, format jamais vu. Topsys planning a son import dédié | `builtinTemplates.ts` |
| Exports Lighthouse | Import dédié ; format réel « tarif flex le plus bas » validé le 11/12/2026 après 3 correctifs (dates, écarts, LOS2) | `lighthouseImportService.ts` |
| Rapports reçus par e-mail | **Non** : pas de boîte de réception branchée. L'utilisateur enregistre la pièce jointe puis l'importe. L'automatisation relève de la phase n8n | |
| PDF | **Non supporté** (extraction de tableaux non fiable) | |
| Saisie manuelle : chambres disponibles, vendues, CA, tarif affiché | Fait (performance journalière, niveau hôtel) | `ManualEntryPanel.tsx` |
| Saisie manuelle : tarifs concurrents, demande marché, objectifs budgétaires | Fait | idem |
| Saisie manuelle : inventaire et tarifs par typologie / plan | Déjà dans l'onglet **Planning tarifaire** (non dupliqué ici, lien direct) | `RATE_PLANNING_REBUILD.md` |
| Saisie manuelle : pickup | Volontairement **non saisissable** : il est calculé à partir d'observations successives (saisie J puis J+1 = pickup J-1) | `KPI_DICTIONARY.md` |
| Saisie manuelle : événements | **Non** dans cette grille : l'ancien import Excel d'événements est désactivé ; les événements restent gérés par la veille événementielle | |
| Remplir une période, recopier, éditer dans le tableau | Fait : fenêtre 14 à 92 jours, Ctrl+D, recopie ligne/semaine précédente, collage depuis Excel, flèches/Entrée | |

## 2. Architecture

```
Fichier ──► tabularReader (encodage, séparateur, ligne d'en-tête)
        ──► detectSpecializedFormat (Topsys / Lighthouse → import dédié)
        ──► rankDatasets + suggestMapping (type de données, colonnes)
        ──► buildImportPreview (normalisation, contrôles, doublons)
        ──► runIngestion : job data_ingestion_jobs (running)
              └─► RPC ingest_normalized_rows par lots de 1000 (ON CONFLICT DO NOTHING)
              └─► job completed / partial / failed, anomalies dans metadata
Saisie manuelle ──► même chemin (buildImportPreview puis runIngestion), transport « manual »
```

Le code métier (`src/domain/ingestion/`) est pur et testé sans base. L'accès base est isolé dans `src/services/manualIngestionRepository.ts`. Les écritures passent par une RPC en `security invoker` : la RLS s'applique à l'utilisateur connecté, aucune clé service n'est utilisée.

## 3. Modèle de données (migration `20261211170000_manual_data_ingestion.sql`)

Additive et rejouable. **Écrite et testée en local, non appliquée** au Supabase réel : l'appliquer d'abord sur une branche Supabase ou une préproduction.

| Table | Contenu | Point clé |
|---|---|---|
| `hotel_reservation_events` | Une observation par réservation et par export | Historique conservé ; la vue `hotel_reservations_current` donne le dernier état. Une annulation reçue « en retard » reste l'état courant si elle est plus récente |
| `hotel_competitor_rate_observations` | Tarifs concurrents, toute source | `Complet` = `sold_out` sans prix ; pas de prix sans statut `available` |
| `hotel_market_demand_observations` | Indice 0–100, niveau, TO marché | |
| `hotel_budget_targets` | Objectifs jour ou mois, versionnés | Vue `hotel_budget_targets_current` = dernière version |
| `ingestion_import_templates` | Modèles de mapping par hôtel | Stocke les intitulés de colonnes, pas leurs positions |
| `hotel_reservation_snapshots`, `hotel_inventory_snapshots` (existantes) | Performance journalière | + `ingestion_job_id` et `raw_payload` ; index uniques pour les lignes « niveau hôtel » |

Règles communes : chaque ligne porte `source_system` (l'outil qui a produit la donnée : Topsys, D-EDGE, tableur…), `observed_at` (date d'extraction, pas date d'import) et `ingestion_job_id`. Le moyen de transport (fichier, saisie, n8n) est dans `data_ingestion_jobs.job_type` (`file_import:<jeu>`, `manual_entry:<jeu>`). RLS : lecture `can_access_hotel`, écriture `can_manage_hotel` (admin, revenue manager).

**Une valeur inconnue reste NULL, jamais 0.** Une cellule vide n'est pas écrite ; la grille manuelle affiche « — » et la dernière valeur connue en gris avec sa source et sa date.

## 4. Contrôles

Bloquants (import impossible) : champ obligatoire non mappé ; colonne mappée deux fois ; réservations sans statut ni statut par défaut explicite ; ni départ ni nuits ; aucune mesure ; date d'extraction dans le futur.

Ligne rejetée : date illisible, départ ≤ arrivée, disponibles > vendables, nombre ambigu (« 1,234 » en mode automatique), même numéro de réservation avec des valeurs différentes (les deux lignes sont rejetées, avec une piste « réservation multi-chambres ? »).

Avertissement (ligne importée, signalée) : surbooking, nuits incohérentes avec les dates, ADR ou TO incohérents avec CA/chambres, CA sans vente, budget chambres × ADR ≠ CA, tarif concurrent hors de ¼ à 4 × la médiane du jour.

> Limite assumée : un tarif aberrant (1990 au lieu de 199) est **importé avec avertissement**, pas rejeté. Le relevé peut être juste (événement). L'utilisateur le voit à l'étape Contrôle et dans le rapport ; s'il est faux, il annule l'import et réimporte le fichier corrigé.

## 5. Idempotence, annulation

- Empreinte du contenu normalisé (sha256, indépendante de l'ordre des lignes) : réimporter le même contenu ne réécrit rien et le dit.
- Contraintes uniques en base : un fichier qui recoupe un import précédent n'écrit que le nouveau.
- `revert_ingestion_job` supprime toutes les lignes de l'import (y compris Lighthouse et planning Topsys), passe le job en `cancelled`, garde la trace (auteur, motif, nombre de lignes) et écrit dans `hotel_settings_audit_logs`. Les typologies et plans créés par un import Topsys sont conservés. Après annulation, le même fichier peut être réimporté.

## 6. Données personnelles (RGPD)

Le RMS n'a pas besoin de l'identité des clients. Les colonnes dont l'intitulé ressemble à un nom, client, e-mail, téléphone, adresse, date de naissance, passeport, carte bancaire ou IBAN sont détectées, signalées, **jamais mappées ni stockées**, y compris dans `raw_payload`. Vérifié en test navigateur : la colonne « Nom client » du fichier d'exemple n'apparaît pas en base.

## 7. Fichiers d'exemple

`docs/examples/ingestion/EXEMPLE_SYNTHETIQUE_*` : **entièrement synthétiques**, avec anomalies volontaires. Leurs intitulés de colonnes ne prétendent pas reproduire un export réel.

## 7 bis. Modèle Excel FLOWTYM à remplir par l'hôtel (12/12/2026)

`public/modeles/FLOWTYM_modele_import_RMS.xlsx`, téléchargeable depuis l'assistant d'import (lien « Télécharger le modèle Excel FLOWTYM à remplir »). Généré par `scripts/templates/generate_flowtym_import_model.py` (openpyxl, aucune macro) ; définition des feuilles et des en-têtes : `src/domain/ingestion/flowtymModel.ts`.

| Feuille | Jeu de données | Source proposée | Remarque |
|---|---|---|---|
| Lisez-moi | — | — | Mode d'emploi + exemples. Jamais importée (`isInstructionSheet`). |
| Performance journalière | `daily_performance` | Topsys | Colonne « Contrôle » = formule d'aide, ignorée à l'import |
| Budget | `budget_targets` | Tableur interne | Le 1er du mois → objectif mensuel |
| Réservations | `reservations` | Topsys | Montants déclarés HT (`revenue_basis = net_of_tax`) |
| Tarifs concurrents | `competitor_rates` | Tableur interne | Prix affiché TTC |
| Demande marché | `market_demand` | Tableur interne | |

- Chaque feuille a un modèle d'import fourni (`builtin:flowtym_model_v1_*`) : reconnue sans mapping manuel. Colonne facultative supprimée : la détection par intitulés prend le relais (synonymes ajoutés : « CA hébergement HT », « Montant hébergement HT », « ADR HT (objectif) »…).
- L'assistant ouvre la première feuille remplie et reconnue, et réapplique le modèle quand on change de feuille. Une feuille par import.
- Validations Excel : dates 2015-2035, entiers et montants positifs, listes (statut, disponibilité, oui/non, niveau), vendues ≤ totales − hors service et départ > arrivée (avertissement, non bloquant), mois = 1er du mois.
- Exemples : uniquement dans « Lisez-moi » ; les feuilles de saisie sont vides.
- Non couvert, donc absent du modèle : inventaire et tarifs par typologie ou plan tarifaire (seul l'import dédié du planning Topsys les lit) ; réalisé historique des nuits passées (le module Rapports lit `hotel_historical_daily`, alimenté par l'import historique séparé, pas par cette feuille).
- Tests : `src/domain/flowtymImportModel.test.ts` (fuseau Paris) sur le modèle vierge, une copie remplie de valeurs synthétiques et la même copie réenregistrée par LibreOffice Calc (`src/domain/fixtures/`).

## 8. Formats réels restant à valider (action humaine)

| Source | Ce qu'il faut | Pourquoi |
|---|---|---|
| Topsys : liste des réservations (pas le planning) | Un export réel anonymisé (noms supprimés) | Vérifier intitulés, statut d'annulation, une ligne par chambre ou par réservation, HT/TTC |
| D-EDGE : export réservations | ~~Idem~~ reçu et validé le 11/12 | Reste : expliquer le carnet supérieur à la capacité ; export incluant les arrivées passées |
| Lighthouse | ~~Rien de nouveau~~ reçu et validé le 11/12 | Reste : un export par jour pour constituer l'historique |
| Budget de l'hôtel | Le fichier réel du budget annuel | Granularité (mois, jour, segment) |

Les exports réels **ne doivent pas être commités** (dépôt public). Les tester sur un environnement isolé.

## 9. Limites connues

1. Dates-heures sans fuseau dans un fichier : lues comme UTC (documenté dans `valueParsers.ts`). Pour un export Topsys en heure de Paris, décalage d'une à deux heures sur `booked_at` ; sans effet sur les dates de séjour.
2. ~~Le moteur et les KPI ne lisent pas les nouvelles tables~~ : **branchés le 11/12/2026**, voir `IMPORTED_DATA_IN_ENGINE.md`. (La performance journalière, enregistrée au niveau hôtel, n'atteignait pas non plus le moteur ; elle l'atteint désormais par un repli étiqueté « hôtel entier ».)
3. Rapprochement PMS ↔ D-EDGE d'une même réservation : seule la référence canal le permet ; aucune déduplication à l'import, elle est faite à la lecture (une seule source de référence additionnée, `IMPORTED_DATA_IN_ENGINE.md` §2).
4. Typologie ou plan inconnu : le libellé est conservé, l'identifiant reste vide ; l'aperçu ne le signale pas encore explicitement.
5. Les index uniques « niveau hôtel » ajoutés sur les snapshots existants échoueront à la migration si la base réelle contient déjà des doublons : vérifier avant d'appliquer (`select hotel_id, snapshot_date, stay_date, count(*) … having count(*) > 1`).
6. Taille : 25 Mo par fichier, 100 000 lignes par feuille, 5 000 lignes par appel RPC.

## 10. Tests

Voir `docs/TEST_REPORT.md` §5.
