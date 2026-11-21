/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Crosshair,
  Navigation,
  AlertTriangle,
  Building2,
  MapPin,
} from 'lucide-react';
import {
  Hotel,
  EventItem,
  VenueGeoDetail,
  GeographicTerritory,
  CompetitorHotel,
} from '../../types';
import { getGoogleMapsApiKey } from '../../services/googleMapsLoader';
import { getTerritoryBoundsForScope, isLocationInTerritory } from '../../data/geoData';

interface GoogleEventMapProps {
  hotel: Hotel;
  otherHotels?: Hotel[];
  venues: VenueGeoDetail[];
  events: EventItem[];
  competitors?: CompetitorHotel[];
  myCurrentRate?: number;
  showCompetitors?: boolean;
  hoveredCompetitorId?: string | null;
  territory: GeographicTerritory;
  territoryScope: 'metropole_standard' | 'intra_muros_10km' | 'bassin_elargi_50km';
  selectedMonthIndex: number;
  selectedYear: number;
  showImpactCircles: boolean;
  impactFilter: 'all' | 'high' | 'medium' | 'low';
  hideVenuesWithoutEvents: boolean;
  onSelectEvent: (event: EventItem) => void;
  onSelectVenue: (venue: VenueGeoDetail, venueEvents: EventItem[]) => void;
  onRelocateHotel?: (lat: number, lng: number) => void;
  hoveredEventId?: string | null;
}

type SelectedMapTarget =
  | { kind: 'hotel'; hotel: Hotel }
  | { kind: 'other_hotel'; hotel: Hotel }
  | { kind: 'competitor'; competitor: CompetitorHotel }
  | { kind: 'venue'; venue: VenueGeoDetail; venueEvents: EventItem[] };

interface ImpactCircleSpec {
  id: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  color: string;
}

/**
 * Contrôleur interne monté à l'intérieur de <GoogleMap> pour gérer le recadrage
 * de la caméra sur le territoire et le dessin des cercles d'influence RM.
 */
const MapTerritoryAndCirclesController: React.FC<{
  hotel: Hotel;
  territory: GeographicTerritory;
  territoryScope: 'metropole_standard' | 'intra_muros_10km' | 'bassin_elargi_50km';
  showImpactCircles: boolean;
  circleSpecs: ImpactCircleSpec[];
  recenterSignal: number;
  onZoomChanged: (z: number) => void;
}> = ({
  hotel,
  territory,
  territoryScope,
  showImpactCircles,
  circleSpecs,
  recenterSignal,
  onZoomChanged,
}) => {
  const map = useMap();

  const applyTerritoryBounds = useCallback(() => {
    const g = (window as any).google;
    if (!map || !g?.maps) return;

    const b = getTerritoryBoundsForScope(territory, territoryScope, hotel.lat, hotel.lng);
    const restrictionBounds = new g.maps.LatLngBounds(
      new g.maps.LatLng(b.south - 0.12, b.west - 0.16),
      new g.maps.LatLng(b.north + 0.12, b.east + 0.16)
    );
    map.setOptions({
      minZoom: territory.minZoom || 9.5,
      restriction: {
        latLngBounds: restrictionBounds,
        strictBounds: false,
      },
    });

    const fitBounds = new g.maps.LatLngBounds(
      new g.maps.LatLng(b.south, b.west),
      new g.maps.LatLng(b.north, b.east)
    );
    fitBounds.extend(new g.maps.LatLng(hotel.lat, hotel.lng));
    map.fitBounds(fitBounds, { top: 56, right: 48, bottom: 56, left: 48 });
  }, [map, hotel.lat, hotel.lng, territory, territoryScope]);

  // Fit bounds when territory, scope, hotel coordinates, or recenterSignal changes
  useEffect(() => {
    applyTerritoryBounds();
  }, [applyTerritoryBounds, recenterSignal]);

  // Track zoom changes for status readout
  useEffect(() => {
    if (!map) return;
    const listener = map.addListener('zoom_changed', () => {
      const z = map.getZoom();
      if (typeof z === 'number') onZoomChanged(Math.round(z * 10) / 10);
    });
    return () => {
      listener?.remove?.();
    };
  }, [map, onZoomChanged]);

  // Render RM impact circles (15km / 8km / 3km) cleanly via native Circle
  useEffect(() => {
    const g = (window as any).google;
    if (!map || !g?.maps || !showImpactCircles) return;

    const createdCircles = circleSpecs.map(
      (spec) =>
        new g.maps.Circle({
          strokeColor: spec.color,
          strokeOpacity: 0.55,
          strokeWeight: 1.5,
          fillColor: spec.color,
          fillOpacity: 0.08,
          map,
          center: { lat: spec.lat, lng: spec.lng },
          radius: spec.radiusMeters,
          clickable: false,
          zIndex: 10,
        })
    );

    return () => {
      createdCircles.forEach((c) => c.setMap(null));
    };
  }, [map, showImpactCircles, circleSpecs]);

  return null;
};

export const GoogleEventMap: React.FC<GoogleEventMapProps> = ({
  hotel,
  otherHotels = [],
  venues,
  events,
  competitors = [],
  myCurrentRate,
  showCompetitors = true,
  hoveredCompetitorId = null,
  territory,
  territoryScope,
  showImpactCircles,
  impactFilter,
  hideVenuesWithoutEvents,
  onSelectEvent,
  onSelectVenue,
  onRelocateHotel,
  hoveredEventId,
}) => {
  const apiKey = useMemo(() => getGoogleMapsApiKey(), []);
  const [currentZoom, setCurrentZoom] = useState<number>(territory.defaultZoom || 11);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [selectedTarget, setSelectedTarget] = useState<SelectedMapTarget | null>(null);
  const [apiLoadError, setApiLoadError] = useState<string | null>(null);

  // Clear InfoWindow when switching hotels
  useEffect(() => {
    setSelectedTarget(null);
  }, [hotel.id]);

  // Group events by venueId using a plain Record to avoid shadowing global Map
  const eventsByVenue = useMemo<Record<string, EventItem[]>>(() => {
    const grouped: Record<string, EventItem[]> = {};
    for (const ev of events) {
      if (!grouped[ev.venueId]) {
        grouped[ev.venueId] = [];
      }
      grouped[ev.venueId].push(ev);
    }
    return grouped;
  }, [events]);

  const hoveredVenueId = useMemo(() => {
    if (!hoveredEventId) return null;
    return events.find((e) => e.id === hoveredEventId)?.venueId || null;
  }, [hoveredEventId, events]);

  const territorialVenues = useMemo(
    () => venues.filter((v) => isLocationInTerritory(v.lat, v.lng, v.region, territory)),
    [venues, territory]
  );

  const territorialOtherHotels = useMemo(
    () =>
      otherHotels.filter((oth) =>
        isLocationInTerritory(oth.lat, oth.lng, territory.territoryName, territory)
      ),
    [otherHotels, territory]
  );

  const getHighestImpact = (venueEvents: EventItem[]): 'high' | 'medium' | 'low' | null => {
    if (!venueEvents || venueEvents.length === 0) return null;
    if (
      venueEvents.some(
        (e) =>
          e.impactLevel === 'hyper' ||
          e.impactLevel === 'critique' ||
          e.scoreBreakdown.finalRMScore >= 60
      )
    ) {
      return 'high';
    }
    if (
      venueEvents.some(
        (e) => e.impactLevel === 'modere' || e.scoreBreakdown.finalRMScore >= 30
      )
    ) {
      return 'medium';
    }
    return 'low';
  };

  const visibleVenues = useMemo(() => {
    return territorialVenues
      .map((venue) => {
        const venueEvents = eventsByVenue[venue.id] || [];
        const hasEvents = venueEvents.length > 0;
        if (!hasEvents && hideVenuesWithoutEvents) return null;

        const impact = getHighestImpact(venueEvents);
        if (impactFilter === 'high' && impact !== 'high') return null;
        if (impactFilter === 'medium' && impact !== 'medium') return null;
        if (impactFilter === 'low' && impact !== 'low') return null;

        let pinColor = '#64748b';
        let radiusMeters = 0;
        let impactLabel = 'Aucun événement majeur';

        if (impact === 'high') {
          pinColor = '#e11d48';
          radiusMeters = 15000;
          impactLabel = 'Impact Élevé (Score RM ≥ 60)';
        } else if (impact === 'medium') {
          pinColor = '#f59e0b';
          radiusMeters = 8000;
          impactLabel = 'Impact Moyen (Score RM 30-59)';
        } else if (impact === 'low') {
          pinColor = '#10b981';
          radiusMeters = 3000;
          impactLabel = 'Impact Restreint (Score RM < 30)';
        }

        return { venue, venueEvents, hasEvents, impact, pinColor, radiusMeters, impactLabel };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [territorialVenues, eventsByVenue, hideVenuesWithoutEvents, impactFilter]);

  const circleSpecs = useMemo<ImpactCircleSpec[]>(() => {
    return visibleVenues
      .filter((v) => v.radiusMeters > 0)
      .map((v) => ({
        id: v.venue.id,
        lat: v.venue.lat,
        lng: v.venue.lng,
        radiusMeters: v.radiusMeters,
        color: v.pinColor,
      }));
  }, [visibleVenues]);

  const visibleCompetitors = useMemo(() => {
    if (!showCompetitors) return [];
    return competitors.filter(
      (c) => typeof c.lat === 'number' && typeof c.lng === 'number' && Number.isFinite(c.lat) && Number.isFinite(c.lng)
    );
  }, [showCompetitors, competitors]);

  const referentRate = myCurrentRate || hotel.baseADR;

  if (!apiKey) {
    return (
      <div className="relative w-full h-[620px] rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 flex flex-col items-center justify-center p-6 text-center space-y-3">
        <div className="w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 flex items-center justify-center border border-amber-200 dark:border-amber-800">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
          Clé Google Maps Platform requise
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md">
          Renseignez la variable <code className="font-mono">VITE_GOOGLE_MAPS_API_KEY</code> pour afficher la carte interactive des événements et concurrents.
        </p>
      </div>
    );
  }

  return (
    <div className="relative w-full h-[620px] rounded-2xl overflow-hidden border border-slate-200/90 dark:border-slate-800 shadow-2xs bg-slate-100 dark:bg-slate-900">
      <APIProvider
        apiKey={apiKey}
        language="fr"
        region="FR"
        libraries={['marker', 'geometry', 'geocoding']}
        onError={(err) => {
          console.error('Google Maps APIProvider error:', err);
          setApiLoadError('Erreur de chargement de Google Maps Platform.');
        }}
      >
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={{ lat: hotel.lat, lng: hotel.lng }}
          defaultZoom={territory.defaultZoom || 12}
          minZoom={territory.minZoom || 9.5}
          maxZoom={18}
          mapTypeControl={false}
          streetViewControl={false}
          fullscreenControl={true}
          zoomControl={true}
          gestureHandling="greedy"
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          className="w-full h-full"
          onClick={() => setSelectedTarget(null)}
        >
          <MapTerritoryAndCirclesController
            hotel={hotel}
            territory={territory}
            territoryScope={territoryScope}
            showImpactCircles={showImpactCircles}
            circleSpecs={circleSpecs}
            recenterSignal={recenterSignal}
            onZoomChanged={setCurrentZoom}
          />

          {/* 1. HÔTEL RÉFÉRENT (Marqueur principal déplaçable si onRelocateHotel fourni) */}
          <AdvancedMarker
            position={{ lat: hotel.lat, lng: hotel.lng }}
            title={`${hotel.name} · Hôtel Référent (${hotel.address})`}
            zIndex={1000}
            draggable={Boolean(onRelocateHotel)}
            onClick={() => setSelectedTarget({ kind: 'hotel', hotel })}
            onDragEnd={(ev) => {
              if (!onRelocateHotel || !ev.latLng) return;
              const nextLat = Number(ev.latLng.lat().toFixed(6));
              const nextLng = Number(ev.latLng.lng().toFixed(6));
              onRelocateHotel(nextLat, nextLng);
            }}
          >
            <div className="flex flex-col items-center cursor-grab active:cursor-grabbing">
              <div className="px-2.5 py-1 rounded-lg bg-violet-700 text-white border-2 border-white shadow-md flex items-center gap-1.5 text-[11px] font-bold whitespace-nowrap">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span className="max-w-[140px] truncate">{hotel.name}</span>
                <span className="font-mono tabular-nums bg-violet-900/60 px-1.5 py-0.5 rounded text-[10px]">
                  {referentRate}€
                </span>
              </div>
              <div className="w-2.5 h-2.5 bg-violet-700 rotate-45 -mt-1.5 border-r border-b border-white" />
            </div>
          </AdvancedMarker>

          {/* 2. AUTRES HÔTELS DU GROUPE */}
          {territorialOtherHotels.map((oth) => (
            <AdvancedMarker
              key={oth.id}
              position={{ lat: oth.lat, lng: oth.lng }}
              title={oth.name}
              zIndex={450}
              onClick={() => setSelectedTarget({ kind: 'other_hotel', hotel: oth })}
            >
              <Pin background="#2563eb" borderColor="#ffffff" glyphColor="#ffffff" scale={0.9} />
            </AdvancedMarker>
          ))}

          {/* 3. CONCURRENTS COMPSET (Tarifs live & écart vs Hôtel Référent) */}
          {visibleCompetitors.map((comp) => {
            const isHovered = hoveredCompetitorId === comp.id;
            const diff = comp.currentRate - referentRate;
            const chipClasses = comp.isSoldOut
              ? 'bg-slate-800 text-white border-slate-400'
              : diff < -10
              ? 'bg-rose-600 text-white border-white'
              : diff > 10
              ? 'bg-emerald-600 text-white border-white'
              : 'bg-sky-600 text-white border-white';

            return (
              <AdvancedMarker
                key={comp.id}
                position={{ lat: comp.lat!, lng: comp.lng! }}
                title={`${comp.name} (${comp.isSoldOut ? 'Complet' : `${comp.currentRate}€`})`}
                zIndex={isHovered ? 900 : 520}
                onClick={() => setSelectedTarget({ kind: 'competitor', competitor: comp })}
              >
                <div
                  className={`flex flex-col items-center transition-transform ${
                    isHovered ? 'scale-115' : 'hover:scale-105'
                  }`}
                >
                  <div
                    className={`px-2 py-0.5 rounded-md border text-[10.5px] font-bold font-mono tabular-nums shadow-sm whitespace-nowrap ${chipClasses} ${
                      isHovered ? 'ring-2 ring-amber-400' : ''
                    }`}
                  >
                    {comp.isSoldOut ? 'Complet' : `${comp.currentRate}€`}
                  </div>
                  <div className="w-1.5 h-1.5 rounded-full bg-slate-900 border border-white mt-0.5" />
                </div>
              </AdvancedMarker>
            );
          })}

          {/* 4. LIEUX & ÉVÉNEMENTS */}
          {visibleVenues.map(({ venue, venueEvents, hasEvents, pinColor }) => {
            const isHovered = hoveredVenueId === venue.id;
            return (
              <AdvancedMarker
                key={venue.id}
                position={{ lat: venue.lat, lng: venue.lng }}
                title={venue.name}
                zIndex={isHovered ? 880 : hasEvents ? 350 : 120}
                onClick={() => {
                  setSelectedTarget({ kind: 'venue', venue, venueEvents });
                  onSelectVenue(venue, venueEvents);
                }}
              >
                <div
                  className={`transition-transform ${isHovered ? 'scale-120' : 'hover:scale-105'}`}
                >
                  <Pin
                    background={pinColor}
                    borderColor="#ffffff"
                    glyphColor="#ffffff"
                    glyph={hasEvents ? String(venueEvents.length) : undefined}
                    scale={isHovered ? 1.15 : hasEvents ? 1.0 : 0.8}
                  />
                </div>
              </AdvancedMarker>
            );
          })}

          {/* 5. INFOWINDOW DÉCLARATIVE */}
          {selectedTarget?.kind === 'hotel' && (
            <InfoWindow
              position={{ lat: selectedTarget.hotel.lat, lng: selectedTarget.hotel.lng }}
              onCloseClick={() => setSelectedTarget(null)}
            >
              <div className="p-1 max-w-[260px] text-slate-900 space-y-1.5 font-sans">
                <div className="text-[10px] font-bold uppercase tracking-wider text-violet-700">
                  Hôtel Référent Flowtym
                </div>
                <div className="text-xs font-extrabold text-slate-900">
                  {selectedTarget.hotel.name}
                </div>
                <div className="text-[11px] text-slate-600">{selectedTarget.hotel.address}</div>
                <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                  GPS : {selectedTarget.hotel.lat.toFixed(5)}, {selectedTarget.hotel.lng.toFixed(5)}
                </div>
                <div className="pt-1.5 border-t border-slate-200 flex items-center justify-between text-[11px] tabular-nums">
                  <span>
                    Chambres : <strong>{selectedTarget.hotel.roomCount}</strong>
                  </span>
                  <span>
                    BAR réf : <strong>{referentRate}€</strong>
                  </span>
                </div>
                {onRelocateHotel && (
                  <div className="text-[10px] text-violet-700 font-medium pt-0.5">
                    Astuce : glissez ce marqueur sur la carte pour ajuster la position GPS exacte.
                  </div>
                )}
              </div>
            </InfoWindow>
          )}

          {selectedTarget?.kind === 'other_hotel' && (
            <InfoWindow
              position={{ lat: selectedTarget.hotel.lat, lng: selectedTarget.hotel.lng }}
              onCloseClick={() => setSelectedTarget(null)}
            >
              <div className="p-1 max-w-[220px] text-slate-900 font-sans space-y-1">
                <div className="text-[10px] font-bold text-blue-600 uppercase">
                  Établissement du groupe
                </div>
                <div className="text-xs font-bold">{selectedTarget.hotel.name}</div>
                <div className="text-[11px] text-slate-600">{selectedTarget.hotel.address}</div>
              </div>
            </InfoWindow>
          )}

          {selectedTarget?.kind === 'competitor' &&
            selectedTarget.competitor.lat !== undefined &&
            selectedTarget.competitor.lng !== undefined && (
              <InfoWindow
                position={{
                  lat: selectedTarget.competitor.lat,
                  lng: selectedTarget.competitor.lng,
                }}
                onCloseClick={() => setSelectedTarget(null)}
              >
                <div className="p-1 max-w-[260px] text-slate-900 font-sans space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase text-sky-700">
                    <span>Concurrent CompSet · {selectedTarget.competitor.stars}★</span>
                    <span>
                      {selectedTarget.competitor.isFullyComparable === false
                        ? 'Non comparable'
                        : 'Comparable'}
                    </span>
                  </div>
                  <div className="text-xs font-extrabold text-slate-900">
                    {selectedTarget.competitor.name}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {selectedTarget.competitor.address}
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between text-xs tabular-nums">
                    <div>
                      <div className="text-[10px] text-slate-500">Tarif observé</div>
                      <div className="font-bold text-slate-900">
                        {selectedTarget.competitor.isSoldOut
                          ? 'Complet (Sold-out)'
                          : `${selectedTarget.competitor.currentRate}€`}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] text-slate-500">Écart vs vous</div>
                      <div
                        className={`font-bold ${
                          selectedTarget.competitor.currentRate - referentRate >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {selectedTarget.competitor.currentRate - referentRate >= 0 ? '+' : ''}
                        {selectedTarget.competitor.currentRate - referentRate}€
                      </div>
                    </div>
                  </div>
                  <div className="text-[10.5px] text-slate-500 tabular-nums">
                    Distance : {(selectedTarget.competitor.distanceMeters / 1000).toFixed(2)} km ·{' '}
                    {selectedTarget.competitor.roomType}
                  </div>
                </div>
              </InfoWindow>
            )}

          {selectedTarget?.kind === 'venue' && (
            <InfoWindow
              position={{ lat: selectedTarget.venue.lat, lng: selectedTarget.venue.lng }}
              onCloseClick={() => setSelectedTarget(null)}
            >
              <div className="p-1 max-w-[280px] text-slate-900 font-sans space-y-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  {selectedTarget.venue.type} · {selectedTarget.venue.commune || selectedTarget.venue.city}
                </div>
                <div className="text-xs font-extrabold text-slate-900">
                  {selectedTarget.venue.name}
                </div>
                <div className="flex gap-3 text-[11px] text-slate-600 bg-slate-50 px-2 py-1 rounded border border-slate-200 tabular-nums">
                  <span>
                    Distance : <strong>{selectedTarget.venue.distanceKm} km</strong>
                  </span>
                  <span>
                    Trajet : <strong>~{selectedTarget.venue.driveTimeMins} min</strong>
                  </span>
                </div>
                {selectedTarget.venueEvents.length > 0 ? (
                  <div className="pt-1 border-t border-slate-200 space-y-1">
                    {selectedTarget.venueEvents.slice(0, 3).map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => onSelectEvent(ev)}
                        className="w-full text-left p-1 rounded hover:bg-violet-50 flex items-center justify-between gap-2 text-[11px] cursor-pointer"
                      >
                        <span className="font-semibold text-slate-800 truncate">{ev.title}</span>
                        <span className="font-bold text-violet-700 shrink-0 tabular-nums">
                          {ev.scoreBreakdown.finalRMScore}/100
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-400 italic">
                    Aucun événement actif sur cette période
                  </div>
                )}
              </div>
            </InfoWindow>
          )}
        </GoogleMap>
      </APIProvider>

      {apiLoadError && (
        <div className="absolute inset-0 z-30 bg-slate-900/90 text-white p-6 flex flex-col items-center justify-center text-center space-y-3">
          <AlertTriangle className="w-7 h-7 text-rose-400" />
          <p className="text-xs text-slate-200 max-w-md">{apiLoadError}</p>
        </div>
      )}

      {/* TOP FLOATING OVERLAY: TERRITORY & RECENTER */}
      <div className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2 pointer-events-auto">
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-2.5">
          <MapPin className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
          <div>
            <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300 uppercase tracking-wider">
              Territoire actif · Zoom <span className="tabular-nums">{currentZoom}</span>
            </div>
            <div className="text-xs font-extrabold text-slate-900 dark:text-slate-100">
              {territory.territoryName}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setRecenterSignal((s) => s + 1)}
          className="bg-white/95 dark:bg-slate-900/95 hover:bg-violet-50 dark:hover:bg-violet-950/50 text-slate-700 dark:text-slate-300 hover:text-violet-700 dark:hover:text-violet-300 font-bold text-xs px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          title={`Recentrer sur ${territory.territoryName}`}
        >
          <Crosshair className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
          <span>Recentrer</span>
        </button>

        <div className="hidden lg:flex items-center gap-1.5 bg-slate-900/85 text-white text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-slate-700/60 whitespace-nowrap">
          <Navigation className="w-3 h-3 text-emerald-400" />
          <span>{visibleCompetitors.length} concurrents · {visibleVenues.length} lieux</span>
        </div>
      </div>

      {/* FLOATING COMPACT LEGEND */}
      <div className="absolute bottom-4 left-4 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md p-3 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm text-[11px] text-slate-700 dark:text-slate-300 pointer-events-auto space-y-1.5 hidden sm:block max-w-xs">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 pb-0.5 border-b border-slate-100 dark:border-slate-800">
          Légende Carte RM & CompSet
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-600 shrink-0" />
          <span>Impact Élevé (Rayon 15 km)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
          <span>Impact Moyen (Rayon 8 km)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
          <span>Impact Restreint (Rayon 3 km)</span>
        </div>
        {showCompetitors && (
          <div className="flex items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
            <span className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[9px] font-mono font-bold">
              €
            </span>
            <span>Tarif CompSet live (Vert &gt; vous · Rouge &lt; vous)</span>
          </div>
        )}
        <div className="flex items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
          <span className="w-2.5 h-2.5 rounded-full bg-violet-700 shrink-0" />
          <span className="font-bold text-violet-900 dark:text-violet-200 truncate">{hotel.name}</span>
        </div>
      </div>
    </div>
  );
};
