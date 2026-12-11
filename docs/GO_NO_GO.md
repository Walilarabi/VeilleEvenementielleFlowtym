# FLOWTYM RMS — Décision GO / NO GO (11/12/2026)

## Verdict

**NO GO pour la commercialisation. NO GO pour une mise en production, même en pilote, tant que les conditions A ne sont pas remplies.**

Le socle technique est sérieux et vérifiable : un seul moteur, déterministe et rejouable ; un référentiel KPI unique ; l'inconnu n'est jamais remplacé par zéro ; aucune écriture vers un PMS ; isolation multi-hôtels prouvée sur base locale ; 203 tests métier, 6 suites SQL et 25 scénarios obligatoires au vert. Mais la règle du brief est claire (« interdit de déclarer l'application commercialisable si des anomalies critiques subsistent ») et la décision doit reposer sur des preuves. Les preuves manquent là où se joue la valeur commerciale : **aucune donnée réelle d'hôtel n'a jamais traversé le produit, aucun connecteur ne dépasse « testé avec simulation », rien n'est déployé, et une limite de volume rend la génération inutilisable après quelques semaines d'imports quotidiens.**

## Anomalies bloquantes restantes

| # | Anomalie | Gravité | Preuve | Ce qui la lève |
|---|---|---|---|---|
| B1 | **Corrigée en lecture le 12/12/2026, sur données synthétiques** (`TEST_REPORT.md` §13) : le vrai plafond était 1 000 lignes sans erreur (réglage Supabase), il est levé par une fonction SQL compacte et une pagination explicite ; carnet identique à l'historique brut sur 480 000 observations. Reste : stockage en réservations × exports (≈ 1,5 s par appel à 275 000 observations parcourues, linéaire), migration `20261212090000` non appliquée, rien de mesuré sur Supabase. Texte d'origine : **Plafond de volume** : la génération lit tout l'historique des observations de réservations et refuse au-delà de 10 000 lignes (HTTP 413). Estimation (non mesurée sur données réelles) : avec un export quotidien qui reliste toutes les réservations à venir, un hôtel de 45 chambres à 75 % d'occupation compte environ 1 400 réservations sur 90 jours, chacune vue dans autant d'exports que son délai de réservation (≈ 25 jours) : environ 35 000 lignes, le plafond est franchi en 2 à 4 semaines | Bloquante pour l'usage quotidien | `supabase/functions/revenue-api/index.ts` (`IMPORTED_SOURCE_LIMIT`, `loadReservationEvents` sans borne sur `observed_at`) ; `RMS_ARCHITECTURE.md` §7 | Matérialiser le carnet par export à l'import et ne relire que la fenêtre de pickup ; test de charge sur 90 jours d'exports au volume réel |
| B2 | **Base réelle non vérifiée** : le journal des décisions n'a jamais eu de RLS dans les migrations ; la base réelle est probablement protégée, sans preuve | Critique si présente | `SECURITY_AUDIT.md` §1 | `scripts/security/live_security_check.sql` exécuté par Wali, résultat vide |
| B3 | **Jamais testé sur données réelles** : moteur, KPI, import, réconciliation | Bloquante | Base réelle : 0 réservation, 0 historique (15/11). 11/12 : premiers exports réels D-EDGE et Lighthouse lus en local, 5 défauts réels corrigés, mais aucune nuit passée et carnet D-EDGE supérieur à la capacité (`REAL_EXPORTS_VALIDATION.md`) ; aucun export Topsys | Une saison réelle importée, formats validés |
| B4 | **Moteur non calibré** : poids, seuils et échelles sont des hypothèses ; sur le jeu synthétique, 16 hausses sur 73 tombent sur une nuitée finie ≥ 85 % (les 73 finissent toutes au-dessus de 70 %) | Bloquante pour vendre une « intelligence tarifaire » | `RECOMMENDATION_ENGINE.md` §7 ; `npx tsx scripts/backtest.ts --synthetic` | Backtest réel, comparaison à des stratégies naïves |
| B5 | **Rien n'est déployé** : 6 migrations non appliquées, Edge Function de la branche jamais exécutée sur Supabase | Bloquante | `DEPLOYMENT_GUIDE.md` | Déploiement complet en préproduction et parcours E2E |
| B6 | **Clé Google Maps dans l'historique public** | Haute | `GOOGLE_AI_STUDIO_RECOVERY.md` | Clé régénérée et restreinte |
| B7 | **Aucun connecteur au-delà de « simulé »**, page Connectivité (phase 9) non construite | Bloquante pour la promesse de connectivité | Registre `connectivity/registry.ts` (test : rien au-delà de « simulé ») | Au moins une source validée en réel (import de fichier compte) ; écran de santé des connexions |

## Conditions

**A. Pour un pilote en préproduction sur Folkestone Opéra (quelques semaines de travail, dont une large part côté Wali)**

1. B2 levée (script exécuté, correctif minimal si besoin) et B6 levée.
2. Les 6 migrations appliquées sur une branche Supabase ou une préproduction, dans l'ordre de `DEPLOYMENT_GUIDE.md` §3, Edge Function déployée, preview Vercel branchée dessus.
3. Exports anonymisés reçus (réservations Topsys, D-EDGE, budget) et importés sans anomalie non expliquée.
4. Parcours bout en bout avec deux comptes et deux hôtels : import → génération → décision → annulation d'import ; aucun accès croisé.
5. B1 corrigée, ou horizon de génération limité et documenté pendant le pilote.

**B. Pour la commercialisation**

1. Toutes les conditions A.
2. Backtest sur au moins une saison réelle : précision des hausses et des baisses supérieure à deux stratégies naïves (« maintien » et « médiane concurrente ») sur les mêmes nuitées ; WAPE et biais de prévision publiés ; courbe de montée en charge calibrée sur l'historique.
3. Pilote d'au moins 4 semaines avec un revenue manager : taux d'acceptation, motifs de refus, zéro anomalie bloquante ouverte.
4. Au moins un connecteur « validé avec données réelles » (import de fichier PMS en premier ; Apaleo si le Topsys du pilote est « My apaleo ») et la page Connectivité branchée sur le Hub.
5. Sécurité : `20261211230000` appliquée, protection des mots de passe compromis activée, CSP, sauvegardes vérifiées par une restauration de test, droits par hôtel si la cible inclut des groupes.
6. Accords écrits Lighthouse (affichage) et D-EDGE (partenariat) si leurs données sont mises en avant commercialement.

## Évaluation des critères d'excellence (section 25)

Aucune note n'est attribuée sans mesure. Quand la mesure n'existe pas, c'est écrit.

| Dimension | Objectif | Mesure disponible | Atteint ? |
|---|---|---|---|
| Design et identité visuelle | 95/100 | Captures avant/après (12 écrans, synthétique), 0 débordement horizontal à 1440/1280/390 px. Aucune revue design indépendante, aucun test utilisateur | **Non mesurable** ; non démontré |
| Expérience utilisateur | 95/100 | Fonctions du brief manquantes : vues sauvegardées, colonnes personnalisables, comparaison de périodes, horizon > 60 jours dans le planning, vue mobile de Décisions RM. Aucun test utilisateur | **Non atteint** |
| Pertinence métier | 95/100 | Aucune validation par un revenue manager sur données réelles | **Non mesurable** |
| Fiabilité des calculs | 100 % des cas de référence | 203/203 tests métier, dont formules KPI et J-1/J-3/J-7 ; 6/6 suites SQL. Cas de référence **synthétiques** uniquement | **Atteint sur synthétique**, non démontré sur réel |
| Moteur de recommandation | 95/100 | Backtest synthétique : hausses justes 16/73 (21,9 %), baisses justes 40/45 (88,9 %), 2 fortes demandes manquées, 0 inversion de sens. Test en partie circulaire. Aucun backtest réel | **Non atteint** |
| Explicabilité | 95/100 | Chaque proposition porte tarif actuel, proposé, écart €/%, contribution de chaque signal (somme = score, testé), données manquantes, fraîcheur, garde-fous. Manquent : scénarios alternatifs et impact CA estimé (refusés faute d'élasticité calibrée) | **Partiel** |
| Architecture de connectivité | 95/100 | Hub Ports & Adapters, modèle canonique, API v1 OpenAPI validée, tests de contrat. 0 connecteur au-delà de « simulé » | **Architecture prête, connectivité non prouvée** |
| Continuité de service | 95/100 | Scénarios 10 à 13, 18, 21 au vert (synthétique) : source périmée signalée, dernière valeur valide conservée, saisie manuelle prioritaire sur un export périmé. Aucune panne réelle simulée sur un environnement déployé | **Atteint sur synthétique** |
| Sécurité | Aucune vulnérabilité critique connue non traitée | Branche : traitée. Base réelle : non vérifiée (B2). Clé Maps exposée (B6) | **Non atteint** tant que B2 et B6 restent ouvertes |
| Isolation multi-hôtels | 100 % des scénarios | 287 contrôles de lecture, écritures croisées, `anon`, rôle `integration` : 100 % au vert sur PostgreSQL local ; non exécuté sur la base réelle | **Atteint en local** |
| Stabilité | Aucune anomalie bloquante connue | B1 connue | **Non atteint** |
| Documentation | 95/100 | Les 18 documents demandés existent (dont `RMS_ARCHITECTURE`, `DEPLOYMENT_GUIDE`, `ROLLBACK_PLAN`, ce document) + guide utilisateur dans l'application. Procédures de déploiement et de retour arrière jamais exercées | **Complète sur le papier**, non éprouvée |
| Préparation commerciale | GO justifié par des preuves | Voir ci-dessus | **NO GO** |
