import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcrypt';
import { fuehreVierAugenPruefungDurch } from './helpers/wp-vier-augen';

/**
 * BEFUND 2026-12-31 (Nachtrag 96): Nach der Einreichung wird am Bestandteil
 * nichts mehr geaendert — kein Feld, auch nicht der Status.
 *
 * **Gemessen an der laufenden API** (Abschluss SUBMITTED, Bestellnummer
 * MESS-…):
 *
 *     PATCH /api/guv/<id>    { verfahren: 'UKV' }   -> HTTP 200
 *         DB: verfahren GKV -> UKV. Das eingereichte PDF druckt
 *         "Verfahren: Gesamtkostenverfahren (§ 275 Abs. 2 HGB)".
 *     PATCH /api/guv/<id>    { status: 'ARCHIVED' } -> HTTP 200
 *         DB: status VALIDATED -> ARCHIVED. Der Status steht im PDF.
 *     POST  /api/wp/pruefungen/<id>/finalize        -> HTTP 200
 *         Eine Vier-Augen-Freigabe nach der Einreichung schreibt den
 *         Bestandteil fort (Bilanz.status = APPROVED).
 *
 *     Re-Signatur nach der Einreichung: HTTP 409 — die Abweichung ist also
 *     nicht korrigierbar (§ 147 AO: das eingereichte Dokument ist die
 *     Fassung).
 *
 * Die Sperre des Nachtrags 95 war eine **Feldliste** in jedem Service; die
 * Liste war unvollstaendig. Jetzt gilt: kein Schreibvorgang am Bestandteil
 * nach der Einreichung (`common/utils/einreichung-sperre.ts`).
 *
 * **Gegenprobe:** vor der Einreichung (Abschluss SIGNED) bleibt der
 * Korrekturvorgang offen — Entscheidung der Fachverantwortlichen vom
 * 2026-10-14.
 */
const BASE = 'http://localhost:3000';
const P12_PATH = join(process.cwd(), 'tmp', 'test-certs', 'test-token.p12');
const P12_PASSWORD = 'Test1234!';

describe('Einreichung: der Bestand ist danach eingefroren (Nachtrag 96)', () => {
  const prisma = new PrismaClient();
  let token = '';
  let tokenZweite = '';
  let userId = '';
  let zweiterWpId = '';
  let zweiterWpEmail = '';
  let mandantId = '';

  /** Abschluss, der eingereicht wird. */
  let abschlussId = '';
  let bilanzId = '';
  let guvId = '';
  let anhangId = '';

  /** Abschluss, der nur signiert ist (Gegenprobe). */
  let abschlussIdGegenprobe = '';
  let guvIdGegenprobe = '';

  const login = async (email: string) => {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'Demo123!' }),
    });
    const d = (await r.json()) as { accessToken: string };
    expect(d.accessToken, `Login ${email}`).toBeTruthy();
    return d.accessToken;
  };

  const auth = (t = token) => ({
    'content-type': 'application/json',
    authorization: `Bearer ${t}`,
    'x-mandant-id': mandantId,
  });

  /** Legt Bestand + Abschluss an, schliesst und signiert ihn. */
  async function abschlussAufbauen(jahrNummer: number) {
    const bilanzRes = await fetch(`${BASE}/api/bilanz?mandantId=${mandantId}`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({
        mandantId,
        geschaeftsjahr: jahrNummer,
        positionen: [
          { seite: 'AKTIVA', kontonummer: 'B.IV.', bezeichnung: 'Kasse', betragAktuell: 1000, reihenfolge: 1 },
          { seite: 'PASSIVA', kontonummer: 'A.', bezeichnung: 'Gezeichnetes Kapital', betragAktuell: 1000, reihenfolge: 2 },
        ],
      }),
    });
    const bId = ((await bilanzRes.json()) as { bilanz?: { id?: string } }).bilanz?.id ?? '';

    const guvRes = await fetch(`${BASE}/api/guv?mandantId=${mandantId}`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({
        mandantId,
        geschaeftsjahr: jahrNummer,
        verfahren: 'GKV',
        positionen: [
          { kontonummer: '1.', bezeichnung: 'Umsatzerloese', kategorie: 'ERLOES', betragAktuell: 1000, reihenfolge: 1 },
        ],
      }),
    });
    const guvBody = (await guvRes.json()) as { guv?: { id?: string }; guV?: { id?: string } };
    const gId = guvBody.guV?.id ?? guvBody.guv?.id ?? '';

    const anhangRes = await fetch(`${BASE}/api/anhang?mandantId=${mandantId}`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({
        mandantId,
        geschaeftsjahr: jahrNummer,
        abschnitte: [{ titel: 'Allgemeine Angaben', reihenfolge: 1, inhalt: 'Sitz: Berlin' }],
      }),
    });
    const anhangBody = (await anhangRes.json()) as { anhang?: { id?: string }; id?: string };
    const aId = anhangBody.anhang?.id ?? anhangBody.id ?? '';

    await prisma.bilanz.update({ where: { id: bId }, data: { status: 'VALIDATED' } });
    await prisma.guV.update({ where: { id: gId }, data: { status: 'VALIDATED' } });
    await prisma.anhang.update({ where: { id: aId }, data: { status: 'VALIDATED' } });

    const abschlussRes = await fetch(`${BASE}/api/jahresabschluss`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ mandantId, geschaeftsjahr: jahrNummer }),
    });
    const aId2 = ((await abschlussRes.json()) as { id?: string }).id ?? '';

    const fin = await fetch(`${BASE}/api/jahresabschluss/${aId2}/finalize`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({}),
    });
    expect(fin.status, 'Abschluss finalisieren').toBe(200);

    // Nachtrag 79: die Endabnahme verlangt einen freigegebenen
    // Vier-Augen-Pruefungsnachweis der Bilanz.
    await fuehreVierAugenPruefungDurch({
      base: BASE,
      mandantId,
      bilanzId: bId,
      guvId: gId,
      tokenPruefend: token,
      tokenFreigebend: tokenZweite,
    });

    const sign = await fetch(`${BASE}/api/signatur/sign-abschluss`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({
        jahresabschlussId: aId2,
        mandantId,
        p12Base64: readFileSync(P12_PATH).toString('base64'),
        p12Password: P12_PASSWORD,
      }),
    });
    expect(sign.status, 'Abschluss signieren').toBe(200);

    return { abschlussId: aId2, bilanzId: bId, guvId: gId, anhangId: aId };
  }

  beforeAll(async () => {
    const kanzlei = await prisma.kanzlei.findFirstOrThrow({
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    const stempel = Date.now();

    const user = await prisma.user.create({
      data: {
        email: `einreichung-eingefroren-${stempel}@kanzlei.de`,
        passwordHash: await bcrypt.hash('Demo123!', 10),
        vorname: 'Mess',
        nachname: 'Eingefroren',
        globalRole: 'USER',
        isActive: true,
      },
      select: { id: true, email: true },
    });
    userId = user.id;

    const zweite = await prisma.user.create({
      data: {
        email: `einreichung-eingefroren-wp2-${stempel}@kanzlei.de`,
        passwordHash: await bcrypt.hash('Demo123!', 10),
        vorname: 'Mess',
        nachname: 'Zweitprueferin',
        globalRole: 'USER',
        isActive: true,
      },
      select: { id: true, email: true },
    });
    zweiterWpId = zweite.id;
    zweiterWpEmail = zweite.email;

    const mandant = await prisma.mandant.create({
      data: {
        kanzleiId: kanzlei.id,
        firmenname: `Einreichung-Eingefroren-${stempel}`,
        rechtsform: 'GmbH',
        adresse: { strasse: 'Messweg 3', plz: '10115', ort: 'Berlin', land: 'DE' },
        geschaeftsfuehrer: [{ name: 'Test', geburtsdatum: '1970-01-01', anteilProzent: 100 }],
        groessenklasse: 'KLEINST',
        publishChannel: 'PDF_DIRECT',
      },
      select: { id: true },
    });
    mandantId = mandant.id;

    for (const rolle of ['KANZLEI_ADMIN', 'WIRTSCHAFTSPRUEFER', 'STEUERBERATER']) {
      await prisma.userMandantRole.create({ data: { userId, mandantId, rolle } });
    }
    await prisma.userMandantRole.create({
      data: { userId: zweiterWpId, mandantId, rolle: 'WIRTSCHAFTSPRUEFER' },
    });

    token = await login(user.email);
    tokenZweite = await login(zweiterWpEmail);

    // Zwei freie Jahre: eines wird eingereicht, eines bleibt signiert
    // (Gegenprobe).
    const freieJahre: number[] = [];
    for (let j = 2050; j <= 2099 && freieJahre.length < 2; j++) {
      const b = await prisma.bilanz.count({ where: { mandantId, geschaeftsjahr: j } });
      const g = await prisma.guV.count({ where: { mandantId, geschaeftsjahr: j } });
      const a = await prisma.anhang.count({ where: { mandantId, geschaeftsjahr: j } });
      if (b + g + a === 0) freieJahre.push(j);
    }
    expect(freieJahre.length, 'zwei freie Geschaeftsjahre finden').toBe(2);

    const erster = await abschlussAufbauen(freieJahre[0]);
    abschlussId = erster.abschlussId;
    bilanzId = erster.bilanzId;
    guvId = erster.guvId;
    anhangId = erster.anhangId;

    const zweiter = await abschlussAufbauen(freieJahre[1]);
    abschlussIdGegenprobe = zweiter.abschlussId;
    guvIdGegenprobe = zweiter.guvId;

    const ein = await fetch(`${BASE}/api/jahresabschluss/${abschlussId}/einreichen`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ banzBestellnummer: `MESS-EINGEFROREN-${stempel}` }),
    });
    expect(ein.status, 'Einreichung').toBe(200);

    const abschluss = await prisma.jahresabschluss.findUnique({
      where: { id: abschlussId },
      select: { status: true },
    });
    expect(abschluss?.status, 'der Abschluss steht auf SUBMITTED').toBe('SUBMITTED');
  });

  afterAll(async () => {
    for (const id of [abschlussId, abschlussIdGegenprobe]) {
      if (!id) continue;
      await prisma.banzSubmission.deleteMany({ where: { jahresabschlussId: id } });
      await prisma.signature.deleteMany({ where: { jahresabschlussId: id } });
      await prisma.jahresabschluss.deleteMany({ where: { id } });
    }
    if (mandantId) {
      await prisma.bilanz.deleteMany({ where: { mandantId } });
      await prisma.guV.deleteMany({ where: { mandantId } });
      await prisma.anhang.deleteMany({ where: { mandantId } });
      await prisma.userMandantRole.deleteMany({ where: { mandantId } });
      await prisma.mandant.deleteMany({ where: { id: mandantId } });
    }
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    if (zweiterWpId) await prisma.user.deleteMany({ where: { id: zweiterWpId } });
    await prisma.$disconnect();
  });

  it('das Verfahren der GuV ist nach der Einreichung eingefroren (BUG vor dem Fix)', async () => {
    const res = await fetch(`${BASE}/api/guv/${guvId}`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ verfahren: 'UKV' }),
    });
    const body = await res.text();
    expect(res.status, `Antwort: ${body.slice(0, 200)}`).toBe(409);

    const guv = await prisma.guV.findUnique({
      where: { id: guvId },
      select: { verfahren: true },
    });
    expect(guv?.verfahren, 'das Verfahren bleibt GKV').toBe('GKV');
  });

  it('der Status eines Bestandteils ist nach der Einreichung eingefroren (BUG vor dem Fix)', async () => {
    const res = await fetch(`${BASE}/api/guv/${guvId}`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ status: 'ARCHIVED' }),
    });
    expect(res.status).toBe(409);

    const guv = await prisma.guV.findUnique({
      where: { id: guvId },
      select: { status: true },
    });
    expect(guv?.status, 'der Status bleibt VALIDATED').toBe('VALIDATED');
  });

  it('Bilanz und Anhang sind ebenfalls eingefroren', async () => {
    const bilanzRes = await fetch(`${BASE}/api/bilanz/${bilanzId}`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ hinweise: 'NACHTRAG nach der Einreichung' }),
    });
    expect(bilanzRes.status).toBe(409);

    const anhangRes = await fetch(`${BASE}/api/anhang/${anhangId}`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ sonstigePflichtangaben: 'NACHTRAG nach der Einreichung' }),
    });
    expect(anhangRes.status).toBe(409);

    const bilanz = await prisma.bilanz.findUnique({
      where: { id: bilanzId },
      select: { hinweise: true },
    });
    expect(bilanz?.hinweise, 'es darf nichts geschrieben werden').toBeNull();
  });

  it('eine Vier-Augen-Freigabe nach der Einreichung schreibt den Bestandteil nicht mehr fort (BUG vor dem Fix)', async () => {
    const start = await fetch(`${BASE}/api/wp/pruefungen`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({
        bilanzId,
        guvId,
        zusammenfassung: 'Pruefung NACH der Einreichung',
      }),
    });
    // Die Pruefung darf angelegt werden — sie ist eine Audit-Aufzeichnung
    // (§ 147 AO), kein Schreibvorgang am Bestandteil.
    expect(start.status, 'Pruefung anlegen').toBe(201);
    const startBody = (await start.json()) as { pruefung?: { id: string }; id?: string };
    const pruefungId = startBody.pruefung?.id ?? startBody.id ?? '';

    const freigabe = await fetch(`${BASE}/api/wp/pruefungen/${pruefungId}/finalize`, {
      method: 'POST',
      headers: auth(tokenZweite),
      body: JSON.stringify({
        status: 'APPROVED',
        zusammenfassung: 'Freigabe NACH der Einreichung',
      }),
    });
    const body = await freigabe.text();
    expect(freigabe.status, `Antwort: ${body.slice(0, 200)}`).toBe(409);

    const pruefung = await prisma.wPPruefungsAbschluss.findUnique({
      where: { id: pruefungId },
      select: { status: true },
    });
    expect(
      pruefung?.status,
      'die Pruefung darf nicht auf APPROVED stehen, wenn der Bestandteil nicht freigegeben wird',
    ).toBe('IN_PROGRESS');
  });

  it('Gegenprobe: vor der Einreichung (SIGNED) bleibt der Korrekturvorgang offen', async () => {
    const res = await fetch(`${BASE}/api/guv/${guvIdGegenprobe}`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ verfahren: 'UKV' }),
    });
    const body = await res.text();
    expect(res.status, `Antwort: ${body.slice(0, 200)}`).toBe(200);

    const guv = await prisma.guV.findUnique({
      where: { id: guvIdGegenprobe },
      select: { verfahren: true },
    });
    expect(guv?.verfahren, 'vor der Einreichung ist die Aenderung erlaubt').toBe('UKV');
  });
});
