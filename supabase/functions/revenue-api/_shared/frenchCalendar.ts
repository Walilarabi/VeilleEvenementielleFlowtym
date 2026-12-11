/**
 * Calendrier officiel français : vacances scolaires (métropole, zones A/B/C) et jours fériés.
 *
 * Module pur, sans dépendance (Deno et navigateur) : source unique pour l'écran
 * « Vacances scolaires », la Veille événementielle et le contexte calendaire du moteur.
 *
 * Règles :
 * - Aucune année n'est extrapolée. Une année scolaire absente de OFFICIAL_SCHOOL_YEARS
 *   renvoie une liste vide : l'interface doit dire « calendrier non publié / non chargé ».
 * - Les dates sont recopiées des textes officiels (voir `source` de chaque année) et
 *   vérifiées le 11/12/2026. Convention : « fin des cours samedi X, reprise lundi Y »
 *   ⇒ période du samedi X au dimanche Y-1 inclus (les élèves sans classe le samedi
 *   partent dès le vendredi soir, ce qui compte pour l'hôtellerie : `departureEveFriday`).
 * - Toussaint, Noël et début de l'été sont communs aux trois zones (colonne unique du
 *   tableau annexé à l'arrêté).
 * - Les jours fériés sont calculés (Code du travail, art. L3133-1 ; Pâques par
 *   l'algorithme grégorien anonyme), pas saisis : aucun risque de dérive d'une année à l'autre.
 *   Alsace-Moselle (Vendredi saint, 26 décembre) en option.
 */

export type SchoolZone = "A" | "B" | "C";
export type SchoolHolidayKind = "toussaint" | "noel" | "hiver" | "printemps" | "ete";

export interface OfficialSchoolHoliday {
  schoolYear: string;
  kind: SchoolHolidayKind;
  label: string;
  zones: SchoolZone[];
  /** Premier jour sans classe (samedi de fin des cours). */
  startDate: string;
  /** Dernier jour de vacances (veille de la reprise). */
  endDate: string;
  /** true si la fin n'est pas encore fixée par un texte (rentrée suivante non publiée). */
  endDateIsEstimate: boolean;
  source: { title: string; url: string; verifiedAt: string };
}

interface SchoolYearSource { title: string; url: string; verifiedAt: string }

const SOURCE_2025_2026: SchoolYearSource = {
  title: "Ministère de l'Éducation nationale, calendrier scolaire 2025-2026 (version accessible)",
  url: "https://education.gouv.fr/media/119770/download-accessible",
  verifiedAt: "2026-12-11",
};
const SOURCE_2026_2027: SchoolYearSource = {
  title: "Ministère de l'Éducation nationale, calendrier scolaire 2026-2027",
  url: "https://education.gouv.fr/calendrier-scolaire",
  verifiedAt: "2026-12-11",
};
const SOURCE_2027_2028: SchoolYearSource = {
  title: "Arrêté du 21 juillet 2026 fixant le calendrier scolaire de l'année 2027-2028 (JORF n°0170 du 23 juillet 2026)",
  url: "https://www.legifrance.gouv.fr/jorf/id/JORFTEXT000054457294",
  verifiedAt: "2026-12-11",
};

const ALL: SchoolZone[] = ["A", "B", "C"];

function h(schoolYear: string, kind: SchoolHolidayKind, label: string, zones: SchoolZone[], startDate: string, endDate: string,
  source: SchoolYearSource, endDateIsEstimate = false): OfficialSchoolHoliday {
  return { schoolYear, kind, label, zones, startDate, endDate, endDateIsEstimate, source };
}

/** Années scolaires chargées. Ajouter une année = recopier l'arrêté, jamais décaler une année existante. */
export const OFFICIAL_SCHOOL_HOLIDAYS: OfficialSchoolHoliday[] = [
  // 2025-2026
  h("2025-2026", "toussaint", "Toussaint", ALL, "2025-10-18", "2025-11-02", SOURCE_2025_2026),
  h("2025-2026", "noel", "Noël", ALL, "2025-12-20", "2026-01-04", SOURCE_2025_2026),
  h("2025-2026", "hiver", "Hiver", ["A"], "2026-02-07", "2026-02-22", SOURCE_2025_2026),
  h("2025-2026", "hiver", "Hiver", ["B"], "2026-02-14", "2026-03-01", SOURCE_2025_2026),
  h("2025-2026", "hiver", "Hiver", ["C"], "2026-02-21", "2026-03-08", SOURCE_2025_2026),
  h("2025-2026", "printemps", "Printemps", ["A"], "2026-04-04", "2026-04-19", SOURCE_2025_2026),
  h("2025-2026", "printemps", "Printemps", ["B"], "2026-04-11", "2026-04-26", SOURCE_2025_2026),
  h("2025-2026", "printemps", "Printemps", ["C"], "2026-04-18", "2026-05-03", SOURCE_2025_2026),
  // Rentrée des élèves 2026 : mardi 1er septembre 2026 (calendrier 2026-2027).
  h("2025-2026", "ete", "Été", ALL, "2026-07-04", "2026-08-31", SOURCE_2025_2026),
  // 2026-2027
  h("2026-2027", "toussaint", "Toussaint", ALL, "2026-10-17", "2026-11-01", SOURCE_2026_2027),
  h("2026-2027", "noel", "Noël", ALL, "2026-12-19", "2027-01-03", SOURCE_2026_2027),
  h("2026-2027", "hiver", "Hiver", ["A"], "2027-02-13", "2027-02-28", SOURCE_2026_2027),
  h("2026-2027", "hiver", "Hiver", ["B"], "2027-02-20", "2027-03-07", SOURCE_2026_2027),
  h("2026-2027", "hiver", "Hiver", ["C"], "2027-02-06", "2027-02-21", SOURCE_2026_2027),
  h("2026-2027", "printemps", "Printemps", ["A"], "2027-04-10", "2027-04-25", SOURCE_2026_2027),
  h("2026-2027", "printemps", "Printemps", ["B"], "2027-04-17", "2027-05-02", SOURCE_2026_2027),
  h("2026-2027", "printemps", "Printemps", ["C"], "2027-04-03", "2027-04-18", SOURCE_2026_2027),
  // Rentrée des élèves 2027 : jeudi 2 septembre 2027 (arrêté 2027-2028).
  h("2026-2027", "ete", "Été", ALL, "2027-07-03", "2027-09-01", SOURCE_2026_2027),
  // 2027-2028
  h("2027-2028", "toussaint", "Toussaint", ALL, "2027-10-23", "2027-11-07", SOURCE_2027_2028),
  h("2027-2028", "noel", "Noël", ALL, "2027-12-18", "2028-01-02", SOURCE_2027_2028),
  h("2027-2028", "hiver", "Hiver", ["A"], "2028-02-19", "2028-03-05", SOURCE_2027_2028),
  h("2027-2028", "hiver", "Hiver", ["B"], "2028-02-05", "2028-02-20", SOURCE_2027_2028),
  h("2027-2028", "hiver", "Hiver", ["C"], "2028-02-12", "2028-02-27", SOURCE_2027_2028),
  h("2027-2028", "printemps", "Printemps", ["A"], "2028-04-22", "2028-05-08", SOURCE_2027_2028),
  h("2027-2028", "printemps", "Printemps", ["B"], "2028-04-08", "2028-04-23", SOURCE_2027_2028),
  h("2027-2028", "printemps", "Printemps", ["C"], "2028-04-15", "2028-05-01", SOURCE_2027_2028),
  // Début des vacances d'été : mardi 4 juillet 2028. Rentrée 2028 non publiée au 11/12/2026.
  h("2027-2028", "ete", "Été", ALL, "2028-07-04", "2028-08-31", SOURCE_2027_2028, true),
];

export const LOADED_SCHOOL_YEARS = [...new Set(OFFICIAL_SCHOOL_HOLIDAYS.map((p) => p.schoolYear))];

/** Zone scolaire d'une ville de métropole (académies principales ; null si inconnue : à saisir par l'hôtel). */
export function schoolZoneForCity(city: string | null | undefined): SchoolZone | null {
  if (!city) return null;
  const c = city.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const C = ["paris", "creteil", "versailles", "montpellier", "toulouse", "boulogne-billancourt", "saint-denis", "nanterre", "neuilly-sur-seine", "la defense", "levallois-perret", "issy-les-moulineaux", "roissy-en-france", "marne-la-vallee", "chessy"];
  const A = ["besancon", "bordeaux", "clermont-ferrand", "dijon", "grenoble", "limoges", "lyon", "poitiers"];
  const B = ["aix-en-provence", "marseille", "amiens", "lille", "nancy", "metz", "nantes", "nice", "caen", "rouen", "orleans", "tours", "reims", "rennes", "strasbourg"];
  if (C.includes(c)) return "C";
  if (A.includes(c)) return "A";
  if (B.includes(c)) return "B";
  return null;
}

/** Périodes officielles qui touchent l'intervalle [from, to] (dates ISO), éventuellement filtrées par zone. */
export function schoolHolidaysBetween(from: string, to: string, zone?: SchoolZone | null): OfficialSchoolHoliday[] {
  return OFFICIAL_SCHOOL_HOLIDAYS.filter((p) => p.startDate <= to && p.endDate >= from && (!zone || p.zones.includes(zone)));
}

/** Une année scolaire « AAAA-AAAA+1 » couvre du 1er septembre AAAA au 31 août AAAA+1. */
export function isSchoolCalendarLoadedFor(date: string): boolean {
  const y = Number(date.slice(0, 4));
  const schoolYear = date.slice(5) >= "09-01" ? `${y}-${y + 1}` : `${y - 1}-${y}`;
  return LOADED_SCHOOL_YEARS.includes(schoolYear);
}

/** Indique si une année civile est entièrement couverte par les calendriers chargés. */
export function isCalendarYearCovered(year: number): boolean {
  const first = `${year}-01-01`, last = `${year}-12-31`;
  const years = OFFICIAL_SCHOOL_HOLIDAYS.filter((p) => p.startDate <= last && p.endDate >= first).map((p) => p.schoolYear);
  // Une année civile chevauche deux années scolaires (N-1/N et N/N+1).
  return years.includes(`${year - 1}-${year}`) && years.includes(`${year}-${year + 1}`);
}

// ---------------------------------------------------------------------------
// Jours fériés (Code du travail, art. L3133-1)
// ---------------------------------------------------------------------------

export interface PublicHoliday { date: string; name: string; rule: "fixed" | "easter"; scope: "national" | "alsace_moselle" }

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDaysIso(date: string, days: number): string {
  const t = Date.parse(date + "T00:00:00Z") + days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Dimanche de Pâques (calendrier grégorien, algorithme anonyme de Meeus/Jones/Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const hh = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - hh - k) % 7, m = Math.floor((a + 11 * hh + 22 * l) / 451);
  const month = Math.floor((hh + l - 7 * m + 114) / 31), day = ((hh + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

export function frenchPublicHolidays(year: number, options: { alsaceMoselle?: boolean } = {}): PublicHoliday[] {
  const easter = easterSunday(year);
  const list: PublicHoliday[] = [
    { date: iso(year, 1, 1), name: "Jour de l'an", rule: "fixed", scope: "national" },
    { date: addDaysIso(easter, 1), name: "Lundi de Pâques", rule: "easter", scope: "national" },
    { date: iso(year, 5, 1), name: "Fête du Travail", rule: "fixed", scope: "national" },
    { date: iso(year, 5, 8), name: "Victoire 1945", rule: "fixed", scope: "national" },
    { date: addDaysIso(easter, 39), name: "Ascension", rule: "easter", scope: "national" },
    { date: addDaysIso(easter, 50), name: "Lundi de Pentecôte", rule: "easter", scope: "national" },
    { date: iso(year, 7, 14), name: "Fête nationale", rule: "fixed", scope: "national" },
    { date: iso(year, 8, 15), name: "Assomption", rule: "fixed", scope: "national" },
    { date: iso(year, 11, 1), name: "Toussaint", rule: "fixed", scope: "national" },
    { date: iso(year, 11, 11), name: "Armistice 1918", rule: "fixed", scope: "national" },
    { date: iso(year, 12, 25), name: "Noël", rule: "fixed", scope: "national" },
  ];
  if (options.alsaceMoselle) {
    list.push({ date: addDaysIso(easter, -2), name: "Vendredi saint", rule: "easter", scope: "alsace_moselle" });
    list.push({ date: iso(year, 12, 26), name: "Saint-Étienne", rule: "fixed", scope: "alsace_moselle" });
  }
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

export interface CalendarContext {
  publicHoliday: string | null;
  /** Veille d'un jour férié ou nuit d'un pont (vendredi après un jeudi férié, dimanche avant un lundi férié). */
  bridgeOrEve: string | null;
  schoolHolidays: { label: string; zones: SchoolZone[] }[];
  schoolCalendarLoaded: boolean;
}

/**
 * Contexte calendaire d'une nuitée (la nuit du jour `date`). Informatif : ce contexte n'a
 * aucun poids dans le score tant que son effet n'a pas été mesuré sur l'historique de l'hôtel
 * (un jour férié remplit un hôtel de loisirs et vide un hôtel d'affaires).
 */
export function calendarContextFor(date: string, zone?: SchoolZone | null): CalendarContext {
  const year = Number(date.slice(0, 4));
  const holidays = [...frenchPublicHolidays(year), ...frenchPublicHolidays(year + 1)];
  const byDate = new Map(holidays.map((p) => [p.date, p.name]));
  const next = addDaysIso(date, 1);
  const dow = new Date(date + "T00:00:00Z").getUTCDay();
  const notes: string[] = [];
  if (dow === 5 && byDate.has(addDaysIso(date, -1))) notes.push(`Pont de ${byDate.get(addDaysIso(date, -1))}`);
  if (byDate.has(next)) notes.push(`Veille de ${byDate.get(next)}`);
  const bridgeOrEve = notes.length ? notes.join(" ; ") : null;
  const school = schoolHolidaysBetween(date, date, zone ?? null).map((p) => ({ label: p.label, zones: p.zones }));
  return { publicHoliday: byDate.get(date) ?? null, bridgeOrEve, schoolHolidays: school, schoolCalendarLoaded: isSchoolCalendarLoadedFor(date) };
}
