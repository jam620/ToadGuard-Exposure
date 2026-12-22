# CLAUDE.md

## 1. Project Overview
Plataforma de monitoreo de filtraciones de credenciales y chatter en dark‑web/Telegram, con enriquecimiento de IOCs y automatización de remediación.  
Stack: TypeScript, React, Cloudflare Workers (backend), D1 (SQLite), OAuth 2.0, Chart.js.

## 2. Architecture Map
- `/src/collector` – Workers que recolectan datos de fuentes externas (APIs simuladas, web scraping).  
- `/src/normalizer` – Funciones que convierten registros crudos a esquema estándar.  
- `/src/detector` – Lógica de detección, enriquecimiento (OTX, AbuseIPDB) y generación de alertas.  
- `/src/api` – Endpoints REST/GraphQL para consultar fugas y gestionar configuraciones.  
- `/src/web` – Aplicación React (dashboard, tablas, gráficos, filtros).  
- `/infra` – Scripts de despliegue (wrangler, migrations D1).  
- `/tests` – Tests unitarios e integración (Vitest, Playwright).  
- `wrangler.toml` – Configuración de Cloudflare Workers.  
- `package.json` – Dependencias y scripts (dev, test, build, deploy).

## 3. Common Commands
- `bun install` – Instalar dependencias.  
- `bun run dev` – Iniciar Workers y dev server de React (localhost:5173).  
- `bun run test` – Ejecutar suite de pruebas.  
- `bun run lint` – Ejecutar ESLint + Prettier.  
- `bun run build` – Bundlar frontend para producción.  
- `bun run deploy` – Desplegar Workers a través de Wrangler.  
- `bun run migrate` – Aplicar migraciones D1.
- `bun run typecheck` – Requisito de CI junto con `test` y `lint`.

## 4. Code Conventions (no cubiertas por linter/formatter)
- Usar **named exports** en módulos TypeScript; evitar `export default` salvo en componentes React principales.  
- Nombrar archivos con `kebab-case`; componentes React con `PascalCase`.  
- Agrupar imports: primero tipos, luego librerías externas, luego módulos internos.  
- Todos los objetos de fuga deben seguir la interfaz `LeakRecord` definida en `src/types.ts`.  
- Los Workers deben recibir configuración únicamente mediante variables de entorno vinculadas en `wrangler.toml` (no hardcodear secrets).

## 5. Gotchas & Warnings
- El agente tiende a crear nuevas carpetas al generar tests; explícitamente indicar que los tests van en `__tests__` al lado del archivo bajo prueba o en la carpeta `/tests` según convención del proyecto.  
- Al solicitar llamadas a APIs externas, el agente puede olvidar agregar manejo de errores y timeouts; revisar siempre los bloques `try/catch` y los parámetros de `fetch`.  
- Los secrets de producción nunca deben aparecer en prompts; usar la bandera de seguridad de Claude Code para bloquear escritura en `.env` y `secrets.json`.  
- El agente a veces genera componentes React con estado innecesario; preferir derivar estado de props o usar React Query para datos del servidor.

## 6. Git & Workflow
- Rama principal: `main`.  
- Ramas de feature: `feature/<short-description>`.  
- Mensajes de commit: `tipo(scope): descripción breve` (ej. `feat(api): agregar endpoint /enrich`).  
- Pull Requests deben pasar revisión humana y todos los checks de CI (test, lint, build) antes del merge.  
- Despliegues a staging se hacen automáticamente al mergear en `main` mediante GitHub Actions (script generado por Claude Code).

## 7. Pointers (Progressive Disclosure)
- Para patrones de autenticación y RBAC, ver `src/auth/README.md`.  
- Para esquemas D1 y migraciones, ver `infra/d1/README.md`.  
- Para configuración de webhooks y integraciones SIEM, ver `src/api/webhooks.md`.  
- `CONTRIBUTING.md` y `RELEASE.md` no existen aún (referencias pendientes de crear).

## 8. Estado del proyecto (memoria, actualizado 2026-12-21)

### Sesión del 2026-12-21 (rama `feature/collector-fetch-logging`, pendiente de PR a `main`)
- **MERGEADO el 2026-12-22**: el operador hizo `git merge --no-ff` local y subió `main` (`bb09c6c`, padres `524221c` + `c829f9f`). El PR #1 en GitHub quedó "open" porque el merge fue fuera de la plataforma; no hace falta tocarlo. CI del PR en verde (4/4 jobs) antes del merge.
- **Deploy de `bb09c6c` FALLÓ en "Run D1 migrations"**: `migrate:staging` usaba el nombre de BD `toadguard` (solo existe en el env de desarrollo); staging se llama `toadguard-staging` → `Couldn't find DB with name 'toadguard'`. Corregido en la rama `fix/migrate-staging-db-name` (pendiente de llegar a `main`). Staging seguía con el código del 2026-10-12 al cierre de esta sesión.
- **Collector ya no traga errores HTTP** (`299a9f5`): `telegram-feed.ts`, `hib-feed.ts` y `rss-feed.ts` loguean `collector.fetch` con `op=<feed>-fetch-failed`, `reason=network-error|http-status` y `httpStatus`. Se loguea solo `err.name` para no filtrar el bot token en la URL.
- **Health del collector en KV** (`bc849a6`): cada feed externo persiste `collector:<source>:last` (TTL 45 días) con `{status: ok|error, at, reason, httpStatus?}`; `reason=fetch-thrown` cubre errores tras un fetch exitoso. Solo se reescribe `ok` si el registro previo no era `ok` (ahorra escrituras KV). Los feeds reciben un `onFailure` opcional; `runCollector` recolecta los fallos y persiste. Un fallo de KV nunca detiene la corrida.
- **Endpoint** `GET /api/v1/collector/health` (ADMIN, ANALYST): `{ circuitOpen, feeds: { telegram|hibp|rss: { configured, last } } }`. `configured:false` delata un feed sin configurar; `last:null` = nunca corrió o expiró.
- **Test flaky corregido** (`3aa1c15`): `rejects a tampered signature` reemplazaba los últimos 2 chars de la firma; el último char base64url tiene bits de padding ignorados, por lo que ~1/64 de las corridas la firma era idéntica y el test fallaba. Ahora altera el primer char.
- **RSS colapsado por la dedupe key** (`5cb2e46`): `sha256(dominio|fuente)` daba una sola clave para los 50 artículos del feed (mismo dominio) → 0 inserts desde 2026-08-14. Ahora la clave incluye `url`; los registros sin url conservan su clave anterior. Tras desplegar, la primera corrida insertará hasta 50 artículos (severidad INFO, sin alertas) y luego solo los nuevos.
- **Feed simulado desactivado en staging** (`8fc4a0e`): `SIMULATED_SOURCE_MAX_RECORDS = "0"` solo en `[env.staging.vars]`. Sin efecto práctico hoy (ya estaba en el tope de 2.000); las 2.000 filas históricas quedan en D1 y el dev local sigue generando datos de demo.
- Suite: 198 tests, 94.15% statements, lint y typecheck limpios.
- **PR BLOQUEADA**: este entorno no tiene credenciales de GitHub (`gh` no instalado, sin token, `git push` pide usuario). El operador subió `main` y la rama a mano el 2026-12-21 (10 commits en el PR), pero faltan por subir los commits posteriores. Para abrir el PR: `https://github.com/jam620/ToadGuard-Exposure/compare/main...feature/collector-fetch-logging`.
- **`Deploy to Staging` fallaba siempre** (fix `ac4ebab`): el workflow moría en `bun install --frozen-lockfile` porque `bun.lock` tenía `wrangler ^3.78.5` y `package.json` `^4.86.0` (7278e6a subió solo `package.json`). Las 3 últimas corridas en `main` fallaron; el deploy del 2026-10-12 fue manual con wrangler. Fix: `bun add -d wrangler@4.86.0` para sincronizar solo wrangler y sus transitivas, `package.json` intacto.
- **CI/E2E nunca había corrido en este repo** (PR #1 fue el primer run). Tres fallos encadenados, ya corregidos en la rama: (1) lockfile desincronizado (`ac4ebab`); (2) `ubuntu-latest` = Ubuntu 26.04 y Playwright 1.59.1 solo trae dependencias hasta 24.04 → jobs de Playwright fijados a `ubuntu-24.04` en `ci.yml` y `deploy-staging.yml`; (3) specs E2E rotos: `page.evaluate` sobre localStorage antes de navegar (SecurityError) y selectores ambiguos (`text=Acknowledge` caía en el `<option>` del filtro; `getByText('example.com')` también matcheaba el banner de usuario). 6/6 pasan en local.
- Para correr E2E local: `bun x wrangler dev --local --port 8787 &`, `bun run preview &`, `CI=1 bun run test:e2e --project=chromium` (necesita `dist/web` construido). Al matar los procesos en segundo plano usar `pkill -f "[v]ite preview"` (con corchetes) — sin ellos el patrón matchea la propia shell y la mata.
- **NO regenerar `bun.lock` completo sin querer**: resolver al último wrangler (4.176.x) exige Node >= 22.19 y este entorno/`wrangler build` usan Node 20. Mantener wrangler en 4.86.0 hasta actualizar Node. CI usa `bun-version: latest`, así que el primer merge verificará el lockfile allí.
- Staging verificado en vivo el 2026-12-21 (solo lectura; ver "Estado de staging"). La rama aún NO está desplegada. `/tmp/opencode/tg-keys/` ya no existe (claves regenerables).

### Completado en la sesión del 2026-10-12
- **Hardening** (`066ab77`): CORS allow-list vía `CORS_ALLOWED_ORIGINS`, `/_trigger` y vistas HTML `/dashboard`+`/leaks` tras auth, RBAC en `POST /leaks/:id/enrich`, JWT entregado por fragment (`#token=`) + cookie + logout revocable (denylist `jwt:deny:{jti}` en KV), retry de webhooks acotado (~2 min máx), inserts por `DB.batch` (chunks de 50), typecheck restaurado (`AppEnv` Hono con `Variables.jwtPayload`).
- **Tests** (`2f07c2e`): 180 tests (~93% statements). API/auth/webhooks/feeds al 100%. Helpers compartidos en `tests/helpers.ts` (fake D1/KV, par RSA para JWTs).
- **Incidente Telegram RESUELTO** (`6dae5a1` + ops): bot silencioso del 2026-05-05 al 2026-10-12. Causa raíz confirmada en vivo: `TELEGRAM_BOT_TOKEN` revocado (401), invisible 5 meses porque el código antiguo tragaba errores HTTP. Arreglos: `parseChatIds` (acepta JSON y CSV), logs de skips/fallos con `httpStatus`, health persistido en KV (`notif:telegram:last`), endpoints `GET /api/v1/notifications/telegram/health` y `POST /api/v1/notifications/telegram/test` (ADMIN). Token re-puesto por el operador → test 200 verificado.

### Lecciones del incidente (no repetir)
- NUNCA tragar respuestas HTTP fallidas de APIs externas: loguear status y persistir un health record.
- RESUELTO 2026-12-21: `fetchTelegramRecords` tragaba 401 del getUpdates. Health del collector también persistido en KV (ver arriba). Al agregar un feed nuevo: aceptar `onFailure`, pasar `reason`, y declararlo en `EXTERNAL_FEEDS` de `src/api/routes/collector.ts`.
- `rss-feed.ts` e `hib-feed.ts` tenían el mismo patrón; también corregido el 2026-12-21. Al agregar un feed nuevo, loguear todo fallo de fetch.
- Los errores D1 (`Exceeded maximum DB size` 2026-07-11, overloads desde 2026-04-27) llenaron la BD por el feed `simulated` sin cap — hoy capado a 2.000 con circuit-breaker.

### Estado de staging (verificado en vivo 2026-12-21, solo lectura)
- Worker: `https://toadguard-exposure-staging.security-headers-test.workers.dev` (cron `*/5`). Último deploy 2026-10-12 (por cambio de secret); `/_health` 200. La rama `feature/collector-fetch-logging` NO está desplegada (`/api/v1/collector/health` da 404).
- Secrets presentes: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_IDS`, `OAUTH_REDIRECT_BASE_URL`, `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` (regenerables; `/tmp/opencode/tg-keys/` ya no existe).
- Secrets FALTANTES (confirmado): `OAUTH_GOOGLE_*`, `OAUTH_GITHUB_*` (login real roto), `OTX_API_KEY`, `ABUSEIPDB_API_KEY`, `HIBP_API_KEY`.
- **Incidente #2 SIGUE ABIERTO** (confirmado): última alerta 2026-08-15 (5.899 alertas totales). `leak_records` = 2.001 filas (2.000 simulated + 1 rss), todas `enriched=1`. BD 22 MB, sin presión de tamaño.
- Causa por feed (últimos 7 días, 2.293 corridas c/u, `errors='[]'` en todas porque el código viejo traga fallos):
  - `hibp`: 0 registros en todas. `GET https://haveibeenpwned.com/api/v3/latestbreaches` sin API key responde **404** → falla silenciosamente cada 5 min. El fix de la rama lo hará visible; para que traiga datos hace falta `HIBP_API_KEY`.
  - `telegram`: 0 registros en todas. No se puede distinguir 401/403 de "sin mensajes" sin el health de la rama. Verificar tras desplegar.
  - `rss`: trae 50 registros por corrida (114.650 en 7 días) pero **0 insertados**. Causa: dedupe key por dominio (resuelto en la rama, ver arriba). Vigilar tras desplegar.
- Dedupe de alertas: dry run el 2026-12-21 dio **0 filas a borrar** (5.899 alertas, 5.899 grupos únicos); no se ejecutó nada destructivo. PERO el índice único `idx_alerts_record_rule` (migración `0004`) NO existe en staging → el dedupe de alertas a nivel BD no está activo ahí. Pendiente decisión: aplicar solo `0004` con `wrangler d1 execute ... --file infra/d1/migrations/0004_alert_dedupe_index.sql` (es `IF NOT EXISTS`, y ya se comprobó que no hay duplicados).
- CORS: `CORS_ALLOWED_ORIGINS = ""` en staging es CORRECTO por ahora. El SPA React (`dist/web`) no se despliega en ningún lado (sin `assets` en `wrangler.toml`, sin Pages); `api-client.ts` usa mismo origen por defecto y las vistas `/dashboard`+`/leaks` las sirve el propio Worker. Solo hará falta configurarlo si el SPA se publica en otro dominio.
- `SIMULATED_SOURCE_MAX_RECORDS = "0"` en staging queda activo en el próximo deploy.
