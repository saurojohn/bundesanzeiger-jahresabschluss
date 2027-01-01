# Übergabe an ein anderes Modell (Stand 2027-01-01)

Dieses Dokument ist die **Übergabe-Schnellreferenz** für das Projekt
`bundesanzeiger-jahresabschluss`. Es beantwortet die Frage „Wo steht das
Projekt, was wurde gerade getan, was ist offen, und wie wird hier gearbeitet?"
— ohne den vollständigen Prüfbericht zu lesen. Der vollständige Bericht ist
[`GOBD-AUDIT-REPORT.md`](./GOBD-AUDIT-REPORT.md) (105 Nachtrag-Kapitel).

---

## 1. Was das Projekt ist

Plattform für die Erstellung und Veröffentlichung von Jahresabschlüssen im
**Bundesanzeiger**, mit GoBD-/§146-/§147-AO-Vorgaben. **Kein Buchhaltungs-
tool**, sondern die Veröffentlichungs- und Belegstrecke: Bilanz/GuV/Anhang →
Vier-Augen-Prüfung → qeS-Signatur → WORM-Archiv (Object-Lock, 10 Jahre) →
Einreichung (manuell durch die Kanzlei).

| Teil | Stack |
|---|---|
| `backend/` | NestJS 11, Prisma 5.22, PostgreSQL 16, S3-kompatibles Object-Lock, vitest 4.1.12, bcrypt 6, node-forge 1.7 |
| `frontend/` | Next.js 15.5.31 (App Router), React 19.0.8, next-intl 4.14.8, Tailwind 3.4, ESLint 9.39.5 (Flat-Config), Playwright 1.63.0 |
| `docs/` | Prüfbericht, IKS-Beschreibung (K-1…K-46), Verfahrensdokumentation, DR-Plan, Rollen/RBAC |

Ein Mandant gehört genau **einer** Kanzlei; die Mandantentrennung läuft in der
Anwendung (eine gemeinsame Datenbank, `mandantId` in den Modellen), **kein**
Row-Level-Security.

---

## 2. Stand (Commit `abc9b2d`, Branch `main`, gepusht)

| Nachweis | Wert |
|---|---|
| `npm audit` Backend / Frontend | **0 / 0** (Baseline der Runde: 38 / 15) |
| `npx vitest run` | **988/992** (132 Spec-Dateien: 62 e2e + 70 Unit; 4 übersprungen, 0 Fehlschläge) |
| `npx vitest run --sequence.shuffle.files --sequence.seed=3` | **988/992** — reihenfolgeunabhängig |
| `npx playwright test` | **80/80** (24 Spec-Dateien), gegen den Production-Build |
| `npm run typecheck` / `npx eslint src --max-warnings 0` (Backend) | 0 / 0 |
| `npx tsc --noEmit` / `npm run lint` (Frontend) | 0 / 0 (10 Warnungen, s. u.) |
| `npm run build` (Backend / Frontend) | 0 / 0 |
| CI | Lauf `53194716039`: **beide Jobs grün**, alle Schritte (inkl. „Frontend Lint") |

**Commits der letzten Runde** (`aa7ac4a` → `abc9b2d`):

```
aa7ac4a chore(deps): Sicherheitsabhaengigkeiten aktualisiert — Backend 38 -> 0, Frontend 15 -> 0
cd6a2e0 build(ci): Frontend-Lint wird ein Gate — Flat-Config, CI-Schritt, 10 tote Variablen raus
83c8a32 test(e2e): Zwei Specs reihenfolgeunabhaengig machen (Nachtrag 101)
1f12689 fix(deps): Das Frontend-Lockfile war nicht reproduzierbar (Nachtrag 102)
19f78ca test(e2e): Die PDF-Spec stellt jetzt auch den WORM-Zustand her (Nachtrag 103)
ccac87a docs(audit): Der SYSTEM_ADMIN sah eine Mandantenliste ohne seinen eigenen Mandanten (Nachtrag 104)
abc9b2d docs(readme): Kapitelzahl und Messstand des Verifikationsberichts nachziehen
```

**Bewusst nicht erledigt:** 10 `react-hooks/exhaustive-deps`-Warnungen im
Frontend — verhaltenskritische Refaktorierung in sieben Dateien, braucht einen
eigenen verifizierten Strang.

---

## 3. Arbeitsregeln dieses Projekts

Diese Regeln sind nicht Geschmack — jede hat einen gemessenen Anlass.

1. **Erst messen, dann behaupten.** Eine Vermutung im Quellcode ist kein Befund.
   Jede Zahl in der Doku ist nachgemessen.
2. **Eine Negativprobe muss aus dem richtigen Grund rot werden.** Der
   Wirkungsnachweis: den geprüften Mechanismus im Produktcode kaputtmachen und
   prüfen, ob der Test dann rot wird. Ein fail-closed-System macht eine
   Negativprobe sonst stillschweigend wirkungslos.
3. **Fail-closed bei Compliance- und Sicherheitskontrollen.** Lieber 400/409
   als eine geratene Entscheidung.
4. **Eine Regel an genau einer Stelle.** Steht sie an mehreren Stellen, ist sie
   keine Regel — nach jedem Fix alle gleichartigen Stellen prüfen.
5. **Eine Spec, die einen Zustand braucht, stellt ihn selbst her** — Status
   **und** Archivhistorie. Sonst hängt ihr Ergebnis an der Dateireihenfolge.
6. **Keine erfundenen Zahlen in der Doku.** Architekturangaben gegen
   `package.json` und den Quellbaum prüfen, nicht gegen den Wunschbild-Text
   derselben Datei. Was **fehlt**, gehört in die offenen Punkte.
7. **Fachfragen werden gestellt, nicht geraten** (Mandantentrennung, Tarife,
   Aufbewahrungsfristen). Der Nutzer entscheidet, die Anwendung nicht.
8. **Sprache:** Code, Kommentare, Doku und Commit-Messages auf **Deutsch**;
   die Kommunikation mit dem Nutzer auf **Chinesisch**.
9. **Eigene Dateien** nur in `/tmp` bzw. `backend/tmp/` (gitignored).
10. **Nie vitest und playwright parallel**; während der Tests kein Backend
    neu starten; nach einem Neustart den neuen Prozess belegen (PID +
    Startzeit + Health-Endpoint, kein `EADDRINUSE`).
11. **Async immer abwarten:** `await expect(...).rejects/resolves`, nie
    `expect(() => asyncFn()).not.toThrow()`. Bei neuen Repository-Methoden
    **alle** Mocks ergänzen.

---

## 4. Der einzige offene Entscheidungspunkt (Nachtrag 104)

**Gemessen:** `GET /api/mandant` liefert für `admin@kanzlei.de`
(`globalRole = SYSTEM_ADMIN`) einen Mandanten einer **fremden** Kanzlei — der
Mandant, den der Admin selbst verwaltet („Demo GmbH"), steht **nicht** in
seiner Liste.

**Ursache:** `mandant.service.ts` → `resolveKanzleiId()` bestimmt die Kanzlei
über `kanzlei.findFirst()` **ohne `ORDER BY`** — die physische Zeilenreihenfolge
der Tabelle, nicht eine fachliche Regel. Belegt: `SELECT … FROM kanzlei LIMIT 1`
liefert `dde6667f` („Atomicitaet cq6h9a", createdAt 19:35:03), während
`ORDER BY createdAt` die ältere `40028492` („Musterkanzlei", 19:34:22) ergibt.
Zweite Messung nach dem Re-Seed durch den Testlauf: derselbe Code, derselbe
User, dieselben fachlichen Daten → **3** Mandanten statt **1**.

**Die Regel steht an vier Stellen in zwei Formen:**

| Stelle | Regel |
|---|---|
| `mandant.service.ts` (`resolveKanzleiId`) | `kanzlei.findFirst()` — ohne `orderBy` → **nondeterministisch** |
| `konsolidierung.service.ts` (`resolveKanzleiId`) | `kanzlei.findFirst()` — ohne `orderBy` → **nondeterministisch** |
| `webhook.controller.ts` (`resolveKanzleiId`) | `KanzleiRepository.findFirstKanzlei()` — `orderBy: { createdAt: 'asc' }` → deterministisch |
| `api-keys.controller.ts` (`resolveKanzleiId`) | `KanzleiRepository.findFirstKanzlei()` — `orderBy: { createdAt: 'asc' }` → deterministisch |

**Wirkung über die Anzeige hinaus:** `BrandingEditor.tsx` leitet die zu
bearbeitende Kanzlei aus dem ersten Mandanten der Liste ab (für einen
SYSTEM_ADMIN also die einer fremden Kanzlei), und `konsolidierung.service.ts`
lädt die Konsolidierungs-Einheiten der per `findFirst()` ermittelten Kanzlei —
Einheiten einer anderen Kanzlei sind für ihn unsichtbar (404).

**Die Regel ist eine fachliche Frage — sie ist NICHT entschieden, und der Fix
ist bewusst NICHT ausgeführt.** Eine geratene Regel wäre genau der Fehler,
den dieser Befund beschreibt.

| Option | Regel | Folge / Aufwand |
|---|---|---|
| **A** | älteste Kanzlei (`createdAt`) — wie im Webhook-/API-Key-Pfad | deterministisch, **eine** Regel an einer Stelle (`KanzleiRepository.findFirstKanzlei()`), der Admin sieht alle Mandanten dieser Kanzlei; sein eigener Mandant ist enthalten, wenn er dort liegt |
| **B** | Kanzlei des **eigenen** ersten Mandanten | der Admin sieht seinen eigenen Mandant garantiert; verlangt aber, **alle vier** Aufrufer zu vereinheitlichen (inkl. Webhooks und API-Keys) |
| **C** | kanzleiübergreifend **alle** Mandanten | entspricht der Pilot-Annahme im Kommentar („eigentlich kanzleiübergreifend"); zeigt dem Admin auch Mandanten fremder Kanzleien |

---

## 5. Nächste Schritte in dieser Reihenfolge

1. **Nutzerentscheid zu Nachtrag 104** einholen (A/B/C). Nicht raten.
2. **Fix umsetzen** (je nach Option: `KanzleiRepository.findFirstKanzlei()`
   nutzen bzw. alle vier Aufrufer auf eine gemeinsame Auflösung bringen) und
   **Negativproben** liefern:
   - Unit-Test, der die Auflösung gegen einen Mock prüft, der auf `orderBy`
     reagiert (ohne `orderBy` liefert er die falsche Kanzlei) — damit wird der
     Test rot, wenn die Regel wieder verschwindet;
   - Messung vorher/nachher über `GET /api/mandant` als `admin@kanzlei.de`;
   - alle **gleichartigen** Stellen prüfen (die vier Aufrufer oben).
3. **Nachtrag 104 im Prüfbericht vervollständigen:** Entscheidung, Fix,
   Negativproben, Verifikationstabelle — und den „Stand"-Abschnitt von
   „die Regel ist noch nicht entschieden" auf „entschieden" drehen.
4. **README** nachziehen (die Zeile „Mandantentrennung / Auth" trägt den
   offenen Punkt).
5. Optional, eigener Strang: die 10 `react-hooks/exhaustive-deps`-Warnungen.
6. Die übrigen offenen Punkte sind **fachlich**, nicht technisch und gehören
   dem Nutzer: 6 in [`IKS-Beschreibung.md`](./IKS-Beschreibung.md) (Abschnitt 3)
   und 8 in [`VERFAHRENSDOKUMENTATION.md`](./VERFAHRENSDOKUMENTATION.md)
   (Abschnitt 9) — u. a. Empfangsbestätigung des Portals, Zuordnungsrichtlinie
   (§ 158 AO), Produktions-Backup, echter TSA im Pilot.

---

## 6. Prüfbefehle

```bash
# Backend
cd backend && npm run typecheck          # echter Exit-Code
cd backend && npx eslint src --max-warnings 0
cd backend && npx vitest run             # 988/992
cd backend && npx vitest run --sequence.shuffle.files --sequence.seed=3

# Frontend
cd frontend && npx tsc --noEmit && npm run lint && npm run build
cd frontend && npx playwright test        # 80/80
```

**Nie vitest und playwright parallel.**

### Lokale Umgebung (Reihenfolge)

```bash
docker run -d --name banz-e2e-pg -e POSTGRES_DB=banz_jahresabschluss -e POSTGRES_USER=banz \
  -e POSTGRES_PASSWORD=banz_dev_pwd -p 55432:5432 postgres:16-alpine
node s3-mock/server.js &                                   # :9000
# /tmp/bzenv.sh: DATABASE_URL, JWT_SECRET, S3_*, CACHE_PROVIDER=memory, TSA_URL='',
#                BILLING_MOCK_ENABLED=true, BILLING_PROVIDER=mock, PORT=3000, …
cd backend && npx ts-node -r tsconfig-paths/register src/main.ts   # :3000
cd frontend && npx next start -p 3001                            # :3001
```

Test-Zugangsdaten (Seed, keine Geheimnisse): `wp@kanzlei.de`, `wp2@kanzlei.de`,
`steuerberater@kanzlei.de`, `kanzlei-admin@kanzlei.de` → `Demo123!`;
`admin@kanzlei.de` → `Admin123!`; `gf-demo@demo-gmbh.de` → `Demo123!`.

---

## 7. Bekannte Stolperfallen

- **Reihenfolge erzwingen (für Negativproben):**
  `npx vitest run <datei1> <datei2> --sequence.shuffle.files --sequence.seed=3`
  — Seed 3 legt die mutierende Spec vor die geprüfte. Reihenfolge vorher mit
  `npx vitest list <dateien> --sequence.shuffle.files --sequence.seed=N` bestimmen.
- **Die e2e-Specs teilen eine Datenbank.** `globalSetup` setzt sie zu
  **Laufbeginn** zurück und vergibt dabei **neue UUIDs** — ein laufender Server
  sieht danach andere IDs. Ein Vorzustand muss von einer anderen Spec im
  selben Lauf erzeugt werden.
- **npm 10 (CI, Node 22) und npm 11 (lokal) lösen Peer-Konflikte unterschiedlich.**
  Der Frontend-Lockfile ist nur mit der **direkten** Abhängigkeit
  `@swc/helpers@0.5.24` für beide Versionen identisch; ein Override lässt den
  Standalone-Server nicht starten (Nachtrag 102).
- **vitest 4**: die Konfiguration heißt `vitest.config.mts` (ESM-Loader);
  `@vitest/ui@5.1.2` ist mit vitest 4 **nicht** auflösbar (verlangt vitest 5).
- **node-forge 1.7.0** liegt im Signaturpfad (`p12.service.ts`,
  `timestamp-token.parser.ts`); der CRL-Parser ist **handgeschrieben**, weil
  node-forge keine CRLs lesen kann.
- **`expect(() => asyncFn()).not.toThrow()`** ist bei einem async Service
  falsch-grün.
- **Nach einem Neustart des Backends** den neuen Prozess belegen (PID,
  Startzeit, `/health`), und **während** der Tests nicht neu starten.

---

## 8. Wo die Belege stehen

| Frage | Datei |
|---|---|
| Was wurde wann gemessen, jeder Defekt, jede Negativprobe | [`GOBD-AUDIT-REPORT.md`](./GOBD-AUDIT-REPORT.md) (Nachträge 101–104: Abhängigkeiten, Reihenfolge, Lockfile, WORM-Zustand, SYSTEM_ADMIN) |
| Welche Kontrollen es gibt und wer sie prüft | [`IKS-Beschreibung.md`](./IKS-Beschreibung.md) (K-1…K-46) |
| Wie das Verfahren läuft, was die Software nicht belegen kann | [`VERFAHRENSDOKUMENTATION.md`](./VERFAHRENSDOKUMENTATION.md) (Abschnitt 9: offene Punkte) |
| Backup/Restore/Notfall | [`DISASTER-RECOVERY.md`](./DISASTER-RECOVERY.md) |
| Verifikationsstand in Kurzform | [`../README.md`](../README.md) |
