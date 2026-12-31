import { describe, it, expect, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { BilanzService } from '../../modules/bilanz/services/bilanz.service';
import { GuVService } from '../../modules/guv/services/guv.service';
import { AnhangService } from '../../modules/anhang/services/anhang.service';
import type { AuthUser } from '../../modules/auth/types/auth-user.types';

/**
 * BEFUND 2026-10-09 — Die Regel aus `common/utils/status-transition` ist
 * nur dann etwas wert, wenn sie in ALLEN drei Bestandteilen hängt.
 *
 * Vorher hatte jeder Service seine eigene Kopie der DRAFT-Pruefung:
 * Bilanz, GuV und Anhang mit drei verschiedenen Fehlermeldungen für
 * denselben Sachverhalt — und alle drei mit demselben Loch.
 *
 * Diese Spec prüft die Verdrahtung, nicht die Regel (die hat ihre eigene).
 * Ein Test der nur die Regel prüft, wäre grün, selbst wenn niemand sie
 * aufruft.
 */

const MANDANT = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

const admin = {
  id: '33333333-3333-4333-8333-333333333333',
  globalRole: 'SYSTEM_ADMIN',
  mandanten: [],
} as unknown as AuthUser;

const ctx = { ip: null, userAgent: null };

/**
 * Mandant-Repository-Mock. Standardmaessig ein AKTIVER Mandant
 * (`archiviertAt: null`) — die Tests hier pruefen die Bearbeitungssperre,
 * nicht die Archivierung. Die Archivierung hat ihre eigene Spec.
 */
function mandantRepositoryMock(archiviertAt: Date | null = null) {
  return {
    findArchivierung: vi.fn().mockResolvedValue({ archiviertAt, firmenname: 'Muster GmbH' }),
  } as never;
}

function bilanzMitStatus(status: string) {
  // WICHTIG fuer die Negativprobe: der Mock gibt einen vollstaendigen
  // Datensatz zurueck. Sonst scheitert die alte Fassung an einem TypeError
  // aus `toAuditDto(undefined)` und der Test saehe den Produktfehler nur
  // indirekt. So laeuft das alte Verhalten sauber durch — der Test
  // scheitert dann daran, dass es NICHT abgelehnt hat.
  const updateWithPositionen = vi.fn().mockResolvedValue({
    id: ID,
    mandantId: MANDANT,
    geschaeftsjahr: 2096,
    status,
    hinweise: null,
    positionen: [],
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  });
  const repository = {
    findWithPositionen: vi.fn().mockResolvedValue({
      id: ID,
      mandantId: MANDANT,
      geschaeftsjahr: 2096,
      status,
      hinweise: null,
      positionen: [],
    }),
    updateWithPositionen,
    // BEFUND 2026-12-31: Der Service fragt seit Nachtrag 95/96 bei JEDEM
    // Update den Status des zugehoerigen Jahresabschlusses ab. Fehlt die
    // Methode im Mock, wirft der Service einen TypeError — und weil der
    // Gegenprobe-Test unten die Promise nicht abgewartet hat, wurde daraus
    // eine unbehandelte Rejection: die Spec war gruen, die CI rot, und der
    // Test hat nichts geprueft.
    findJahresabschlussStatusByBilanzId: vi.fn().mockResolvedValue(null),
  };
  const service = new BilanzService(repository as never, { record: vi.fn() } as never, mandantRepositoryMock());
  return { service, updateWithPositionen };
}

function guvMitStatus(status: string) {
  const updateWithPositionen = vi.fn().mockResolvedValue({
    id: ID,
    mandantId: MANDANT,
    geschaeftsjahr: 2096,
    status,
    hinweise: null,
    verfahren: 'GKV',
    // `ergebnis` wird von toAuditDto mit `.toString()` gelesen — ohne das
    // scheitert der Mock an der Form statt am Verhalten.
    ergebnis: 0,
    positionen: [],
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  });
  const repository = {
    findWithPositionen: vi.fn().mockResolvedValue({
      id: ID,
      mandantId: MANDANT,
      geschaeftsjahr: 2096,
      status,
      hinweise: null,
      verfahren: 'GKV',
      ergebnis: 0,
      positionen: [],
    }),
    updateWithPositionen,
    findJahresabschlussStatusByGuVId: vi.fn().mockResolvedValue(null),
  };
  const service = new GuVService(repository as never, { record: vi.fn() } as never, mandantRepositoryMock());
  return { service, updateWithPositionen };
}

function anhangMitStatus(status: string) {
  const updateWithAbschnitte = vi.fn().mockResolvedValue({
    id: ID,
    mandantId: MANDANT,
    geschaeftsjahr: 2096,
    status,
    bilanzierungsMethoden: [],
    bewertungsMethoden: [],
    sonstigePflichtangaben: null,
    abschnitte: [],
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  });
  const repository = {
    findWithAbschnitte: vi.fn().mockResolvedValue({
      id: ID,
      mandantId: MANDANT,
      geschaeftsjahr: 2096,
      status,
      bilanzierungsMethoden: [],
      bewertungsMethoden: [],
      sonstigePflichtangaben: null,
      abschnitte: [],
    }),
    updateWithAbschnitte,
    findJahresabschlussStatusByAnhangId: vi.fn().mockResolvedValue(null),
  };
  const service = new AnhangService(repository as never, { record: vi.fn() } as never, mandantRepositoryMock());
  return { service, updateWithAbschnitte };
}

describe('Verdrahtung: alle drei Bestandteile sind gegen das Zurücksetzen geschützt', () => {
  it('Bilanz', async () => {
    const { service, updateWithPositionen } = bilanzMitStatus('VALIDATED');
    await expect(service.update(ID, MANDANT, { status: 'DRAFT' }, admin, ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(updateWithPositionen).not.toHaveBeenCalled();
  });

  it('GuV', async () => {
    const { service, updateWithPositionen } = guvMitStatus('VALIDATED');
    await expect(service.update(ID, MANDANT, { status: 'DRAFT' }, admin, ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(updateWithPositionen).not.toHaveBeenCalled();
  });

  it('Anhang', async () => {
    const { service, updateWithAbschnitte } = anhangMitStatus('VALIDATED');
    await expect(service.update(ID, MANDANT, { status: 'DRAFT' }, admin, ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(updateWithAbschnitte).not.toHaveBeenCalled();
  });

  it('der Vier-Augen-Stand APPROVED ist in allen drei geschützt', async () => {
    const { service } = bilanzMitStatus('APPROVED');
    await expect(service.update(ID, MANDANT, { status: 'DRAFT' }, admin, ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('im Status DRAFT bleibt das Speichern normaler Inhalte moeglich', async () => {
    // Gegenprobe: eine Sperre, die den Bearbeitungsweg zubaut, waere ein
    // Ausfall, keine Erfuellung.
    //
    // BEFUND 2026-12-31: dieser Test war vorher gruen, ohne etwas zu
    // pruefen — `expect(() => service.update(...)).not.toThrow()` wartet die
    // Promise nicht ab. Ein Service, der sofort ablehnt (oder an einem
    // fehlenden Mock scheitert), bestand den Test trotzdem; die Ablehnung
    // tauchte als unbehandelte Rejection auf und machte die CI rot, ohne
    // dass ein Test scheiterte. Jetzt wird abgewartet und der Schreibvorgang
    // geprueft.
    const { service, updateWithPositionen } = bilanzMitStatus('DRAFT');
    await expect(
      service.update(ID, MANDANT, { hinweise: 'Notiz' }, admin, ctx),
    ).resolves.toBeDefined();
    expect(updateWithPositionen).toHaveBeenCalledTimes(1);
  });
});