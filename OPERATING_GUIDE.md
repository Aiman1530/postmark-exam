# Operating Guide — The Office of Tomorrow (Postmark v2)

## 1. Prerequisites
- Node.js 22.12+ (or 24+/26+) with npm
- Docker Desktop / Engine with Compose v2 (for the multi-container production stack)

## 2. Local Launch (Single-Process SQL.js Profile)
```powershell
npm ci
npm run build
npm test
npm start
```
Open `http://127.0.0.1:3000/` in three browser profiles (one per desk):
| Role | Local passphrase | Allowed actions |
|---|---|---|
| `clerk` | `clerk-local` | `open`, `deliver` |
| `inspector` | `inspector-local` | `seal`, margin annotations |
| `judge` | `judge-local` | `publish`, read/export |

Client-side routes share state via URL query parameters (`?hearing=<id>&at=<version>&letter=<LETTER>`):
- `/register` — live hearing desk, Split Docket fork comparison, printable ≤150-word ruling
- `/editor` — JSON charter editor with live rule/line/col diagnostics & canonical export
- `/laboratory` — Web Worker graphs (SVG + accessible table), proofs, Mayor's Sealed Pouch, fenced jobs, and Part D Appeal Panel
- `/margins` — offline-first OR-Set CRDT annotations (unsent / acknowledged / rejected queues)
- `/journal` — journal entries, replay check, bulletin coverage prefix, JSON export

## 3. Running Both Hearings
### Hearing A: Paper Quay (`data/quay.json` + `data/morning.json`)
```powershell
node scripts/field.cjs data/morning.json harbour
node scripts/replay.cjs exports/harbour.json 2
node scripts/replay.cjs exports/harbour.json
node scripts/ruling.cjs data/quay.json summary
node scripts/ruling.cjs data/quay.json plan
```

### Hearing B: Mirror (`data/mirror.json` + `data/evening.json`)
Stop the local server and restart with `CHARTER_FILE`:
```powershell
$env:CHARTER_FILE="data/mirror.json"
$env:DB_FILE="mirror.sqlite"
npm start
```
In a second terminal:
```powershell
$env:CHARTER_FILE="data/mirror.json"
node scripts/field.cjs data/evening.json dusk
node scripts/replay.cjs exports/dusk.json
node scripts/ruling.cjs data/mirror.json summary
```

## 4. Independent Claim Checker (Zero Shared Engine Imports)
```powershell
node scripts/ruling.cjs data/quay.json claim > claim-quay.json
node scripts/checker.cjs data/quay.json claim-quay.json
node scripts/ruling.cjs data/mirror.json claim > claim-mirror.json
node scripts/checker.cjs data/mirror.json claim-mirror.json
```
Exit code is `0` when every statement verifies, `1` on first rejection (with exact JSON path & reason).

## 5. Docker Compose Stack (NGINX + 2 APIs + PG + Redis + 2 Press Workers + Observability)
```powershell
node scripts/setup.cjs
docker build -t postmark:local .
docker compose up --no-build -d --wait
docker compose ps
```
Endpoints:
- Application & API (NGINX): `http://127.0.0.1:8080/`
- OpenAPI 3.1 Spec: `http://127.0.0.1:8080/api/openapi.json`
- Prometheus (with `ServiceDown` & `PublicationStalled` alerts): `http://127.0.0.1:9090/`
- Grafana (admin / `GRAFANA_PASSWORD` from `.env`): `http://127.0.0.1:3100/`
- PostgreSQL & Redis run on the private Compose network (no host ports exposed).

Run load & fault-injection check (100 warm-up + 1,200 measured requests across 24 clients):
```powershell
$env:BASE_URL="http://127.0.0.1:8080"
node --env-file=.env scripts/load-fault.cjs
```

## 6. Offline Sync Test (OR-Set CRDT)
1. Sign in as `inspector` on `/margins` and add an annotation while online.
2. Open DevTools → Network → **Offline**. Reload the page — the Service Worker serves the cached shell and IndexedDB restores the hearing and notes.
3. Add a note and remove an existing note while offline; verify both appear in the **Unsent** queue.
4. Re-enable network; the app auto-syncs and moves acknowledged ops into **Acknowledged** (and server errors into **Rejected**).

## 7. Worker Recovery & Bulletin Reconciliation
To simulate a crashed press worker or wiped Redis stream:
```powershell
docker compose kill press-1
# Submit hearing commands — press-2 claims abandoned messages via XAUTOCLAIM
# Or inspect and rebuild durable bulletins directly from PostgreSQL:
node scripts/reconcile.cjs <hearing-id>
node scripts/reconcile.cjs <hearing-id> --repair
```

## 8. Appeal Demo (Part D)
1. Open `/laboratory` → **Appeal Readiness Panel**.
2. Edit the charter JSON (for example, add permit effect or remove `R7`), select a **predicted outcome**, enter a concise reason, and click **Lock prediction**.
3. Click **Run modified case** to see the side-by-side comparison and whether your prediction matched.
4. Click **Export appeal JSON** to download a clean bundle containing zero credentials or tokens.

## 9. Release & Rollback
CI/CD (`.github/workflows/release.yml`) runs locked install, `tsc --noEmit`, build, tests, CycloneDX SBOM, Docker build, Trivy scan, and stack smoke/load tests. Staged promotion uses `ops/release.sh` with automatic rollback; manual rollback uses `ops/rollback.sh`.
