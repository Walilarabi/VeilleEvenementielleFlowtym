/**
 * Dates Excel lues sans dérive de fuseau.
 *
 * Avec `cellDates: true`, SheetJS construit les dates en heure locale à partir d'un décalage
 * historique : à Paris, une date « 24/12/2026 » devient 23/12/2026 23:59:39 (écart de 21 s,
 * hérité du temps moyen de Paris). Lue telle quelle, chaque date d'arrivée et de séjour recule
 * d'un jour. Constaté sur l'export réel D-EDGE (BookingExport) et sur l'export Lighthouse.
 *
 * Correctif : lire le classeur sans `cellDates`, puis remplacer chaque cellule numérique au
 * format date par une CHAÎNE ISO calculée à partir de son numéro de série exact :
 *  - format sans heure : « AAAA-MM-JJ » (date civile, indépendante du fuseau) ;
 *  - format avec heure : instant UTC « …Z » de l'heure murale lue dans le fuseau de la machine
 *    (le navigateur de l'hôtel), comme le faisait la date JavaScript, sans la dérive.
 * Pas d'objet Date dans la feuille : SheetJS 0.20 réinterprète les dates à la lecture
 * (`sheet_to_json`), ce qui recréait le décalage d'un jour vu en CI.
 */
import * as XLSX from "xlsx";

/** Format numérique Excel de type date/heure (« dd/mm/yyyy », « m/d/yy h:mm »…). */
export function isDateFormat(format: string | undefined): boolean {
  if (!format || /general/i.test(format)) return false;
  const stripped = format.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(stripped) && !/[#0?]/.test(stripped.replace(/\.0+/g, ""));
}

/**
 * Composantes « heure murale » d'un numéro de série Excel, par simple arithmétique
 * (aucun fuseau). Système 1900 : le jour 60 (29/02/1900, inexistant) est conservé comme Excel.
 */
export function excelSerialParts(serial: number, date1904 = false): { y: number; m: number; d: number; seconds: number } | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  let days = Math.floor(serial);
  let seconds = Math.round((serial - days) * 86400);
  if (seconds === 86400) { days += 1; seconds = 0; }
  let baseMs: number;
  if (date1904) baseMs = Date.UTC(1904, 0, 1);
  else {
    if (days === 60) return { y: 1900, m: 2, d: 29, seconds };
    baseMs = days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  }
  const civil = new Date(baseMs + days * 86_400_000);
  return { y: civil.getUTCFullYear(), m: civil.getUTCMonth() + 1, d: civil.getUTCDate(), seconds };
}

export function readWorkbookWithExactDates(bytes: Uint8Array | ArrayBuffer): XLSX.WorkBook {
  const workbook = XLSX.read(bytes, { type: "array", cellNF: true, cellDates: false });
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    for (const address of Object.keys(sheet)) {
      if (address[0] === "!") continue;
      const cell = sheet[address] as XLSX.CellObject;
      if (cell.t !== "n" || typeof cell.v !== "number" || !isDateFormat(typeof cell.z === "string" ? cell.z : undefined)) continue;
      const parts = excelSerialParts(cell.v, date1904);
      if (!parts) continue;
      const format = String(cell.z).replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
      const hasTime = /[hs]/i.test(format) || /:m/i.test(format);
      const pad = (n: number) => String(n).padStart(2, "0");
      const text = hasTime
        ? new Date(parts.y, parts.m - 1, parts.d, 0, 0, parts.seconds).toISOString()
        : `${parts.y}-${pad(parts.m)}-${pad(parts.d)}`;
      sheet[address] = { t: "s", v: text, w: text };
    }
  }
  return workbook;
}
