/** Régénère docs/api/flowtym-integration-v1.openapi.json depuis le modèle canonique. Usage : npx tsx scripts/generate-openapi.ts */
import { writeFileSync } from "node:fs";
import { buildOpenApiSpec } from "../supabase/functions/revenue-api/_shared/connectivity/openapi.ts";

writeFileSync(new URL("../docs/api/flowtym-integration-v1.openapi.json", import.meta.url), JSON.stringify(buildOpenApiSpec(), null, 2) + "\n");
console.log("docs/api/flowtym-integration-v1.openapi.json régénéré");
