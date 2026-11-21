// @vitest-environment happy-dom
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Hotel } from '../../types';

// Activer le mode React 19 act() pour happy-dom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Mock Supabase en mémoire pour simuler latence, erreurs réseau/RLS et vérifier l'ordre exact d'écriture DB
const mockDb = vi.hoisted(() => ({
  configured: true,
  hotels: new Map<string, { id: string; external_id: string }>(),
  states: new Map<string, any>(),
  history: [] as any[],
  nextHistorySeq: 1,
  stateUpsertError: null as { message: string; code?: string } | null,
  stateUpsertDelayMs: 0,
  reset() {
    this.configured = true;
    this.hotels.clear();
    this.states.clear();
    this.history = [];
    this.nextHistorySeq = 1;
    this.stateUpsertError = null;
    this.stateUpsertDelayMs = 0;
  },
}));

vi.mock('../supabaseClient', () => {
  const buildQuery = (table: string) => {
    const filters: Record<string, any> = {};
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const api: any = {
      select: () => api,
      eq: (col: string, val: any) => {
        filters[col] = val;
        return api;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return api;
      },
      limit: (n: number) => {
        limitCount = n;
        return api;
      },
      maybeSingle: async () => {
        if (table === 'hotels') {
          return { data: mockDb.hotels.get(filters.external_id) ?? null, error: null };
        }
        if (table === 'daily_inventory_states') {
          const row = mockDb.states.get(`${filters.external_hotel_id}::${filters.stay_date}`) ?? null;
          return { data: row ? { ...row } : null, error: null };
        }
        return { data: null, error: null };
      },
      upsert: async (payload: any) => {
        if (table === 'daily_inventory_states') {
          if (mockDb.stateUpsertDelayMs > 0) {
            await new Promise((r) => setTimeout(r, mockDb.stateUpsertDelayMs));
          }
          if (mockDb.stateUpsertError) {
            return { data: null, error: mockDb.stateUpsertError };
          }
          mockDb.states.set(`${payload.external_hotel_id}::${payload.stay_date}`, { ...payload });
          return { data: { ...payload }, error: null };
        }
        return { data: payload, error: null };
      },
      insert: (payload: any) => ({
        select: () => ({
          single: async () => {
            if (table === 'daily_inventory_history') {
              const row = { ...payload, id: `hist-${mockDb.nextHistorySeq++}` };
              mockDb.history.push(row);
              return { data: { id: row.id }, error: null };
            }
            return { data: { id: 'mock-id' }, error: null };
          },
        }),
      }),
      delete: () => {
        const delFilters: Record<string, any> = {};
        const delApi: any = {
          eq: (col: string, val: any) => {
            delFilters[col] = val;
            if (table === 'daily_inventory_states' && delFilters.external_hotel_id && delFilters.stay_date) {
              mockDb.states.delete(`${delFilters.external_hotel_id}::${delFilters.stay_date}`);
            }
            return Promise.resolve({ error: null });
          },
        };
        return delApi;
      },
      then: (resolve: (val: any) => void) => {
        if (table === 'daily_inventory_states') {
          const rows = Array.from(mockDb.states.values()).filter((r) =>
            filters.external_hotel_id ? r.external_hotel_id === filters.external_hotel_id : true
          );
          if (orderCol) {
            rows.sort((a, b) =>
              orderAsc
                ? String(a[orderCol!]).localeCompare(String(b[orderCol!]))
                : String(b[orderCol!]).localeCompare(String(a[orderCol!]))
            );
          }
          resolve({ data: rows, error: null });
          return;
        }
        if (table === 'daily_inventory_history') {
          let rows = mockDb.history.filter((r) =>
            filters.external_hotel_id ? r.external_hotel_id === filters.external_hotel_id : true
          );
          if (orderCol) {
            rows = [...rows].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!]).localeCompare(String(b[orderCol!]))
                : String(b[orderCol!]).localeCompare(String(a[orderCol!]))
            );
          }
          if (limitCount !== null) rows = rows.slice(0, limitCount);
          resolve({ data: rows, error: null });
          return;
        }
        resolve({ data: [], error: null });
      },
    };
    return api;
  };

  return {
    DEFAULT_SUPABASE_URL: 'https://mock.supabase.co',
    FLOWTYM_CORE_TABLES: [],
    isSupabaseConfigured: () => mockDb.configured,
    getSupabaseClient: () => ({
      from: (table: string) => buildQuery(table),
      channel: () => ({
        on: function () {
          return this;
        },
        subscribe: () => ({}),
      }),
      removeChannel: () => {},
    }),
    getSupabaseCredentials: () => ({ url: 'https://mock.supabase.co', anonKey: 'mock-key' }),
    saveSupabaseCredentials: () => {},
    testSupabaseConnection: async () => ({ success: true, message: 'OK' }),
  };
});

// Mock contextes Theme/Auth et Recharts (pas de SVG resize observer nécessaire pour la grille)
vi.mock('../../contexts/ThemeContext', () => ({
  useTheme: () => ({
    theme: 'light',
    toggleTheme: () => {},
    chartTokens: {
      gridStroke: '#e2e8f0',
      axisText: '#64748b',
      tooltipBg: '#ffffff',
      tooltipBorder: '#e2e8f0',
      tooltipText: '#0f172a',
    },
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'WaliLarabi@gmail.com', role: 'admin' },
  }),
}));

vi.mock('recharts', () => {
  const Stub: React.FC<any> = ({ children }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Stub,
    ComposedChart: Stub,
    Line: Stub,
    Bar: Stub,
    XAxis: Stub,
    YAxis: Stub,
    CartesianGrid: Stub,
    Tooltip: Stub,
    Legend: Stub,
    Area: Stub,
  };
});

import { RateIntelligenceView } from '../../components/pricing/RateIntelligenceView';
import {
  clearInventoryFallbackStore,
  getDailyInventoryState,
  resetInventoryAvailabilityCache,
  updateManualAvailableRooms,
} from '../inventoryAvailabilityService';
import {
  clearCentralizedCompetitiveRepository,
  ingestCompetitiveSnapshots,
  buildSeriesKey,
  CompetitiveRateSnapshot,
} from '../competitiveRateRepository';
import { clearImportedLighthouseDatasets } from '../lighthouseAnalysisEngine';
import { getTodayDateStr } from '../rateIntelligenceService';

const TEST_HOTEL: Hotel = {
  id: 'hotel-dom-chain-test',
  name: 'Folkestone Opéra DOM Test',
  group: 'Flowtym',
  city: 'Paris',
  country: 'France',
  address: '9 Rue Castellane, 75008 Paris',
  lat: 48.8722,
  lng: 2.3245,
  stars: 4,
  roomCount: 45,
  segment: 'Boutique',
  baseADR: 220,
};

function addDaysFromBase(baseIso: string, offset: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
}

async function flushMicrotasks(rounds: number = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setReactInputValue(input: HTMLInputElement, nextValue: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  nativeSetter?.call(input, nextValue);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function simulateTypeReplaceSelected(input: HTMLInputElement, digits: string) {
  // Simuler la frappe clavier sur un input dont le texte est sélectionné (ou non)
  const start = input.selectionStart ?? 0;
  const end = input.selectionEnd ?? input.value.length;
  const nextVal = input.value.slice(0, start) + digits + input.value.slice(end);
  setReactInputValue(input, nextVal);
  try {
    input.setSelectionRange(start + digits.length, start + digits.length);
  } catch {
    // ignore
  }
}

function dispatchKey(el: HTMLElement, key: string, opts?: { shiftKey?: boolean }) {
  el.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      code: key === 'Enter' ? 'Enter' : key,
      shiftKey: Boolean(opts?.shiftKey),
      bubbles: true,
      cancelable: true,
    })
  );
}

describe('Saisie clavier en chaîne (Pricing Intelligent DOM)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let toastMessages: string[];
  let dates12: string[];

  beforeEach(async () => {
    localStorage.clear();
    mockDb.reset();
    mockDb.hotels.set(TEST_HOTEL.id, { id: 'uuid-dom-test', external_id: TEST_HOTEL.id });
    resetInventoryAvailabilityCache();
    clearInventoryFallbackStore();
    clearCentralizedCompetitiveRepository(TEST_HOTEL.id);
    clearImportedLighthouseDatasets(TEST_HOTEL.id);

    toastMessages = [];
    const today = getTodayDateStr();
    dates12 = Array.from({ length: 12 }, (_, i) => addDaysFromBase(today, i));

    // Créer 12 dates réelles dans le compset centralisé (données réelles sans démo fictive)
    const nowIso = new Date().toISOString();
    const snapshots = dates12.map((dStr, idx) => ({
      id: `snap-${idx}`,
      batchId: 'batch-dom-test',
      hotelId: TEST_HOTEL.id,
      competitorName: 'Hôtel Madeleine Haussmann',
      isReferenceHotel: false,
      stars: 4,
      stayDate: dStr,
      roomType: 'Standard',
      ratePlan: 'BAR',
      bookingConditions: 'Flexible',
      cancellationPolicy: 'Flexible',
      breakfastIncluded: false,
      losNights: 1,
      occupancyGuests: 2,
      pos: 'Booking.com',
      currency: 'EUR',
      rateEur: 200 + idx * 5,
      status: 'disponible' as const,
      statusLabel: `${200 + idx * 5} €`,
      isSoldOut: false,
      demandIndex: 45 + idx,
      sourceProvider: 'Lighthouse',
      fileName: 'test-lighthouse.xlsx',
      observedAt: nowIso,
    }));
    ingestCompetitiveSnapshots(TEST_HOTEL.id, snapshots, {
      batchId: 'batch-dom-test',
      fileName: 'test-lighthouse.xlsx',
      sourceProvider: 'Lighthouse',
      observedAt: nowIso,
      dateRange: `${dates12[0]}..${dates12[dates12.length - 1]}`,
    }, { silent: true });

    // Pré-remplir les 12 dates avec des disponibilités initiales (30..41) pour tester aussi la sélection complète de l'ancienne valeur
    for (let i = 0; i < dates12.length; i++) {
      await updateManualAvailableRooms({
        hotel: TEST_HOTEL,
        stayDate: dates12[i],
        newAvailableRooms: 30 + i,
        currentVisibleAvailableRooms: 45,
        actorEmail: 'WaliLarabi@gmail.com',
      });
    }
    mockDb.history = []; // Réinitialiser le compteur d'historique pour mesurer uniquement les saisies clavier

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root.render(
        <RateIntelligenceView
          hotel={TEST_HOTEL}
          events={[]}
          onShowToast={(msg) => toastMessages.push(msg)}
          initialTab="grid"
        />
      );
    });
    await flushMicrotasks(6);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    container?.remove();
  });

  it('couvre le cycle complet : 1 clic -> saisie -> Entrée -> ligne suivante auto-focus + valeur entièrement sélectionnée -> 12 saisies consécutives + dernière ligne', async () => {
    // 1. Vérifier que les 12 lignes sont bien rendues dans le tableau
    const firstRowButton = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('30 ch.')
    ) as HTMLButtonElement | undefined;
    expect(firstRowButton).toBeDefined();

    // 2. Premier clic unique de la souris sur la première cellule Dispo (30 ch.)
    await act(async () => {
      firstRowButton!.click();
    });
    await flushMicrotasks(2);

    // 3. Vérifier focus + sélection complète de l'ancienne valeur ('30')
    let activeInput = container.querySelector(`input[data-inline-dispo-date="${dates12[0]}"]`) as HTMLInputElement;
    expect(activeInput).not.toBeNull();
    expect(document.activeElement).toBe(activeInput);
    expect(activeInput.value).toBe('30');
    expect(activeInput.selectionStart).toBe(0);
    expect(activeInput.selectionEnd).toBe(2);

    // 4. Enchaînement exclusivement au clavier sur les 12 lignes consécutives (0 intervention souris)
    const targetValues = [22, 19, 17, 15, 14, 12, 10, 9, 8, 7, 6, 5];

    for (let i = 0; i < dates12.length; i++) {
      const currentDate = dates12[i];
      const currentInput = container.querySelector(
        `input[data-inline-dispo-date="${currentDate}"]`
      ) as HTMLInputElement;

      expect(currentInput).not.toBeNull();
      expect(document.activeElement).toBe(currentInput);

      // Ancienne valeur entièrement sélectionnée prête à être remplacée directement
      const expectedOldVal = String(30 + i);
      expect(currentInput.value).toBe(expectedOldVal);
      expect(currentInput.selectionStart).toBe(0);
      expect(currentInput.selectionEnd).toBe(expectedOldVal.length);

      // Frappe clavier remplace intégralement l'ancienne valeur + Entrée
      await act(async () => {
        simulateTypeReplaceSelected(currentInput, String(targetValues[i]));
      });
      expect(currentInput.value).toBe(String(targetValues[i]));

      await act(async () => {
        dispatchKey(currentInput, 'Enter');
      });
      await flushMicrotasks(6);

      // Vérifier l'enregistrement immédiat en base de données
      expect(mockDb.states.get(`${TEST_HOTEL.id}::${currentDate}`)?.available_rooms).toBe(targetValues[i]);
      expect(getDailyInventoryState(TEST_HOTEL.id, currentDate)?.availableRooms).toBe(targetValues[i]);

      if (i < dates12.length - 1) {
        // Le curseur doit être passé automatiquement à la ligne suivante sans clic souris
        const nextDate = dates12[i + 1];
        const nextInput = container.querySelector(
          `input[data-inline-dispo-date="${nextDate}"]`
        ) as HTMLInputElement;
        expect(nextInput).not.toBeNull();
        expect(document.activeElement).toBe(nextInput);
      } else {
        // Dernière ligne atteinte : aucune erreur, sortie propre du mode édition
        const anyOpenInput = container.querySelector('input[data-inline-dispo-date]');
        expect(anyOpenInput).toBeNull();
      }
    }

    // 5. Vérifier que les 12 saisies ont toutes été historisées en base avec le bon Pickup
    expect(mockDb.history).toHaveLength(12);
    expect(mockDb.history.map((h) => h.new_available)).toEqual(targetValues);
    expect(mockDb.history.map((h) => h.pickup_delta)).toEqual(
      targetValues.map((v, i) => 30 + i - v)
    );
    expect(toastMessages.length).toBeGreaterThanOrEqual(12);
  });

  it('empêche les doubles enregistrements sur pression répétée de Entrée et préserve les frappes rapides sous latence réseau', async () => {
    mockDb.stateUpsertDelayMs = 45;

    const firstBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('30 ch.')
    ) as HTMLButtonElement;

    await act(async () => {
      firstBtn.click();
    });
    await flushMicrotasks(2);

    const row1Input = container.querySelector(`input[data-inline-dispo-date="${dates12[0]}"]`) as HTMLInputElement;
    await act(async () => {
      simulateTypeReplaceSelected(row1Input, '21');
    });

    // Presser Entrée 3 fois très rapidement pendant que la sauvegarde (45ms) est en cours
    await act(async () => {
      dispatchKey(row1Input, 'Enter');
      dispatchKey(row1Input, 'Enter');
      dispatchKey(row1Input, 'Enter');
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    await flushMicrotasks(4);

    // Une seule écriture en base pour la ligne 1 et curseur avancé d'exactement 1 ligne (ligne 2, pas sautée!)
    expect(mockDb.history.filter((h) => h.stay_date === dates12[0])).toHaveLength(1);
    const row2Input = container.querySelector(`input[data-inline-dispo-date="${dates12[1]}"]`) as HTMLInputElement;
    expect(row2Input).not.toBeNull();
    expect(document.activeElement).toBe(row2Input);
    expect(row2Input.value).toBe('31');
    expect(row2Input.selectionStart).toBe(0);
    expect(row2Input.selectionEnd).toBe(2);

    // Maintenant tester frappe clavier rapide ('1' '7' + Entrée) pendant la latence de la ligne 2
    await act(async () => {
      simulateTypeReplaceSelected(row2Input, '17');
      dispatchKey(row2Input, 'Enter');
      // L'utilisateur tape '1' '4' immédiatement pendant que la ligne 2 sauvegarde (45ms)
      dispatchKey(row2Input, '1');
      dispatchKey(row2Input, '4');
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    await flushMicrotasks(4);

    expect(mockDb.states.get(`${TEST_HOTEL.id}::${dates12[1]}`)?.available_rooms).toBe(17);
    const row3Input = container.querySelector(`input[data-inline-dispo-date="${dates12[2]}"]`) as HTMLInputElement;
    expect(row3Input).not.toBeNull();
    expect(document.activeElement).toBe(row3Input);
    // Les chiffres '14' saisis pendant la latence n'ont pas été perdus et pré-remplissent directement la ligne 3!
    expect(row3Input.value).toBe('14');
  });

  it('conserve la valeur saisie, affiche une erreur explicite et ne passe pas à la ligne suivante en cas d’échec DB ou validation', async () => {
    const firstBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('30 ch.')
    ) as HTMLButtonElement;

    await act(async () => {
      firstBtn.click();
    });
    await flushMicrotasks(2);

    const row1Input = container.querySelector(`input[data-inline-dispo-date="${dates12[0]}"]`) as HTMLInputElement;

    // 1. Erreur de validation hors capacité (99 > 45 chambres)
    await act(async () => {
      simulateTypeReplaceSelected(row1Input, '99');
      dispatchKey(row1Input, 'Enter');
    });
    await flushMicrotasks(4);

    // Reste sur la ligne 1 avec la valeur '99' et un message d'erreur explicite
    const stillRow1Invalid = container.querySelector(`input[data-inline-dispo-date="${dates12[0]}"]`) as HTMLInputElement;
    expect(stillRow1Invalid).not.toBeNull();
    expect(stillRow1Invalid.value).toBe('99');
    expect(document.activeElement).toBe(stillRow1Invalid);
    expect(container.textContent).toContain('Valeur hors capacité');

    // 2. Erreur réseau / RLS Supabase simulée avec valeur valide ('24')
    mockDb.stateUpsertError = { message: 'Network timeout while saving inventory', code: '500' };
    await act(async () => {
      simulateTypeReplaceSelected(stillRow1Invalid, '24');
      dispatchKey(stillRow1Invalid, 'Enter');
    });
    await flushMicrotasks(6);

    // Ne passe PAS silencieusement à la ligne suivante : reste sur ligne 1 avec '24' et erreur visible
    const stillRow1Err = container.querySelector(`input[data-inline-dispo-date="${dates12[0]}"]`) as HTMLInputElement;
    expect(stillRow1Err).not.toBeNull();
    expect(stillRow1Err.value).toBe('24');
    expect(document.activeElement).toBe(stillRow1Err);
    expect(container.querySelector(`input[data-inline-dispo-date="${dates12[1]}"]`)).toBeNull();
    expect(container.textContent).toContain("Échec d'enregistrement");
    expect(mockDb.states.get(`${TEST_HOTEL.id}::${dates12[0]}`)?.available_rooms).toBe(30);

    // 3. Dès que le réseau revient, ré-appuyer sur Entrée sauvegarde '24' et passe à la ligne 2
    mockDb.stateUpsertError = null;
    await act(async () => {
      dispatchKey(stillRow1Err, 'Enter');
    });
    await flushMicrotasks(6);

    expect(mockDb.states.get(`${TEST_HOTEL.id}::${dates12[0]}`)?.available_rooms).toBe(24);
    const row2Input = container.querySelector(`input[data-inline-dispo-date="${dates12[1]}"]`) as HTMLInputElement;
    expect(row2Input).not.toBeNull();
    expect(document.activeElement).toBe(row2Input);
  });
});
