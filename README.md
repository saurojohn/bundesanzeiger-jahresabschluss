# Bundesanzeiger Jahresabschluss — Projektcharter

## Vision

Die digitale Plattform für mittelständische GmbHs, Steuerberater und Wirtschaftsprüfer,
um den **Jahresabschluss (Bilanz + GuV + Anhang + Lagebericht)** gemäß **HGB / PublG** rechtssicher
im **Bundesanzeiger** zu veröffentlichen — papierlos, GoBD-konform und ohne DATEV-Briefing.

> **Stand 2027-01-01 — die Kernkette ist geschlossen, der Nachweis ist es nicht.**
> Der am 2026-10-17 gemessene Befund (GoBD-Nachtrag 27), dass die Anwendung das
> Aggregat **Jahresabschluss** nicht erzeugen konnte, ist behoben: Anlage,
> Abschluss, qeS-Signatur, BAnz-Einreichung und Veröffentlichung sind
> implementiert und e2e-abgedeckt (Nachträge 28 ff.).
>
> **Was damit nicht belegt ist:** ein durchgeführter Pilot mit echten Kanzleien,
> ein IDW-PS-880-Nachweis, ein Deployment und ein Produktions-Backup.
>
> Die Vision ist das **Ziel**, nicht der Ist-Stand. Was heute belegt ist, steht in
> den Tabellen unten; was nicht belegt ist, steht hier.

## Verifikationsstand (Stand 2027-01-01)

> **Vor der Reparatur war dieser Abschnitt nicht vorhanden.** Die vorherige Fassung
> trug durchgehend grüne Häkchen (`✅ Production-Ready`, „Pilot-Ready", Git-Tags wie
> `m1-pilot-ready`) und Commit-Messages wie „CI green" — **ohne dass es einen
> ausführbaren Testlauf gab**. Die 13 e2e-Testdateien fielen sämtlich schon beim
> Import um; es konnte 0 Test ausgeführt werden. Details: `REPARATUR-REPORT.md`.

### Was tatsächlich belegt ist

| Aussage | Belegt? | Nachweis |
|---|---|---|
| Backend baut und startet | ✅ | `npm run typecheck` 0 Fehler (**über den Gesamtbaum**: `src` + `e2e` + `prisma/seed.ts` + Tools), `npm run lint` 0 Meldungen, `Nest application successfully started` |
| Datenbank-Schema ist erzeugbar | ✅ | `prisma migrate deploy` auf frischer DB: **28 Tabellen, 119 Indizes**, 0 Drift (12 Migrationen) |
| Backend-E2E-Suite | ✅ | **992 Tests in 132 Spec-Dateien** (62 e2e + 70 Unit) — **988 grün, 4 übersprungen, 0 Fehlschläge**. Gemessen am 2027-01-01 am Stand von Nachtrag 103 (Abhängigkeits-Updates, reihenfolgeunabhängige Specs) — **988/992 auch bei erzwungener Dateireihenfolge** (`--sequence.shuffle.files --sequence.seed=3`). Jede Messung, jeder Defekt und jede Negativprobe steht in [`docs/GOBD-AUDIT-REPORT.md`](docs/GOBD-AUDIT-REPORT.md) (**105 Nachtrag-Kapitel**, nummeriert bis 104) |
| **Frontend** baut | ✅ | `npm run build` erfolgreich, **16 Seiten** (`src/app/**/page.tsx`) |
| **Frontend-E2E** | ✅ | **80 / 80 Playwright-Tests grün** in **24 Spec-Dateien** gegen den Production-Build (`frontend/playwright.config.ts`, `frontend/e2e/*.spec.ts`) — deckt u. a. alle Fachseiten mit dem mandantenstärksten Datenbestand, die vollständigen Schreibpfade sowie Randzustände (Netzwerkausfall, abgelaufene Sitzung, gesperrte Datensätze) ab |
| **Frontend-Lint** | ✅ **läuft jetzt** (Nachtrag 101) — `npm run lint` (ESLint 9.39.5, Flat-Config `eslint.config.mjs`) meldet **0 Fehler** und 10 Warnungen, und der Schritt ist Teil der CI. Vorher gab es **keine** ESLint-Konfiguration, `next lint` fragte interaktiv und endete mit Exit 1, und die CI hatte keinen Lint-Schritt — ein Gate, das nicht laufen kann, ist kein Gate. Die 10 verbleibenden `react-hooks/exhaustive-deps`-Warnungen sind benannt (offener Punkt) |
| Mandantentrennung / Auth | ✅ | Cross-Mandant-Zugriffe 403, `/api/*` ohne Token 401, e2e-abgedeckt. **`?kanzleiId=` aus dem Query-String umging die Trennung** (live belegt: ein KANZLEI_ADMIN sah die Mandantenliste einer fremden Kanzlei inkl. USt-Id/Adresse) — jetzt für Nicht-SYSTEM_ADMIN an die eigene Kanzlei gebunden, fremde Werte 403. **Offen (Nachtrag 104):** die Mandantenliste eines SYSTEM_ADMIN wird über `kanzlei.findFirst()` **ohne `ORDER BY`** bestimmt — sie hängt damit an der physischen Zeilenreihenfolge (gemessen: derselbe Code lieferte einmal 1 Mandant aus einer fremden Kanzlei, nach dem Re-Seed 3 aus der eigenen). Die Produktregel (welche Kanzlei gilt für den SYSTEM_ADMIN) ist **noch nicht entschieden** — siehe Nachtrag 104 |
| DATEV-Export (CSV) | ✅ | Formatkonformität + verlustfreier Round-Trip über den eigenen Import-Parser |
| PDF-Erzeugung + WORM-Archiv | ✅ | PDF mit Text-Layer, SHA-256, Object-Lock mit 10-Jahres-Retention |
| Löschsperren (§ 147 AO) | ✅ | Bilanz / GuV / Anhang nur `DRAFT`; Konsolidierungseinheit ab `COMPLETED`; **Mandant mit Buchhaltungsbestand → HTTP 409**. Belegt: `DELETE /api/mandant/:id` auf einen Mandanten mit Bilanz lieferte zuvor 204 und löschte Bilanz, Positionen und Audit-Zuordnung per `onDelete: Cascade` mit (GoBD-Nachtrag 5) |
| Archivierung statt Löschung | ✅ | `PATCH /api/mandant/:id/archivierung` — archivierte Mandanten lassen sich **lesen**, aber nicht mehr fortschreiben (POST/PATCH/DELETE auf Bilanz/GuV/Anhang → 409). Live belegt über alle zehn Schritte inkl. „Bestand lesbar ✅" und „nach Aufhebung wieder 201". Archivierung ist **kein** Weg an der Aufbewahrung vorbei: `DELETE` bleibt auch bei archiviertem Mandanten mit Bestand 409 (GoBD-Nachtrag 7) |
| Bearbeitungssperre | ✅ | `DRAFT` ist monoton: ein `PATCH { status: 'DRAFT' }` auf einen abgeschlossenen Satz wird mit **400** abgelehnt. Zuvor genügte genau dieser eine Request, um die Sperre „Positionen nur in DRAFT" aufzuheben — auch auf einer WP-freigegebenen Bilanz (`APPROVED`). Gemeinsame Regel in `backend/src/common/utils/status-transition.ts`, verdrahtet in Bilanz, GuV und Anhang (GoBD-Nachtrag 6) |
| Reproduzierbare Testumgebung | ✅ | `./run-local.sh` (Postgres + S3-Mock + Backend, migriert + seedet) |

### Was **nicht** belegt ist — bitte nicht als erledigt lesen

| Punkt | Status |
|---|---|
| **Git-Tags** (`m1-pilot-ready`, `m2-pilot-ready`, `m3-kanzlei-ready`, `m4-production-ready`) | 🟡 vorhanden, aber **kein Abnahmenachweis** — die Tags markieren den *Code-Stand* der jeweiligen Runde. `m4-production-ready` wurde am 2026-10-02 von `95dd932` auf den tatsächlichen Stand verschoben, weil der ursprüngliche Commit 30 Commits zurücklag und u. a. einen RCE enthielt; die Tag-Annotation listet die Befunde. „production-ready" im Tag-Namen ist eine historische Bezeichnung, **keine** Aussage über Produktionsreife. |
| **Frontend-E2E-Coverage** | ✅ **abgedeckt** — 80 Tests in 24 Spec-Dateien. Abgedeckt: alle Fachseiten mit mandantenstärkstem Bestand (vollständiges Laden, kein Hängenbleiben), Speichern bestehender GuV-/Anhang-/Bilanzsätze, Speichern je Status (DRAFT + nicht-DRAFT), Branding-/Webhook-Mutationen je Rolle, die komplette PDF-Strecke (erzeugen → anzeigen → laden), die Konsolidierungs-Zustandskette (anlegen → berechnen → anwenden → finalisieren) samt Konfliktpfad, die vollständige WP-Kette (Prüfung starten → Plausi-Regeln → Notiz → Vier-Augen-Freigabe → Abschluss) inklusive Rollenprüfung, **API-Keys (anlegen + widerrufen)**, **Subscription (Tarifwechsel)**, **Custom-Domain (Verifikation starten + Status prüfen)**, Mandant-Stammdaten (anlegen + löschen), die qeS-Signatur (P12 prüfen + signieren) sowie statische Wächter gegen falsche API-Pfade. **Eine Coverage-*Zahl* ist nicht gemessen** — die 90 % sind ein Ziel aus der Erfolgsmetriken-Tabelle dieses Dokuments; belegt ist die Abdeckung der genannten Pfade |
| **`next` / `react`** | ✅ **behoben (2027-01-01).** `next@15.0.3` (CVE-2025-66478, RCE, CVSS 10.0) und die Nachfolge-Advisories CVE-2025-55183 / -55184 / -67779 sind mit **`next@15.5.27`** und **`react@19.0.8`** gepatcht; zusätzlich `next-intl` 3.25.1 → 4.14.8. **Am 2027-01-01 nachgezogen:** `next@15.5.27` war selbst wieder advisory-fällig → jetzt **`next@15.5.31`** (kein Major-Sprung). `postcss` (dev) ist auf **8.5.35**; die von `next` gepinnte Kopie 8.4.31 wird per `overrides` auf dieselbe Version gezogen. `npm audit` im Frontend: **0 Findings** |
| **Restliche Advisories** | ✅ **geschlossen (2027-01-01, Nachtrag 101).** Backend: **38 → 0**, Frontend: **15 → 0** (`npm audit`). Die tragenden Ersetzungen: `node-forge` 1.4.0 → **1.7.0** (43 Advisories — darunter PKCS#12-MAC-Fälschung und X.509-basicConstraints-Bypass, beide im Signaturpfad), `bcrypt` 5.1.1 → **6.0.0** (nimmt die `tar`-/`@mapbox/node-pre-gyp`-Kette mit; ein Hash aus bcrypt 5 wird von bcrypt 6 weiterhin verifiziert), `@nestjs/platform-express` → **11.2.16** (multer 2.5.0), `axios` → **1.23.0**, `xmlbuilder2` → **5.1.5** (nimmt `js-yaml@3` mit), `fast-xml-parser` → **5.12.2**, `uuid` → **11.1.1**, `vitest` → **4.1.12** (mit `@vitest/ui` 4.1.12), `@nestjs/cli` → **12.1.0**. `crypto-js@3.3.0` (kritisch) verschwand über einen `pdfkit`-Override — siehe Nachtrag 101 |
| **Dokumente** | ~~`docs/rollen-rbac.md`, `docs/gobd-architektur.md`, `docs/datenmodell.md`~~ — ✅ ergänzt (aus dem tatsächlichen Code abgeleitet) |
| **`scripts/`** | ✅ **korrigiert** — ein Root-`scripts/` gibt es nicht (und gab nie eines); dieser Verzeichnisbaum war falsch. Die Skripte liegen in **`backend/scripts/`** (8): `audit-worm-retention.sh`, `backfill-audit-hash-chain.ts`, `generate-test-p12.sh`, `load-test.sh`, `release.sh`, `restore-test.sh`, `verify-billing-webhook.sh`, `verify-signature.sh` |
| **Signatur-Integrität** | ✅ dreistufig geprüft (Struktur + messageDigest + **Kryptografie**: `encryptedDigest` gegen den Zertifikatsschlüssel, `node:crypto`). 21/21 Manipulationsversuche erkannt, inkl. des Bypass-Versuchs „Inhalt ändern + Digest neu berechnen". Vertrauenswürdigkeit des Zertifikats ist damit **nicht** geprüft. |
| **Signatur-Zertifikat** | ✅ Gültigkeitszeitraum, KeyUsage, CA-Status und Aussteller werden geprüft; `valid` verlangt einen vertrauenswürdigen Aussteller (fail-closed). |
| **Audit-Trail-Hash-Chain** | ✅ behoben (2026-10-02, **2026-10-03** und **2026-10-08**). Erster Defekt: Schreib- und Leseseite serialisierten den **ganzen** Prisma-Eintrag — die Kette konnte nie `OK` melden. Zweiter Defekt: `computeHashForEntry()` lief fire-and-forget, drei Audit-Einträge binnen 35 ms lasen **gleichzeitig** denselben Vorgänger — die Kette verzweigte. Dritter und schwerster: die Kette wurde über `(createdAt, id)` sortiert, `id` ist aber eine **zufällige** UUID v4, die Verarbeitung lief in Einfügereihenfolge — bei zwei Einträgen in derselben Millisekunde entschied die Zufalls-UUID, die Kette begann neu (GENESIS). Belegt: 25 Einträge mit identischem `createdAt` ergaben `entriesChecked: 1`. Behoben mit `sequenz BIGSERIAL` (Monotonie aus der DB, nicht aus Zufall); `sequenz` ist **nicht** Teil des Hashes, sonst wäre jeder historische Hash ungültig. Verifiziert mit 12 aufeinanderfolgenden Einträgen: jede `prevHash` exakt die vorige `entryHash`, `status: OK`. |
| **Signatur hinterlässt keinen Nachweis in der Datenbank** | ✅ **als anerkannter Nachweis entschieden (2026-10-09), Migration bewusst NICHT gebaut.** Gemessen waren 9 WORM-Objekte inkl. `BILANZ_PDF_SIGNED`/`GUV_PDF_SIGNED` mit `legalHold` bei 0 `Signature`-Records. Der Audit-Trail führt jedoch `certificateSubject`, `certificateIssuer`, `certificateSerial`, `certificateFingerprintSha256`, `hashBefore`, `hashAfter`, `signedPdfWormKey` und `timestampAuthority` vollständig mit, das signierte PDF liegt unveränderlich im WORM — der Nachweis ist vollständig vorhanden, nur nicht in der `Signature`-Tabelle strukturiert abfragbar. **Bleibt als Konsequenz:** es gibt keine „ist signiert?"-Abfrage (`findLatestByJahresabschluss` hat keinen Aufrufer). Details: GoBD-Nachtrag 6. |
| **Sperre nach Signatur** | ✅ **entschieden (2026-10-10): nein — die Daten bleiben änderbar.** Die qeS-Signatur bescheinigt einen **Zeitpunkt**, nicht den Endzustand; sie bleibt kryptografisch gültig, weil das PDF unveränderlich im WORM liegt. **Die Folge, offen benannt:** ob der Datensatz nach der Signierung verändert wurde, ist ausschließlich aus dem **Audit-Trail** ersichtlich — der Audit-Trail ist bei dieser Entscheidung kein Nebenschauplatz, sondern der einzige Ort, an dem die Veränderung sichtbar wird. Ein Dritter mit nur dem PDF kann sie nicht erkennen. Festgehalten in `backend/src/modules/bilanz/services/signatur-nicht-sperrend.spec.ts`, damit niemand die Sperre später „sicherheitshalber" einbaut und die Entscheidung ohne erneute Beratung umdreht. Abgegrenzt: „Daten dürfen sich ändern" heißt **nicht** „die DRAFT-Sperre fällt weg". |
| **Löschung aufbewahrungsrelevanter Daten** | ✅ geschlossen (2026-10-09, Nachtrag 5 + 7). `DELETE /api/mandant/:id` war ein **Hard Delete** mit `onDelete: Cascade` und riss damit Bilanz, GuV, Anhang, Jahresabschluss und die **qeS-Signaturen** mit; zusätzlich wurden alle Audit-Einträge des Mandanten auf `mandantId = null` gesetzt und der eigene DELETE-Audit-Eintrag scheiterte stets an der Fremdschlüsselverletzung (`/health/ready` dauerhaft `degraded`). Jetzt HTTP 409 bei Bestand. Die Produktfrage „Mandant muss weg, hat aber Aufbewahrung" ist mit **Archivierung statt Löschung** entschieden und umgesetzt. |
| **Refresh-Token-Rotation** | ❌ **offen (am 2027-01-01 erneut geprüft), bewusst nicht umgesetzt.** `auth.service.ts:223` gibt `refreshToken: dto.refreshToken` zurück — derselbe Token. Damit ist ein gestohlener Refresh-Token bis zum Ablauf gültig (`JWT_REFRESH_TOKEN_TTL` = 7 Tage), ohne Rotation und ohne Wiederverwendungserkennung; das `UserSession`-Modell hat keine Token-Familie. Der Rest des Pfads ist korrekt (Hash-Speicherung, Prüfung von `revokedAt`/`expiresAt`/`isActive`). Kein Fix, weil der Token im Body übergeben wird und eine Rotation damit eine abgestimmte Änderung an der Sitzungsverwaltung des Frontends plus Migration ist. Details: GoBD-Nachtrag 9, Abschnitt 15 |
| **Zeitbomben in Tests** | ✅ **behoben (Nachtrag 99, 2027-01-01).** Die Zertifikats-Fixture in `pdf-signature-verify.spec.ts` prüfte gegen die **Wanduhr** (`options.now ?? new Date()`) und wurde am 2027-01-01 rot — 7 Fehlschläge; die CI hätte an diesem Tag ebenfalls rot gemeldet (sie erzeugt nur das Test-P12 neu, nicht die Fixture). Der wichtigere Teil: zwei Negativproben waren dabei **inhaltsleer geworden** — das abgelaufene Zertifikat ließ sie fail-closed grün werden, ohne ihren eigentlichen Gegenstand (den Identitätsabgleich) zu messen. Beides ist nachgewiesen und behoben: jede Auswertung hat jetzt einen expliziten `now` innerhalb des Gültigkeitsfensters. |
| **POST ohne Request-Body (500er-Klasse)** | ✅ behoben (2026-10-03), 7 Routen. `body.<feld>` ohne optionalen Zugriff wirft, wenn Express bei einem POST **ohne Rumpf** `undefined` liefert. Betroffen waren alle vier PDF-Generate-Routen sowie `POST /api/dns/:kanzleiId/start-verification`, `POST /api/auth/logout` und `POST /api/wp/bilanz/:id/regeln/run` — sie antworteten mit 500 statt einer fachlichen Meldung. Systematische Suche über alle 32 `@Body()`-Handler: nur **Inline-Typen** sind anfällig, DTO-Klassen werden von der ValidationPipe vorher mit 400 abgefangen. |
| **PDF-Generate ohne Request-Body** | ✅ behoben (2026-10-03). `generateBilanz` u. a. lasen `body.mandantId ?? extractMandantFromRequest(req)`. Express liefert bei einem POST **ohne Rumpf** kein Objekt, sondern `undefined` — `body.mandantId` war ein TypeError und alle vier Generate-Routen antworteten mit **500** statt einer fachlichen Meldung, selbst wenn der Aufrufer den Mandanten korrekt über `x-mandant-id` mitsendete. Betroffen: bilanz/guv/anhang/abschluss. |
| **Mandanten-Kontext (`x-mandant-id`)** | ✅ behoben (2026-10-03), zwei gestaffelte Ursachen. (a) `MandantSwitcher` setzte den Vorauswahl-Mandanten nur im React-State, **nicht** in localStorage — geschrieben wurde nur beim manuellen Wechseln. (b) `apiFetch` hat den `x-mandant-id`-Header nie aus localStorage gesetzt, obwohl `MandantGuard` ihn an Position 2 der Auflösungsreihenfolge auswertet. Folge: 16 Aufrufe in fünf Komponenten liefen in 403 „mandantId erforderlich" — **Löschen, Speichern und Laden der Detailansicht waren im UI nicht möglich**. Playwright-Test vorhanden, negativ verifiziert. |
| **Subscription-Pricing (Tier-Listen)** | ✅ behoben (2026-10-03). Zwei Befunde: (a) `load()` in `SubscriptionView` rief `/auth/me` und `/subscription/tiers` **ohne** `accessToken` auf — `apiFetch` liest den Token nicht aus localStorage, also 401 auf allen Routen. (b) `TierConfig.features` ist ein `Set`, und `Set` wird von `JSON.stringify` zu `{}` serialisiert — die Pricing-Seite zeigte **keine** Feature-Zeile, ohne jeden Fehler. Ebenso wurde `maxMandanten: Infinity` zu `null`. Beides im Controller explizit auf Array bzw. `-1` abgebildet. |
| **TSA-Signatur (Kryptografie)** | ✅ implementiert (2026-10-02). `verifyTimestampSignature` prüft die Signatur der TSA über den `encapContentInfo`-Byte-Strom mit `node:crypto` (RSA/SHA-256) und prüft, ob der Aussteller in `SIGNATURE_TRUSTED_ISSUERS` steht. `legalValidity` erreicht damit `VOLLSTAENDIG`, wenn messageImprint stimmt, genTime plausibel ist, die Signatur passt und der Aussteller vertrauenswürdig ist. Ohne konfigurierte Trust-Liste: fail-closed, `OHNE_ZEITSTEMPEL`. ECDSA (1.2.840.10045.4.3.2) wird ausgewiesen, nicht stillschweigend durchgewunken. |
| **Zertifikatskette / EU Trusted List / CRL-OCSP** | 🟡 **CRL ist implementiert, der Rest nicht.** Die Sperrliste wird im Signaturpfad **fail-closed** geprüft (`checkCertificateRevocation`, echte OpenSSL-CRLs, `crl-checker.ts`) — ist sie nicht erreichbar, wird nicht signiert. **Nicht implementiert:** Zertifikatskette bis zur Wurzel, EU Trusted List und **OCSP** (bewusst — ein OCSP-Request braucht ASN.1-Encoding plus Client-Zertifikat; im Code als `OcspEndpoint` / `SIGNATURE_OCSP_REQUIRED` vorgesehen) |
| **IDW-PS-880-Audit** | ❌ `SECURITY-AUDIT.md` nennt als Auditor „Mavis + User" — eine **Selbstprüfung ist kein Normnachweis** |
| **Deployment** | ❌ nicht erfolgt (Hetzner-VPS-IP + SSH-Key fehlen weiterhin) |
| **Produktions-Abhängigkeiten** | ❌ Stripe live, qeS-Zertifikate, BAnz-Portal-Zugang — alles ungetestet |
| **Kontenrahmen SKR03/SKR04** | ✅ **behoben (2026-10-10)**. Der Export bot `skrPlan: SKR03`, der Import kannte nur die SKR04-Tabelle — eine SKR03-Datei lief still durch die SKR04-Auflösung. **Gemessen statt behauptet:** 6 Konten kommen in beiden Rahmen vor, bei **zwei** landen sie auf einer anderen GuV-Position. Der README-Befund nannte `7000`; das war nicht falsch, aber nicht der schlimmste Fall — `7000` landet in beiden auf GuV-Zeile 8., `7300` dagegen buchte **Zinsaufwand als Versicherung**. Live belegt: dieselbe Datei mit `skrPlan: SKR03` → `13. Zinsen und ähnliche Aufwendungen`, mit `SKR04` → `8. Versicherungen`, ohne `skrPlan` → **400**. `skrPlan` ist jetzt Pflicht (Raten war der Fehler); SKR03-Konten ohne Eintrag landen sichtbar in `unmappedKonten` statt still falsch. Dabei mitgefunden und behoben: `4700`/`4720` („Erlöse aus Beteiligungen") zeigten auf `13.` = „Zinsen und ähnliche **Aufwendungen**" — ein Fehler im SKR04-Pfad, der von keinem Kategorie-Vergleich auffindbar war, weil beide Positionen `FINANZ` tragen. |
| **Kontobezeichnungen** | ⚠️ nicht gegen die offizielle DATEV-Liste abgeglichen. Recherche ergab widersprüchliche Angaben zu SKR03/SKR04-Erösnummern (8400 vs. 4400), eine Verifikation ohne Zugriff auf die offizielle Liste war nicht möglich. Mit obiger Rahmen-Klärung erledigt. |
| **PDF-Tabellenausschrieb** | ✅ behoben (2026-10-01). Bilanz und GuV schnitten Kontobezeichnungen per `ellipsis` ab und hatten **keinen Seitenumbruch** — bei vielen Konten lief die Tabelle über den unteren Rand. Jetzt: Umbruch erlaubt, Zeilenhöhe aus `heightOfString`, Seitenumbruch mit wiederholtem Spaltenkopf. 4 Tests prüfen das über den PDF-Text-Layer (`pdf-parse`), negativ verifiziert gegen den alten Code. |
| **Steuernummer im E-Bilanz-Formular** | ✅ behoben (2026-10-01). Bis dahin schrieb der XBRL-Generator die **Handelsregisternummer** in `genInfo.companyInfo.taxNumber` und erfindete sonst `MANDANT-<id>` — beides eine falsche Angabe an das Finanzamt. Jetzt existiert `Mandant.steuernummer` (nullable, Migration `2026_10_01_add_mandant_steuernummer`); fehlt sie, bricht der Export mit 400 ab, statt sie zu ersetzen. Ein Mandanten-Erfassungsformular im Frontend existiert seit 2026-10-01 unter `/mandant` (Firmendaten inkl. Steuernummer, Sitz, Geschäftsführung, Veröffentlichungskanal). |

### CI

`.github/workflows/ci.yml` fährt beide Stacks gegen eine echte Postgres-Instanz:
Migration, Seed, Typprüfung über den **Gesamtbaum**, Lint, Build, e2e, danach
Frontend-Typecheck, Build und Playwright. Ein zweiter Workflow
(`.github/workflows/restore-test.yml`) fährt **monatlich** (1. um 02:17 UTC) und bei
jeder Änderung an sich selbst oder an den Migrationen den **Wiederherstellungs-Test**
(Dump → Restore → Prüfung von Schema, Zeilenzahlen, Audit-Hash-Kette und
WORM-Aufbewahrung).

**Stand 2027-01-01 — die Läufe sind grün.**

| Lauf | Ergebnis |
|---|---|
| `CI` (letzter Lauf 2026-12-31, Stand `79fc96c`) | ✅ success |
| `Restore-Test (monatlich)` (2027-01-01, 92 s) | ✅ success |
| `CI` (2026-12-31, `b51e98c` / `6574f52`) | ✅ success |
| `Restore-Test (monatlich)` (2026-12-01 und 2026-11-01) | 🔴 failure — **behoben**, siehe unten |

Die beiden roten Restore-Läufe waren **kein Code-Fehler**, sondern ein
Werkzeugkonflikt: das Runner-Image lieferte PostgreSQL-Client 18, der Server ist 16
— der monatliche Restore-Test stand zwei Monate lang rot, ohne dass jemand den Grund
gesehen hätte. Der Client kommt jetzt aus dem Server-Image, und das Skript prüft die
Versionen selbst (Exit 3 mit Ursache und Abhilfe). Details: Nachtrag 97.

> Historisch: Bis 2026-10-05 schlug GitHub Actions derzeit fehl (*„The job was not
> acquired by Runner of type hosted"*). Das ist erledigt — die Gates laufen.

### Reproduzieren

```bash
# Backend
./run-local.sh                 # Postgres + S3-Mock + Test-P12 + Backend, migriert + seedet
cd backend && npx vitest run   # 992 Tests: 988 grün, 4 übersprungen, 0 Fehlschläge

# Frontend
cd frontend
npm install
npm run build
npx next start -p 3001 &        # Production-Build auf :3001
npx playwright test             # 80/80 in 24 Spec-Dateien (Frontend muss laufen,
                                # Playwright startet es notfalls selbst)
```

---

## Zielgruppe

- **Geschäftsführer (GF)** mittelständischer GmbHs (10-250 Mitarbeiter, Bilanzsumme € 6-50 Mio)
- **Steuerberater** mit Mandantenbetreuung (Bilanzerstellung + Plausibilitätsprüfung)
- **Wirtschaftsprüfer** als Prüfer und Bestätiger des Abschlusses
- **Kanzlei-Admins** als Multi-Mandanten-Verwalter (White-Label-ready)

## Rechtsrahmen (Kernelement des Produkts)

| Quelle | Anforderung |
|---|---|
| **§ 325 HGB** | Pflichtveröffentlichung im Bundesanzeiger für Kapitalgesellschaften |
| **§ 326 HGB** | Größenabhängige Befreiungen (Kleinst-/kleine/mittlere GmbH) |
| **§ 11 PublG** | Konzernabschluss-Pflichten |
| **GoBD** | Unveränderbarkeit, Vollständigkeit, Nachvollziehbarkeit der eingereichten Daten |
| **§ 147 AO** | 10-jährige Aufbewahrungspflicht für Buchhaltungsbelege |
| **DSGVO / BDSG** | Mandantentrennung, Verschlüsselung, Auftragsverarbeitung |

## Veröffentlichungskanäle (alle 3 unterstützt)

1. **BAnz XML / XBRL** — Maschinenlesbare Rechnungslegungsdaten (Standardkanal)
2. **PDF direkt (Hinterlegung)** — Bei Kleinstkapitalgesellschaften gemäß § 326 HGB
3. **E-Bilanz / TAXONOMIE** — Elektronischer Bundesanzeiger für Konzernabschluss (§ 11 PublG)

> **Die Einreichung beim Bundesanzeiger erfolgt manuell durch die Kanzlei** (eBilanz-Online
> bzw. DATEV) — der Verlag bietet für Jahresabschlüsse **keine** XML/XBRL-Submission-API. Die
> Anwendung erzeugt die Dateien und belegt die Einreichung mit der Bestellnummer; die
> Empfangsbestätigung des Portals wird **nicht** erfasst (offener Punkt 3 der
> Verfahrensdokumentation).

## Tech-Stack (übernommen aus de-invoice, wo sinnvoll)

| Schicht | Technologie | Begründung |
|---|---|---|
| Frontend | **Next.js 15 (App Router) + TypeScript** | Server Components, i18n out-of-the-box |
| UI | **Tailwind CSS 3.4** + eigene Formularkomponenten | German accounting forms sind dichte Formulare → Komponenten wichtig. **shadcn/ui ist nicht eingebunden** (es gibt keine `components/ui`-Primitives) |
| i18n | **next-intl** (de-DE primär) | UI 100% Deutsch, PDF-Texte Deutsch |
| Backend | **NestJS 11 + TypeScript** | Module pro Domäne (Bilanz, GuV, Anhang, BAnz) |
| ORM | **Prisma 5** | Single source of truth, Migrationen versioniert |
| DB | **PostgreSQL 16** | Eine gemeinsame Datenbank, Trennung über ein `mandantId`-Feld (9 Modelle). **Kein Row-Level-Security und kein Mandanten-Schema** — die Trennung wird in der Anwendung durchgesetzt (`mandant-zugriff.ts`, `mandant-rolle.ts`, `kanzlei-rolle.ts`) |
| PDF | **PDFKit + @signpdf** | GoBD-konforme PDFs mit qualifizierter Signatur |
| XML/XBRL | **xmlbuilder2 + fast-xml-parser** | Erzeugung und Prüfung der E-Bilanz-XBRL. **libxmljs2 ist nicht eingebunden** |
| Auth | **JWT + RBAC + TOTP (otplib)** | Steuerberater/WP/GF Rollen |
| Crypto | **node-forge + bcrypt** | Zertifikats-/ASN.1-Verarbeitung und Passwort-Hashing. **argon2id ist nicht eingebunden** |
| Queue | **keine** | Es läuft **kein** BullMQ und **keine** Redis-Queue. Redis ist nur als Cache-Backend vorhanden (Memory- oder Redis-Provider via KeyV + ioredis) und im API-Key-Throttler. Die BAnz-Einreichung und ein E-Mail-Versand laufen **ohne** Queue |
| Storage | **S3-kompatibel (Hetzner S3 / MinIO)** | GoBD-konformes Archiv mit WORM |
| E-Mail | **nicht implementiert** | Es wird **keine** E-Mail versendet — es gibt weder Nodemailer noch SMTP-Code. Die Portalbestätigung des Bundesanzeigers wird deshalb **nicht** als Beleg erfasst (offener Punkt 3 der Verfahrensdokumentation, K-18) |
| Tests | **Vitest (unit) + Playwright (e2e)** | Realbrowser-Tests gegen UI |
| Deploy | **Docker + Hetzner VPS** (1-Server-Pilot) → später Cloud-Migration | Single-VM im Pilot, dann Skalierung |

## Mandantenfähigkeit (Kanzlei-Tier)

- **Mandant** = 1 GmbH (oder GmbH & Co. KG)
- **Kanzlei** = 1..n Mandanten unter einem Kanzlei-Admin
- **Rollen** (RBAC): `GF | Steuerberater | Wirtschaftsprüfer | Kanzlei-Admin | System-Admin`
- **Mandantentrennung**: eine gemeinsame Datenbank, Trennung über `mandantId` **in der Anwendung** (kein Row-Level-Security auf Datenbankebene) — die Zugriffsprüfung liegt in `common/utils/mandant-zugriff.ts`
- **White-Label** (Phase 4): Logo, Farben, Domain pro Kanzlei

## Compliance-Drehscheibe

Das Produkt ist kein Buchhaltungs-Tool — es ist eine **Veröffentlichungs- und Compliance-Pipeline**:

```
[ Steuerberater-Daten ] → [ Validierung ] → [ XML/XBRL Generierung ] → [ BAnz Portal ] → [ Bestätigung ]
        ↓                       ↓                     ↓                       ↓              ↓
   GuV/Bilanz             Plausibilitäts-         Signatur +              API/Upload      Archiv (GoBD)
   manuell oder           prüfung                 Zeitstempel                              10 Jahre
   DATEV-Import
```

> **„BAnz Portal → Bestätigung" ist ein Zielbild, kein Ist-Stand.** Die Anwendung
> erzeugt die Dateien und belegt die Einreichung mit der Bestellnummer; der Upload
> erfolgt **manuell** durch die Kanzlei, und die Empfangsbestätigung des Portals
> wird **nicht** erfasst (offener Punkt 3 der Verfahrensdokumentation, K-18).

## Roadmap (4 Meilensteine × 3 Monate = 12 Monate)

### M1 (Monate 1-3) — Fundament & Pilot-Mandant 🟡
- Multi-Mandanten-Datenmodell + RBAC (5 Rollen)
- Bilanz + GuV Eingabeformulare (manuell, ohne DATEV)
- PDF-Generierung (GoBD-konform) für Kleinstkapitalgesellschaften
- Auth + Audit-Trail (vollständig, unveränderlich)
- WORM-Storage (S3 Object Lock, 10 Jahre)
- Pilot: 1 Steuerberater mit 3 Mandanten
- **Status**: 🟡 Code implementiert, e2e-abgedeckt (Backend: 988 grün / 992 Tests, 4 übersprungen). „Pilot-Ready“ im Sinne eines durchgeführten Piloten mit echten Kanzleien ist **nicht** belegt — siehe Verifikationsstand.

### M2 (Monate 4-6) — BAnz-Submission-Pipeline 🟡
- **Marktanpassung (Sep 2026)**: BAnz-Verlag hat keine externe XML/XBRL-Submission-API mehr
- E-Bilanz-XBRL-Generator (HGB-Kerntaxonomie v6 / 2025-04-01) für ERiC → Finanzamt (§ 5b EStG)
- DATEV-Buchungsstapel-Export (EXTF v700+, SKR03/SKR04) für DATEV/Addison
- Qualifizierte elektronische Signatur (qeS) via P12-Token + signpdf + TSA
- Frontend-Integration: E-Bilanz/DATEV/Signatur-UI
- Pilot-Phase-2: 3 Kanzleien + 15 Mandanten
- **Status**: 🟡 Backend e2e-abgedeckt (988/992, 4 übersprungen); Frontend baut, **80/80** Playwright-Tests in 24 Spec-Dateien grün.

### M3 (Monate 7-9) — DATEV-Import & Konzernabschluss 🟡
- DATEV-ASCII-Import (Buchführungsdaten → Bilanz/GuV Mapping, reverse direction) ✅
- E-Bilanz / TAXONOMIE für § 11 PublG (Konzern) ✅
- Konzernabschluss-Modul (Konsolidierung Mutter-Tochter) ✅
- Wirtschaftsprüfer-Prüfungsmodul mit Plausibilitätsregeln ✅
- Performance-Skalierung (15 → 50 Mandanten, Cursor-Pagination, 16+ Composite-Indices) ✅
- White-Label-Branding (Logo + Brand-Color + Custom-Domain-Field) ✅
- Pilot: 3 Kanzleien + 15 Mandanten — **nicht durchgeführt** (siehe Status)
- **Status**: 🟡 Code implementiert, e2e-abgedeckt (988/992 Backend, 80/80 Frontend). „Kanzlei-Tier Ready“ setzt einen durchgeführten Pilot mit echten Kanzleien voraus — **nicht** belegt.

### M4 (Monate 10-12) — White-Label-Production & Cloud-Migration 🔴
- White-Label-Production (Custom-Domain, Logo-Resize/Cropping)
- Cloud-Migration (Hetzner S3 → S3-Cloud, Multi-VM, K8s optional)
- Public-API (OAuth2 + OpenAPI 3.1 + Webhook-System)
- Subscription-Modell (Pilot/Standard/Premium via Stripe, Mock-Fallback)
- Mobile-Responsiveness (Tablet-Layout + PWA-Modus)
- GoBD-Zertifizierung (IDW PS 880 Vorbereitung, Hash-Chain-Audit)
- **Status**: 🔴 **Nicht production-ready.** Kein durchgeführtes Deployment, kein IDW-PS-880-Audit, kein Produktions-Backup-Nachweis; die TSA-Anbindung an einen externen Zeitstempeldienst ist im Pilot nicht durchgeführt. Die CRL-Prüfung im Signaturpfad ist implementiert (fail-closed), Zertifikatskette, EU Trusted List und OCSP sind es nicht. **Sicherheitspatches sind eingespielt** (2027-01-01): `npm audit` meldet im Frontend wie im Backend **0 Findings** — Details im Verifikationsstand und in Nachtrag 101.
- Pilot-Phase-3 (Skalierung auf 5–8 Kanzleien): siehe [`docs/PILOT-PHASE-3-PLAN.md`](docs/PILOT-PHASE-3-PLAN.md)

> **Zum CI-Status (Stand 2027-01-01):** GitHub Actions läuft. Der CI-Lauf
> `53193546052` zu den Commits `aa7ac4a`…`19f78ca` (Sicherheitsabhängigkeiten
> 0 Findings, Frontend-Lint als Gate, reihenfolgeunabhängige Specs,
> reproduzierbares Lockfile) ist **grün** — beide Jobs, alle Schritte,
> einschließlich des neuen „Frontend Lint"-Schritts. Der monatliche
> Restore-Test (2027-01-01) war ebenfalls grün; die beiden roten Restore-Läufe
> vom 2026-11-01 und 2026-12-01 sind behoben (Nachtrag 97). Maßgeblich ist der
> Lauf in der CI — der lokale Lauf ist die Vorstufe, nicht der Nachweis: die
> Dependency-Aktualisierung war lokal vollständig grün, und die CI brach trotzdem
> im Installationsschritt ab (Nachtrag 102).

## Erfolgsmetriken (Go-Live-Kriterien)

| Metrik | M1 (Ziel) | M2 (Ziel) | M3 (Ziel) | M4 GA (Ziel) |
|---|---|---|---|---|
| Aktive Mandanten | 3 (Demo) | 15 (Pilot) | 50 | 200 |
| Erfolgreiche BAnz-Einreichungen | 3 (intern) | 15 (Pilot) | 50 | 200 |
| DSGVO-/GoBD-Audit | intern | extern | bestanden | rezertifiziert |
| E2E-Test-Coverage | 60% | 75% | 85% | 90% |
| Uptime | 99% | 99.5% | 99.9% | 99.95% |

> **Das sind Ziele, keine Nachweise.** Die Häkchen der ursprünglichen Fassung
> dieses Dokuments waren der Grund für den Reparatur-Abschnitt oben. Belegt ist
> der Stand im Verifikationsstand — nicht die Erreichung dieser Werte.

## Verzeichnisstruktur

```
bundesanzeiger-jahresabschluss/
├── backend/                 NestJS 11 API
│   ├── src/
│   │   ├── modules/
│   │   │   ├── abschluss/      Jahresabschluss-Orchestrierung
│   │   │   ├── anhang/         Anhang + Lagebericht
│   │   │   ├── api/            Public API v1 (OAuth2 client_credentials)
│   │   │   ├── audit/          Audit-Trail (GoBD, Hash-Chain)
│   │   │   ├── auth/           JWT + TOTP + RBAC
│   │   │   ├── bilanz/         Bilanz-Eingabe + Validierung
│   │   │   ├── branding/       White-Label-Branding
│   │   │   ├── datev/          DATEV-Export (EXTF)
│   │   │   ├── datev-import/   DATEV-ASCII-Import + Mapping
│   │   │   ├── dns/            Custom-Domain + DNS-Verifikation
│   │   │   ├── ebilanz/        E-Bilanz-XBRL-Generator + TAXONOMIE
│   │   │   ├── guv/            GuV-Eingabe + Validierung
│   │   │   ├── konsolidierung/ Konzernabschluss (§ 11 PublG)
│   │   │   ├── mandant/        Multi-Mandanten-Verwaltung + Archivierung
│   │   │   ├── pdf/            PDF-Erzeugung (PDFKit + GoBD)
│   │   │   ├── signatur/       qeS + TSA + CRL
│   │   │   ├── storage/        WORM (S3 Object Lock, 10 Jahre)
│   │   │   ├── subscription/   Tarife + Billing
│   │   │   ├── webhook/        Webhooks + Signatur
│   │   │   └── wp/             Wirtschaftsprüfer-Prüfmodul (IDW PS 880)
│   │   └── main.ts
│   ├── prisma/              Schema + 12 Migrationen
│   ├── e2e/                 Backend-Integrationstests (62 Spec-Dateien)
│   ├── scripts/             Betriebsskripte (8)
│   └── Dockerfile
├── frontend/                Next.js 15 App
│   ├── src/app/             16 Seiten
│   ├── src/messages/        de-DE Strings
│   ├── e2e/                 Playwright-Tests (24 Spec-Dateien)
│   └── Dockerfile
├── docs/
│   ├── GOBD-AUDIT-REPORT.md vollständiger Prüfbericht (105 Nachtrag-Kapitel)
│   ├── HANDOFF-CHATGPT.md   Übergabe-Schnellreferenz (Stand, offene Punkte, Arbeitsregeln)
│   ├── IKS-Beschreibung.md  Kontrollmatrix (K-1 … K-46)
│   ├── VERFAHRENSDOKUMENTATION.md  das Verfahren
│   ├── DISASTER-RECOVERY.md Backup, RPO/RTO, Recovery
│   ├── rechtsrahmen.md      HGB/PublG/GoBD-Mappings
│   ├── banz-schemata.md     BAnz XML/XBRL Schema-Referenz
│   ├── rollen-rbac.md       RBAC-Matrix
│   ├── gobd-architektur.md  GoBD-konforme Architektur
│   └── datenmodell.md       ER-Diagramm
├── infra/
│   ├── docker-compose.yml   Dev-Stack
│   ├── docker-compose.prod.yml
│   ├── hetzner/             Production-Deployment
│   ├── nginx/               Reverse-Proxy-Konfiguration
│   └── scripts/
├── .github/workflows/       ci.yml + restore-test.yml
└── run-local.sh             Postgres + S3-Mock + Test-P12 + Backend, migriert + seedet
```

> Korrigiert am 2027-01-01: es gibt **kein** Root-`scripts/` und **kein** Modul
> `banz/` (das E-Bilanz-Modul heißt `ebilanz/`).

## Sofortiger Start (M1 Sprint 0)

1. ✅ Repository + Charter (dieses Dokument)
2. ✅ Prisma-Schema (Mandant, User, Bilanz, GuV, Anhang, Abschluss, Submission, AuditLog) — 28 Tabellen
3. ✅ NestJS-Bootstrap + Auth-Modul (JWT + RBAC + TOTP)
4. ✅ Next.js-Bootstrap mit Login + Mandant-Switcher
5. ✅ Bilanz-Eingabeformular (Posten → Bilanzposition → Summenvalidierung)
6. ✅ GuV-Eingabeformular (Kosten-/Erlösarten → Gesamtkostenverfahren)
7. ✅ PDF-Generierung (vereinfachte Kleinstkapitalgesellschaft-Variante)
8. ✅ Audit-Trail (alle Schreiboperationen)

> Die Haken der Punkte 2–8 waren in der Erstfassung **unbelegt**. Sie sind heute
> durch den Verifikationsstand oben und durch `docs/GOBD-AUDIT-REPORT.md` gedeckt.

## Verwandtes Projekt

Dieses Projekt ist **unabhängig** von [de-invoice](../de-invoice), kann aber perspektivisch
über die Public-API (M4) Datenimporte erhalten (BWA/GuV aus laufender Buchhaltung).
Stack und Konventionen sind bewusst konsistent gehalten (NestJS + Prisma + PDFKit),
damit ein gemeinsamer Mandanten-Login + Migrationen-Vergleich möglich bleibt.

---

**Status**: Backend 988/992 grün (4 übersprungen, 0 Fehlschläge), Frontend baut + 80/80 E2E, kein Deployment · **Lizenz**: proprietär · **Sprache**: Deutsch (UI + PDF + Audit)

> Vor dem 2026-09-28 trug dieses README durchgehend grüne Häkchen und Git-Tags, für die es weder einen ausführbaren Testlauf noch ein Repository gab. Siehe [Verifikationsstand](#verifikationsstand-stand-2027-01-01) und [`REPARATUR-REPORT.md`](./REPARATUR-REPORT.md).