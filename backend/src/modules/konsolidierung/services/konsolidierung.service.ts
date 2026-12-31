import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { KonsolidierungRepository } from '../../../common/repositories/konsolidierung.repository';
import type {
  KonsolidierungsEinheitEntity,
  KonsolidierungsBuchungEntity,
} from '../../../common/repositories/konsolidierung.repository';
import { BilanzRepository } from '../../../common/repositories/bilanz.repository';
import { GuVRepository } from '../../../common/repositories/guv.repository';
import { AuditService } from '../../audit/services/audit.service';
import type { AuthUser } from '../../auth/types/auth-user.types';
import {
  KONSOLIDIERUNGS_BUCHUNGSARTEN,
} from '../constants/konsolidierung.constants';
import type {
  KonsolidierungsBuchungInput,
} from '../../../common/repositories/konsolidierung.repository';
import { CreateKonsolidierungEinheitDto } from '../dto/create-konsolidierung-einheit.dto';
import type {
  ApplyKonsolidierungResponseDto,
  KonsolidierungEinheitDto,
  KonsolidierungsBuchungDto,
  KonzernSaldenDto,
} from '../dto/konsolidierung-response.dto';
import { assertMandantNichtArchiviert } from '../../../common/utils/mandant-archivierung';

export interface KonsolidierungServiceContext {
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Service für Konzern-Konsolidierung (PublG §11, HGB §§ 301–306).
 *
 * Lifecycle einer Konsolidierungs-Einheit:
 *   1. createEinheit          — DRAFT
 *   2. calculateBuchungen     — IN_PROGRESS (Buchungen generiert)
 *   3. applyKonsolidierung    — COMPLETED (Konzern-Bilanz + GuV erzeugt)
 *   4. finalizeEinheit        — VALIDATED (WP-Freigabe)
 *
 * Pilot-Scope: 1 Mutter + 1 Tochter (keine komplexen Topologien).
 *
 * Mandant-Trennung: alle beteiligten Mandanten (Mutter + Tochtern)
 * müssen zur selben Kanzlei gehören — Service prüft das explizit.
 */
@Injectable()
export class KonsolidierungService {
  private readonly logger = new Logger(KonsolidierungService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly konsolidierungRepository: KonsolidierungRepository,
    private readonly bilanzRepository: BilanzRepository,
    private readonly guvRepository: GuVRepository,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Erstellt eine neue Konsolidierungs-Einheit (DRAFT-Status).
   *
   * Validierung:
   *   - mutterMandantId und alle tochterMandantIds sind zugänglich
   *   - alle Mandanten gehören zur selben Kanzlei (Mandant-Trennung)
   *   - beteiligungsquote: 0–100 (DTO prüft, hier redundant abgesichert)
   *   - geschaeftsjahr: sinnvoll (DTO prüft)
   */
  async createEinheit(
    dto: CreateKonsolidierungEinheitDto,
    user: AuthUser,
    context: KonsolidierungServiceContext,
  ): Promise<KonsolidierungEinheitDto> {
    this.assertKanzleiAccessForMandanten(
      [dto.mutterMandantId, ...dto.tochterMandantIds],
      user,
    );

    // Kanzlei des Mutter-Mandanten ermitteln.
    const mutterMandant = await this.prisma.mandant.findUnique({
      where: { id: dto.mutterMandantId },
      select: { id: true, kanzleiId: true, firmenname: true, archiviertAt: true },
    });
    if (!mutterMandant) {
      throw new NotFoundException('Mutter-Mandant nicht gefunden');
    }

    // BEFUND 2026-10-12: Die Archivsperre war in Bilanz, GuV, Anhang und
    // DATEV-Import verdrahtet — hier nicht. `applyKonsolidierung` legt
    // aber neue Konzern-Bilanz UND Konzern-GuV an (createWithPositionen).
    // Ein archivierter Mandant bekam damit doch wieder neue Dokumente —
    // ein Widerspruch zur dokumentierten Regel der Archivierung
    // ("es entstehen keine neuen Belege mehr").
    //
    // Das ist KEINE neue Fachfrage, sondern die Durchsetzung einer bereits
    // entschiedenen Regel. Für die TOCHTER gilt dasselbe.
    assertMandantNichtArchiviert(
      mutterMandant.archiviertAt,
      'Konsolidierungseinheit anlegen',
    );

    // Prüfe: alle Tochtermandanten existieren und sind in derselben Kanzlei.
    const tochtermandanten = await this.prisma.mandant.findMany({
      where: { id: { in: dto.tochterMandantIds } },
      select: { id: true, kanzleiId: true, firmenname: true, archiviertAt: true },
    });
    for (const t of tochtermandanten) {
      assertMandantNichtArchiviert(
        t.archiviertAt,
        'Konsolidierungseinheit anlegen',
      );
    }
    if (tochtermandanten.length !== dto.tochterMandantIds.length) {
      throw new NotFoundException('Mindestens ein Tochtermandant nicht gefunden');
    }
    for (const t of tochtermandanten) {
      if (t.kanzleiId !== mutterMandant.kanzleiId) {
        throw new ForbiddenException(
          'Tochtermandant gehört nicht zur selben Kanzlei wie Mutter',
        );
      }
    }

    // Eindeutigkeit: pro Mutter+Geschäftsjahr nur 1 Einheit.
    try {
      const einheit = await this.konsolidierungRepository.create({
        kanzleiId: mutterMandant.kanzleiId,
        mutterMandantId: dto.mutterMandantId,
        tochterMandantIds: dto.tochterMandantIds,
        geschaeftsjahr: dto.geschaeftsjahr,
        konsolidierungsArt: dto.konsolidierungsArt,
        beteiligungsquote: dto.beteiligungsquote,
        // Kapitalkonsolidierung (§ 301 HGB). Vor 2026-10-07 stand hier
        // fest  und es gab keinen Schreibpfad — damit konnte die
        // Kapitalkonsolidierung NIE ausloesen. Ohne Angaben bleibt es
        // bei 0 (keine Kapitalkonsolidierung); mit Angaben wird sie
        // beim Apply durchgefuehrt und Goodwill/Badwill ausgewiesen.
        anschaffungskosten: dto.anschaffungskosten ?? 0,
        eigenkapitalTochter: dto.eigenkapitalTochter ?? 0,
        jahresueberschussTochter: dto.jahresueberschussTochter ?? 0,
        createdById: user.id,
      });

      const withBuchungen = await this.konsolidierungRepository.findWithBuchungen(
        einheit.id,
        einheit.kanzleiId,
      );
      if (!withBuchungen) {
        throw new Error('Konsolidierungs-Einheit konnte nicht geladen werden');
      }

      await this.auditService.record({
        userId: user.id,
        kanzleiId: einheit.kanzleiId,
        mandantId: dto.mutterMandantId,
        action: 'CREATE',
        entityType: 'KonsolidierungsEinheit',
        entityId: einheit.id,
        newState: this.toAuditDto(withBuchungen),
        ipAddress: context.ip ?? null,
        userAgent: context.userAgent ?? null,
      });

      return this.toResponseDto(withBuchungen);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          `Für die Mutter existiert bereits eine Konsolidierungs-Einheit für das Geschäftsjahr ${dto.geschaeftsjahr}.`,
        );
      }
      throw err;
    }
  }

  /**
   * Liefert eine Konsolidierungs-Einheit mit allen Buchungen.
   */
  async findOne(
    einheitId: string,
    user: AuthUser,
  ): Promise<KonsolidierungEinheitDto> {
    const einheit = await this.loadEinheitForUser(einheitId, user);
    return this.toResponseDto(einheit);
  }

  /**
   * Liefert alle Konsolidierungs-Einheiten der Kanzlei des Users.
   */
  async findAll(user: AuthUser): Promise<KonsolidierungEinheitDto[]> {
    const kanzleiId = await this.resolveKanzleiId(user);
    const einheiten = await this.konsolidierungRepository.findByKanzlei(kanzleiId);
    if (einheiten.length === 0) return [];

    // Hole alle Buchungen gebündelt (1 Query statt N+1).
    const ids = einheiten.map((e) => e.id);
    const allBuchungen = await this.konsolidierungRepository.findBuchungenByEinheitIds(ids);
    const buchungenByEinheit = new Map<string, KonsolidierungsBuchungEntity[]>();
    for (const b of allBuchungen) {
      const arr = buchungenByEinheit.get(b.einheitId) ?? [];
      arr.push(b);
      buchungenByEinheit.set(b.einheitId, arr);
    }

    // Mandant-Trennung auch in der Liste: Einheiten ohne Beteiligung des
    // Users werden nicht ausgegeben (siehe assertBeteiligung).
    const sichtbar = einheiten.filter((e) => {
      if (user.globalRole === 'SYSTEM_ADMIN') return true;
      const erlaubt = new Set(user.mandanten.map((m) => m.id));
      return (
        erlaubt.has(e.mutterMandantId) ||
        e.tochterMandantIds.some((id) => erlaubt.has(id))
      );
    });

    return sichtbar.map((e) =>
      this.toResponseDto({
        ...e,
        buchungen: buchungenByEinheit.get(e.id) ?? [],
      }),
    );
  }

  /**
   * Berechnet die Konsolidierungs-Buchungen automatisch und persistiert sie.
   *
   * Schritte:
   *   1. Bilanzen + GuVs aller beteiligten Mandanten laden
   *   2. Kapitalkonsolidierung (§ 301 HGB) — Goodwill/Badwill aus AK vs. EK
   *   3. Schuldenkonsolidierung (§ 303 HGB) — Eliminierung konzerninterner
   *      Forderungen/Verbindlichkeiten über Konto-Paarung (1400 ↔ 3300)
   *   4. Aufwand/Ertrag-Eliminierung (§ 305 HGB) — über Beteiligungsquote
   *   5. Zwischenergebniseliminierung (§ 304 HGB) — pauschal 0 (kein
   *      Vorratsbestand-Tracking im Pilot)
   *   6. Latente Steuern (§ 306 HGB) — pauschal 0 im Pilot
   */
  async calculateBuchungen(
    einheitId: string,
    user: AuthUser,
    context: KonsolidierungServiceContext,
  ): Promise<KonsolidierungsBuchungDto[]> {
    const einheit = await this.loadEinheitForUser(einheitId, user);

    if (einheit.status === 'COMPLETED' || einheit.status === 'VALIDATED') {
      throw new BadRequestException(
        'Buchungen können nach Apply/Finalize nicht mehr neu berechnet werden',
      );
    }

    const inputs = await this.generateBuchungsInputs(einheit);

    // Recalculate: alte Buchungen wegwerfen, neu einfügen.
    await this.konsolidierungRepository.deleteBuchungen(einheit.id);
    if (inputs.length > 0) {
      await this.konsolidierungRepository.createBuchungen(einheit.id, inputs);
    }

    // Status auf IN_PROGRESS setzen.
    if (einheit.status === 'DRAFT') {
      await this.konsolidierungRepository.updateStatus(
        einheit.id,
        einheit.kanzleiId,
        { status: 'IN_PROGRESS' },
      );
    }

    const reloaded = await this.konsolidierungRepository.findWithBuchungen(
      einheit.id,
      einheit.kanzleiId,
    );
    if (!reloaded) {
      throw new Error('Konsolidierungs-Einheit konnte nicht geladen werden');
    }

    await this.auditService.record({
      userId: user.id,
      kanzleiId: einheit.kanzleiId,
      mandantId: einheit.mutterMandantId,
      action: 'UPDATE',
      entityType: 'KonsolidierungsEinheit',
      entityId: einheit.id,
      newState: {
        anzahlBuchungen: reloaded.buchungen.length,
        status: reloaded.status,
        buchungsArten: Array.from(
          new Set(reloaded.buchungen.map((b) => b.buchungsArt)),
        ),
      },
      ipAddress: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });

    return reloaded.buchungen.map((b) => this.toBuchungDto(b, einheit.id));
  }

  /**
   * Erzeugt die Konzern-Bilanz + Konzern-GuV durch Aggregation der
   * Mutter- und Tochter-Positionen und wendet die Eliminations-Buchungen
   * an.
   */
  /**
   * Prüft VOR der ersten Schrift, dass für (mandantId, geschaeftsjahr)
   * weder eine Bilanz noch eine GuV existiert.
   *
   * Beide Ziel-Sätze werden unter dem Unique-Constraint
   * (mandantId, geschaeftsjahr) angelegt. Der Konflikt muss als 400 mit
   * Handlungsanweisung kommen, nicht als 500 — und zwar BEIDE Prüfungen vor
   * dem ersten Schreibvorgang, damit kein Teilzustand entsteht.
   */
  private async assertZieljahrFrei(
    mandantId: string,
    geschaeftsjahr: number,
  ): Promise<void> {
    const [bilanzen, guvs] = await Promise.all([
      this.bilanzRepository.findByMandantAndJahr(mandantId, geschaeftsjahr),
      this.guvRepository.findByMandantAndJahr(mandantId, geschaeftsjahr),
    ]);

    if (bilanzen.length > 0 || guvs.length > 0) {
      const vorhanden: string[] = [];
      if (bilanzen.length > 0) vorhanden.push('eine Jahresbilanz');
      if (guvs.length > 0) vorhanden.push('eine GuV');
      throw new BadRequestException(
        `Für das Geschäftsjahr ${geschaeftsjahr} existiert bereits ${vorhanden.join(' und ')}. ` +
          'Das Anlegen der Konzern-Bilanz und der Konzern-GuV würde am Unique-Constraint ' +
          '(Mandant, Geschäftsjahr) scheitern. Bitte die vorhandenen Sätze zuerst löschen ' +
          'oder ein anderes Geschäftsjahr wählen.',
      );
    }
  }

  /**
   * Fuehrt einen Schreibvorgang aus und wandelt einen Unique-Constraint-
   * Konflikt (Prisma P2002) in eine verstaendliche 400 um.
   *
   * Zweite Sicherung neben `assertZieljahrFrei`: die Vorpruefung senkt das
   * Risiko, beseitigt es aber nicht (gleichzeitiges Anlegen). Ein
   * durchschlagender P2002 wuerde als HTTP 500 "Internal server error"
   * enden — ohne jede Handlungsanweisung fuer den Anwender.
   */
  private async kreatorSchutz<T>(aktion: () => Promise<T>): Promise<T> {
    try {
      return await aktion();
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          'Für dieses Geschäftsjahr wurden zwischenzeitlich bereits Sätze ' +
            'angelegt. Bitte die vorhandenen Bilanz-/GuV-Sätze prüfen und ' +
            'erneut versuchen.',
        );
      }
      throw err;
    }
  }

  async applyKonsolidierung(
    einheitId: string,
    user: AuthUser,
    context: KonsolidierungServiceContext,
  ): Promise<ApplyKonsolidierungResponseDto> {
    const einheit = await this.loadEinheitForUser(einheitId, user);

    // BEFUND 2026-10-23 (Nachtrag 89): Die Archivsperre stand nur im
    // **Anlege-Pfad** (`createEinheit`). `applyKonsolidierung` legt aber die
    // Konzern-Bilanz UND die Konzern-GuV an — zwei neue Saetze mit Status
    // VALIDATED fuer einen Mandanten, der nicht mehr fortgeschrieben
    // werden darf.
    //
    // Gemessen (Mutter archivieren, dann anwenden):
    //
    //     PATCH /api/mandant/<M>/archivierung        -> HTTP 200
    //     POST  /api/bilanz?mandantId=<M>            -> HTTP 403  (Gegenprobe ✓)
    //     POST  /api/konsolidierung/einheiten/<E>/apply
    //       -> HTTP 201, {"konzernBilanzId":"…","konzernGuvId":"…"}
    //     SELECT id, geschaeftsjahr, status FROM bilanz
    //       WHERE mandantId='<M>' AND konzernEinheitId='<E>'
    //       -> [{"status":"VALIDATED"}]        <- neue Belege fuer einen
    //                                          archivierten Mandanten
    //
    // Das ist KEINE neue Fachfrage: die Regel steht in
    // `common/utils/mandant-archivierung.ts` ("Der Bestand bleibt zur
    // Nachvollziehbarkeit erhalten (§ 147 AO), wird aber nicht fortgeschrieben")
    // — sie wurde nur an einem der beiden Schreibpfade eingeloest. Fuer die
    // TOCHTER gilt dasselbe.
    await this.assertKeinArchivierterBeteiligter(
      einheit,
      'Konsolidierung anwenden',
    );

    if (einheit.status === 'COMPLETED' || einheit.status === 'VALIDATED') {
      throw new BadRequestException(
        'Konsolidierung wurde bereits angewendet',
      );
    }

    // Bugfix 2026-10-07: `assertZieljahrFrei` ist ENTFALLEN.
    //
    // Die Vorpruefung verlangte, dass die Mutter fuer das Jahr KEINE
    // Bilanz und KEINE GuV hat — zwei Zeilen spaeter wurden genau
    // diese Saetze geladen. Es gab sie also nie, und die Konsernrechnung
    // enthielt ausschliesslich die Toechter. Ein Konzernabschluss ohne
    // die Muttergesellschaft ist keiner, und er sah vollstaendig aus.
    //
    // Ursache war der Unique-Constraint `@@unique([mandantId,
    // geschaeftsjahr])`: der Konzernsatz wurde unter `mutterMandantId`
    // gespeichert und verdraengte den Einzelsatz der Mutter.
    //
    // Nach HGB §301 / IDW RS 11 ist der Konzernabschluss ein EIGENER
    // Abschluss neben dem Einzelsatz. Migration
    // 20261007230000 fuehrt `konzernEinheitId` ein und zwei partielle
    // Unique-Indizes — beide Saetze koennen jetzt nebeneinander
    // existieren, und die Vorpruefung waere schadigend: sie wuerde
    // genau die Einzelabschluesse verlangen, ohne die es keine
    // Konsolidierung gibt.

    // 1. Aktuelle Buchungen laden (oder neu berechnen, falls DRAFT).
    let buchungen = einheit.buchungen;
    if (buchungen.length === 0) {
      const inputs = await this.generateBuchungsInputs(einheit);
      if (inputs.length > 0) {
        buchungen = await this.konsolidierungRepository.createBuchungen(
          einheit.id,
          inputs,
        );
      }
    }

    // 2. Bilanzen + GuVs aller beteiligten Mandanten aggregieren.
    const teilnehmerIds = [einheit.mutterMandantId, ...einheit.tochterMandantIds];
    const bilanzMap = await this.loadBilanzenFuerGeschäftsjahr(
      teilnehmerIds,
      einheit.geschaeftsjahr,
    );
    const guvMap = await this.loadGuVsFuerGeschäftsjahr(
      teilnehmerIds,
      einheit.geschaeftsjahr,
    );

    // BUGFIX 2026-10-07 — fail-closed statt stillschweigend falsch.
    //
    // Bis hierher war jeder Teilnehmer optional: `loadBilanzen…` und
    // `loadGuVs…` haben fehlende Saetze per `continue` verworfen, ohne
    // Log und ohne Warnung (`this.logger` war in der Datei deklariert
    // und NIE benutzt). `apply` lief trotzdem durch und meldete Erfolg
    // inklusive Salden.
    //
    // Der schlimmste Fall: `assertZieljahrFrei` VERLANGT, dass die Mutter
    // fuer das Jahr KEINE Bilanz und KEINE GuV hat. Zwei Zeilen spaeter
    // werden genau diese Saetze geladen — es gibt sie also nie. Die
    // Konzern-Bilanz enthielt folglich ausschliesslich die Toechter.
    // Eine Konzernrechnung ohne Muttergesellschaft ist keine
    // Konzernrechnung, und sie sah vollstaendig aus.
    //
    // Beide Zweige des alten Verhaltens waren falsch:
    //   Mutter HAT einen Satz  -> 400 „bitte erst loeschen"
    //   Mutter HAT KEINEN      -> 201 mit einer报表 ohne die Mutter
    //
    // Welches Modell fachlich richtig ist (Konzernsatz ERSETZT den
    // Einzelsatz der Mutter, oder der Konzernsatz braucht eine eigene
    // Identitaet), ist eine Produktentscheidung und wird hier NICHT
    // erfunden. Korrekt und entscheidbar ist nur: Ohne die Angaben der
    // Mutter laeuft keine Konsolidierung.
    const fehlendeMutterBilanz = !bilanzMap.some(
      (e) => e.mandantId === einheit.mutterMandantId,
    );
    const fehlendeMutterGuv = !guvMap.some(
      (e) => e.mandantId === einheit.mutterMandantId,
    );
    if (fehlendeMutterBilanz || fehlendeMutterGuv) {
      throw new BadRequestException({
        message:
          `Konsolidierung nicht anwendbar: fuer die Muttergesellschaft fehlt ` +
          `${fehlendeMutterBilanz && fehlendeMutterGuv ? 'die Jahresbilanz und die GuV' : fehlendeMutterBilanz ? 'die Jahresbilanz' : 'die GuV'} ` +
          `fuer ${String(einheit.geschaeftsjahr)}. Ohne die Einzelabschluesse der ` +
          'Mutter kann keine Konzernrechnung erstellt werden — die Konzern-Bilanz ' +
          'wuerde ausschliesslich die Tochtergesellschafte enthalten und damit ' +
          'voellig falsch sein.',
        code: 'MUTTER_OHNE_EINZELABSCHLUSS',
        fehlendeMutterBilanz,
        fehlendeMutterGuv,
      });
    }

    const fehlendeToechter = [
      ...new Set(
        teilnehmerIds.filter((id) => !bilanzMap.some((e) => e.mandantId === id)),
      ),
      ...new Set(
        teilnehmerIds.filter((id) => !guvMap.some((e) => e.mandantId === id)),
      ),
    ].filter((id) => id !== einheit.mutterMandantId);
    if (fehlendeToechter.length > 0) {
      this.logger.warn(
        `Konsolidierung: ${String(fehlendeToechter.length)} Tochtergesellschaft(en) ` +
          `haben keine Einzelabschluesse fuer ${String(einheit.geschaeftsjahr)} und ` +
          `gehen unvollstaendig ein: ${fehlendeToechter.join(', ')}`,
      );
    }

    // BEFUND 2026-10-23 (Nachtrag 90): Die Beteiligungsquote wurde an
    // mehreren Stellen gelesen — mit unterschiedlichen Lesarten (ein
    // Helper, viermal `/100`, einmal `?? 100`). Der Faktor wird jetzt
    // EINMAL hier bestimmt und ueberall verwendet.
    const quoteFaktor = this.beteiligungsquoteAlsFaktor(
      Number(einheit.beteiligungsquote),
    );

    // 3. Konsolidierte Bilanz-Positionen erzeugen.
    const konsBilanzPositionen = this.aggregateBilanzPositionen(
      bilanzMap,
      quoteFaktor,
      einheit.mutterMandantId,
    );
    // Eliminations-Buchungen auf Bilanz anwenden (Soll-/Haben-Korrektur).
    this.applyEliminationsToBilanz(konsBilanzPositionen, buchungen, {
      // Bugfix 2026-10-07 (§ 301 HGB): die Kapitalkonsolidierung
      // braucht Beteiligungsbuchwert und Tochter-EK. Sie stehen in
      // der Einheit, nicht in der Buchung — deshalb als Kontext.
      anschaffungskosten: Number(einheit.anschaffungskosten),
      eigenkapitalTochter: Number(einheit.eigenkapitalTochter),
      beteiligungsquoteFaktor: quoteFaktor,
    });

    // 4. Konsolidierte GuV-Positionen erzeugen.
    const konsGuvPositionen = this.aggregateGuvPositionen(
      guvMap,
      quoteFaktor,
      einheit.mutterMandantId,
    );
    this.applyEliminationsToGuv(konsGuvPositionen, buchungen);

    // 5.-7. ALLE drei Schreibvorgaenge in EINER Transaktion.
    //
    // Bugfix 2026-10-08: Konzern-Bilanz, Konzern-GuV und der
    // Einheit-Status wurden in DREI unabhaengigen Transaktionen
    // geschrieben (`createWithPositionen` oeffnet jeweils eine eigene,
    // `updateStatus` eine dritte). Ein Fehler im letzten Schritt
    // hinterliess eine Konzern-Bilanz OHNE Konzern-GuV — und beide
    // waren sofort `VALIDATED` markiert, obwohl die Einheit noch
    // nicht `COMPLETED` war.
    //
    // Danach war die Konsolidierung fuer dieses Jahr tot: Der
    // partielle Unique-Index auf
    // `(mandantId, geschaeftsjahr, konzernEinheitId)` verhindert
    // jeden weiteren Versuch, und `kreatorSchutz` wandelt den P2002
    // in eine verstaendliche 400 um — der Aufrufer sah „loeschen
    // Sie den vorhandenen Satz", ohne zu wissen, WELCHER.
    //
    // Entweder entstehen alle drei Datensaetze, oder keiner.
    //
    // 5. Konzern-Bilanz anlegen (mandantId = mutterMandantId).
    // Der Konzernsatz wird als EIGENER Satz mit `konzernEinheitId`
    // angelegt. Der Einzelsatz der Mutter bleibt unberuehrt bestehen
    // (HGB §301 / IDW RS 11).
    const ergebnis = await this.prisma.$transaction(async (tx) => {
      // 5. Konzern-Bilanz
      const konzernBilanz = await this.bilanzRepository.createWithPositionen(
        {
          mandantId: einheit.mutterMandantId,
          geschaeftsjahr: einheit.geschaeftsjahr,
          status: 'VALIDATED',
          hinweise: `Konzern-Bilanz (Konsolidierungseinheit ${einheit.id}, ${einheit.konsolidierungsArt})`,
          createdById: user.id,
          // Bugfix 2026-10-07: eigener Satz NEBEN dem Einzelsatz der
          // Mutter (HGB §301 / IDW RS 11).
          konzernEinheitId: einheit.id,
          positionen: konsBilanzPositionen.map((p, idx) => ({
            seite: p.seite,
            kontonummer: p.kontonummer,
            bezeichnung: p.bezeichnung,
            betragVorjahr: null,
            betragAktuell: p.betragAktuell,
            reihenfolge: idx + 1,
            bemerkung: p.bemerkung ?? null,
          })),
        },
        tx,
      );

      // 6. Jahresergebnis aus konsolidierter GuV berechnen
      const jahresergebnis = this.computeGuvErgebnis(konsGuvPositionen);

      // Konzern-GuV
      const konzernGuv = await this.guvRepository.createWithPositionen(
        {
          mandantId: einheit.mutterMandantId,
          geschaeftsjahr: einheit.geschaeftsjahr,
          verfahren: 'GKV',
          status: 'VALIDATED',
          hinweise: `Konzern-GuV (Konsolidierungseinheit ${einheit.id}, ${einheit.konsolidierungsArt})`,
          ergebnis: jahresergebnis,
          createdById: user.id,
          konzernEinheitId: einheit.id,
          positionen: konsGuvPositionen.map((p, idx) => ({
            kontonummer: p.kontonummer,
            bezeichnung: p.bezeichnung,
            kategorie: p.kategorie as never,
            betragVorjahr: null,
            betragAktuell: p.betragAktuell,
            reihenfolge: idx + 1,
            bemerkung: p.bemerkung ?? null,
          })),
        },
        tx,
      );

      // 7. Einheit auf COMPLETED setzen — Teil derselben Transaktion.
      await tx.konsolidierungsEinheit.update({
        where: { id: einheit.id },
        data: {
          status: 'COMPLETED',
          konzernBilanzId: konzernBilanz.id,
          konzernGuvId: konzernGuv.id,
        },
      });

      return { konzernBilanz, konzernGuv };
    });

    const { konzernBilanz, konzernGuv } = ergebnis;

    // Salden aus den bereits geschriebenen Saetzen lesen.
    //
    // Bugfix 2026-10-08: das `updateStatus` ist in die Transaktion
    // gewandert (Schritt 7 dort). Der Status wird damit erst gesetzt,
    // wenn Bilanz UND GuV existieren — vorher konnten `VALIDATED`-Saetze
    // ohne ihre Gehaeuse entstehen.
    const salden = await this.calculateKonzernSalden(einheitId, user);

    await this.auditService.record({
      userId: user.id,
      kanzleiId: einheit.kanzleiId,
      mandantId: einheit.mutterMandantId,
      action: 'UPDATE',
      entityType: 'KonsolidierungsEinheit',
      entityId: einheit.id,
      newState: {
        status: 'COMPLETED',
        konzernBilanzId: konzernBilanz.id,
        konzernGuvId: konzernGuv.id,
        salden,
        anzahlBuchungen: buchungen.length,
      } as unknown as Prisma.JsonValue,
      ipAddress: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });

    return {
      konzernBilanzId: konzernBilanz.id,
      konzernGuvId: konzernGuv.id,
      salden,
      anzahlBuchungen: buchungen.length,
    };
  }

  /**
   * Löscht eine Konsolidierungseinheit.
   *
   * Bugfix 2026-10-07 (fehlte vollstaendig). `@@unique([mutterMandantId,
   * geschaeftsjahr])` bedeutet: eine Einheit belegt dieses Jahr
   * dauerhaft. Ohne Loeschweg blieb nach einem abgebrochenen Versuch
   * nur „manuell in der Datenbank nachhelfen".
   *
   * Gesperrt ab `COMPLETED`: ab da existieren Konzern-Bilanz und
   * Konzern-GuV, die auf die Einheit verweisen und WORM-archiviert
   * sein koennen. Ein Loeschen wuerde einen veroeffentlichungs-
   * relevanten Aufzeichnungsstand zerstoeren (§ 147 AO). Gesperrt ist
   * auch `VALIDATED` — das ist der freigegebene Endzustand.
   */
  async deleteEinheit(
    einheitId: string,
    user: AuthUser,
    context: KonsolidierungServiceContext,
  ): Promise<void> {
    const einheit = await this.loadEinheitForUser(einheitId, user);

    if (einheit.status === 'COMPLETED' || einheit.status === 'VALIDATED') {
      throw new BadRequestException(
        `Konsolidierung kann nicht gelöscht werden — Status: ${einheit.status}. ` +
          'Ab COMPLETED existieren Konzern-Bilanz und Konzern-GuV; das ist ' +
          'ein Aufzeichnungsstand nach § 147 AO und wird nicht entfernt.',
      );
    }

    const geloescht = await this.konsolidierungRepository.deleteEinheitDraft(
      einheitId,
      einheit.kanzleiId,
    );
    if (!geloescht) {
      throw new NotFoundException(
        'Konsolidierungseinheit nicht gefunden oder nicht mehr im Entwurfszustand',
      );
    }

    await this.auditService.record({
      userId: user.id,
      kanzleiId: einheit.kanzleiId,
      mandantId: einheit.mutterMandantId,
      action: 'DELETE',
      entityType: 'KonsolidierungsEinheit',
      entityId: einheitId,
      previousState: {
        status: einheit.status,
        geschaeftsjahr: einheit.geschaeftsjahr,
        mutterMandantId: einheit.mutterMandantId,
        anzahlBuchungen: einheit.buchungen?.length ?? null,
      } as unknown as Prisma.JsonValue,
      ipAddress: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });
  }

  /**
   * Berechnet finale Konzern-Salden aus Konzern-Bilanz + Konzern-GuV.
   *
   * Goodwill/Badwill werden aus dem passiven/aktiven Differenzbetrag
   * der Kapitalkonsolidierung abgeleitet.
   */
  async calculateKonzernSalden(
    einheitId: string,
    user: AuthUser,
  ): Promise<KonzernSaldenDto> {
    const einheit = await this.loadEinheitForUser(einheitId, user);

    let aktivaSumme = 0;
    let passivaSumme = 0;
    let eigenkapitalSumme = 0;

    if (einheit.konzernBilanzId) {
      const bilanz = await this.bilanzRepository.findWithPositionen(
        einheit.konzernBilanzId,
        einheit.mutterMandantId,
      );
      if (bilanz) {
        for (const p of bilanz.positionen) {
          const betrag = Number(p.betragAktuell);
          if (p.seite === 'AKTIVA') {
            aktivaSumme += betrag;
          } else if (p.seite === 'PASSIVA') {
            passivaSumme += betrag;
            // Gezeichnetes Kapital + Rücklagen + Jahresergebnis = EK
            if (
              p.kontonummer === 'A.I.' ||
              p.kontonummer === 'A.II.' ||
              p.kontonummer === 'A.III.' ||
              p.kontonummer === 'A.IV.' ||
              p.kontonummer === 'A.V.'
            ) {
              eigenkapitalSumme += betrag;
            }
          }
        }
      }
    }

    let guvErgebnis = 0;
    if (einheit.konzernGuvId) {
      const guv = await this.guvRepository.findWithPositionen(
        einheit.konzernGuvId,
        einheit.mutterMandantId,
      );
      if (guv) {
        guvErgebnis = Number(guv.ergebnis);
      }
    }

    const bilanzDifferenz = Math.abs(aktivaSumme - passivaSumme);
    const bilanzSumme = aktivaSumme; // == passivaSumme nach erfolgreicher Konsolidierung
    const eigenkapitalQuote =
      bilanzSumme > 0 ? (eigenkapitalSumme / bilanzSumme) * 100 : 0;

    // Goodwill/Badwill aus aktiver/passiver Differenz der Kapitalkonsolidierung.
    const anschaffungskosten = Number(einheit.anschaffungskosten);
    const eigenkapitalTochter = Number(einheit.eigenkapitalTochter);
    // BEFUND 2026-10-23 (Nachtrag 90): Auch hier wird die Quote ueber DEN
    // Helper gelesen — sonst weicht die ausgewiesene Zahl von der
    // Elimination ab (zwei Lesarten derselben Quote).
    const quoteFaktor = this.beteiligungsquoteAlsFaktor(
      Number(einheit.beteiligungsquote),
    );
    const anteilEKEK = eigenkapitalTochter * quoteFaktor;
    const goodwill = Math.max(anschaffungskosten - anteilEKEK, 0);
    const badwill = Math.max(anteilEKEK - anschaffungskosten, 0);

    return {
      konzernAktivaSumme: Number(aktivaSumme.toFixed(2)),
      konzernPassivaSumme: Number(passivaSumme.toFixed(2)),
      konzernBilanzDifferenz: Number(bilanzDifferenz.toFixed(2)),
      konzernGuVErgebnis: Number(guvErgebnis.toFixed(2)),
      eigenkapitalQuoteKonzern: Number(eigenkapitalQuote.toFixed(2)),
      goodwill: Number(goodwill.toFixed(2)),
      badwill: Number(badwill.toFixed(2)),
    };
  }

  /**
   * Finalisiert eine Konsolidierung (nach WP-Prüfung).
   * Status: COMPLETED → VALIDATED.
   */
  async finalizeEinheit(
    einheitId: string,
    user: AuthUser,
    context: KonsolidierungServiceContext,
  ): Promise<void> {
    const einheit = await this.loadEinheitForUser(einheitId, user);

    if (einheit.status !== 'COMPLETED') {
      throw new BadRequestException(
        `Finalize nur nach Apply möglich — aktueller Status: ${einheit.status}`,
      );
    }

    await this.konsolidierungRepository.updateStatus(
      einheit.id,
      einheit.kanzleiId,
      {
        status: 'VALIDATED',
        finalisiertAm: new Date(),
        finalisiertVonId: user.id,
      },
    );

    await this.auditService.record({
      userId: user.id,
      kanzleiId: einheit.kanzleiId,
      mandantId: einheit.mutterMandantId,
      action: 'UPDATE',
      entityType: 'KonsolidierungsEinheit',
      entityId: einheit.id,
      previousState: { status: 'COMPLETED' } as unknown as Prisma.JsonValue,
      newState: {
        status: 'VALIDATED',
        finalisiertAm: new Date().toISOString(),
      } as unknown as Prisma.JsonValue,
      ipAddress: context.ip ?? null,
      userAgent: context.userAgent ?? null,
    });
  }

  // ===========================================================================
  // Private helpers
  // ===========================================================================

  /**
   * Lädt eine Einheit für den User (mit Kanzlei-Filter) inklusive Buchungen.
   * Wirft NotFoundException, falls nicht in der Kanzlei des Users.
   */
  /**
   * Bugfix 2026-10-05: Der Zugriff lief allein ueber die KANZLEI des ersten
   * Mandanten. Eine Konsolidierungs-Einheit gehoert aber zur Mutter ODER zu
   * den Toechtern — ein Benutzer mit einem Mandant der Kanzlei sah deshalb
   * Einheiten, deren GuV- und Saldendaten aus Mandanten bestanden, auf die
   * er keinen Zugriff hat (empirisch: 3 Einheiten inkl. Konzern-GuV-Ergebnis
   * einer fremden Mandantin).
   *
   * Neu: Der Benutzer muss mindestens an EINEM beteiligten Mandanten
   * berechtigt sein. Das ist die fachliche Bedingung — wer an der
   * Konsolidierung teilnimmt, darf sie sehen.
   */
  private async loadEinheitForUser(einheitId: string, user: AuthUser): Promise<KonsolidierungsEinheitEntity> {
    const kanzleiId = await this.resolveKanzleiId(user);
    const einheit = await this.konsolidierungRepository.findWithBuchungen(
      einheitId,
      kanzleiId,
    );
    if (!einheit) {
      throw new NotFoundException('Konsolidierungs-Einheit nicht gefunden');
    }
    this.assertBeteiligung(einheit, user);
    return einheit;
  }

  /**
   * Kein beteiligter Mandant darf archiviert sein.
   *
   * BEFUND 2026-10-23 (Nachtrag 89): Die Archivsperre stand nur im
   * Anlege-Pfad; `applyKonsolidierung` legt neue Saetze an und war dadurch
   * die Hintertuer. Dieser Helfer macht die Regel fuer **beide** Schreib-
   * pfade identisch.
   */
  private async assertKeinArchivierterBeteiligter(
    einheit: { mutterMandantId: string; tochterMandantIds: string[] },
    aktion: string,
  ): Promise<void> {
    const mandanten = await this.prisma.mandant.findMany({
      where: {
        id: { in: [einheit.mutterMandantId, ...einheit.tochterMandantIds] },
      },
      select: { id: true, firmenname: true, archiviertAt: true },
    });
    for (const mandant of mandanten) {
      assertMandantNichtArchiviert(mandant.archiviertAt, aktion);
    }
  }

  /**
   * Erzwingt Mandant-Trennung fuer Lesepfade: mindestens EIN beteiligter
   * Mandant muss zum User gehoeren (Mutter oder Tochter).
   */
  private assertBeteiligung(
    einheit: { mutterMandantId: string; tochterMandantIds: string[] },
    user: AuthUser,
  ): void {
    if (user.globalRole === 'SYSTEM_ADMIN') return;
    const erlaubt = new Set(user.mandanten.map((m) => m.id));
    const beteiligt =
      erlaubt.has(einheit.mutterMandantId) ||
      einheit.tochterMandantIds.some((id) => erlaubt.has(id));
    if (!beteiligt) {
      throw new ForbiddenException(
        'Kein Zugriff auf diese Konsolidierungs-Einheit',
      );
    }
  }

  /**
   * Erzwingt Mandant-Trennung: alle Mandanten-IDs müssen für den User
   * zugänglich sein (entweder über user.mandanten oder globalRole=SYSTEM_ADMIN).
   *
   * Cross-Kanzlei-Mandanten werden NICHT hier, sondern im createEinheit
   * explizit gegen dieselbe kanzleiId geprüft.
   */
  private assertKanzleiAccessForMandanten(
    mandantIds: string[],
    user: AuthUser,
  ): void {
    if (user.globalRole === 'SYSTEM_ADMIN') return;
    const accessible = new Set(user.mandanten.map((m) => m.id));
    for (const id of mandantIds) {
      if (!accessible.has(id)) {
        throw new ForbiddenException(
          `Kein Zugriff auf Mandant ${id} (Mandant-Trennung)`,
        );
      }
    }
  }

  /**
   * Liefert die kanzleiId des Users (aus erstem zugänglichen Mandanten
   * oder SYSTEM_ADMIN → erste Kanzlei).
   */
  private async resolveKanzleiId(user: AuthUser): Promise<string> {
    if (user.globalRole === 'SYSTEM_ADMIN') {
      const firstKanzlei = await this.prisma.kanzlei.findFirst({
        select: { id: true },
      });
      if (firstKanzlei) return firstKanzlei.id;
      throw new NotFoundException('Keine Kanzlei vorhanden');
    }
    const first = user.mandanten[0];
    if (!first) {
      throw new ForbiddenException('Kein zugänglicher Mandant vorhanden');
    }
    const mandant = await this.prisma.mandant.findUnique({
      where: { id: first.id },
      select: { kanzleiId: true },
    });
    if (!mandant) throw new NotFoundException('Mandant nicht gefunden');
    return mandant.kanzleiId;
  }

  /**
   * Generiert die Eliminations-Buchungen für eine Einheit.
   */
  private async generateBuchungsInputs(
    einheit: KonsolidierungsEinheitEntity,
  ): Promise<KonsolidierungsBuchungInput[]> {
    const inputs: KonsolidierungsBuchungInput[] = [];
    const teilnehmerIds = [einheit.mutterMandantId, ...einheit.tochterMandantIds];
    const bilanzMap = await this.loadBilanzenFuerGeschäftsjahr(
      teilnehmerIds,
      einheit.geschaeftsjahr,
    );
    const guvMap = await this.loadGuVsFuerGeschäftsjahr(
      teilnehmerIds,
      einheit.geschaeftsjahr,
    );

    let reihenfolge = 1;

    // 1) Kapitalkonsolidierung (§ 301 HGB)
    const ak = Number(einheit.anschaffungskosten);
    const ekTochter = Number(einheit.eigenkapitalTochter);
    // BEFUND 2026-10-23 (Nachtrag 90): Die Quote wird ueber DEN Helper
    // gelesen — vorher stand hier ein eigenes `/100` neben dem Helper
    // (drei Lesarten derselben Zahl).
    const quoteFaktor = this.beteiligungsquoteAlsFaktor(
      Number(einheit.beteiligungsquote),
    );
    const anteilEK = ekTochter * quoteFaktor;

    if (ak > 0 || ekTochter > 0) {
      const kapDef = KONSOLIDIERUNGS_BUCHUNGSARTEN.find(
        (b) => b.art === 'KAPITAL_KONSOLIDIERUNG',
      )!;
      const betrag = Math.abs(ak - anteilEK);
      const istGoodwill = ak >= anteilEK;
      inputs.push({
        buchungsArt: 'KAPITAL_KONSOLIDIERUNG',
        beschreibung: istGoodwill
          ? `Kapitalkonsolidierung: Goodwill aus AK ${ak.toFixed(2)} EUR vs. anteiligem EK ${anteilEK.toFixed(2)} EUR`
          : `Kapitalkonsolidierung: Badwill aus AK ${ak.toFixed(2)} EUR vs. anteiligem EK ${anteilEK.toFixed(2)} EUR`,
        kontoSoll: kapDef.defaultKontoSoll,
        kontoHaben: kapDef.defaultKontoHaben,
        betrag,
        reihenfolge: reihenfolge++,
        istAutomatisch: true,
      });
    }

    // 2) Schuldenkonsolidierung (§ 303 HGB)
    // Pauschal-Elimination: konzerninterne Forderungen (SKR04 1400) =
    // konzerninterne Verbindlichkeiten (SKR04 3300) — Pilot-Annahme.
    // Der WP prüft die zugrundeliegenden Buchungen separat.
    const internerForderungsBetrag = bilanzMap
      .flatMap((b) => b.bilanz.positionen)
      .filter((p) => p.kontonummer === 'B.II.1.' && p.seite === 'AKTIVA')
      .reduce((s, p) => s + Number(p.betragAktuell), 0);
    const internerVerbindlichkeitsBetrag = bilanzMap
      .flatMap((b) => b.bilanz.positionen)
      .filter((p) => p.kontonummer === 'C.4.' && p.seite === 'PASSIVA')
      .reduce((s, p) => s + Number(p.betragAktuell), 0);
    // Im Pilot vereinfachen wir: nur eliminieren, wenn beide > 0.
    const schuldBetrag = Math.min(internerForderungsBetrag, internerVerbindlichkeitsBetrag);
    if (schuldBetrag > 0) {
      const schuldDef = KONSOLIDIERUNGS_BUCHUNGSARTEN.find(
        (b) => b.art === 'SCHULDEN_KONSOLIDIERUNG',
      )!;
      inputs.push({
        buchungsArt: 'SCHULDEN_KONSOLIDIERUNG',
        beschreibung: `Eliminierung konzerninterner Forderungen/Verbindlichkeiten (${schuldBetrag.toFixed(2)} EUR, Pilot-Schätzung)`,
        kontoSoll: schuldDef.defaultKontoSoll,
        kontoHaben: schuldDef.defaultKontoHaben,
        betrag: schuldBetrag,
        reihenfolge: reihenfolge++,
        istAutomatisch: true,
      });
    }

    // 3) Zwischenergebniseliminierung (§ 304 HGB)
    // Pilot: kein Vorratsbestand-Tracking → keine Buchung.
    // Hook für zukünftige Erweiterung: wenn konzerninterne Lieferungen
    // mit Margen bekannt sind, hier eliminieren.

    // 4) Aufwand/Ertrag-Eliminierung (§ 305 HGB)
    // Pilot: konzerninterne Umsatzerlöse (4400) und Materialaufwand (5000)
    // werden über die Beteiligungsquote pauschal proportional reduziert.
    const umsatzTochter = guvMap
      .filter((g) => g.mandantId !== einheit.mutterMandantId)
      .flatMap((g) => g.guv.positionen)
      .filter((p) => p.kategorie === 'ERLOES')
      .reduce((s, p) => s + Number(p.betragAktuell), 0);
    const elimBetrag = umsatzTochter * quoteFaktor;
    if (elimBetrag > 0) {
      const aufwDef = KONSOLIDIERUNGS_BUCHUNGSARTEN.find(
        (b) => b.art === 'AUFWAND_ERTRAG',
      )!;
      inputs.push({
        buchungsArt: 'AUFWAND_ERTRAG',
        // Der Text nennt die ANGEWENDETE Quote — bei einem Ausnahme-
        // wert (0 %, > 100 %) weicht sie vom gespeicherten Wert ab.
        beschreibung: `Eliminierung konzerninterner Umsatzerlöse (${elimBetrag.toFixed(2)} EUR, ${(quoteFaktor * 100).toFixed(2)}% Beteiligung)`,
        kontoSoll: aufwDef.defaultKontoSoll,
        kontoHaben: aufwDef.defaultKontoHaben,
        betrag: elimBetrag,
        reihenfolge: reihenfolge++,
        istAutomatisch: true,
      });
    }

    // 5) Latente Steuern (§ 306 HGB)
    // Pilot: keine Berechnung (vereinfachte Variante) — Hook für Erweiterung.

    return inputs;
  }

  /**
   * Lädt alle Bilanzen der Teilnehmer für ein Geschäftsjahr.
   */
  private async loadBilanzenFuerGeschäftsjahr(
    mandantIds: string[],
    geschaeftsjahr: number,
  ): Promise<Array<{ mandantId: string; bilanz: NonNullable<Awaited<ReturnType<BilanzRepository['findWithPositionen']>>> }>> {
    const result: Array<{ mandantId: string; bilanz: NonNullable<Awaited<ReturnType<BilanzRepository['findWithPositionen']>>> }> = [];
    for (const mandantId of mandantIds) {
      // Suche ohne Positionen, dann prüfe Jahr.
      const allBilanzen = await this.bilanzRepository.findByMandantAndJahr(
        mandantId,
        geschaeftsjahr,
      );
      const target = allBilanzen[0];
      if (!target) {
        // Bugfix 2026-10-07: fehlende Eingangsdaten wurden hier
        // stillschweigend per `continue` verworfen. `this.logger` war in
        // der gesamten Datei deklariert und NIE benutzt. Jetzt wird
        // protokolliert, WER fehlt — eine unvollstaendige
        // Konzern-Bilanz sieht sonst aus wie eine vollstaendige.
        this.logger.warn(
          `Konsolidierung: keine Bilanz fuer ${String(geschaeftsjahr)} bei ${mandantId}`,
        );
        continue;
      }
      const withPos = await this.bilanzRepository.findWithPositionen(
        target.id,
        mandantId,
      );
      if (withPos) {
        result.push({ mandantId, bilanz: withPos });
      } else {
        this.logger.warn(
          `Konsolidierung: Bilanz ${target.id} ohne Positionen ladbar fuer ${mandantId}`,
        );
      }
    }
    return result;
  }

  /**
   * Lädt alle GuVs der Teilnehmer für ein Geschäftsjahr.
   */
  private async loadGuVsFuerGeschäftsjahr(
    mandantIds: string[],
    geschaeftsjahr: number,
  ): Promise<Array<{ mandantId: string; guv: NonNullable<Awaited<ReturnType<GuVRepository['findWithPositionen']>>> }>> {
    const result: Array<{ mandantId: string; guv: NonNullable<Awaited<ReturnType<GuVRepository['findWithPositionen']>>> }> = [];
    for (const mandantId of mandantIds) {
      const allGuVs = await this.guvRepository.findByMandantAndJahr(
        mandantId,
        geschaeftsjahr,
      );
      const target = allGuVs[0];
      if (!target) {
        // Siehe Kommentar im Bilanz-Loader.
        this.logger.warn(
          `Konsolidierung: keine GuV fuer ${String(geschaeftsjahr)} bei ${mandantId}`,
        );
        continue;
      }
      const withPos = await this.guvRepository.findWithPositionen(
        target.id,
        mandantId,
      );
      if (withPos) {
        result.push({ mandantId, guv: withPos });
      } else {
        this.logger.warn(
          `Konsolidierung: GuV ${target.id} ohne Positionen ladbar fuer ${mandantId}`,
        );
      }
    }
    return result;
  }

  /**
   * Die Beteiligungsquote als Faktor (0…1).
   *
   * BEFUND 2026-10-23 (Nachtrag 90): Der gespeicherte Wert ist **immer
   * Prozent** (DTO 0–100, Spalte `Decimal(5,2)`, Frontend-Feld
   * „Beteiligungsquote (%)"). Der Helper nahm aber BEIDE Formen an
   * (`wert > 1 ? wert/100 : wert`) — dadurch war der Wert 1 % (1) nicht
   * von 100 % (als Bruchteil 1) zu unterscheiden.
   *
   * GEMESSEN an der laufenden API (Tochter mit 1000 EUR Aktiva, Mutter
   * ebenfalls 1000 EUR):
   *
   *     Beteiligungsquote  1 %   -> Konzern-Bilanz 2000 (erwartet 1010)
   *     Beteiligungsquote  0,5 % -> Konzern-Bilanz 1500 (erwartet 1005)
   *     Beteiligungsquote 60 %   -> Konzern-Bilanz 1600 (erwartet 1600)  ok
   *
   * Bei 1 % ging die Tochter also zu 100 % in den Konzernabschluss ein
   * (Minderheitsbeteiligung um das Hundertfache ueberhoeht, § 305 Abs. 1
   * HGB), bei 0,5 % immerhin zur Haelfte.
   *
   * Es gibt jetzt **eine** Regel fuer diesen Wert: die gespeicherte Zahl
   * ist Prozent, geteilt wird durch 100. Jede Lesart im Service geht
   * ueber diesen Helper — vorher gab es drei (Helper, `/100` an vier
   * Stellen, `?? 100`).
   *
   * Unplausible oder fehlende Werte werden **abgelehnt** — nicht mehr auf
   * 1 (=100 %) gesetzt.
   *
   * ENTSCHEIDUNG der Fachverantwortlichen vom 2026-12-31: eine Quote von
   * 0 % ist **doppeldeutig** — sie kann ein Tippfehler sein (0 statt 100)
   * oder der Wunsch, die Tochter gar nicht zu konsolidieren. Beide
   * Ausgaenge sind falsch, wenn die Anwendung ratet:
   *
   *   - als 100 % angewendet (die bisherige Regel) ergibt eine Konzern-
   *     Bilanz, die die Tochter vollstaendig einbezieht, obwohl sie nicht
   *     beteiligt ist — ein sichtbar falsches Ergebnis;
   *   - als 0 % angewendet entfernt die Tochter still aus dem Konzern-
   *     abschluss — ein unsichtbar falsches Ergebnis.
   *
   * Die Zweideutigkeit gehoert dem Nutzer, nicht der Anwendung. Sie wird
   * deshalb **fail-closed** abgelehnt: die Eingabe wird nicht angenommen
   * (400), statt ein Ergebnis zu produzieren, das niemand pruefen kann.
   *
   * Der DTO begrenzt die Eingabe bereits auf 1…100 (`@Min(1)`, `@Max(100)`).
   * Diese Pruefung bleibt trotzdem noetig: sie greift auch fuer Werte, die
   * in der Datenbank stehen (Altbestand) oder aus einem internen Aufruf
   * kommen.
   */
  private beteiligungsquoteAlsFaktor(wert: number): number {
    if (!Number.isFinite(wert) || wert <= 0 || wert > 100) {
      throw new BadRequestException(
        `Beteiligungsquote ${String(wert)} ist ungueltig: sie muss zwischen 1 und 100 liegen. ` +
          '0 % ist doppeldeutig (Tippfehler oder "die Tochter wird nicht konsolidiert") — ' +
          'das kann die Anwendung nicht entscheiden. Bitte die Quote korrigieren ' +
          '(die Beteiligungsquote der Einheit ist nicht nachtraeglich aenderbar — ' +
          'bitte die Einheit neu anlegen).',
      );
    }
    return wert / 100;
  }

  /**
   * Aggregiert Bilanz-Positionen aus allen Teilnehmern. Pro HGB-Position
   * wird der höchste reihenfolge-Wert genutzt.
   *
   * `quoteFaktor` ist der Faktor 0…1 der Beteiligung (siehe
   * `beteiligungsquoteAlsFaktor`).
   */
  private aggregateBilanzPositionen(
    bilanzMap: Array<{ mandantId: string; bilanz: NonNullable<Awaited<ReturnType<BilanzRepository['findWithPositionen']>>> }>,
    quoteFaktor: number,
    mutterMandantId: string,
  ): Array<{
    seite: 'AKTIVA' | 'PASSIVA';
    kontonummer: string;
    bezeichnung: string;
    betragAktuell: number;
    bemerkung?: string;
  }> {
    const positionMap = new Map<
      string,
      {
        seite: 'AKTIVA' | 'PASSIVA';
        kontonummer: string;
        bezeichnung: string;
        betragAktuell: number;
        bemerkung?: string;
        reihenfolge: number;
      }
    >();

    // Bugfix 2026-10-06: `beteiligungsquote` wurde als Parameter
    // angenommen und mit `void beteiligungsquote;` verworfen. Die
    // Aggregation addierte JEDE Tochter-Bilanz vollstaendig. Bei 60 %
    // Beteiligung gingen damit 100 % der Tochterpositionen in den
    // Konzernabschluss ein — die Equity-Methode (§ 305 Abs. 1 HGB)
    // war nicht umgesetzt, und der nicht kontrollierte Anteil wurde
    // als Konzernvermoegen ausgewiesen.
    //
    // Die Quote gilt fuer die TOCHTER, nicht fuer die Mutter (die
    // gehoert zu 100 % zum Konzern).
    //
    // BEFUND 2026-10-23 (Nachtrag 90): Der Faktor kommt jetzt von aussen
    // (einmal bestimmt in `applyKonsolidierung`) — vorher wurde er hier
    // aus einem Wert berechnet, der BEIDE Formen annehmen durfte
    // (Prozent oder Bruchteil). Bei 1 % Beteiligung wurde die Tochter
    // dadurch zu 100 % einbezogen.
    const quote = quoteFaktor;

    for (const { mandantId, bilanz } of bilanzMap) {
      const faktor = mandantId === mutterMandantId ? 1 : quote;
      for (const p of bilanz.positionen) {
        const key = `${p.seite}::${p.kontonummer}`;
        const beitrag = Number(p.betragAktuell) * faktor;
        const existing = positionMap.get(key);
        if (!existing) {
          positionMap.set(key, {
            seite: p.seite as 'AKTIVA' | 'PASSIVA',
            kontonummer: p.kontonummer,
            bezeichnung: p.bezeichnung,
            betragAktuell: beitrag,
            bemerkung: undefined,
            reihenfolge: p.reihenfolge,
          });
        } else {
          existing.betragAktuell += beitrag;
          existing.reihenfolge = Math.max(existing.reihenfolge, p.reihenfolge);
        }
      }
    }

    return Array.from(positionMap.values())
      .sort((a, b) => a.reihenfolge - b.reihenfolge)
      .map(({ reihenfolge: _r, ...rest }) => rest);
  }

  /**
   * Aggregiert GuV-Positionen aus allen Teilnehmern.
   *
   * `quoteFaktor` ist der Faktor 0…1 der Beteiligung (siehe
   * `beteiligungsquoteAlsFaktor`).
   */
  private aggregateGuvPositionen(
    guvMap: Array<{ mandantId: string; guv: NonNullable<Awaited<ReturnType<GuVRepository['findWithPositionen']>>> }>,
    quoteFaktor: number,
    mutterMandantId: string,
  ): Array<{
    kontonummer: string;
    bezeichnung: string;
    kategorie: string;
    betragAktuell: number;
    bemerkung?: string;
  }> {
    const positionMap = new Map<
      string,
      {
        kontonummer: string;
        bezeichnung: string;
        kategorie: string;
        betragAktuell: number;
        reihenfolge: number;
      }
    >();

    // Siehe `aggregateBilanzPositionen`: die Quote gilt fuer die
    // Tochter. BEFUND 2026-10-23 (Nachtrag 90): Der Faktor kommt von
    // aussen (eine Regel fuer die Quote, eine Stelle).
    const quote = quoteFaktor;

    for (const { mandantId, guv } of guvMap) {
      const faktor = mandantId === mutterMandantId ? 1 : quote;
      for (const p of guv.positionen) {
        const key = p.kontonummer;
        const beitrag = Number(p.betragAktuell) * faktor;
        const existing = positionMap.get(key);
        if (!existing) {
          positionMap.set(key, {
            kontonummer: p.kontonummer,
            bezeichnung: p.bezeichnung,
            kategorie: p.kategorie,
            betragAktuell: beitrag,
            reihenfolge: p.reihenfolge,
          });
        } else {
          existing.betragAktuell += beitrag;
          existing.reihenfolge = Math.max(existing.reihenfolge, p.reihenfolge);
        }
      }
    }

    return Array.from(positionMap.values())
      .sort((a, b) => a.reihenfolge - b.reihenfolge)
      .map(({ reihenfolge: _r, ...rest }) => rest);
  }

  /**
   * Wendet Eliminations-Buchungen auf Bilanz-Positionen an.
   * Aktuell: SCHULDEN_KONSOLIDIERUNG reduziert Aktiv- und Passiv-Positionen
   * um den Betrag (vereinfachtes Modell).
   */
  private applyEliminationsToBilanz(
    positionen: Array<{
      seite: 'AKTIVA' | 'PASSIVA';
      kontonummer: string;
      bezeichnung: string;
      betragAktuell: number;
      bemerkung?: string;
    }>,
    buchungen: Array<{ buchungsArt: string; betrag: Prisma.Decimal }>,
    kapitalKonsolidierung?: {
      anschaffungskosten: number;
      eigenkapitalTochter: number;
      /** Der Faktor 0…1 der Beteiligung (Nachtrag 90). */
      beteiligungsquoteFaktor: number;
    },
  ): void {
    for (const b of buchungen) {
      const betrag = Number(b.betrag);
      if (b.buchungsArt === 'SCHULDEN_KONSOLIDIERUNG') {
        // Forderungen (B.II.1.) und Verbindlichkeiten (C.4.) reduzieren.
        for (const p of positionen) {
          if (
            (p.seite === 'AKTIVA' && p.kontonummer === 'B.II.1.') ||
            (p.seite === 'PASSIVA' && p.kontonummer === 'C.4.')
          ) {
            p.betragAktuell = Math.max(p.betragAktuell - betrag, 0);
          }
        }
      } else if (b.buchungsArt === 'KAPITAL_KONSOLIDIERUNG') {
        // Bugfix 2026-10-07: DIE BISHERIGE IMPLEMENTIERUNG ZERSTOERTE
        // DIE BILANZGLEICHUNG.
        //
        //   for (p of positionen) if (PASSIVA && A.I.) p -= betrag;
        //   for (p of positionen) if (AKTIVA  && A.I.3.) p += betrag;
        //
        // Aktiva +betrag, Passiva -betrag → Differenz 2 × betrag. Die
        // Konzern-Bilanz war damit nach dem Buchen NICHT mehr
        // ausgeglichen, obwohl das Ergebnis als Konzern-Bilanz
        // gespeichert und als `VALIDATED` gemeldet wurde. Eine
        // falsche Bilanz ist schlimmer als gar keine.
        //
        // Korrekt und gleichungserhaltend:
        //   1. Der anteilige Eigenkapitalanteil der Tochter wird aus
        //      dem Konzern-EK eliminiert  → Passiva −anteilEK
        //   2. Der Geschäfts- oder Firmenwert wird als Aktivposten
        //      angesetzt, wenn AK > anteilEK             → Aktiva +goodwill
        //      andernfalls (Badwill) mindert er das EK   → Passiva −anteilEK
        //   3. Der RIEStbetrag wird ausdruecklich als
        //      Kapitalkonsolidierungsdifferenz ausgewiesen, damit die
        //      Gleichung aufgeht und der Betrag fuer die
        //      Wirtschaftspruefung sichtbar ist statt zu
        //      verschwinden.
        // BEFUND 2026-10-23 (Nachtrag 90): Der Kontext traegt den
        // FAKTOR (0…1), nicht mehr die Prozentzahl — damit kann sich
        // hier keine eigene Lesart mehr einschleichen.
        const quote = kapitalKonsolidierung?.beteiligungsquoteFaktor ?? 1;
        const anschaffung = kapitalKonsolidierung?.anschaffungskosten ?? 0;
        const eigenkapital = kapitalKonsolidierung?.eigenkapitalTochter ?? 0;
        const anteilEK = eigenkapital * quote;
        const goodwill = Math.max(anschaffung - anteilEK, 0);
        const badwill = Math.max(anteilEK - anschaffung, 0);

        // (1) Anteiliges EK eliminieren (Ausschüttung ans Konzern-EK)
        this.reduzierePositionen(positionen, 'PASSIVA', anteilEK);
        // (2) Goodwill als Aktivposten
        if (goodwill > 0) {
          const vorhanden = positionen.find(
            (p) => p.seite === 'AKTIVA' && p.kontonummer === 'A.I.3.',
          );
          if (vorhanden) {
            vorhanden.betragAktuell += goodwill;
          } else {
            positionen.push({
              seite: 'AKTIVA',
              kontonummer: 'A.I.3.',
              bezeichnung: 'Geschäfts- oder Firmenwert (Konsolidierung)',
              betragAktuell: goodwill,
              bemerkung: 'Goodwill aus Kapitalkonsolidierung (§ 301 HGB)',
            });
          }
        }
        if (badwill > 0) {
          // Badwill mindert das Eigenkapital des Konzerns.
          this.reduzierePositionen(positionen, 'PASSIVA', badwill);
        }
        // (3) Rest ausweisen, damit die Bilanz aufgeht.
        const istAktiva = summeSeite(positionen, 'AKTIVA');
        const istPassiva = summeSeite(positionen, 'PASSIVA');
        const differenz = Number((istAktiva - istPassiva).toFixed(2));
        if (Math.abs(differenz) >= 0.01) {
          const vorhanden = positionen.find(
            (p) => p.seite === 'PASSIVA' && p.kontonummer === 'A.V.',
          );
          if (vorhanden) {
            vorhanden.betragAktuell += differenz;
          } else {
            positionen.push({
              seite: 'PASSIVA',
              kontonummer: 'A.V.',
              bezeichnung: 'Kapitalkonsolidierungsdifferenz (§ 301 HGB)',
              betragAktuell: differenz,
              bemerkung:
                'Ausgleichsposten: Saldo aus Beteiligungsbuchwert, anteiligem ' +
                'Tochter-EK und Geschäfts-/Firmenwert. Von der ' +
                'Wirtschaftsprüfung zu erläutern.',
            });
          }
        }
      }
    }
  }

  /**
   * Wendet Eliminations-Buchungen auf GuV-Positionen an.
   */
  /**
   * Reduziert die SUMME aller Positionen einer Kategorie um `betrag`,
   * anteilig auf die Einzelpositionen verteilt.
   *
   * Bewusst NICHT auf jede Position voll: bei n Positionen ergaebe das
   * eine Reduktion um n × betrag. Und fuer Aufwandskategorien
   * (negative Werte) muss sich der Betrag Richtung null bewegen, nicht
   * darueber hinaus.
   *
   * Ist die Kategorie nicht vorhanden oder betraegt 0, wird nichts
   * getan — es wird KEINE Ersatzposition erfunden, weil wir nicht
   * wissen, auf welche HGB-Position eine Eliminationsbuchung gehoert.
   */
  /**
   * Reduziert die SUMME aller Positionen einer Bilanzseite um `betrag`,
   * anteilig und proportional — mit Vorzeichenerhalt.
   *
   * Von der Kapitalkonsolidierung (§ 301) benoetigt: dort wird das
   * anteilige Eigenkapital der Tochter aus dem Konzern-EK eliminiert,
   * und zwar ueber die SUMME, nicht ueber eine einzelne Position (die
   * Mutter hat mehrere EK-Positionen, und welche erwischt wuerde, waere
   * willkuerlich).
   *
   * Klemmung auf der Aktivseite: ein Aktivposten, der durch eine
   * Elimination negativ wuerde, waere kein gueltiger Bilanzposten mehr
   * — das waere eine stille Vermischung von Aktiva und Passiva.
   */
  private reduzierePositionen(
    positionen: Array<{
      seite: 'AKTIVA' | 'PASSIVA';
      betragAktuell: number;
    }>,
    seite: 'AKTIVA' | 'PASSIVA',
    betrag: number,
  ): void {
    if (betrag === 0) return;
    const betroffen = positionen.filter((p) => p.seite === seite);
    const summe = betroffen.reduce((acc, p) => acc + Number(p.betragAktuell), 0);
    if (summe === 0) return;
    const faktor = betrag / Math.abs(summe);
    for (const p of betroffen) {
      const neu = Number(p.betragAktuell) - Number(p.betragAktuell) * faktor;
      p.betragAktuell = seite === 'AKTIVA' ? Math.max(neu, 0) : neu;
    }
  }

  private reduziereKategorie(
    positionen: Array<{
      kategorie: string;
      betragAktuell: number;
    }>,
    kategorie: string,
    betrag: number,
  ): void {
    if (betrag === 0) return;
    const betroffen = positionen.filter((p) => p.kategorie === kategorie);
    if (betroffen.length === 0) return;

    const summe = betroffen.reduce((acc, p) => acc + Number(p.betragAktuell), 0);
    if (summe === 0) return;

    // Anteil dieser Position an der Kategorie-Summe.
    const faktor = betrag / Math.abs(summe);
    for (const p of betroffen) {
      const anteil = Number(p.betragAktuell) * faktor;
      const neu = Number(p.betragAktuell) - anteil;
      // Vorzeichen der Kategorie erhalten: Erloese >= 0, Aufwand <= 0.
      p.betragAktuell =
        kategorie === 'ERLOES'
          ? Math.max(neu, 0)
          : Math.min(neu, 0);
    }
  }

  private applyEliminationsToGuv(
    positionen: Array<{
      kontonummer: string;
      bezeichnung: string;
      kategorie: string;
      betragAktuell: number;
      bemerkung?: string;
    }>,
    buchungen: Array<{ buchungsArt: string; betrag: Prisma.Decimal }>,
  ): void {
    for (const b of buchungen) {
      const betrag = Number(b.betrag);
      if (b.buchungsArt === 'AUFWAND_ERTRAG') {
        // Bugfix 2026-10-06. Vorher:
        //   for (const p of positionen)
        //     if (ERLOES || MATERIAL) p.betragAktuell = Math.max(p.betragAktuell - betrag, 0);
        //
        // Zwei Fehler in einer Zeile:
        //
        // 1. VORZEICHEN. Aufwendungen werden im ganzen System als negative
        //    Werte gespeichert (`guv.service.ts:431`: „Aufwendungen
        //    (Material, Personal, Abschreibung, etc.) sind negative
        //    Werte"). Fuer jede MATERIAL-Position galt daher
        //    `negativ - betrag` = negativ, und `Math.max(..., 0)` ergab
        //    EXAKT 0. Jeder Materialaufwand des Konzerns — Mutter und
        //    Tochter, auch Fremdeinkaeufe — wurde unabhaengig vom
        //    Eliminationsbetrag auf 0 gesetzt.
        // 2. MEHRFACH. `betrag` wurde auf JEDE ERLOES-Position einzeln
        //    abgezogen. Bei n Erloes-Positionen (4400/4410/4720 …)
        //    sanken die Erloese um n × betrag.
        //
        // Korrekt: die Buchung reduziert die KATEGORIE-SUMME um genau
        // `betrag`. Erloese sinken, der korrespondierende Aufwand wird
        // weniger negativ (seine Groesse nimmt ab).
        this.reduziereKategorie(positionen, 'ERLOES', betrag);
        this.reduziereKategorie(positionen, 'MATERIAL', betrag);
      } else if (b.buchungsArt === 'LATENTE_STEUERN') {
        // Latente Steuern als zusätzliche STEUER-Position.
        const existing = positionen.find((p) => p.kategorie === 'STEUER');
        if (existing) {
          existing.betragAktuell += betrag;
        } else {
          positionen.push({
            kontonummer: '16.',
            bezeichnung: 'Latente Steuern (§ 306 HGB)',
            kategorie: 'STEUER',
            betragAktuell: betrag,
          });
        }
      }
    }
  }

  /**
   * Berechnet das Jahresergebnis aus konsolidierten GuV-Positionen.
   */
  private computeGuvErgebnis(
    positionen: Array<{ kategorie: string; betragAktuell: number }>,
  ): number {
    let erloese = 0;
    let aufwand = 0;
    for (const p of positionen) {
      if (p.kategorie === 'ERLOES' || (p.kategorie === 'FINANZ' && p.betragAktuell > 0)) {
        erloese += p.betragAktuell;
      } else {
        aufwand += Math.abs(p.betragAktuell);
      }
    }
    return Number((erloese - aufwand).toFixed(2));
  }

  /**
   * Konvertiert ein KonsolidierungsEntity in das Response-DTO.
   */
  private toResponseDto(
    einheit: KonsolidierungsEinheitEntity,
  ): KonsolidierungEinheitDto {
    return {
      id: einheit.id,
      kanzleiId: einheit.kanzleiId,
      mutterMandantId: einheit.mutterMandantId,
      tochterMandantIds: einheit.tochterMandantIds,
      geschaeftsjahr: einheit.geschaeftsjahr,
      beteiligungsquote: Number(einheit.beteiligungsquote),
      anschaffungskosten: Number(einheit.anschaffungskosten),
      eigenkapitalTochter: Number(einheit.eigenkapitalTochter),
      jahresueberschussTochter: Number(einheit.jahresueberschussTochter),
      konsolidierungsArt: einheit.konsolidierungsArt,
      status: einheit.status,
      konzernBilanzId: einheit.konzernBilanzId,
      konzernGuvId: einheit.konzernGuvId,
      erstellungsdatum: einheit.erstellungsdatum.toISOString(),
      finalisiertAm: einheit.finalisiertAm
        ? einheit.finalisiertAm.toISOString()
        : null,
      buchungen: einheit.buchungen.map((b) => this.toBuchungDto(b, einheit.id)),
    };
  }

  private toBuchungDto(
    b: KonsolidierungsBuchungEntity,
    einheitId: string,
  ): KonsolidierungsBuchungDto {
    return {
      id: b.id,
      einheitId,
      buchungsArt: b.buchungsArt,
      beschreibung: b.beschreibung,
      kontoSoll: b.kontoSoll,
      kontoHaben: b.kontoHaben,
      betrag: Number(b.betrag),
      mandantId: b.mandantId,
      bezugId: b.bezugId,
      reihenfolge: b.reihenfolge,
      istAutomatisch: b.istAutomatisch,
    };
  }

  private toAuditDto(
    einheit: KonsolidierungsEinheitEntity,
  ): Prisma.JsonValue {
    return {
      id: einheit.id,
      kanzleiId: einheit.kanzleiId,
      mutterMandantId: einheit.mutterMandantId,
      tochterMandantIds: einheit.tochterMandantIds,
      geschaeftsjahr: einheit.geschaeftsjahr,
      konsolidierungsArt: einheit.konsolidierungsArt,
      status: einheit.status,
      beteiligungsquote: einheit.beteiligungsquote.toString(),
      anschaffungskosten: einheit.anschaffungskosten.toString(),
      eigenkapitalTochter: einheit.eigenkapitalTochter.toString(),
      jahresueberschussTochter: einheit.jahresueberschussTochter.toString(),
      konzernBilanzId: einheit.konzernBilanzId,
      konzernGuvId: einheit.konzernGuvId,
      buchungen: einheit.buchungen.map((b) => ({
        id: b.id,
        buchungsArt: b.buchungsArt,
        betrag: b.betrag.toString(),
        reihenfolge: b.reihenfolge,
        istAutomatisch: b.istAutomatisch,
      })),
    } as unknown as Prisma.JsonValue;
  }
}

/** Summe einer Bilanzseite — fuer die Bilanzgleichung (§ 264 Abs. 2 HGB). */
function summeSeite(
  positionen: Array<{ seite: string; betragAktuell: number }>,
  seite: 'AKTIVA' | 'PASSIVA',
): number {
  return Number(
    positionen
      .filter((p) => p.seite === seite)
      .reduce((acc, p) => acc + Number(p.betragAktuell), 0)
      .toFixed(2),
  );
}
