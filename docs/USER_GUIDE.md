# FLOWTYM RMS — Guide d'utilisation

Ce guide reprend celui de l'application (menu « Guide d'utilisation », `src/components/help/UserGuideView.tsx`). Si les deux diffèrent, c'est l'écran qui fait foi : mettez ce fichier à jour.

FLOWTYM recommande, vous décidez. Sans données, FLOWTYM ne recommande rien : il le dit plutôt que d'inventer.

## 1. Alimenter les données

Écran : **Données & Inventaire → Import de fichiers et saisie manuelle**.

Importez :

- la liste des réservations exportée de votre PMS (Excel ou CSV), idéalement chaque jour : c'est elle qui donne le carnet et le pickup J-1, J-3, J-7 ;
- votre export Lighthouse (tarifs concurrents, demande marché) ;
- votre budget mensuel.

Les colonnes sont reconnues automatiquement ; vous vérifiez l'aperçu avant d'écrire. Les colonnes de noms ou coordonnées clients sont ignorées et jamais stockées. Un import se rejoue sans doublon et s'annule depuis l'historique. En cas de panne d'une source, la saisie manuelle en tableau prend le relais (copier-coller depuis Excel accepté). Détail technique : `MANUAL_DATA_INGESTION.md`.

## 2. Régler le moteur

Écran : **Paramètres & Profil → Revenue Management**.

Renseignez le tarif plancher, le tarif plafond et la variation maximale par jour, puis le formulaire guidé du moteur. Aucune valeur n'est pré-remplie : ce sont vos choix commerciaux. Tant que la configuration est incomplète, aucune recommandation n'est calculée.

Conseil : renseignez une courbe de montée en charge (occupation attendue selon le délai avant l'arrivée). Sans elle, le moteur refuse d'interpréter une occupation basse loin de la date, par prudence.

## 3. Chaque matin : le Flowboard

Écran : **Flowboard** (page d'accueil).

Il rassemble les dates à surveiller (pickup inhabituel, écart concurrentiel, risque de sous-performance), les recommandations en attente, l'écart au budget et la fraîcheur de chaque source. Une source en retard est signalée en clair : ne décidez pas sur une donnée périmée.

## 4. Décider

Écran : **Décisions RM**.

Chaque proposition affiche le tarif actuel, le tarif proposé, l'écart en euros et en %, et le bouton « Pourquoi » : signaux utilisés (occupation, pickup, concurrence, événement, demande marché), leur poids, les données manquantes et la fraîcheur. Vous acceptez, modifiez ou refusez ; chaque décision est journalisée à votre nom.

**Accepter une recommandation l'enregistre dans FLOWTYM. Rien n'est envoyé à votre PMS ni à votre channel manager : vous reportez le tarif vous-même.**

« Maintien » ne veut pas dire « rien à faire » : lisez le motif (données insuffisantes, données contradictoires, ou hiérarchie entre typologies à arbitrer).

## 5. Piloter les tarifs

Écran : **Planning tarifaire**.

Grille par typologie et plan tarifaire (BAR, NRF, petit-déjeuner…) jusqu'à 60 jours. Modification directe d'une cellule, modifications de masse sur une plage de dates et des jours de semaine, restrictions (séjour minimum, fermetures). Les plans dérivés se recalculent selon vos règles ; un plan hors limites est signalé, jamais corrigé en silence.

## 6. Comprendre le marché et les événements

Écrans : **Analyse du marché · Veille Événementielle · Prévisions**.

Un événement ne compte dans le moteur qu'une fois validé avec une source vérifiable (les liens issus d'une IA générative sont refusés). Les vacances scolaires et jours fériés viennent du calendrier officiel. Les prévisions ne descendent jamais sous ce qui est déjà réservé.

## Ce que FLOWTYM ne fait pas (encore)

- Aucune connexion automatique à un PMS, à D-EDGE ou à Lighthouse n'est active : l'alimentation se fait par import, saisie ou n8n.
- Aucun envoi automatique de tarif.
- Les réglages du moteur sont des hypothèses tant qu'ils n'ont pas été calibrés sur l'historique de votre hôtel.
