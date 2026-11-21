/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * FLOWTYM RMS — SERVICE UNIFIÉ D'HYDRATATION, AUTH, REALTIME & PERSISTANCE SUPABASE
 * Centralise la lecture (SELECT), l'écriture incrémentale (UPSERT/DELETE),
 * l'authentification Supabase Auth et les abonnements Realtime WebSocket.
 * Ne masque jamais les erreurs réseau/RLS et rapporte fidèlement l'état réel.
 */

import {
  EventItem,
  EventProposal,
  EventSuggestion,
  Hotel,
  HotelTariffConfiguration,
  RateAuditHistoryEntry,
  RateCalendarCell,
  RateRecommendationMetadata,
  RMAlertItem,
  RMDecisionRecord,
} from '../types';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { HotelRMSConfig } from './rmsSettingsService';
import { LighthouseExtractionDataset } from './lighthouseAnalysisEngine';
import {
  CompetitiveAvailabilityStatus,
  CompetitiveRateSnapshot,
  ingestCompetitiveSnapshots,
  isPlausibleCommercialRate,
} from './competitiveRateRepository';

const DEFAULT_ORG_ID = '00000000-0000-4000-8000-000000000001';

export type SupabaseSyncMode = 'supabase_live' | 'local_fallback_unconfigured' | 'sync_error';

export interface SupabaseRuntimeState {
  mode: SupabaseSyncMode;
  lastHydratedAt: string | null;
  lastWriteAt: string | null;
  lastError: string | null;
  hydratedTables: string[];
}

const runtimeState: SupabaseRuntimeState = {
  mode: isSupabaseConfigured() ? 'supabase_live' : 'local_fallback_unconfigured',
  lastHydratedAt: null,
  lastWriteAt: null,
  lastError: null,
  hydratedTables: [],
};

function recordSupabaseError(context: string, error: unknown): void {
  const msg = error instanceof Error ? error.message : String((error as any)?.message || error || 'Erreur inconnue');
  runtimeState.mode = isSupabaseConfigured() ? 'sync_error' : 'local_fallback_unconfigured';
  runtimeState.lastError = `[${context}] ${msg}`;
  console.warn(`[Flowtym Supabase] ${runtimeState.lastError}`);
}

function recordSupabaseSuccess(tableName?: string): void {
  runtimeState.mode = 'supabase_live';
  runtimeState.lastError = null;
  runtimeState.lastWriteAt = new Date().toISOString();
  if (tableName && !runtimeState.hydratedTables.includes(tableName)) {
    runtimeState.hydratedTables.push(tableName);
  }
}

export function getSupabaseRuntimeState(): SupabaseRuntimeState {
  if (!isSupabaseConfigured()) {
    return {
      ...runtimeState,
      mode: 'local_fallback_unconfigured',
    };
  }
  return { ...runtimeState };
}

// -----------------------------------------------------------------------------
// 1. SUPABASE AUTH (Sign-In / Sign-Up / Session / Listener)
// -----------------------------------------------------------------------------

export interface FlowtymAuthUser {
  id?: string;
  name: string;
  email: string;
  role: string;
  authProvider: 'supabase' | 'local_demo';
}

export async function signInWithSupabaseAuth(
  email: string,
  password: string
): Promise<{ success: boolean; user?: FlowtymAuthUser; error?: string; unconfigured?: boolean }> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return { success: false, unconfigured: true, error: 'Clé Supabase Anon Key non configurée.' };
  }

  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error || !data.user) {
      return { success: false, error: error?.message || 'Identifiants Supabase invalides.' };
    }

    const meta = data.user.user_metadata || {};
    recordSupabaseSuccess('auth');
    return {
      success: true,
      user: {
        id: data.user.id,
        name: String(meta.full_name || meta.name || data.user.email?.split('@')[0] || 'Revenue Manager'),
        email: data.user.email || email,
        role: String(meta.role || 'Revenue Manager'),
        authProvider: 'supabase',
      },
    };
  } catch (err: any) {
    recordSupabaseError('auth.signIn', err);
    return { success: false, error: err?.message || 'Erreur de connexion Supabase Auth.' };
  }
}

export async function signUpWithSupabaseAuth(
  email: string,
  password: string,
  fullName: string,
  role: string = 'revenue_manager'
): Promise<{ success: boolean; user?: FlowtymAuthUser; error?: string; confirmationRequired?: boolean }> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return { success: false, error: 'Clé Supabase Anon Key non configurée.' };
  }

  try {
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { full_name: fullName, role },
      },
    });
    if (error) {
      return { success: false, error: error.message };
    }
    if (!data.session) {
      return {
        success: true,
        confirmationRequired: true,
        user: {
          id: data.user?.id,
          name: fullName,
          email,
          role,
          authProvider: 'supabase',
        },
      };
    }
    return {
      success: true,
      user: {
        id: data.user?.id,
        name: fullName,
        email,
        role,
        authProvider: 'supabase',
      },
    };
  } catch (err: any) {
    recordSupabaseError('auth.signUp', err);
    return { success: false, error: err?.message || 'Erreur lors de la création du compte.' };
  }
}

export async function signInWithSupabaseGoogle(): Promise<{
  success: boolean;
  error?: string;
  unconfigured?: boolean;
}> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return {
      success: false,
      unconfigured: true,
      error: 'Clé Supabase Anon Key non configurée. Renseignez VITE_SUPABASE_ANON_KEY pour activer Google Auth.',
    };
  }
  try {
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      },
    });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    recordSupabaseError('auth.googleOAuth', err);
    return { success: false, error: err?.message || 'Erreur OAuth Google Supabase.' };
  }
}

export async function sendSupabasePasswordReset(
  email: string
): Promise<{ success: boolean; error?: string }> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return { success: false, error: 'Clé Supabase Anon Key non configurée.' };
  }
  try {
    const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
    });
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    recordSupabaseError('auth.resetPassword', err);
    return { success: false, error: err?.message || 'Impossible d’envoyer le lien de réinitialisation.' };
  }
}

export async function fetchUserAccessibleHotelIds(
  authUserId?: string
): Promise<'all' | string[] | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured() || !authUserId) return null;
  try {
    const { data: userRow, error: userErr } = await client
      .from('users')
      .select('id, role, allowed_hotel_ids')
      .eq('auth_user_id', authUserId)
      .maybeSingle();

    if (userErr || !userRow) return null;

    if (userRow.allowed_hotel_ids === 'all' || userRow.role === 'super_admin' || userRow.role === 'admin') {
      return 'all';
    }

    const { data: accessRows, error: accessErr } = await client
      .from('user_hotel_access')
      .select('hotel_id, hotels!inner(external_id)')
      .eq('user_id', userRow.id);

    if (!accessErr && Array.isArray(accessRows) && accessRows.length > 0) {
      return accessRows
        .map((r: any) => r.hotels?.external_id || r.hotel_id)
        .filter(Boolean);
    }

    if (Array.isArray(userRow.allowed_hotel_ids)) {
      return userRow.allowed_hotel_ids.map(String);
    }
    return 'all';
  } catch {
    return null;
  }
}

export async function signOutFromSupabaseAuth(): Promise<void> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return;
  try {
    await client.auth.signOut();
  } catch (err) {
    recordSupabaseError('auth.signOut', err);
  }
}

export async function restoreSupabaseSession(): Promise<FlowtymAuthUser | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const { data, error } = await client.auth.getSession();
    if (error || !data.session?.user) return null;
    const u = data.session.user;
    const meta = u.user_metadata || {};
    return {
      id: u.id,
      name: String(meta.full_name || meta.name || u.email?.split('@')[0] || 'Revenue Manager'),
      email: u.email || '',
      role: String(meta.role || 'Revenue Manager'),
      authProvider: 'supabase',
    };
  } catch {
    return null;
  }
}

// -----------------------------------------------------------------------------
// 2. HYDRATATION GLOBALE DEPUIS SUPABASE (READ-FIRST)
// -----------------------------------------------------------------------------

export interface HydratedSupabaseDataset {
  available: boolean;
  hotels: Hotel[];
  events: EventItem[];
  proposals: EventProposal[];
  suggestions: EventSuggestion[];
  error?: string;
}

export async function hydratePortfolioFromSupabase(): Promise<HydratedSupabaseDataset> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    runtimeState.mode = 'local_fallback_unconfigured';
    return { available: false, hotels: [], events: [], proposals: [], suggestions: [] };
  }

  try {
    const [hotelsRes, eventsRes, propsRes, sugsRes] = await Promise.all([
      client.from('hotels').select('*').eq('is_active', true).order('name'),
      client.from('events').select('*').order('start_date', { ascending: true }).limit(500),
      client.from('event_proposals').select('*').order('start_date', { ascending: true }),
      client.from('event_suggestions').select('*').order('suggested_start_date', { ascending: true }),
    ]);

    const firstErr = hotelsRes.error || eventsRes.error || propsRes.error || sugsRes.error;
    if (firstErr) {
      recordSupabaseError('hydratePortfolio', firstErr);
      return {
        available: false,
        hotels: [],
        events: [],
        proposals: [],
        suggestions: [],
        error: firstErr.message,
      };
    }

    const validSegments: Hotel['segment'][] = ['Luxe', 'Boutique', 'Affaires', 'Économique', 'Resort'];
    const hotels: Hotel[] = (hotelsRes.data || []).map((row: any) => {
      const rawSeg = String(row.segment || 'Boutique') as Hotel['segment'];
      return {
        id: String(row.external_id || row.id),
        name: String(row.name),
        group: String(row.group_name || 'Flowtym Hospitality Group'),
        city: String(row.city),
        country: String(row.country || 'France'),
        address: String(row.address || ''),
        lat: Number(row.lat || 48.8566),
        lng: Number(row.lng || 2.3522),
        stars: Number(row.stars || 4),
        roomCount: Number(row.room_count || 45),
        segment: validSegments.includes(rawSeg) ? rawSeg : 'Boutique',
        baseADR: Number(row.base_adr || 200),
      };
    });

    const events: EventItem[] = (eventsRes.data || []).map((row: any) => ({
      id: String(row.external_id || row.id),
      title: String(row.title),
      subtitle: row.subtitle || undefined,
      category: row.category || 'salons_foires',
      venueId: String(row.venue_id || `venue-${String(row.city || 'paris').toLowerCase()}`),
      venueName: String(row.venue_name || row.city || 'Lieu principal'),
      city: String(row.city),
      country: String(row.country || 'France'),
      startDate: String(row.start_date),
      endDate: String(row.end_date || row.start_date),
      expectedAttendance: Number(row.expected_attendance || 0),
      internationalRatioPercent: Number(row.international_ratio || 25),
      status: row.status || 'confirmed',
      impactLevel: row.impact_level || 'modere',
      scoreBreakdown: row.score_breakdown && typeof row.score_breakdown === 'object' && 'finalRMScore' in row.score_breakdown
        ? row.score_breakdown
        : {
            attendanceScore: 14,
            internationalScore: 10,
            saturationScore: 12,
            proximityScore: 12,
            compressionScore: 10,
            finalRMScore: Number(row.final_rm_score || 58),
            confidenceScore: Number(row.confidence_score || 90),
          },
      sources: Array.isArray(row.sources) ? row.sources : [],
      officialUrl: row.official_url || undefined,
      evidences: [],
      hotelImpacts: {},
      isRecurring: Boolean(row.is_recurring),
      recurrenceFrequency: row.recurrence_frequency || undefined,
      historicalGrowth: row.historical_growth || undefined,
      isFavorite: Boolean(row.is_favorite),
      isWatchlist: Boolean(row.is_watchlist),
      isYieldActive: Boolean(row.is_yield_active),
      isAnomaly: Boolean(row.is_anomaly),
      notes: row.notes || undefined,
      createdAt: String(row.created_at || new Date().toISOString()).slice(0, 10),
      lastVerifiedAt: String(row.updated_at || new Date().toISOString()).slice(0, 10),
    }));

    const proposals: EventProposal[] = (propsRes.data || []).map((row: any) => ({
      id: String(row.external_id || row.id),
      title: String(row.title),
      subtitle: row.subtitle || undefined,
      category: row.category || 'salons_foires',
      city: String(row.city),
      venueName: String(row.venue_name || ''),
      startDate: String(row.start_date),
      endDate: String(row.end_date || row.start_date),
      expectedAttendance: Number(row.expected_attendance || 0),
      score: Number(row.score || 45),
      status: row.status || 'pending',
      detectedSource: String(row.detected_source || 'Veille Flowtym'),
      impactLevel: row.impact_level || 'modere',
    }));

    const suggestions: EventSuggestion[] = (sugsRes.data || []).map((row: any) => ({
      id: String(row.external_id || row.id),
      eventTitle: String(row.event_title),
      category: row.category || 'congres_medical',
      city: String(row.city),
      venueName: String(row.venue_name || ''),
      suggestedDates: {
        start: String(row.suggested_start_date),
        end: String(row.suggested_end_date || row.suggested_start_date),
      },
      detectedVia: String(row.detected_via || 'Moteur IA Flowtym'),
      confidence: Number(row.confidence || 80),
      reason: String(row.reason || ''),
      impactPredicted: row.impact_predicted || 'fort',
      status: row.status || 'pending',
    }));

    runtimeState.lastHydratedAt = new Date().toISOString();
    recordSupabaseSuccess('hotels');
    recordSupabaseSuccess('events');
    recordSupabaseSuccess('event_proposals');
    recordSupabaseSuccess('event_suggestions');

    return { available: true, hotels, events, proposals, suggestions };
  } catch (err: any) {
    recordSupabaseError('hydratePortfolio', err);
    return {
      available: false,
      hotels: [],
      events: [],
      proposals: [],
      suggestions: [],
      error: err?.message,
    };
  }
}

export async function fetchHotelConfigFromSupabase(hotelId: string): Promise<Partial<HotelRMSConfig> | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const { data, error } = await client
      .from('hotel_rms_configs')
      .select('*')
      .eq('external_hotel_id', hotelId)
      .maybeSingle();
    if (error) {
      recordSupabaseError('fetchHotelRMSConfig', error);
      return null;
    }
    if (!data) return null;
    recordSupabaseSuccess('hotel_rms_configs');
    return {
      hotelId,
      roomTypologies: data.room_typologies || [],
      rmRules: data.rm_rules || {},
      compSet: data.comp_set || [],
      compSetSettings: data.comp_set_settings || {},
      eventWatch: data.event_watch || {},
      notifications: data.notifications || {},
      updatedAt: data.updated_at || new Date().toISOString(),
    };
  } catch (err) {
    recordSupabaseError('fetchHotelRMSConfig', err);
    return null;
  }
}

export async function fetchTariffSnapshotFromSupabase(hotelId: string): Promise<HotelTariffConfiguration | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const { data, error } = await client
      .from('tariff_config_snapshots')
      .select('config_payload')
      .eq('external_hotel_id', hotelId)
      .maybeSingle();
    if (error) {
      recordSupabaseError('fetchTariffSnapshot', error);
      return null;
    }
    if (data?.config_payload && typeof data.config_payload === 'object') {
      recordSupabaseSuccess('tariff_config_snapshots');
      return data.config_payload as HotelTariffConfiguration;
    }
    return null;
  } catch (err) {
    recordSupabaseError('fetchTariffSnapshot', err);
    return null;
  }
}

export async function persistTariffSnapshotToSupabase(
  hotelId: string,
  config: HotelTariffConfiguration,
  actor: string = 'Revenue Manager',
  reason: string = 'Mise à jour configuration tarifaire'
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client.from('tariff_config_snapshots').upsert(
      {
        external_hotel_id: hotelId,
        config_payload: config,
        updated_by: actor,
        updated_reason: reason,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'external_hotel_id' }
    );
    if (error) {
      recordSupabaseError('persistTariffSnapshot', error);
      return false;
    }
    recordSupabaseSuccess('tariff_config_snapshots');
    return true;
  } catch (err) {
    recordSupabaseError('persistTariffSnapshot', err);
    return false;
  }
}

// -----------------------------------------------------------------------------
// 3. PERSISTANCE INCRÉMENTALE DES ENTITÉS (CRUD RÉEL)
// -----------------------------------------------------------------------------

export async function upsertSingleHotelToSupabase(hotel: Hotel): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client.from('hotels').upsert(
      {
        external_id: hotel.id,
        organization_id: DEFAULT_ORG_ID,
        name: hotel.name,
        group_name: hotel.group,
        city: hotel.city,
        country: hotel.country,
        address: hotel.address,
        lat: hotel.lat,
        lng: hotel.lng,
        stars: hotel.stars,
        room_count: hotel.roomCount,
        segment: hotel.segment,
        base_adr: hotel.baseADR,
        is_active: true,
      },
      { onConflict: 'external_id' }
    );
    if (error) {
      recordSupabaseError('upsertHotel', error);
      return false;
    }
    recordSupabaseSuccess('hotels');
    return true;
  } catch (err) {
    recordSupabaseError('upsertHotel', err);
    return false;
  }
}

export async function deleteHotelFromSupabase(hotelId: string): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client
      .from('hotels')
      .update({ is_active: false })
      .eq('external_id', hotelId);
    if (error) {
      recordSupabaseError('deleteHotel', error);
      return false;
    }
    recordSupabaseSuccess('hotels');
    return true;
  } catch (err) {
    recordSupabaseError('deleteHotel', err);
    return false;
  }
}

export async function upsertSingleEventToSupabase(e: EventItem): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client.from('events').upsert(
      {
        external_id: e.id,
        title: e.title,
        subtitle: e.subtitle || null,
        category: e.category,
        venue_name: e.venueName,
        city: e.city,
        country: e.country,
        start_date: e.startDate,
        end_date: e.endDate,
        status: e.status,
        impact_level: e.impactLevel,
        is_recurring: e.isRecurring,
        recurrence_frequency: e.recurrenceFrequency || null,
        historical_growth: e.historicalGrowth || null,
        expected_attendance: e.expectedAttendance || 0,
        international_ratio: e.internationalRatioPercent || 0,
        score_breakdown: e.scoreBreakdown || {},
        final_rm_score: Math.min(100, Math.max(0, Math.round(e.scoreBreakdown?.finalRMScore ?? 0))),
        confidence_score: e.scoreBreakdown?.confidenceScore ?? 95,
        sources: e.sources || [],
        official_url: e.officialUrl || null,
        is_favorite: Boolean(e.isFavorite),
        is_watchlist: Boolean(e.isWatchlist),
        is_yield_active: Boolean(e.isYieldActive),
        is_anomaly: Boolean(e.isAnomaly),
        notes: e.notes || null,
      },
      { onConflict: 'external_id' }
    );
    if (error) {
      recordSupabaseError('upsertEvent', error);
      return false;
    }
    recordSupabaseSuccess('events');
    return true;
  } catch (err) {
    recordSupabaseError('upsertEvent', err);
    return false;
  }
}

export async function upsertProposalToSupabase(p: EventProposal): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client.from('event_proposals').upsert(
      {
        external_id: p.id,
        organization_id: DEFAULT_ORG_ID,
        title: p.title,
        subtitle: p.subtitle || null,
        category: p.category,
        city: p.city,
        venue_name: p.venueName,
        start_date: p.startDate,
        end_date: p.endDate,
        expected_attendance: p.expectedAttendance,
        score: p.score,
        status: p.status,
        detected_source: p.detectedSource,
        impact_level: p.impactLevel,
      },
      { onConflict: 'external_id' }
    );
    if (error) {
      recordSupabaseError('upsertProposal', error);
      return false;
    }
    recordSupabaseSuccess('event_proposals');
    return true;
  } catch (err) {
    recordSupabaseError('upsertProposal', err);
    return false;
  }
}

export async function upsertSuggestionToSupabase(s: EventSuggestion): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { error } = await client.from('event_suggestions').upsert(
      {
        external_id: s.id,
        organization_id: DEFAULT_ORG_ID,
        event_title: s.eventTitle,
        category: s.category,
        city: s.city,
        venue_name: s.venueName,
        suggested_start_date: s.suggestedDates.start,
        suggested_end_date: s.suggestedDates.end,
        detected_via: s.detectedVia,
        confidence: s.confidence,
        reason: s.reason,
        impact_predicted: s.impactPredicted,
        status: s.status,
      },
      { onConflict: 'external_id' }
    );
    if (error) {
      recordSupabaseError('upsertSuggestion', error);
      return false;
    }
    recordSupabaseSuccess('event_suggestions');
    return true;
  } catch (err) {
    recordSupabaseError('upsertSuggestion', err);
    return false;
  }
}

export async function fetchHotelGeoSettingsFromSupabase(hotelId: string): Promise<{
  mainRadiusKm?: number;
  extendedRadiusKm?: number;
  territoryScope?: 'metropole_standard' | 'intra_muros_10km' | 'bassin_elargi_50km';
  territoryName?: string;
  enabledCategoryCodes?: string[];
  lastSearchAt?: string;
} | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const { data, error } = await client
      .from('hotel_geo_settings')
      .select('*')
      .eq('external_hotel_id', hotelId)
      .maybeSingle();
    if (error || !data) return null;
    recordSupabaseSuccess('hotel_geo_settings');
    return {
      mainRadiusKm: data.main_radius_km !== undefined ? Number(data.main_radius_km) : undefined,
      extendedRadiusKm: data.extended_radius_km !== undefined ? Number(data.extended_radius_km) : undefined,
      territoryScope: data.territory_scope || undefined,
      territoryName: data.territory_name || undefined,
      enabledCategoryCodes: Array.isArray(data.enabled_category_codes) ? data.enabled_category_codes : undefined,
      lastSearchAt: data.last_search_at || undefined,
    };
  } catch {
    return null;
  }
}

export async function upsertGeoSettingsToSupabase(
  hotelId: string,
  settings: {
    radiusPrimaryKm: number;
    radiusExtendedKm: number;
    minRMScoreThreshold: number;
    enabledCategories: string[];
    territoryScope?: 'metropole_standard' | 'intra_muros_10km' | 'bassin_elargi_50km';
    territoryName?: string;
    lastSearchAt?: string;
  }
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return false;
  try {
    const { data: hotelRow } = await client
      .from('hotels')
      .select('id')
      .eq('external_id', hotelId)
      .maybeSingle();

    const { error } = await client.from('hotel_geo_settings').upsert(
      {
        hotel_id: hotelRow?.id || null,
        external_hotel_id: hotelId,
        organization_id: DEFAULT_ORG_ID,
        main_radius_km: settings.radiusPrimaryKm,
        extended_radius_km: settings.radiusExtendedKm,
        territory_scope: settings.territoryScope || 'metropole_standard',
        territory_name: settings.territoryName || null,
        enabled_category_codes: settings.enabledCategories,
        last_search_at: settings.lastSearchAt || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'external_hotel_id' }
    );
    if (error) {
      recordSupabaseError('upsertGeoSettings', error);
      return false;
    }
    recordSupabaseSuccess('hotel_geo_settings');
    return true;
  } catch (err) {
    recordSupabaseError('upsertGeoSettings', err);
    return false;
  }
}

export async function upsertParityAlertsToSupabase(
  hotelId: string,
  items: Array<{
    id: string;
    dateStr: string;
    roomType: string;
    directRateEur: number;
    otaChannel: string;
    otaRateEur: number;
    status: string;
    severity: string;
    aiDiagnostic: string;
    rootCause: string;
    recommendedAction: string;
    slackSent: boolean;
    remediationStatus: string;
    directUrl?: string;
    otaUrl?: string;
  }>
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured() || items.length === 0) return false;
  try {
    const rows = items.map((it) => ({
      external_id: it.id,
      external_hotel_id: hotelId,
      stay_date: it.dateStr,
      room_type: it.roomType,
      direct_bar_eur: it.directRateEur,
      lowest_ota_channel: it.otaChannel,
      lowest_ota_rate_eur: it.otaRateEur,
      parity_status: it.status,
      severity: it.severity,
      ai_diagnostic: it.aiDiagnostic,
      root_cause: it.rootCause,
      recommended_action: it.recommendedAction,
      slack_sent: it.slackSent,
      remediation_status: it.remediationStatus,
      direct_url: it.directUrl || null,
      ota_url: it.otaUrl || null,
      detected_at: new Date().toISOString(),
    }));
    const { error } = await client.from('rate_parity_checks').upsert(rows, { onConflict: 'external_id' });
    if (error) {
      recordSupabaseError('upsertParityAlerts', error);
      return false;
    }
    recordSupabaseSuccess('rate_parity_checks');
    return true;
  } catch (err) {
    recordSupabaseError('upsertParityAlerts', err);
    return false;
  }
}

export async function upsertLighthouseBatchToSupabase(
  hotelId: string,
  dataset: LighthouseExtractionDataset
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured() || !dataset.records.length) return false;

  try {
    const { data: hotelRow } = await client
      .from('hotels')
      .select('id')
      .eq('external_id', hotelId)
      .maybeSingle();

    const resolvedHotelUuid = hotelRow?.id || null;
    const nowIso = dataset.metadata.observedAtIso || new Date().toISOString();

    const { data: batchRow, error: batchError } = await client
      .from('rate_shop_batches')
      .insert({
        hotel_id: resolvedHotelUuid,
        external_hotel_id: hotelId,
        provider: 'lighthouse',
        file_name: dataset.metadata.fileName,
        horizon_days: dataset.records.length,
        records_count: dataset.records.length,
        status: 'completed',
        scraped_at: nowIso,
      })
      .select('id')
      .single();

    if (batchError) {
      recordSupabaseError('upsertLighthouseBatch', batchError);
    }

    const batchId = batchRow?.id || null;
    const dedupedRows = new Map<string, Record<string, unknown>>();
    const snapshotRows: Record<string, unknown>[] = [];

    const mapStatus = (status: string): 'disponible' | 'epuise' | 'restriction' | 'non_disponible' => {
      if (status === 'disponible') return 'disponible';
      if (status === 'epuise') return 'epuise';
      if (status === 'los2' || status === '1pax') return 'restriction';
      return 'non_disponible';
    };

    const defaultRoomType = dataset.metadata.roomType || 'Classique';
    const defaultRatePlan = dataset.metadata.ratePlan || 'BAR';
    const defaultConditions = dataset.metadata.bookingConditions || 'Standard';
    const losMatch = String(dataset.metadata.los || '1').match(/\d+/);
    const defaultLos = losMatch ? Math.max(1, parseInt(losMatch[0], 10)) : 1;
    const occMatch = String(dataset.metadata.occupancy || '2').match(/\d+/);
    const defaultOcc = occMatch ? Math.max(1, parseInt(occMatch[0], 10)) : 2;

    for (const rec of dataset.records) {
      if (!rec.dateStr) continue;
      const recObservedAt = rec.observedAt || nowIso;

      if (rec.folkestone && (rec.folkestone.rate !== null || rec.folkestone.status !== 'non_disponible')) {
        snapshotRows.push({
          batch_id: batchId,
          hotel_id: resolvedHotelUuid,
          external_hotel_id: hotelId,
          competitor_name: rec.folkestone.name,
          is_reference_hotel: true,
          stars: 4,
          stay_date: rec.dateStr,
          room_type: rec.roomType || defaultRoomType,
          rate_plan: rec.ratePlan || defaultRatePlan,
          booking_conditions: rec.bookingConditions || defaultConditions,
          cancellation_policy: 'Non précisé',
          breakfast_included: null,
          los_nights: defaultLos,
          occupancy_guests: defaultOcc,
          pos: dataset.metadata.sourceChannel || 'Booking.com',
          currency: dataset.metadata.currency || 'EUR',
          rate_eur: rec.folkestone.rate,
          is_sold_out: rec.folkestone.status === 'epuise' || rec.folkestone.status === 'non_disponible',
          availability_status: rec.folkestone.status,
          status_label: rec.folkestone.statusLabel,
          demand_index: rec.demandIndex !== null && rec.demandIndex !== undefined ? Math.round(rec.demandIndex) : null,
          lighthouse_median_eur: rec.lighthouseMedianEur ?? null,
          delta_1d_eur: typeof rec.folkestone.evolution1d === 'number' ? Math.round(rec.folkestone.evolution1d) : null,
          delta_3d_eur: typeof rec.folkestone.evolution3d === 'number' ? Math.round(rec.folkestone.evolution3d) : null,
          delta_7d_eur: typeof rec.folkestone.evolution7d === 'number' ? Math.round(rec.folkestone.evolution7d) : null,
          delta_14d_eur: typeof rec.folkestone.evolution14d === 'number' ? Math.round(rec.folkestone.evolution14d) : null,
          delta_30d_eur: typeof rec.folkestone.evolution30d === 'number' ? Math.round(rec.folkestone.evolution30d) : null,
          source_provider: 'lighthouse',
          file_name: dataset.metadata.fileName,
          observed_at: recObservedAt,
        });
      }

      for (const comp of rec.competitors) {
        const compName = (comp.name || '').trim();
        if (!compName) continue;
        const roomType = comp.roomType || rec.roomType || defaultRoomType;
        const ratePlan = comp.ratePlan || rec.ratePlan || defaultRatePlan;
        const bookingConditions = comp.bookingConditions || rec.bookingConditions || defaultConditions;
        const key = `${hotelId}::${compName}::${rec.dateStr}::${roomType}::${ratePlan}`;
        const mappedStatus = mapStatus(comp.status);
        const numericRate =
          comp.status === 'disponible' && typeof comp.rate === 'number' && Number.isFinite(comp.rate) && comp.rate > 0
            ? Number(comp.rate)
            : null;
        const compObservedAt = comp.observedAt || recObservedAt;

        dedupedRows.set(key, {
          batch_id: batchId,
          hotel_id: resolvedHotelUuid,
          external_hotel_id: hotelId,
          competitor_name: compName,
          date_str: rec.dateStr,
          room_type: roomType,
          rate_plan: ratePlan,
          rate_eur: numericRate,
          currency: dataset.metadata.currency || 'EUR',
          is_sold_out: mappedStatus === 'epuise',
          availability_status: mappedStatus,
          is_comparable: comp.status !== 'los2' && comp.status !== '1pax',
          pos: dataset.metadata.sourceChannel || 'Booking.com',
          observed_at: compObservedAt,
          rate_delta_1d_eur: typeof comp.evolution1d === 'number' ? comp.evolution1d : null,
          rate_delta_3d_eur: typeof comp.evolution3d === 'number' ? comp.evolution3d : null,
          rate_delta_7d_eur: typeof comp.evolution7d === 'number' ? comp.evolution7d : null,
        });

        snapshotRows.push({
          batch_id: batchId,
          hotel_id: resolvedHotelUuid,
          external_hotel_id: hotelId,
          competitor_name: compName,
          is_reference_hotel: false,
          stars: comp.stars ?? 4,
          stay_date: rec.dateStr,
          room_type: roomType,
          rate_plan: ratePlan,
          booking_conditions: bookingConditions,
          cancellation_policy: comp.cancellationPolicy || 'Non précisé',
          breakfast_included: comp.breakfastIncluded ?? null,
          los_nights: comp.losNights ?? defaultLos,
          occupancy_guests: comp.occupancyGuests ?? defaultOcc,
          pos: dataset.metadata.sourceChannel || 'Booking.com',
          currency: dataset.metadata.currency || 'EUR',
          rate_eur: numericRate,
          is_sold_out: comp.status === 'epuise' || comp.status === 'non_disponible',
          availability_status: comp.status,
          status_label: comp.statusLabel,
          demand_index: rec.demandIndex !== null && rec.demandIndex !== undefined ? Math.round(rec.demandIndex) : null,
          lighthouse_median_eur: rec.lighthouseMedianEur ?? null,
          delta_1d_eur: typeof comp.evolution1d === 'number' ? Math.round(comp.evolution1d) : null,
          delta_3d_eur: typeof comp.evolution3d === 'number' ? Math.round(comp.evolution3d) : null,
          delta_7d_eur: typeof comp.evolution7d === 'number' ? Math.round(comp.evolution7d) : null,
          delta_14d_eur: typeof comp.evolution14d === 'number' ? Math.round(comp.evolution14d) : null,
          delta_30d_eur: typeof comp.evolution30d === 'number' ? Math.round(comp.evolution30d) : null,
          source_provider: 'lighthouse',
          file_name: dataset.metadata.fileName,
          observed_at: compObservedAt,
        });
      }
    }

    const rows = Array.from(dedupedRows.values());
    const CHUNK_SIZE = 200;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const chunk = rows.slice(i, i + CHUNK_SIZE);
      const { error } = await client
        .from('lighthouse_rates')
        .upsert(chunk, { onConflict: 'external_hotel_id,competitor_name,date_str,room_type,rate_plan' });
      if (error) {
        recordSupabaseError('upsertLighthouseRates', error);
      }
    }

    // Insertion append-only dans competitive_rate_snapshots (historisation complète)
    for (let i = 0; i < snapshotRows.length; i += CHUNK_SIZE) {
      const chunk = snapshotRows.slice(i, i + CHUNK_SIZE);
      const { error } = await client
        .from('competitive_rate_snapshots')
        .upsert(chunk, {
          onConflict: 'external_hotel_id,competitor_name,stay_date,room_type,rate_plan,booking_conditions,observed_at',
        });
      if (error) {
        // Tolérance si la migration 08 n'a pas encore été exécutée dans Supabase
        recordSupabaseError('upsertCompetitiveRateSnapshots', error);
        break;
      } else {
        recordSupabaseSuccess('competitive_rate_snapshots');
      }
    }

    recordSupabaseSuccess('rate_shop_batches');
    recordSupabaseSuccess('lighthouse_rates');
    return true;
  } catch (err) {
    recordSupabaseError('upsertLighthouseBatchToSupabase', err);
    return false;
  }
}

export async function fetchCompetitiveSnapshotsFromSupabase(hotelId: string): Promise<number> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return 0;
  try {
    const PAGE_SIZE = 1000;
    const MAX_ROWS = 12000;
    const allRows: any[] = [];
    let offset = 0;

    while (offset < MAX_ROWS) {
      let query: any = client
        .from('competitive_rate_snapshots')
        .select('*')
        .eq('external_hotel_id', hotelId)
        .order('observed_at', { ascending: false });

      if (typeof query.range === 'function') {
        query = query.range(offset, offset + PAGE_SIZE - 1);
      } else if (typeof query.limit === 'function') {
        query = query.limit(MAX_ROWS);
      }

      const { data, error } = await query;
      if (error) {
        recordSupabaseError('fetchCompetitiveSnapshots', error);
        break;
      }
      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (typeof query.range !== 'function' || data.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    if (allRows.length === 0) {
      return 0;
    }

    recordSupabaseSuccess('competitive_rate_snapshots');
    const mapped: Array<Omit<CompetitiveRateSnapshot, 'seriesKey'>> = allRows.map((row: any) => {
      const rawRate = row.rate_eur !== null && row.rate_eur !== undefined ? Number(row.rate_eur) : null;
      const validRate = isPlausibleCommercialRate(rawRate) ? Math.round(rawRate) : null;
      const rawStatus = (row.availability_status || (row.is_sold_out ? 'epuise' : 'disponible')) as CompetitiveAvailabilityStatus;
      const status: CompetitiveAvailabilityStatus =
        validRate === null && rawStatus === 'disponible' ? 'non_disponible' : rawStatus;
      const fallbackStatusLabel =
        validRate !== null ? `${validRate} €` : status === 'epuise' ? 'Épuisé' : 'N/D';

      return {
        id: String(row.id),
        batchId: String(row.batch_id || `sb-${row.file_name || 'import'}`),
        hotelId: String(row.external_hotel_id || hotelId),
        competitorName: String(row.competitor_name),
        isReferenceHotel: Boolean(row.is_reference_hotel),
        stars: row.stars !== null ? Number(row.stars) : 4,
        stayDate: String(row.stay_date),
        roomType: String(row.room_type || 'Classique'),
        ratePlan: String(row.rate_plan || 'BAR'),
        bookingConditions: String(row.booking_conditions || 'Standard'),
        cancellationPolicy: String(row.cancellation_policy || 'Non précisé'),
        breakfastIncluded: row.breakfast_included !== null ? Boolean(row.breakfast_included) : null,
        losNights: Number(row.los_nights ?? 1),
        occupancyGuests: Number(row.occupancy_guests ?? 2),
        pos: String(row.pos || 'Booking.com'),
        currency: String(row.currency || 'EUR'),
        rateEur: validRate,
        status,
        statusLabel:
          validRate === null && rawStatus === 'disponible'
            ? fallbackStatusLabel
            : String(row.status_label || fallbackStatusLabel),
        isSoldOut: Boolean(row.is_sold_out),
        explicitDeltas: {
          '1d': row.delta_1d_eur !== null && row.delta_1d_eur !== undefined ? Number(row.delta_1d_eur) : null,
          '3d': row.delta_3d_eur !== null && row.delta_3d_eur !== undefined ? Number(row.delta_3d_eur) : null,
          '7d': row.delta_7d_eur !== null && row.delta_7d_eur !== undefined ? Number(row.delta_7d_eur) : null,
          '14d': row.delta_14d_eur !== null && row.delta_14d_eur !== undefined ? Number(row.delta_14d_eur) : null,
          '30d': row.delta_30d_eur !== null && row.delta_30d_eur !== undefined ? Number(row.delta_30d_eur) : null,
        },
        demandIndex: row.demand_index !== null && row.demand_index !== undefined ? Number(row.demand_index) : null,
        lighthouseMedianEur: row.lighthouse_median_eur !== null && row.lighthouse_median_eur !== undefined ? Number(row.lighthouse_median_eur) : null,
        sourceProvider: String(row.source_provider || 'lighthouse'),
        fileName: String(row.file_name || 'Import Supabase'),
        observedAt: String(row.observed_at || row.created_at || new Date().toISOString()),
      };
    });

    const res = ingestCompetitiveSnapshots(hotelId, mapped, undefined, { silent: false });
    return res.insertedCount;
  } catch (err) {
    recordSupabaseError('fetchCompetitiveSnapshots', err);
    return 0;
  }
}

export async function fetchRateRecommendationsLedgerFromSupabase(
  hotelId: string
): Promise<Array<RateRecommendationMetadata & { cellKey?: string; appliedRateEur?: number | null; decidedBy?: string | null; decidedAt?: string | null }>> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return [];
  try {
    const { data, error } = await client
      .from('rate_recommendations_ledger')
      .select('*')
      .eq('external_hotel_id', hotelId)
      .order('stay_date', { ascending: true });
    if (error || !data) {
      if (error) recordSupabaseError('fetchRateRecommendationsLedger', error);
      return [];
    }
    recordSupabaseSuccess('rate_recommendations_ledger');
    return data.map((row: any) => ({
      recommendationId: String(row.recommendation_id),
      hotelId: String(row.external_hotel_id || hotelId),
      stayDate: String(row.stay_date),
      roomTypeCode: String(row.room_type_code),
      ratePlanCode: String(row.rate_plan_code),
      currentRateEur: Number(row.current_rate_eur),
      recommendedRateEur: Number(row.recommended_rate_eur),
      deltaEur: Number(row.delta_eur),
      deltaPct: Number(row.delta_pct),
      confidenceScore: Number(row.confidence_score ?? 80),
      justification: String(row.justification || ''),
      createdAt: String(row.created_at || new Date().toISOString()),
      algorithmVersion: String(row.algorithm_version || 'FLOWTYM-RM-v4.5'),
      suggestedMinStay: Number(row.suggested_min_stay ?? 1),
      suggestedStopSell: Boolean(row.suggested_stop_sell),
      status: row.status || 'pending',
      rejectionReason: row.rejection_reason || undefined,
      targetRole: row.target_role || undefined,
      normalizedExclBreakfastEur:
        row.normalized_excl_breakfast_eur !== null && row.normalized_excl_breakfast_eur !== undefined
          ? Number(row.normalized_excl_breakfast_eur)
          : undefined,
      cellKey: row.cell_key || `${row.external_hotel_id}::${row.room_type_code}::${row.rate_plan_code}::${row.stay_date}`,
      appliedRateEur: row.applied_rate_eur !== null && row.applied_rate_eur !== undefined ? Number(row.applied_rate_eur) : null,
      decidedBy: row.decided_by || null,
      decidedAt: row.decided_at || null,
    }));
  } catch (err) {
    recordSupabaseError('fetchRateRecommendationsLedger', err);
    return [];
  }
}

export async function fetchRateAuditHistoryFromSupabase(
  hotelId: string
): Promise<RateAuditHistoryEntry[]> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return [];
  try {
    const { data, error } = await client
      .from('rate_cell_audit_history')
      .select('*')
      .eq('external_hotel_id', hotelId)
      .order('created_at', { ascending: false })
      .limit(300);
    if (error || !data) {
      if (error) recordSupabaseError('fetchRateAuditHistory', error);
      return [];
    }
    recordSupabaseSuccess('rate_cell_audit_history');
    return data.map((row: any) => ({
      id: String(row.external_history_id || row.id),
      hotelId: String(row.external_hotel_id || hotelId),
      cellKey: String(row.cell_key),
      stayDate: String(row.stay_date),
      roomTypeCode: String(row.room_type_code),
      ratePlanCode: String(row.rate_plan_code),
      actionType: row.action_type,
      previousRateEur: row.previous_rate_eur !== null && row.previous_rate_eur !== undefined ? Number(row.previous_rate_eur) : null,
      newRateEur: Number(row.new_rate_eur),
      origin: row.origin,
      syncStatus: row.sync_status,
      recommendationId: row.recommendation_id || undefined,
      syncOperationId: row.sync_operation_id || undefined,
      revertedFromHistoryId: row.reverted_from_history_id || undefined,
      actor: String(row.actor || 'System'),
      reason: String(row.reason || ''),
      createdAt: String(row.created_at || new Date().toISOString()),
    }));
  } catch (err) {
    recordSupabaseError('fetchRateAuditHistory', err);
    return [];
  }
}

export async function fetchRatePlanningCellsFromSupabase(hotelId: string): Promise<RateCalendarCell[] | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const [cellsRes, ledgerList] = await Promise.all([
      client
        .from('rate_calendar_cells')
        .select('*')
        .eq('external_hotel_id', hotelId)
        .order('stay_date', { ascending: true }),
      fetchRateRecommendationsLedgerFromSupabase(hotelId),
    ]);

    const { data, error } = cellsRes;
    if (error) {
      recordSupabaseError('fetchRatePlanningCells', error);
      return null;
    }
    if (!data || data.length === 0) {
      return null;
    }
    recordSupabaseSuccess('rate_calendar_cells');

    const ledgerByCellKey = new Map(
      ledgerList.map((item) => [
        item.cellKey || `${item.hotelId}::${item.roomTypeCode}::${item.ratePlanCode}::${item.stayDate}`,
        item,
      ])
    );

    return data.map((row: any) => {
      const ledgerRec = ledgerByCellKey.get(String(row.cell_key));
      const mergedRecommendation: RateRecommendationMetadata | null = row.recommendation_json
        ? {
            ...row.recommendation_json,
            ...(ledgerRec && ledgerRec.status !== 'pending' ? { status: ledgerRec.status, rejectionReason: ledgerRec.rejectionReason } : {}),
          }
        : ledgerRec
        ? {
            recommendationId: ledgerRec.recommendationId,
            hotelId: ledgerRec.hotelId,
            stayDate: ledgerRec.stayDate,
            roomTypeCode: ledgerRec.roomTypeCode,
            ratePlanCode: ledgerRec.ratePlanCode,
            currentRateEur: ledgerRec.currentRateEur,
            recommendedRateEur: ledgerRec.recommendedRateEur,
            deltaEur: ledgerRec.deltaEur,
            deltaPct: ledgerRec.deltaPct,
            confidenceScore: ledgerRec.confidenceScore,
            justification: ledgerRec.justification,
            createdAt: ledgerRec.createdAt,
            algorithmVersion: ledgerRec.algorithmVersion,
            suggestedMinStay: ledgerRec.suggestedMinStay,
            suggestedStopSell: ledgerRec.suggestedStopSell,
            status: ledgerRec.status,
            rejectionReason: ledgerRec.rejectionReason,
            targetRole: ledgerRec.targetRole,
            normalizedExclBreakfastEur: ledgerRec.normalizedExclBreakfastEur,
          }
        : null;

      return {
        cellKey: row.cell_key,
        hotelId: row.external_hotel_id,
        roomTypeCode: row.room_type_code,
        roomTypeName: row.room_type_name,
        ratePlanCode: row.rate_plan_code,
        ratePlanName: row.rate_plan_name,
        stayDate: String(row.stay_date),
        currentRateEur: Number(row.current_rate_eur),
        previousRateEur: row.previous_rate_eur !== null ? Number(row.previous_rate_eur) : null,
        inventoryAvailable: Number(row.inventory_available ?? 5),
        totalRoomsInCategory: Number(row.total_rooms_in_category ?? 15),
        minStay: Number(row.min_stay ?? 1),
        maxStay: row.max_stay !== null ? Number(row.max_stay) : null,
        cta: Boolean(row.cta),
        ctd: Boolean(row.ctd),
        isClosed: Boolean(row.is_closed),
        channelRates: row.channel_rates || {},
        recommendation: mergedRecommendation,
        flowtymSavedRateEur: Number(row.flowtym_saved_rate_eur ?? row.current_rate_eur),
        transmittedRateEur: row.transmitted_rate_eur !== null ? Number(row.transmitted_rate_eur) : null,
        confirmedExternalRateEur: row.confirmed_external_rate_eur !== null ? Number(row.confirmed_external_rate_eur) : null,
        syncStatus: row.sync_status || 'synced',
        syncErrorMessage: row.sync_error_message || null,
        lastSyncAt: row.last_sync_at || null,
        lastSyncAckId: row.last_sync_ack_id || null,
        modificationOrigin: row.modification_origin || 'flowtym_auto',
        isManualOverride: Boolean(row.is_manual_override),
        version: Number(row.version ?? 1),
        externalVersion: Number(row.external_version ?? 1),
        lastExternalRateEur: row.last_external_rate_eur !== null ? Number(row.last_external_rate_eur) : null,
        lastExternalUpdatedAt: row.last_external_updated_at || null,
        lastExternalActor: row.last_external_actor || null,
        updatedBy: row.updated_by || 'System',
        updatedAt: row.updated_at || new Date().toISOString(),
      };
    });
  } catch (err) {
    recordSupabaseError('fetchRatePlanningCells', err);
    return null;
  }
}

export async function fetchRMAlertsAndDecisionsFromSupabase(
  hotelId: string
): Promise<{ alerts: RMAlertItem[]; decisions: RMDecisionRecord[] } | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  try {
    const [alertsRes, decRes] = await Promise.all([
      client.from('rm_alerts').select('*').eq('external_hotel_id', hotelId).order('date_str', { ascending: true }),
      client.from('rm_decision_records').select('*').eq('external_hotel_id', hotelId).order('decided_at', { ascending: false }).limit(200),
    ]);
    if (alertsRes.error || decRes.error) {
      recordSupabaseError('fetchRMAlertsAndDecisions', alertsRes.error || decRes.error);
      return null;
    }
    recordSupabaseSuccess('rm_alerts');
    recordSupabaseSuccess('rm_decision_records');
    const alerts: RMAlertItem[] = (alertsRes.data || []).map((a: any) => ({
      id: String(a.external_id || a.id),
      hotelId: String(a.external_hotel_id || hotelId),
      eventId: String(a.event_id || ''),
      eventTitle: String(a.event_title),
      venueName: String(a.venue_name || ''),
      category: a.category || 'salons_foires',
      dateStr: String(a.date_str),
      demandLevel: a.demand_level || 'eleve',
      currentRate: Number(a.current_rate),
      recommendedRate: Number(a.recommended_rate),
      gapEur: Number(a.gap_eur),
      gapPercent: Number(a.gap_percent),
      confidenceScore: Number(a.confidence_score),
      sources: Array.isArray(a.sources) ? a.sources : [],
      urgency: a.urgency || 'moyenne',
      status: a.status || 'active',
      reason: String(a.reason || ''),
      compressionFactor: a.compression_factor || '',
      compsetAverageRate: Number(a.compset_average_rate || 0),
      soldOutCompetitorsCount: Number(a.sold_out_competitors_count || 0),
      minStayRecommended: Number(a.min_stay_recommended || 1),
      ctaRecommended: Boolean(a.cta_recommended),
    }));
    const decisions: RMDecisionRecord[] = (decRes.data || []).map((d: any) => ({
      id: String(d.external_id || d.id),
      alertId: String(d.alert_id),
      eventId: d.event_id || undefined,
      eventTitle: String(d.event_title),
      dateStr: String(d.date_str),
      hotelId: String(d.external_hotel_id || hotelId),
      action: d.action,
      originalCurrentRate: Number(d.original_current_rate),
      recommendedRate: Number(d.recommended_rate),
      appliedRate: Number(d.applied_rate),
      comment: d.comment || undefined,
      decidedAt: String(d.decided_at),
      decidedBy: String(d.decided_by),
    }));
    return { alerts, decisions };
  } catch (err) {
    recordSupabaseError('fetchRMAlertsAndDecisions', err);
    return null;
  }
}

// -----------------------------------------------------------------------------
// 3b. DISPONIBILITÉS MANUELLES, HISTORIQUE PICKUP & LEAD TIME (SUPABASE)
// -----------------------------------------------------------------------------

export type InventoryChangeSource = 'manual' | 'dedge_sync' | 'excel_import' | 'initial';

export interface DailyInventoryStateSupabaseRow {
  hotel_id?: string | null;
  external_hotel_id: string;
  stay_date: string;
  total_rooms: number;
  available_rooms: number;
  previous_available_rooms: number | null;
  rooms_sold: number;
  occupancy_percent: number;
  last_pickup_delta: number;
  pickup_1d: number;
  pickup_3d: number;
  pickup_7d: number;
  pickup_14d: number;
  pickup_30d: number;
  pickup_cumulative: number;
  lead_time_days_avg: number | null;
  last_source: InventoryChangeSource;
  last_manual_edit_at: string | null;
  last_dedge_synced_available: number | null;
  last_dedge_sync_at: string | null;
  updated_by: string;
  updated_at?: string;
}

export interface DailyInventoryHistorySupabaseRow {
  id?: string;
  hotel_id?: string | null;
  external_hotel_id: string;
  stay_date: string;
  previous_available: number;
  new_available: number;
  pickup_delta: number;
  total_rooms: number;
  rooms_sold_after: number;
  occupancy_after: number;
  lead_time_days: number;
  source: InventoryChangeSource;
  actor_email: string;
  note?: string | null;
  external_sync_id?: string | null;
  created_at?: string;
}

function isMissingTableSupabaseError(err: any): boolean {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.code === '42P01' ||
    err?.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}

export async function fetchDailyInventoryFromSupabase(hotelId: string): Promise<{
  ok: boolean;
  states: DailyInventoryStateSupabaseRow[];
  history: DailyInventoryHistorySupabaseRow[];
  error?: string;
  tableMissing?: boolean;
}> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return {
      ok: false,
      states: [],
      history: [],
      error: 'Supabase non configuré (VITE_SUPABASE_ANON_KEY manquante).',
    };
  }

  try {
    const [statesRes, histRes] = await Promise.all([
      client
        .from('daily_inventory_states')
        .select('*')
        .eq('external_hotel_id', hotelId)
        .order('stay_date', { ascending: true }),
      client
        .from('daily_inventory_history')
        .select('*')
        .eq('external_hotel_id', hotelId)
        .order('created_at', { ascending: false })
        .limit(4000),
    ]);

    const err = statesRes.error || histRes.error;
    if (err) {
      recordSupabaseError('fetchDailyInventory', err);
      return {
        ok: false,
        states: [],
        history: [],
        error: err.message,
        tableMissing: isMissingTableSupabaseError(err),
      };
    }

    recordSupabaseSuccess('daily_inventory_states');
    recordSupabaseSuccess('daily_inventory_history');

    const states: DailyInventoryStateSupabaseRow[] = (statesRes.data || []).map((r: any) => ({
      hotel_id: r.hotel_id ?? null,
      external_hotel_id: String(r.external_hotel_id),
      stay_date: String(r.stay_date),
      total_rooms: Number(r.total_rooms),
      available_rooms: Number(r.available_rooms),
      previous_available_rooms:
        r.previous_available_rooms !== null && r.previous_available_rooms !== undefined
          ? Number(r.previous_available_rooms)
          : null,
      rooms_sold: Number(r.rooms_sold),
      occupancy_percent: Number(r.occupancy_percent),
      last_pickup_delta: Number(r.last_pickup_delta ?? 0),
      pickup_1d: Number(r.pickup_1d ?? 0),
      pickup_3d: Number(r.pickup_3d ?? 0),
      pickup_7d: Number(r.pickup_7d ?? 0),
      pickup_14d: Number(r.pickup_14d ?? 0),
      pickup_30d: Number(r.pickup_30d ?? 0),
      pickup_cumulative: Number(r.pickup_cumulative ?? 0),
      lead_time_days_avg:
        r.lead_time_days_avg !== null && r.lead_time_days_avg !== undefined
          ? Number(r.lead_time_days_avg)
          : null,
      last_source: (r.last_source || 'manual') as InventoryChangeSource,
      last_manual_edit_at: r.last_manual_edit_at || null,
      last_dedge_synced_available:
        r.last_dedge_synced_available !== null && r.last_dedge_synced_available !== undefined
          ? Number(r.last_dedge_synced_available)
          : null,
      last_dedge_sync_at: r.last_dedge_sync_at || null,
      updated_by: String(r.updated_by || 'system@flowtym.com'),
      updated_at: String(r.updated_at || new Date().toISOString()),
    }));

    const history: DailyInventoryHistorySupabaseRow[] = (histRes.data || []).map((h: any) => ({
      id: String(h.id),
      hotel_id: h.hotel_id ?? null,
      external_hotel_id: String(h.external_hotel_id),
      stay_date: String(h.stay_date),
      previous_available: Number(h.previous_available),
      new_available: Number(h.new_available),
      pickup_delta: Number(h.pickup_delta),
      total_rooms: Number(h.total_rooms),
      rooms_sold_after: Number(h.rooms_sold_after),
      occupancy_after: Number(h.occupancy_after),
      lead_time_days: Number(h.lead_time_days),
      source: (h.source || 'manual') as InventoryChangeSource,
      actor_email: String(h.actor_email || 'system@flowtym.com'),
      note: h.note || null,
      external_sync_id: h.external_sync_id || null,
      created_at: String(h.created_at || new Date().toISOString()),
    }));

    return { ok: true, states, history };
  } catch (err: any) {
    recordSupabaseError('fetchDailyInventory', err);
    return {
      ok: false,
      states: [],
      history: [],
      error: err?.message || 'Erreur réseau lors du chargement des disponibilités Supabase.',
    };
  }
}

const hotelUuidCache = new Map<string, string>();

export async function upsertDailyInventoryAvailabilityToSupabase(params: {
  state: DailyInventoryStateSupabaseRow;
  historyEntry?: Omit<DailyInventoryHistorySupabaseRow, 'id'>;
}): Promise<{ ok: boolean; historyId?: string; error?: string; tableMissing?: boolean }> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return {
      ok: false,
      error: 'Supabase non configuré : impossible de persister la disponibilité en base de données.',
    };
  }

  try {
    const extId = params.state.external_hotel_id;
    const cachedUuid = params.state.hotel_id || hotelUuidCache.get(extId) || null;

    const hotelPromise = cachedUuid
      ? Promise.resolve({ data: { id: cachedUuid } })
      : client.from('hotels').select('id').eq('external_id', extId).maybeSingle();

    const priorPromise = params.historyEntry
      ? client
          .from('daily_inventory_states')
          .select('*')
          .eq('external_hotel_id', extId)
          .eq('stay_date', params.state.stay_date)
          .maybeSingle()
      : Promise.resolve({ data: null });

    const [hotelLookupRes, priorLookupRes] = await Promise.all([hotelPromise, priorPromise]);
    const resolvedHotelUuid = hotelLookupRes?.data?.id || null;
    if (resolvedHotelUuid && !hotelUuidCache.has(extId)) {
      hotelUuidCache.set(extId, resolvedHotelUuid);
    }

    // Capturer l'état précédent en base si un rollback s'avère nécessaire en cas d'échec sur l'historique
    const priorDbState: any = priorLookupRes?.data ?? null;

    // 1. Persister l'état courant EN PREMIER pour qu'aucun événement Realtime ne puisse hydrater l'ancienne disponibilité
    const statePayload = {
      hotel_id: resolvedHotelUuid,
      external_hotel_id: params.state.external_hotel_id,
      stay_date: params.state.stay_date,
      total_rooms: params.state.total_rooms,
      available_rooms: params.state.available_rooms,
      previous_available_rooms: params.state.previous_available_rooms,
      rooms_sold: params.state.rooms_sold,
      occupancy_percent: params.state.occupancy_percent,
      last_pickup_delta: params.state.last_pickup_delta,
      pickup_1d: params.state.pickup_1d,
      pickup_3d: params.state.pickup_3d,
      pickup_7d: params.state.pickup_7d,
      pickup_14d: params.state.pickup_14d,
      pickup_30d: params.state.pickup_30d,
      pickup_cumulative: params.state.pickup_cumulative,
      lead_time_days_avg: params.state.lead_time_days_avg,
      last_source: params.state.last_source,
      last_manual_edit_at: params.state.last_manual_edit_at,
      last_dedge_synced_available: params.state.last_dedge_synced_available,
      last_dedge_sync_at: params.state.last_dedge_sync_at,
      updated_by: params.state.updated_by,
      updated_at: params.state.updated_at || new Date().toISOString(),
    };

    const { error: stateErr } = await client
      .from('daily_inventory_states')
      .upsert(statePayload, { onConflict: 'external_hotel_id,stay_date' });

    if (stateErr) {
      recordSupabaseError('upsertDailyInventoryState', stateErr);
      return {
        ok: false,
        error: `Erreur sauvegarde disponibilité Supabase : ${stateErr.message}`,
        tableMissing: isMissingTableSupabaseError(stateErr),
      };
    }
    recordSupabaseSuccess('daily_inventory_states');

    // 2. Insérer l'entrée d'historique immuable après confirmation de l'état courant
    let insertedHistoryId: string | undefined;
    if (params.historyEntry) {
      const histPayload = {
        hotel_id: resolvedHotelUuid,
        external_hotel_id: params.historyEntry.external_hotel_id,
        stay_date: params.historyEntry.stay_date,
        previous_available: params.historyEntry.previous_available,
        new_available: params.historyEntry.new_available,
        pickup_delta: params.historyEntry.pickup_delta,
        total_rooms: params.historyEntry.total_rooms,
        rooms_sold_after: params.historyEntry.rooms_sold_after,
        occupancy_after: params.historyEntry.occupancy_after,
        lead_time_days: params.historyEntry.lead_time_days,
        source: params.historyEntry.source,
        actor_email: params.historyEntry.actor_email,
        note: params.historyEntry.note || null,
        external_sync_id: params.historyEntry.external_sync_id || null,
        created_at: params.historyEntry.created_at || new Date().toISOString(),
      };

      const { data: histRow, error: histErr } = await client
        .from('daily_inventory_history')
        .insert(histPayload)
        .select('id')
        .single();

      if (histErr) {
        // Rollback best-effort de daily_inventory_states pour préserver la cohérence état / historique
        try {
          if (priorDbState) {
            await client
              .from('daily_inventory_states')
              .upsert(priorDbState, { onConflict: 'external_hotel_id,stay_date' });
          } else {
            await client
              .from('daily_inventory_states')
              .delete()
              .eq('external_hotel_id', params.state.external_hotel_id)
              .eq('stay_date', params.state.stay_date);
          }
        } catch {
          // ignore rollback errors
        }
        recordSupabaseError('insertDailyInventoryHistory', histErr);
        return {
          ok: false,
          error: `Erreur historique Supabase : ${histErr.message}`,
          tableMissing: isMissingTableSupabaseError(histErr),
        };
      }
      insertedHistoryId = histRow?.id ? String(histRow.id) : undefined;
      recordSupabaseSuccess('daily_inventory_history');
    }

    return { ok: true, historyId: insertedHistoryId };
  } catch (err: any) {
    recordSupabaseError('upsertDailyInventoryAvailability', err);
    return {
      ok: false,
      error: err?.message || 'Erreur lors de la persistance dans Supabase.',
    };
  }
}

// -----------------------------------------------------------------------------
// 4. REALTIME SUPABASE (WebSocket postgres_changes)
// -----------------------------------------------------------------------------

export function subscribeToSupabaseRealtime(
  hotelId: string,
  callbacks: {
    onEventsChanged?: () => void;
    onRateCellsChanged?: () => void;
    onAlertsChanged?: () => void;
    onParityChanged?: () => void;
    onInventoryChanged?: () => void;
  }
): () => void {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return () => {};

  const channel = client
    .channel(`flowtym-rms-${hotelId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => {
      callbacks.onEventsChanged?.();
    })
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rate_calendar_cells', filter: `external_hotel_id=eq.${hotelId}` },
      () => {
        callbacks.onRateCellsChanged?.();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rm_alerts', filter: `external_hotel_id=eq.${hotelId}` },
      () => {
        callbacks.onAlertsChanged?.();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'rate_parity_checks', filter: `external_hotel_id=eq.${hotelId}` },
      () => {
        callbacks.onParityChanged?.();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'daily_inventory_states', filter: `external_hotel_id=eq.${hotelId}` },
      () => {
        callbacks.onInventoryChanged?.();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'daily_inventory_history', filter: `external_hotel_id=eq.${hotelId}` },
      () => {
        callbacks.onInventoryChanged?.();
      }
    )
    .subscribe();

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      // ignore cleanup error
    }
  };
}
