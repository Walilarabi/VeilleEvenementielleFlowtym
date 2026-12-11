export type HistoricalRevenueRow = {
  stay_date: string;
  day_of_week?: number | null;
  occupancy_pct?: number | null;
  adr_net?: number | null;
  revpar?: number | null;
  source_status?: string;
};

export type HistoricalDemandSnapshot = {
  arrival_date: string;
  observation_date: string;
  days_before_arrival: number;
  source_status?: string;
};

export type ForecastBaselineName =
  | "seasonal_naive_same_month_weekday"
  | "same_weekday_last_year"
  | "seasonal_average_same_month"
  | "pickup_historical_comparable";

export type ForecastSampleSummary = {
  sampleCount: number;
  occupancyP10: number | null;
  occupancyP50: number;
  occupancyP90: number | null;
  adrP50: number | null;
  revparP50: number | null;
};

const validActual = (r: HistoricalRevenueRow) =>
  ["real","imported"].includes(r.source_status ?? "") &&
  typeof r.occupancy_pct === "number" &&
  Number.isFinite(r.occupancy_pct) &&
  r.occupancy_pct >= 0 && r.occupancy_pct <= 100;

const monthOf = (date: string) => new Date(date + "T00:00:00Z").getUTCMonth() + 1;
const weekdayOf = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0,10);
};

export function selectForecastTrainingRows(
  model: ForecastBaselineName,
  stayDate: string,
  asOfDate: string,
  horizonDays: number,
  history: HistoricalRevenueRow[],
  demandSnapshots: HistoricalDemandSnapshot[],
  actualByDate: Map<string, HistoricalRevenueRow>,
): HistoricalRevenueRow[] {
  const targetMonth = monthOf(stayDate);
  const targetWeekday = weekdayOf(stayDate);
  const training = history.filter(r => r.stay_date < asOfDate && validActual(r));

  if (model === "seasonal_naive_same_month_weekday") {
    return training.filter(r =>
      monthOf(r.stay_date) === targetMonth &&
      (r.day_of_week ?? weekdayOf(r.stay_date)) === targetWeekday
    );
  }

  if (model === "same_weekday_last_year") {
    const reference = addDays(stayDate, -365);
    const lower = addDays(reference, -7);
    const upper = addDays(reference, 7);
    return training.filter(r =>
      r.stay_date >= lower && r.stay_date <= upper &&
      (r.day_of_week ?? weekdayOf(r.stay_date)) === targetWeekday
    );
  }

  if (model === "seasonal_average_same_month") {
    return training.filter(r => monthOf(r.stay_date) === targetMonth);
  }

  const comparableByArrival = new Map<string, HistoricalRevenueRow>();
  for (const snapshot of demandSnapshots) {
    if (
      !["real","imported"].includes(snapshot.source_status ?? "") ||
      snapshot.arrival_date >= asOfDate ||
      snapshot.observation_date > asOfDate ||
      Math.abs(Number(snapshot.days_before_arrival) - horizonDays) > 2 ||
      monthOf(snapshot.arrival_date) !== targetMonth ||
      weekdayOf(snapshot.arrival_date) !== targetWeekday
    ) continue;
    const actual = actualByDate.get(snapshot.arrival_date);
    if (actual && actual.stay_date < asOfDate && validActual(actual) && !comparableByArrival.has(snapshot.arrival_date)) {
      comparableByArrival.set(snapshot.arrival_date, actual);
    }
  }
  return [...comparableByArrival.values()];
}

export function calculateMedian(values: number[]): number | null {
  if (!values.length || !values.every(Number.isFinite)) return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
}

export function calculateQuantile(values: number[], q: number): number | null {
  if (!values.length || !values.every(Number.isFinite) || q<0 || q>1) return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const position=(sorted.length-1)*q;
  const lower=Math.floor(position),upper=Math.ceil(position);
  return sorted[lower]+(sorted[upper]-sorted[lower])*(position-lower);
}

export function summarizeForecastSamples(rows: HistoricalRevenueRow[], minimumSamples=3): ForecastSampleSummary | null {
  const occupancy=rows.map(r=>Number(r.occupancy_pct)).filter(n=>Number.isFinite(n)&&n>=0&&n<=100);
  if (occupancy.length<minimumSamples) return null;
  const adr=rows.map(r=>Number(r.adr_net)).filter(n=>Number.isFinite(n)&&n>=0);
  const revpar=rows.map(r=>Number(r.revpar)).filter(n=>Number.isFinite(n)&&n>=0);
  return {
    sampleCount:occupancy.length,
    occupancyP10:occupancy.length>=3?calculateQuantile(occupancy,0.1):null,
    occupancyP50:calculateMedian(occupancy)!,
    occupancyP90:occupancy.length>=3?calculateQuantile(occupancy,0.9):null,
    adrP50:calculateMedian(adr),
    revparP50:calculateMedian(revpar),
  };
}

export function calculateForecastMetrics(actual: number[], forecast: number[]) {
  if (!actual.length || actual.length!==forecast.length || ![...actual,...forecast].every(Number.isFinite)) return null;
  const errors=actual.map((a,i)=>forecast[i]-a);
  const absoluteError=errors.reduce((s,e)=>s+Math.abs(e),0);
  const actualAbsTotal=actual.reduce((s,a)=>s+Math.abs(a),0);
  const actualTotal=actual.reduce((s,a)=>s+a,0);
  return {
    sampleCount:actual.length,
    wape:actualAbsTotal>0?absoluteError/actualAbsTotal:null,
    mae:absoluteError/actual.length,
    rmse:Math.sqrt(errors.reduce((s,e)=>s+e*e,0)/actual.length),
    biasPct:actualTotal!==0?errors.reduce((s,e)=>s+e,0)/actualTotal*100:null,
  };
}

/** Pickup net à partir des mouvements ; implémentation unique dans kpi.ts. */
export { calculateNetPickupFromMovements as calculateNetPickup } from "./kpi.ts";

export function calculateHaversineKm(lat1:number,lon1:number,lat2:number,lon2:number):number {
  const rad=(v:number)=>v*Math.PI/180;
  const dLat=rad(lat2-lat1),dLon=rad(lon2-lon1);
  const a=Math.sin(dLat/2)**2+Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLon/2)**2;
  return 6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
}

// ---------------------------------------------------------------------------
// Plancher au carnet (OTB)
// ---------------------------------------------------------------------------

/** Photo de carnet au niveau de l'hôtel (aucune typologie, aucun segment, aucun canal). */
export type HotelOnTheBooksRow = {
  stay_date: string;
  snapshot_at: string;
  rooms_otb: number | null;
  room_type_id?: string | null;
  segment?: string | null;
  channel?: string | null;
  source_system?: string | null;
};

export type OnTheBooksPoint = { roomsOtb: number; snapshotAt: string; sourceSystem: string | null };

/**
 * Dernier carnet connu par nuitée, au niveau de l'hôtel, à l'instant asOf.
 * Les photos postérieures à asOf sont ignorées (pas de fuite d'information).
 * Les lignes par typologie, segment ou canal ne sont pas additionnées ici :
 * seule une photo « hôtel entier » fait foi.
 */
export function latestHotelOnTheBooks(rows: HotelOnTheBooksRow[], asOfIso: string): Map<string, OnTheBooksPoint> {
  const asOfMs = Date.parse(asOfIso);
  const out = new Map<string, OnTheBooksPoint>();
  for (const row of rows) {
    if (row.room_type_id || row.segment || row.channel) continue;
    const rooms = Number(row.rooms_otb);
    if (row.rooms_otb === null || row.rooms_otb === undefined || !Number.isFinite(rooms) || rooms < 0) continue;
    const at = Date.parse(row.snapshot_at);
    if (!Number.isFinite(at) || at > asOfMs) continue;
    const prev = out.get(row.stay_date);
    if (!prev || Date.parse(prev.snapshotAt) < at) {
      out.set(row.stay_date, { roomsOtb: rooms, snapshotAt: new Date(at).toISOString(), sourceSystem: row.source_system ?? null });
    }
  }
  return out;
}

export type OnTheBooksFloor = {
  /** Occupation déjà acquise (%), ou null si carnet ou capacité inconnus. */
  otbOccupancyPct: number | null;
  /** Vrai si au moins un quantile a été relevé au niveau du carnet. */
  applied: boolean;
  reason: "applied" | "forecast_above_otb" | "otb_unknown" | "capacity_unknown";
};

/**
 * Une prévision d'occupation ne peut pas être inférieure à ce qui est déjà
 * réservé : chaque quantile (P10, P50, P90) est relevé au niveau de l'OTB
 * confirmé. Ce n'est pas un modèle de pickup : la prévision reste prudente
 * (elle n'ajoute pas le pickup résiduel attendu), mais elle n'est plus
 * absurde. Un carnet supérieur à la capacité (surbooking) est plafonné à 100 %.
 */
export function applyOnTheBooksFloor<T extends Pick<ForecastSampleSummary, "occupancyP10" | "occupancyP50" | "occupancyP90">>(
  summary: T,
  roomsOtb: number | null,
  capacity: number | null,
): T & { onTheBooksFloor: OnTheBooksFloor } {
  if (roomsOtb === null || !Number.isFinite(roomsOtb)) {
    return { ...summary, onTheBooksFloor: { otbOccupancyPct: null, applied: false, reason: "otb_unknown" } };
  }
  if (capacity === null || !Number.isFinite(capacity) || capacity <= 0) {
    return { ...summary, onTheBooksFloor: { otbOccupancyPct: null, applied: false, reason: "capacity_unknown" } };
  }
  const otbPct = Math.min(100, Math.round((roomsOtb / capacity) * 10000) / 100);
  const lift = (v: number | null) => (v === null ? null : Math.max(v, otbPct));
  const p50 = Math.max(summary.occupancyP50, otbPct);
  const applied = summary.occupancyP50 < otbPct ||
    (summary.occupancyP10 !== null && summary.occupancyP10 < otbPct) ||
    (summary.occupancyP90 !== null && summary.occupancyP90 < otbPct);
  return {
    ...summary,
    occupancyP10: lift(summary.occupancyP10),
    occupancyP50: p50,
    occupancyP90: lift(summary.occupancyP90),
    onTheBooksFloor: { otbOccupancyPct: otbPct, applied, reason: applied ? "applied" : "forecast_above_otb" },
  };
}
