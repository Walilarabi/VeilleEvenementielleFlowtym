/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fullSchemaSql from './migrations/00_complete_flowtym_schema.sql?raw';
import ratePlanningSql from './migrations/01_bidirectional_rate_planning.sql?raw';
import historicalEngineSql from './migrations/02_historical_and_predictive_engine.sql?raw';
import rateConfigCenterSql from './migrations/03_rate_configuration_center.sql?raw';
import fullInterconnectionSql from './migrations/04_full_rms_interconnection_and_rls.sql?raw';
import universalConnectorsSql from './migrations/05_universal_connectors_and_planning.sql?raw';
import integrationsRlsSql from './migrations/06_integrations_rls_hardening.sql?raw';
import geoCompetitorsSql from './migrations/07_geo_competitors_and_rls.sql?raw';
import competitiveRateHistorySql from './migrations/08_competitive_rate_history.sql?raw';
import dailyInventoryAvailabilitySql from './migrations/09_daily_inventory_availability.sql?raw';
import rateValidationPersistenceSql from './migrations/10_rate_validation_persistence.sql?raw';

export const COMPETITIVE_SNAPSHOTS_MIGRATION_SQL = competitiveRateHistorySql;
export const INVENTORY_AVAILABILITY_MIGRATION_SQL = dailyInventoryAvailabilitySql;
export const RATE_VALIDATION_MIGRATION_SQL = rateValidationPersistenceSql;

export const FULL_SUPABASE_SQL = [
  fullSchemaSql,
  ratePlanningSql,
  historicalEngineSql,
  rateConfigCenterSql,
  fullInterconnectionSql,
  universalConnectorsSql,
  integrationsRlsSql,
  geoCompetitorsSql,
  competitiveRateHistorySql,
  dailyInventoryAvailabilitySql,
  rateValidationPersistenceSql,
].join('\n\n');
