import React from 'react';
import { PageHeader, Panel, Badge } from '../ui/primitives';

/**
 * Guide d'utilisation intégré. Même contenu que docs/USER_GUIDE.md (à garder alignés).
 * Texte statique : aucun chiffre, aucune donnée d'hôtel.
 */
const STEPS: Array<{ title: string; screen: string; body: React.ReactNode }> = [
  {
    title: '1. Alimenter les données',
    screen: 'Données & Inventaire',
    body: (
      <>
        <p>Sans données, FLOWTYM ne recommande rien : il le dit plutôt que d'inventer. Commencez par importer, dans « Import de fichiers et saisie manuelle » :</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>la liste des réservations exportée de votre PMS (Excel ou CSV), idéalement chaque jour : c'est elle qui donne le carnet et le pickup J-1, J-3, J-7 ;</li>
          <li>votre export Lighthouse (tarifs concurrents, demande marché) ;</li>
          <li>votre budget mensuel.</li>
        </ul>
        <p className="mt-2">Les colonnes sont reconnues automatiquement ; vous vérifiez l'aperçu avant d'écrire. Les colonnes de noms ou coordonnées clients sont ignorées et jamais stockées. Un import se rejoue sans doublon et s'annule depuis l'historique. En cas de panne d'une source, la saisie manuelle en tableau prend le relais (copier-coller depuis Excel accepté).</p>
      </>
    ),
  },
  {
    title: '2. Régler le moteur',
    screen: 'Paramètres & Profil → Revenue Management',
    body: (
      <>
        <p>Renseignez le tarif plancher, le tarif plafond et la variation maximale par jour, puis le formulaire guidé du moteur. Aucune valeur n'est pré-remplie : ce sont vos choix commerciaux. Tant que la configuration est incomplète, aucune recommandation n'est calculée.</p>
        <p className="mt-2">Conseil : renseignez une courbe de montée en charge (occupation attendue selon le délai avant l'arrivée). Sans elle, le moteur refuse d'interpréter une occupation basse loin de la date, par prudence.</p>
      </>
    ),
  },
  {
    title: '3. Chaque matin : le Flowboard',
    screen: 'Flowboard',
    body: <p>Le Flowboard rassemble les dates à surveiller (pickup inhabituel, écart concurrentiel, risque de sous-performance), les recommandations en attente, l'écart au budget et la fraîcheur de chaque source. Une source en retard est signalée en clair : ne décidez pas sur une donnée périmée.</p>,
  },
  {
    title: '4. Décider',
    screen: 'Décisions RM',
    body: (
      <>
        <p>Chaque proposition affiche le tarif actuel, le tarif proposé, l'écart en euros et en %, et le bouton « Pourquoi » : signaux utilisés (occupation, pickup, concurrence, événement, demande marché), leur poids, les données manquantes et la fraîcheur. Vous acceptez, modifiez ou refusez ; chaque décision est journalisée à votre nom.</p>
        <p className="mt-2"><Badge tone="warning">Important</Badge> Accepter une recommandation l'enregistre dans FLOWTYM. <strong>Rien n'est envoyé à votre PMS ni à votre channel manager</strong> : vous reportez le tarif vous-même.</p>
        <p className="mt-2">« Maintien » ne veut pas dire « rien à faire » : lisez le motif (données insuffisantes, données contradictoires, ou hiérarchie entre typologies à arbitrer).</p>
      </>
    ),
  },
  {
    title: '5. Piloter les tarifs',
    screen: 'Planning tarifaire',
    body: <p>Grille par typologie et plan tarifaire (BAR, NRF, petit-déjeuner…) jusqu'à 60 jours. Modification directe d'une cellule, modifications de masse sur une plage de dates et des jours de semaine, restrictions (séjour minimum, fermetures). Les plans dérivés se recalculent selon vos règles ; un plan hors limites est signalé, jamais corrigé en silence.</p>,
  },
  {
    title: '6. Comprendre le marché et les événements',
    screen: 'Analyse du marché · Veille Événementielle · Prévisions',
    body: <p>Un événement ne compte dans le moteur qu'une fois validé avec une source vérifiable (les liens issus d'une IA générative sont refusés). Les vacances scolaires et jours fériés viennent du calendrier officiel. Les prévisions ne descendent jamais sous ce qui est déjà réservé.</p>,
  },
];

export const UserGuideView: React.FC = () => (
  <div className="mx-auto max-w-4xl space-y-5 pb-24">
    <PageHeader eyebrow="Aide" title="Guide d'utilisation" description="Mise en route en six étapes. FLOWTYM recommande, vous décidez." />
    {STEPS.map((s) => (
      <Panel key={s.title} title={s.title} subtitle={`Écran : ${s.screen}`}>
        <div className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{s.body}</div>
      </Panel>
    ))}
    <Panel title="Ce que FLOWTYM ne fait pas (encore)">
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
        <li>Aucune connexion automatique à un PMS, à D-EDGE ou à Lighthouse n'est active : l'alimentation se fait par import, saisie ou n8n.</li>
        <li>Aucun envoi automatique de tarif.</li>
        <li>Les réglages du moteur sont des hypothèses tant qu'ils n'ont pas été calibrés sur l'historique de votre hôtel.</li>
      </ul>
    </Panel>
  </div>
);
