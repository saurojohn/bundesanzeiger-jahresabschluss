/**
 * BEFUND 2026-12-31 (Nachtrag 96) — Verdrahtung der Einreichungs-Sperre.
 *
 * Die Regel steht in `einreichung-sperre.ts` und lautet: **nach der
 * Einreichung wird am Bestandteil nichts mehr geaendert.** Diese Spec
 * prueft, dass sie in ALLEN vier Schreibpfaden haengt, die einen
 * Bestandteil anfassen:
 *
 *   1. `BilanzService.update`
 *   2. `GuVService.update`
 *   3. `AnhangService.update`
 *   4. `WPPruefungService.finalizePruefung` (Vier-Augen-Freigabe)
 *
 * Warum das noetig war: Nachtrag 95 hatte die Sperre als **Feldliste** in
 * jedem Service umgesetzt (`positionen !== undefined || hinweise !== undefined`).
 * Eine Feldliste kann man vergessen — und genau das ist passiert:
 *
 *     PATCH /api/guv/<id> { verfahren: 'UKV' }   -> HTTP 200 (gemessen)
 *     PATCH /api/guv/<id> { status: 'ARCHIVED' } -> HTTP 200 (gemessen)
 *     POST  /api/wp/pruefungen/<id>/finalize     -> HTTP 200 (gemessen)
 *
 * Und die drei Bestandteile hatten gar keinen Test fuer die Sperre — nur
 * der Anhang (Nachtrag 95). Deshalb blieb die Luecke in Bilanz und GuV
 * unentdeckt, und der fehlende Repository-Mock in
 * `status-transition.verkabelung.spec.ts` machte die CI rot, ohne dass ein
 * Test scheiterte.
 *
 * Die Gegenproben sind bewusst Teil dieser Spec: eine Sperre, die den
 * Korrekturvorgang vor der Einreichung zubaut, waere ein Ausfall.
 */
import { describe, it, expect, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { BilanzService } from '../../modules/bilanz/services/bilanz.service';
import { GuVService } from '../../modules/guv/services/guv.service';
import { AnhangService } from '../../modules/anhang/services/anhang.service';
import { WPPruefungService } from '../../modules/wp/services/wp-pruefung.service';
import type { AuthUser } from '../../modules/auth/types/auth-user.types';

const MANDANT = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

const admin = {
  id: '33333333-3333-4333-8333-333333333333',
  globalRole: 'SYSTEM_ADMIN',
  mandanten: [],
} as unknown as AuthUser;

const ctx = { ip: null, userAgent: null };

const mandantRepository = {
  findArchivierung: vi
    .fn()
    .mockResolvedValue({ archiviertAt: null, firmenname: 'Muster GmbH' }),
};

const auditService = { record: vi.fn().mockResolvedValue(undefined) };

/** Der Bestandteil, wie er in der Datenbank steht. */
function bestand(status: string) {
  return {
    id: ID,
    mandantId: MANDANT,
    geschaeftsjahr: 2096,
    status,
    hinweise: null,
    verfahren: 'GKV',
    ergebnis: 0,
    bilanzierungsMethoden: 'Lineare Abschreibung',
    bewertungsMethoden: 'Wertaufzeichnung',
    sonstigePflichtangaben: 'Keine weiteren Angaben',
    positionen: [],
    abschnitte: [],
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };
}

function bilanzService(abschlussStatus: string | null, status = 'VALIDATED') {
  const updateWithPositionen = vi.fn().mockResolvedValue(bestand(status));
  const repository = {
    findWithPositionen: vi.fn().mockResolvedValue(bestand(status)),
    updateWithPositionen,
    findJahresabschlussStatusByBilanzId: vi
      .fn()
      .mockResolvedValue(abschlussStatus),
  };
  return {
    service: new BilanzService(
      repository as never,
      auditService as never,
      mandantRepository as never,
    ),
    schreiben: updateWithPositionen,
  };
}

function guvService(abschlussStatus: string | null, status = 'VALIDATED') {
  const updateWithPositionen = vi.fn().mockResolvedValue(bestand(status));
  const repository = {
    findWithPositionen: vi.fn().mockResolvedValue(bestand(status)),
    updateWithPositionen,
    findJahresabschlussStatusByGuVId: vi.fn().mockResolvedValue(abschlussStatus),
  };
  return {
    service: new GuVService(
      repository as never,
      auditService as never,
      mandantRepository as never,
    ),
    schreiben: updateWithPositionen,
  };
}

function anhangService(abschlussStatus: string | null, status = 'VALIDATED') {
  const updateWithAbschnitte = vi.fn().mockResolvedValue(bestand(status));
  const repository = {
    findWithAbschnitte: vi.fn().mockResolvedValue(bestand(status)),
    updateWithAbschnitte,
    findJahresabschlussStatusByAnhangId: vi
      .fn()
      .mockResolvedValue(abschlussStatus),
  };
  return {
    service: new AnhangService(
      repository as never,
      auditService as never,
      mandantRepository as never,
    ),
    schreiben: updateWithAbschnitte,
  };
}

const PRUEFENDE = 'aaaaaaaa-1111-4111-8111-111111111111';
const ZWEITE = 'bbbbbbbb-2222-4222-8222-222222222222';

const wpUser = (id: string) =>
  ({
    id,
    globalRole: null,
    mandanten: [
      { id: MANDANT, firmenname: 'Muster GmbH', rolle: 'WIRTSCHAFTSPRUEFER' },
    ],
  }) as never;

function wpService(abschlussStatus: string | null) {
  const repository = {
    findPruefungsAbschlussById: vi.fn().mockResolvedValue({
      id: 'p1',
      bilanzId: ID,
      wpUserId: PRUEFENDE,
      status: 'IN_PROGRESS',
      zusammenfassung: null,
    }),
    findBilanzMandantId: vi.fn().mockResolvedValue(MANDANT),
    finalizePruefungsAbschluss: vi.fn().mockResolvedValue({ id: 'p1' }),
    setBilanzStatus: vi.fn().mockResolvedValue(undefined),
    findJahresabschlussStatusByBilanzId: vi
      .fn()
      .mockResolvedValue(abschlussStatus),
  };
  return {
    service: new WPPruefungService(
      repository as never,
      {} as never,
      auditService as never,
    ),
    repository,
  };
}

describe('Einreichungs-Sperre: nach der Einreichung wird am Bestandteil nichts mehr geaendert (Nachtrag 96)', () => {
  describe('GuV — die drei gemessenen Luecken', () => {
    it('verfahren darf nach der Einreichung nicht mehr geaendert werden (BUG vor dem Fix)', async () => {
      const { service, schreiben } = guvService('SUBMITTED');
      await expect(
        service.update(ID, MANDANT, { verfahren: 'UKV' }, admin, ctx),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(schreiben, 'es darf nichts geschrieben werden').not.toHaveBeenCalled();
    });

    it('der Status darf nach der Einreichung nicht mehr geaendert werden (BUG vor dem Fix)', async () => {
      const { service, schreiben } = guvService('SUBMITTED');
      await expect(
        service.update(ID, MANDANT, { status: 'ARCHIVED' }, admin, ctx),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(schreiben).not.toHaveBeenCalled();
    });

    it('hinweise und positionen sind ebenfalls gesperrt', async () => {
      const hinweise = guvService('SUBMITTED');
      await expect(
        hinweise.service.update(ID, MANDANT, { hinweise: 'Nachtrag' }, admin, ctx),
      ).rejects.toBeInstanceOf(ConflictException);

      // Positionen sind ab VALIDATED ohnehin gesperrt (400) — deshalb ein
      // DRAFT-Bestand: so erreicht der Request die Einreichungs-Sperre und
      // der Test prueft die richtige Regel.
      const positionen = guvService('SUBMITTED', 'DRAFT');
      await expect(
        positionen.service.update(
          ID,
          MANDANT,
          {
            positionen: [
              {
                kontonummer: '1.',
                bezeichnung: 'Umsatzerloese',
                kategorie: 'ERLOES',
                betragAktuell: 999,
                reihenfolge: 1,
              },
            ],
          },
          admin,
          ctx,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(positionen.schreiben).not.toHaveBeenCalled();
    });

    it('nach der Veroeffentlichung gilt dasselbe', async () => {
      const { service, schreiben } = guvService('PUBLISHED');
      await expect(
        service.update(ID, MANDANT, { verfahren: 'UKV' }, admin, ctx),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(schreiben).not.toHaveBeenCalled();
    });
  });

  describe('Bilanz', () => {
    it('kein Feld ist nach der Einreichung beschreibbar', async () => {
      for (const dto of [
        { hinweise: 'Nachtrag' },
        { status: 'ARCHIVED' as const },
      ]) {
        const { service, schreiben } = bilanzService('SUBMITTED');
        await expect(
          service.update(ID, MANDANT, dto, admin, ctx),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(schreiben).not.toHaveBeenCalled();
      }

      const positionen = bilanzService('SUBMITTED', 'DRAFT');
      await expect(
        positionen.service.update(
          ID,
          MANDANT,
          {
            positionen: [
              {
                seite: 'AKTIVA',
                kontonummer: 'B.IV.',
                bezeichnung: 'Kasse',
                betragAktuell: 999,
                reihenfolge: 1,
              },
            ],
          },
          admin,
          ctx,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(positionen.schreiben).not.toHaveBeenCalled();
    });
  });

  describe('Anhang', () => {
    it('kein Feld ist nach der Einreichung beschreibbar', async () => {
      for (const dto of [
        { bilanzierungsMethoden: 'Nachtrag' },
        { bewertungsMethoden: 'Nachtrag' },
        { sonstigePflichtangaben: 'Nachtrag' },
        { status: 'ARCHIVED' as const },
      ]) {
        const { service, schreiben } = anhangService('SUBMITTED');
        await expect(
          service.update(ID, MANDANT, dto, admin, ctx),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(schreiben).not.toHaveBeenCalled();
      }
    });
  });

  describe('WP-Vier-Augen-Freigabe', () => {
    it('die Freigabe schreibt nach der Einreichung den Bestandteil nicht mehr fort (BUG vor dem Fix)', async () => {
      const { service, repository } = wpService('SUBMITTED');
      await expect(
        service.finalizePruefung(
          'p1',
          { status: 'APPROVED', zusammenfassung: 'Freigabe nach der Einreichung' },
          wpUser(ZWEITE),
          ctx,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(repository.setBilanzStatus).not.toHaveBeenCalled();
      // Der Pruefungsabschluss darf ebenfalls nicht auf APPROVED gesetzt
      // werden — sonst waere der Datensatz freigegeben, ohne dass der
      // Bestandteil es ist.
      expect(repository.finalizePruefungsAbschluss).not.toHaveBeenCalled();
    });

    it('eine Ablehnung bleibt moeglich (Audit-Aufzeichnung, kein Bestandteil-Schreibvorgang)', async () => {
      const { service, repository } = wpService('SUBMITTED');
      await service.finalizePruefung(
        'p1',
        { status: 'REJECTED', zusammenfassung: 'Nachbesserung' },
        wpUser(PRUEFENDE),
        ctx,
      );
      expect(repository.finalizePruefungsAbschluss).toHaveBeenCalled();
      expect(repository.setBilanzStatus).not.toHaveBeenCalled();
    });
  });

  describe('Gegenproben: vor der Einreichung bleibt alles offen', () => {
    it('nach der Signatur (SIGNED) bleibt der Korrekturvorgang moeglich', async () => {
      // Entscheidung der Fachverantwortlichen vom 2026-10-14: das Signieren
      // sperrt NICHT gegen Aenderung — der Korrekturvorgang erzeugt eine
      // neue Signatur (Nachtrag 78).
      const { service, schreiben } = guvService('SIGNED');
      await expect(
        service.update(ID, MANDANT, { verfahren: 'UKV' }, admin, ctx),
      ).resolves.toBeDefined();
      expect(schreiben).toHaveBeenCalledTimes(1);
    });

    it('ohne Jahresabschluss bleibt der Bestandteil beschreibbar', async () => {
      const { service, schreiben } = bilanzService(null);
      await expect(
        service.update(ID, MANDANT, { hinweise: 'Notiz' }, admin, ctx),
      ).resolves.toBeDefined();
      expect(schreiben).toHaveBeenCalledTimes(1);
    });

    it('die WP-Freigabe vor der Einreichung setzt den Status weiterhin', async () => {
      const { service, repository } = wpService('SIGNED');
      await service.finalizePruefung(
        'p1',
        { status: 'APPROVED', zusammenfassung: 'Freigabe' },
        wpUser(ZWEITE),
        ctx,
      );
      expect(repository.setBilanzStatus).toHaveBeenCalledWith(
        ID,
        'APPROVED',
        ZWEITE,
      );
    });
  });

  describe('Waechter: die Regel ist nicht wieder eine Feldliste', () => {
    it('alle vier Schreibpfade rufen assertNichtEingereicht auf', async () => {
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const dateien = [
        'src/modules/bilanz/services/bilanz.service.ts',
        'src/modules/guv/services/guv.service.ts',
        'src/modules/anhang/services/anhang.service.ts',
        'src/modules/wp/services/wp-pruefung.service.ts',
      ];
      for (const datei of dateien) {
        const code = readFileSync(join(process.cwd(), datei), 'utf-8');
        expect(code, datei).toContain('assertNichtEingereicht(');
      }
    });

    it('die Regel selbst kennt keine Felder', async () => {
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const regel = readFileSync(
        join(process.cwd(), 'src/common/utils/einreichung-sperre.ts'),
        'utf-8',
      );
      // Eine Feldliste (`dto.positionen !== undefined`) war die Luecke des
      // Nachtrags 95. Die Regel darf kein DTO-Feld mehr pruefen.
      const code = regel
        .split('\n')
        .filter((zeile) => !zeile.trimStart().startsWith('*') && !zeile.trimStart().startsWith('//'))
        .join('\n');
      expect(code).not.toMatch(/dto\./);
    });
  });
});
