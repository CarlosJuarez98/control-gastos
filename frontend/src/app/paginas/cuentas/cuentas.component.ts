import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, inject } from '@angular/core';
import { CurrencyPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../api.service';
import { ConfirmDialogService } from '../../confirm-dialog.service';
import { AlertDialogService } from '../../alert-dialog.service';
import { AlertFeedback } from '../../alert-feedback';
import { Cuenta, Movimiento } from '../../modelos';
import { formatDineroInput, formatDineroNumero, parseDinero, soloMontoKey, cursorAlFinalTrasUpdate } from '../../dinero.util';
import { FechaCortaPipe, fechaHoyLocal } from '../../fecha.util';
import { EnterAvanceDirective } from '../../enter-avance.directive';
import { PaginadorComponent } from '../../compartido/paginador/paginador.component';
import { EstadoPaginacion } from '../../compartido/paginar.util';
import { formatoFechaCortaEs, desgloseSaldoTdc, etiquetaCortesPlanMeses, esPagoQuincenal, corteRealMarcado } from '../../tdc-calendario.util';
import { scrollCampoEnVista } from '../../scroll-campo.util';

@Component({
  selector: 'app-cuentas',
  standalone: true,
  imports: [FormsModule, CurrencyPipe, FechaCortaPipe, RouterLink, NgTemplateOutlet, EnterAvanceDirective, PaginadorComponent],
  templateUrl: './cuentas.component.html',
  styleUrl: './cuentas.component.css',
})
export class CuentasComponent implements OnInit, OnDestroy {
  cuentas: Cuenta[] = [];
  seleccionada?: Cuenta;
  movimientos: Movimiento[] = [];
  readonly pagMovs = new EstadoPaginacion();
  nueva: Cuenta = { nombre: '', tipo: 'TDC', saldoActual: 0 };
  saldoNueva = '';
  /** Alta PRESTAMO: lo que te dan (si vacío = igual al total a pagar). */
  recibidoNueva = '';
  /** Alta PRESTAMO: plazo opcional (2–48). */
  mesesNueva = '';
  /** Metadatos de corte / pago al crear (TDC o tienda). */
  nuevaDiaCorte = '';
  nuevaDiaLimite = '';
  nuevaLimite = '';
  /** Alta PRESTAMO: MENSUAL o QUINCENAL. */
  nuevaFrecuencia: 'MENSUAL' | 'QUINCENAL' = 'MENSUAL';
  /** Edición de corte / límite en el detalle. */
  tdcEdit = {
    diaCorte: '',
    diaLimitePago: '',
    limiteCredito: '',
    frecuenciaPago: 'MENSUAL' as 'MENSUAL' | 'QUINCENAL',
  };
  guardandoTdc = false;
  guardandoBloqueo = false;
  guardandoCorte = false;
  /** Nombre editable en el detalle. */
  nombreEdit = '';
  guardandoNombre = false;
  /** Flags de formularios listos. */
  formNuevaOk = false;
  formMovOk = false;
  mov: { fecha: string; tipo: string } = {
    fecha: fechaHoyLocal(),
    tipo: 'ABONO',
  };
  montoMov = '';
  editMovId: number | null = null;
  /** Meses del cargo en edición (plan MSI); null si no aplica. */
  editMovMeses: number | null = null;
  /** Concepto del movimiento en edición (se conserva al guardar). */
  private conceptoEdit: string | null = null;
  /** Liquidación anticipada (pagas menos; el resto se condona). */
  liquidando = false;
  montoLiquidar = '';
  fechaLiquidar = fechaHoyLocal();
  tipos = ['TDC', 'PRESTAMO', 'TIENDA', 'TERRENO', 'PRESTAMO_OTORGADO', 'OTRO'];
  /** Tipos base; en TDC el CARGO nuevo se registra desde Gastos. */
  private readonly tiposMovBase = ['ABONO', 'CARGO', 'INTERES', 'REEMBOLSO'];
  private readonly tiposMovPrestamista = ['CARGO', 'INTERES', 'ABONO', 'REEMBOLSO'];
  private readonly tiposMovTdc = ['ABONO', 'INTERES', 'REEMBOLSO'];
  /** Misma referencia estable: un array nuevo en cada CD rearmaba el <select> y trababa la UI. */
  private readonly tiposMovTdcEditCargo = ['CARGO', 'ABONO', 'INTERES', 'REEMBOLSO'];
  private readonly alerts = inject(AlertDialogService);
  private readonly _errorFb = new AlertFeedback(this.alerts, 'error');
  get error(): string {
    return this._errorFb.valor;
  }
  set error(v: string) {
    this._errorFb.valor = v;
  }
  hoy = fechaHoyLocal();
  guardandoTipo = false;
  saldoDisponible: number | null = null;
  /** En móvil el detalle va debajo de la deuda elegida. */
  esMovil = false;
  /** En móvil el alta de cuenta va contraída (poco uso frente a abonos). */
  altaNuevaAbierta = false;
  /** Secciones secundarias del detalle en móvil. */
  movilOpcionesAbiertas = false;
  movilCalendarioAbierto = false;
  movilHistorialAbierto = false;

  private media?: MediaQueryList;
  private onMedia?: () => void;
  /** Al cerrar, re-centrar esta deuda sin saltar al inicio. */
  private anclarTrasCerrarId: number | null = null;
  /** Scroll del host capturado en el clic (antes de que el DOM crezca/encoja). */
  private scrollTopAlClic: number | null = null;
  /** Desde Resumen → Prestamista: scroll a #prestamistas al cargar. */
  private pendienteScrollSeccion: string | null = null;

  constructor(
    private api: ApiService,
    private route: ActivatedRoute,
    private router: Router,
    private confirmDlg: ConfirmDialogService,
    private cdr: ChangeDetectorRef,
    private host: ElementRef<HTMLElement>,
  ) {}

  ngOnInit(): void {
    this.hoy = fechaHoyLocal();
    this.mov.fecha = this.hoy;
    this.refrescarFormNuevaOk();
    this.refrescarFormMovOk();
    this.media = window.matchMedia('(max-width: 860px)');
    this.onMedia = () => {
      this.esMovil = !!this.media?.matches;
      this.cdr.detectChanges();
    };
    this.onMedia();
    this.media.addEventListener('change', this.onMedia);
    this.cargarCuentas();
    this.cargarSaldoDisponible();
    this.route.fragment.subscribe((frag) => {
      const seccion = (frag || '').toLowerCase();
      if (seccion === 'prestamistas' || seccion === 'prestamista') {
        this.pendienteScrollSeccion = 'prestamistas';
        this.intentarScrollSeccion();
      }
    });
    this.route.paramMap.subscribe((p) => {
      const id = p.get('id');
      if (id) this.abrir(+id);
      else {
        const anclarId = this.anclarTrasCerrarId;
        this.anclarTrasCerrarId = null;
        const hostEl = this.host.nativeElement;
        const topGuardado = this.scrollTopAlClic ?? hostEl.scrollTop;
        this.scrollTopAlClic = null;
        this.seleccionada = undefined;
        this.movimientos = [];
        this.nombreEdit = '';
        this.movilOpcionesAbiertas = false;
        this.movilCalendarioAbierto = false;
        this.movilHistorialAbierto = false;
        if (this.esMovil && anclarId != null) {
          this.cdr.detectChanges();
          this.restaurarScroll(topGuardado, anclarId);
        }
      }
    });
  }

  ngOnDestroy(): void {
    if (this.media && this.onMedia) {
      this.media.removeEventListener('change', this.onMedia);
    }
  }

  /**
   * Segundo clic en la deuda abierta la cierra (PC y móvil).
   * El link siempre apunta a la deuda; el cierre se hace en alClicCuenta.
   */
  linkCuenta(c: Cuenta): any[] {
    return ['/cuentas', c.id];
  }

  /** Guarda scroll antes de navegar; segundo clic cierra sin saltar arriba. */
  alClicCuenta(ev: Event, c: Cuenta): void {
    if (!c.id) return;
    if (this.esMovil) {
      this.scrollTopAlClic = this.host.nativeElement.scrollTop;
    }
    if (this.seleccionada?.id === c.id) {
      ev.preventDefault();
      ev.stopPropagation();
      this.anclarTrasCerrarId = c.id;
      void this.router.navigateByUrl('/cuentas');
    }
  }

  toggleAltaNueva(): void {
    this.altaNuevaAbierta = !this.altaNuevaAbierta;
  }

  private restaurarScroll(top: number, anclarId?: number | null): void {
    const hostEl = this.host.nativeElement;
    const aplicar = () => {
      const max = Math.max(0, hostEl.scrollHeight - hostEl.clientHeight);
      hostEl.scrollTop = Math.min(Math.max(0, top), max);
      if (anclarId != null) {
        const fila = hostEl.querySelector(`#cuenta-${anclarId}`) as HTMLElement | null;
        if (fila) {
          fila.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
        }
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(aplicar));
  }

  private anclarCuentaEnVista(id: number, modo: ScrollLogicalPosition = 'start'): void {
    const aplicar = () => {
      const hostEl = this.host.nativeElement;
      const fila = hostEl.querySelector(`#cuenta-${id}`) as HTMLElement | null;
      if (!fila) return;
      // Preferir scroll del host (móvil); scrollIntoView a veces mueve el viewport mal.
      const hostTop = hostEl.getBoundingClientRect().top;
      const filaTop = fila.getBoundingClientRect().top;
      const delta = filaTop - hostTop - 8;
      if (modo === 'start' || Math.abs(delta) > 4) {
        hostEl.scrollTop = Math.max(0, hostEl.scrollTop + delta);
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(aplicar));
  }

  etiquetaTipo(t: string): string {
    switch ((t || '').toUpperCase()) {
      case 'TDC': return 'TDC';
      case 'PRESTAMO': return 'Préstamo';
      case 'TIENDA': return 'Tienda';
      case 'TERRENO': return 'Terreno';
      case 'PRESTAMO_OTORGADO': return 'Prestamista';
      case 'OTRO': return 'Otro';
      default: return t;
    }
  }

  esTdc(c?: Cuenta | null): boolean {
    return !!c && (c.tipo || '').toUpperCase() === 'TDC';
  }

  esTienda(c?: Cuenta | null): boolean {
    return !!c && (c.tipo || '').toUpperCase() === 'TIENDA';
  }

  /** TDC / Tienda: crédito para compras; no se eliminan, se dejan de usar. */
  esCreditoCompras(c?: Cuenta | null): boolean {
    return this.esTdc(c) || this.esTienda(c);
  }

  enCero(c: Cuenta): boolean {
    return Number(c.saldoActual) === 0;
  }

  /** TDC, tienda, préstamo o terreno: pueden tener corte / límite de pago. */
  esConCalendario(c?: Cuenta | null): boolean {
    const t = (c?.tipo || '').toUpperCase();
    return t === 'TDC' || t === 'TIENDA' || t === 'PRESTAMO' || t === 'TERRENO';
  }

  get nuevaConCalendario(): boolean {
    return this.esConCalendario(this.nueva);
  }

  get nuevaEsPrestamo(): boolean {
    return (this.nueva.tipo || '').toUpperCase() === 'PRESTAMO';
  }

  get nuevaEsTdcOTienda(): boolean {
    const t = (this.nueva.tipo || '').toUpperCase();
    return t === 'TDC' || t === 'TIENDA';
  }

  get interesPrestamoPreview(): number {
    if (!this.nuevaEsPrestamo) return 0;
    const total = parseDinero(this.saldoNueva) || 0;
    const recRaw = (this.recibidoNueva || '').trim();
    const recibido = recRaw ? (parseDinero(this.recibidoNueva) || 0) : total;
    return Math.max(0, Math.round((total - recibido) * 100) / 100);
  }

  get disponiblePrestamoPreview(): number {
    if (!this.nuevaEsPrestamo) return 0;
    const total = parseDinero(this.saldoNueva) || 0;
    const recRaw = (this.recibidoNueva || '').trim();
    return recRaw ? (parseDinero(this.recibidoNueva) || 0) : total;
  }

  /** En TDC no se crean cargos manuales (van por Gastos); al editar un CARGO existente sí se muestra.
   *  Tienda bloqueada: sin cargos nuevos (sí abonos/interés). */
  get tiposMov(): string[] {
    if (this.seleccionPrestamista) return this.tiposMovPrestamista;
    if (this.esTdc(this.seleccionada)) {
      if (this.editMovId != null && (this.mov.tipo || '').toUpperCase() === 'CARGO') {
        return this.tiposMovTdcEditCargo;
      }
      return this.tiposMovTdc;
    }
    if (this.esTienda(this.seleccionada) && this.seleccionada?.bloqueada) {
      if (this.editMovId != null && (this.mov.tipo || '').toUpperCase() === 'CARGO') {
        return this.tiposMovBase;
      }
      return this.tiposMovTdc;
    }
    return this.tiposMovBase;
  }

  creditoDisponibleDe(c: Cuenta): number | null {
    if (c.creditoDisponible != null) return Number(c.creditoDisponible);
    if (c.limiteCredito == null) return null;
    return Math.round((Number(c.limiteCredito) - Number(c.saldoActual || 0)) * 100) / 100;
  }

  /**
   * TDC: deuda total, a pagar del corte cerrado/actual y MSI/compras de cortes siguientes.
   * Pasado el día de corte, la etiqueta es ese mes (p. ej. 14-oct con corte 13 → octubre).
   */
  get corteMarcado(): boolean {
    return !!this.seleccionada && this.esTdc(this.seleccionada) && corteRealMarcado(this.seleccionada);
  }

  /** Ciclo aún abierto: se puede avisar que el banco ya cortó. */
  get puedeMarcarCorte(): boolean {
    const c = this.seleccionada;
    if (!c || !this.esTdc(c) || c.diaCorte == null || this.corteMarcado) return false;
    return new Date().getDate() <= Number(c.diaCorte);
  }

  get etiquetaCorteReal(): string {
    const raw = this.seleccionada?.fechaCorteReal;
    if (!raw) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    if (!m) return raw;
    return formatoFechaCortaEs(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  }

  async marcarCorteTdc(): Promise<void> {
    if (!this.seleccionada?.id || !this.puedeMarcarCorte || this.guardandoCorte) return;
    const ok = await this.confirmDlg.ask(
      '¿El banco ya cortó esta tarjeta? Las compras que registres después entran al siguiente ciclo (aunque el día oficial aún no llegue, o haya cortado a media jornada).',
      { titulo: 'Marcar corte', confirmarTexto: 'Ya cortó' },
    );
    if (!ok) return;
    this.error = '';
    this.guardandoCorte = true;
    this.api.marcarCorteTdc(this.seleccionada.id).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.guardandoCorte = false;
        this.cargarCuentas();
        this.abrir(c.id!);
      },
      error: (e) => {
        this.guardandoCorte = false;
        this.error = e?.error?.error || 'No se pudo marcar el corte';
      },
    });
  }

  async deshacerCorteTdc(): Promise<void> {
    if (!this.seleccionada?.id || !this.corteMarcado || this.guardandoCorte) return;
    const ok = await this.confirmDlg.ask(
      '¿Quitar la marca de corte? El ciclo vuelve a cerrarse solo en el día oficial.',
      { titulo: 'Deshacer corte', confirmarTexto: 'Deshacer' },
    );
    if (!ok) return;
    this.error = '';
    this.guardandoCorte = true;
    this.api.deshacerCorteTdc(this.seleccionada.id).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.guardandoCorte = false;
        this.cargarCuentas();
        this.abrir(c.id!);
      },
      error: (e) => {
        this.guardandoCorte = false;
        this.error = e?.error?.error || 'No se pudo deshacer el corte';
      },
    });
  }

  get resumenTdc(): {
    total: number;
    alCorte: number;
    despuesDelCorte: number;
    etiquetaCorte: string;
    etiquetaCiclo: string;
    futuros: { etiqueta: string; monto: number }[];
  } | null {
    if (!this.seleccionada || !this.esTdc(this.seleccionada) || this.seleccionada.diaCorte == null) {
      return null;
    }
    const d = desgloseSaldoTdc(this.seleccionada, this.movimientos);
    if (!d.fechaCorte) return null;
    return {
      total: d.total,
      alCorte: d.alCorte,
      despuesDelCorte: d.despuesDelCorte,
      etiquetaCorte: formatoFechaCortaEs(d.fechaCorte),
      etiquetaCiclo: d.etiquetaCiclo,
      futuros: d.futuros.map((f) => ({ etiqueta: f.etiqueta, monto: f.monto })),
    };
  }

  /**
   * En lista: ciclo a pagar con tope, abonado y faltante.
   * Ej. «noviembre · Pago 26 · faltan 2,000 de 3,000».
   * Si el ciclo ya está en 0 y hay MSI/futuros → tip del mes siguiente.
   */
  tipCorteTdc(c: Cuenta): string | null {
    if (!this.esTdc(c) || c.diaCorte == null) return null;
    const d = desgloseSaldoTdc(c);
    if (!d.fechaCorte) return null;

    const pagoDia =
      c.diaLimitePago != null && Number.isFinite(Number(c.diaLimitePago))
        ? Number(c.diaLimitePago)
        : null;
    const faltan = Math.round(d.alCorte * 100) / 100;
    const abonado = Math.max(0, Math.round((Number(c.abonadoAlCorte) || 0) * 100) / 100);
    const delCiclo = Math.round((faltan + abonado) * 100) / 100;

    if (faltan < 0.005) {
      const futuro = d.futuros.find((f) => f.monto > 0.005);
      if (futuro) {
        const etiq =
          futuro.etiqueta && futuro.etiqueta !== 'Cortes siguientes'
            ? futuro.etiqueta
            : 'siguiente';
        return `${etiq}: ${formatDineroNumero(futuro.monto)}`;
      }
      const pago = pagoDia != null ? `Pago ${pagoDia} · ` : '';
      return `${pago}al corriente`;
    }

    const mes = d.etiquetaCiclo || formatoFechaCortaEs(d.fechaCorte);
    const partes: string[] = [mes];
    if (pagoDia != null) partes.push(`Pago ${pagoDia}`);
    if (abonado > 0.005 && delCiclo > faltan + 0.005) {
      partes.push(`faltan ${formatDineroNumero(faltan)} de ${formatDineroNumero(delCiclo)}`);
    } else {
      partes.push(`${formatDineroNumero(faltan)} a pagar`);
    }
    return partes.join(' · ');
  }

  /** Texto corto en lista: "Corte 9 · Pago 22" (solo el día, sin fecha repetida). */
  textoCalendario(
    diaCorte: number | string | null | undefined,
    diaLimite: number | string | null | undefined,
  ): string {
    const partes: string[] = [];
    const corte = typeof diaCorte === 'number' ? diaCorte : this.parseDiaMes(diaCorte);
    const pago = typeof diaLimite === 'number' ? diaLimite : this.parseDiaMes(diaLimite);
    if (corte != null) partes.push(`Corte ${corte}`);
    if (pago != null) partes.push(`Pago ${pago}`);
    return partes.join(' · ');
  }

  /** Préstamo con pago quincenal (se muestra «Quincenal» en la lista). */
  esQuincenal(c?: Cuenta | null): boolean {
    return esPagoQuincenal(c);
  }

  /** @deprecated alias */
  textoCalendarioTdc(
    diaCorte: number | string | null | undefined,
    diaLimite: number | string | null | undefined,
  ): string {
    return this.textoCalendario(diaCorte, diaLimite);
  }

  private sincronizarTdcEdit(c: Cuenta): void {
    this.nombreEdit = c.nombre || '';
    this.tdcEdit = {
      diaCorte: c.diaCorte != null ? String(c.diaCorte) : '',
      diaLimitePago: c.diaLimitePago != null ? String(c.diaLimitePago) : '',
      limiteCredito:
        c.limiteCredito != null && c.limiteCredito !== undefined
          ? formatDineroInput(String(c.limiteCredito))
          : '',
      frecuenciaPago: esPagoQuincenal(c) ? 'QUINCENAL' : 'MENSUAL',
    };
  }

  guardarNombre(): void {
    if (!this.seleccionada?.id || this.guardandoNombre) return;
    const nombre = (this.nombreEdit || '').trim();
    if (!nombre) {
      this.nombreEdit = this.seleccionada.nombre || '';
      this.error = 'El nombre no puede quedar vacío';
      return;
    }
    if (nombre === (this.seleccionada.nombre || '').trim()) {
      this.nombreEdit = this.seleccionada.nombre || '';
      return;
    }
    this.error = '';
    this.guardandoNombre = true;
    const body: Cuenta = {
      ...this.seleccionada,
      nombre,
    };
    this.api.actualizarCuenta(this.seleccionada.id, body).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.nombreEdit = c.nombre || '';
        this.guardandoNombre = false;
        this.cargarCuentas();
      },
      error: (e) => {
        this.guardandoNombre = false;
        this.nombreEdit = this.seleccionada?.nombre || '';
        this.error = e?.error?.error || 'No se pudo renombrar la deuda';
      },
    });
  }

  private parseDiaMes(v: string | number | null | undefined): number | null {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/\D/g, ''));
    if (!Number.isFinite(n) || n < 1 || n > 31) return null;
    return n;
  }

  etiquetaMov(t: string, monto?: number | null): string {
    const tipo = (t || '').toUpperCase();
    switch (tipo) {
      case 'ABONO': return this.seleccionPrestamista ? 'Cobro' : 'Abono';
      case 'CARGO':
        if (this.seleccionPrestamista) return 'Préstamo';
        if (this.seleccionPrestamoRecibido) return 'Desembolso';
        return 'Cargo';
      case 'INTERES':
        if (this.seleccionPrestamista && monto != null && monto < 0) return 'Ajuste rédito';
        return this.seleccionPrestamista ? 'Rédito' : 'Interés';
      case 'REEMBOLSO': return 'Reembolso';
      case 'CONDONACION': return 'Condonación';
      default: return t;
    }
  }

  esCargoAMeses(m?: Movimiento | null): boolean {
    if (!m) return false;
    if (m.aMeses) return true;
    return m.meses != null && Number(m.meses) > 1;
  }

  /** Cargo nacido en Gastos (tarjeta/disposición): no se edita en Deudas. */
  esCargoDesdeGasto(m?: Movimiento | null): boolean {
    if (!m) return false;
    if (m.desdeGasto || m.gastoId != null) return true;
    const f = (m.formaPagoGasto || '').toUpperCase();
    return f === 'TARJETA' || f === 'DISPOSICION';
  }

  etiquetaMesesMov(m: Movimiento): string {
    const n = Number(m.meses) || 0;
    if (n <= 1) return '';
    const info = this.infoCortesPlan(m);
    return info?.corta || `${n} meses`;
  }

  detalleCortesPlan(m: Movimiento): string {
    return this.infoCortesPlan(m)?.detalle || this.etiquetaMesesMov(m);
  }

  /** Interés embebido en concepto: "(interés $287.48)". */
  interesDeConcepto(m: Movimiento): number | null {
    const c = m.concepto || '';
    const match = /inter[eé]s\s*\$?\s*([\d,.]+)/i.exec(c);
    if (!match) return null;
    const n = Number(String(match[1]).replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  conceptoSinInteres(m: Movimiento): string {
    const c = (m.concepto || '')
      .replace(/\s*\(\s*inter[eé]s\s*\$?\s*[\d,.]+\s*\)/i, '')
      .trim();
    return c;
  }

  private infoCortesPlan(m: Movimiento): { corta: string; detalle: string } | null {
    const n = Number(m.meses) || 0;
    if (n <= 1 || !this.seleccionada) return null;
    return etiquetaCortesPlanMeses(this.seleccionada, m.fecha, n, { movimientoId: m.id ?? null });
  }

  onTipoMovChange(tipo: string): void {
    const next = (tipo || '').toUpperCase();
    const prev = (this.mov.tipo || '').toUpperCase();
    this.mov.tipo = next;
    this.ajustandoRedito = false;
    this.error = '';
    if (this.editMovId != null) {
      this.refrescarFormMovOk();
      return;
    }
    // Evita limpiar el monto si el select re-emite el mismo valor.
    if (next === prev) {
      this.refrescarFormMovOk();
      return;
    }
    // TDC: capturas la deuda que marca hoy → se calcula el interés.
    // Prestamista: capturas el rédito a cobrar (monto directo).
    if (next === 'INTERES' && this.seleccionada && !this.seleccionPrestamista) {
      const actual = Number(this.seleccionada.saldoActual) || 0;
      this.montoMov = actual > 0 ? formatDineroNumero(actual) : '';
    } else {
      this.montoMov = '';
    }
    this.refrescarFormMovOk();
  }

  /** Si tipo=INTERES y alta nueva en TDC, montoMov es la deuda nueva → interés = nueva − actual. */
  get interesCalculado(): number {
    if (this.editMovId != null || this.mov.tipo !== 'INTERES' || !this.seleccionada) return 0;
    if (this.seleccionPrestamista) return 0;
    const nueva = parseDinero(this.montoMov);
    const actual = Number(this.seleccionada.saldoActual) || 0;
    return Math.round((nueva - actual) * 100) / 100;
  }

  get usandoDeudaHoy(): boolean {
    return this.mov.tipo === 'INTERES' && this.editMovId == null && !this.seleccionPrestamista;
  }

  /** Ajuste absoluto del rédito pendiente (puede ser 0; no mueve disponible). */
  ajustandoRedito = false;

  get cobrandoRedito(): boolean {
    return this.seleccionPrestamista && this.mov.tipo === 'INTERES' && this.editMovId == null && !this.ajustandoRedito;
  }

  /**
   * Desglose prestamista: cobros primero liquidan rédito, luego capital.
   * Total = saldo que debe mostrarse (fuente: movimientos).
   */
  get resumenPrestamo(): { capital: number; redito: number; total: number } | null {
    if (!this.seleccionPrestamista || !this.seleccionada) return null;
    let prestado = 0;
    let reditoCargado = 0;
    let cobros = 0;
    for (const m of this.movimientos) {
      const monto = Number(m.monto) || 0;
      switch ((m.tipo || '').toUpperCase()) {
        case 'CARGO':
          prestado += monto;
          break;
        case 'INTERES':
          reditoCargado += monto;
          break;
        case 'ABONO':
        case 'REEMBOLSO':
          cobros += monto;
          break;
        default:
          break;
      }
    }
    const aRedito = Math.min(cobros, Math.max(0, reditoCargado));
    const redito = Math.round((reditoCargado - aRedito) * 100) / 100;
    const aCapital = cobros - aRedito;
    const capital = Math.round(Math.max(0, prestado - aCapital) * 100) / 100;
    const total = Math.round((capital + Math.max(0, redito)) * 100) / 100;
    return { capital, redito: Math.max(0, redito), total };
  }

  /** Prestamista: Saldo actual = Te deben (ledger). Resto: saldoActual de BD. */
  get saldoMostrado(): number {
    if (this.resumenPrestamo) return this.resumenPrestamo.total;
    return Number(this.seleccionada?.saldoActual) || 0;
  }

  /** Atajo: deja listo el formulario para cargar más rédito. */
  prepararCobrarRedito(): void {
    if (!this.seleccionPrestamista) return;
    this.editMovId = null;
    this.editMovMeses = null;
    this.ajustandoRedito = false;
    this.hoy = fechaHoyLocal();
    this.mov = { fecha: this.hoy, tipo: 'INTERES' };
    this.montoMov = '';
    this.error = '';
    this.refrescarFormMovOk();
    this.enfocarMontoMov();
  }

  /** Atajo: cobro (abono) del prestamista, en la misma card. */
  prepararCobro(): void {
    if (!this.seleccionPrestamista) return;
    this.editMovId = null;
    this.editMovMeses = null;
    this.ajustandoRedito = false;
    this.hoy = fechaHoyLocal();
    this.mov = { fecha: this.hoy, tipo: 'ABONO' };
    this.montoMov = '';
    this.error = '';
    this.refrescarFormMovOk();
    this.enfocarMontoMov();
  }

  /** Fija el rédito pendiente (incluso a $0) sin tocar disponible ni capital. */
  prepararAjustarRedito(): void {
    if (!this.seleccionPrestamista) return;
    this.editMovId = null;
    this.editMovMeses = null;
    this.ajustandoRedito = true;
    this.hoy = fechaHoyLocal();
    this.mov = { fecha: this.hoy, tipo: 'INTERES' };
    const actual = this.resumenPrestamo?.redito ?? 0;
    this.montoMov = actual > 0 ? formatDineroNumero(actual) : '0';
    this.error = '';
    this.refrescarFormMovOk();
    this.enfocarMontoMov();
  }

  private enfocarMontoMov(): void {
    this.cdr.detectChanges();
    const aplicar = () => {
      const hostEl = this.host.nativeElement;
      const form = hostEl.querySelector('form.alta-mov') as HTMLElement | null;
      const input = hostEl.querySelector(
        'form.alta-mov input[name="mmonto"]',
      ) as HTMLInputElement | null;
      // En PC: anclar card/form. En móvil: el teclado manda — bajar scroll al monto.
      if (!this.esMovil) {
        const ancla =
          (hostEl.querySelector('.card-prestamo') as HTMLElement | null) ||
          (hostEl.querySelector('.card-tdc-corte') as HTMLElement | null) ||
          form;
        if (ancla) this.scrollAElemento(ancla);
      }
      if (input) {
        input.focus({ preventScroll: true });
        cursorAlFinalTrasUpdate(input);
        if (this.esMovil) {
          scrollCampoEnVista(input, { behavior: 'auto', forzar: true, anticiparTeclado: true });
          window.setTimeout(() => {
            scrollCampoEnVista(input, { behavior: 'smooth', forzar: true, anticiparTeclado: true });
          }, 280);
        }
      }
    };
    // Doble rAF: el layout de la card/form ya está estable (sobre todo en PC).
    requestAnimationFrame(() => requestAnimationFrame(aplicar));
  }

  /** Lleva el scroll del panel (.detalle en PC, host en móvil) hasta el formulario. */
  private scrollAElemento(el: HTMLElement): void {
    let padre: HTMLElement | null = el.parentElement;
    let scrollEl: HTMLElement | null = null;
    while (padre && padre !== this.host.nativeElement.parentElement) {
      const oy = getComputedStyle(padre).overflowY;
      if (
        (oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
        padre.scrollHeight > padre.clientHeight + 1
      ) {
        scrollEl = padre;
        break;
      }
      if (padre === this.host.nativeElement) break;
      padre = padre.parentElement;
    }
    if (!scrollEl) {
      // En PC el panel lateral (.detalle) suele ser el scroller.
      scrollEl =
        (this.host.nativeElement.querySelector('.detalle-lateral') as HTMLElement | null) ||
        (this.host.nativeElement.querySelector('.detalle') as HTMLElement | null) ||
        this.host.nativeElement;
      if (scrollEl.scrollHeight <= scrollEl.clientHeight + 1) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        return;
      }
    }
    const margen = this.esMovil ? 8 : 16;
    const delta = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top - margen;
    scrollEl.scrollTo({ top: Math.max(0, scrollEl.scrollTop + delta), behavior: 'smooth' });
  }

  get puedeEliminarCuenta(): boolean {
    if (!this.seleccionada?.id || Number(this.seleccionada.saldoActual) !== 0) return false;
    // TDC / Tienda: se dejan de usar (bloqueo), no se eliminan.
    return !this.esCreditoCompras(this.seleccionada);
  }

  /** TDC / Tienda: texto del botón de bloqueo. */
  etiquetaBloqueoTdc(c?: Cuenta | null): string {
    const cuenta = c || this.seleccionada;
    if (!cuenta) return 'Dejar de usar';
    const saldada = Number(cuenta.saldoActual) === 0;
    if (cuenta.bloqueada) {
      return saldada ? 'Volver a usar' : 'Desbloquear compras';
    }
    return saldada ? 'Dejar de usar' : 'Bloquear compras';
  }

  puedeQuitarDeLista(c: Cuenta): boolean {
    return Number(c.saldoActual) === 0 && !this.esCreditoCompras(c);
  }

  private fechaLocal(d = new Date()): string {
    return fechaHoyLocal(d);
  }

  soloMonto(ev: KeyboardEvent): void {
    soloMontoKey(ev);
  }

  alEscribirMonto(v: string): void {
    this.montoMov = formatDineroInput(v);
    this.error = '';
    this.refrescarFormMovOk();
  }

  alEscribirSaldoNueva(v: string): void {
    this.saldoNueva = formatDineroInput(v);
    this.error = '';
  }

  get deudaVisible(): number {
    return this.misDeudasPendientes
      .reduce((a, c) => a + Number(c.saldoActual), 0);
  }

  get meDebenTotal(): number {
    return this.meDebenPendientes
      .reduce((a, c) => a + Number(c.saldoActual), 0);
  }

  private porNombre(a: Cuenta, b: Cuenta): number {
    return (a.nombre || '').localeCompare(b.nombre || '', 'es', { sensitivity: 'base' });
  }

  private esPrestamista(c: Cuenta): boolean {
    return (c.tipo || '').toUpperCase() === 'PRESTAMO_OTORGADO';
  }

  private esPrestamoRecibido(c: Cuenta): boolean {
    return (c.tipo || '').toUpperCase() === 'PRESTAMO';
  }

  get seleccionPrestamista(): boolean {
    return !!this.seleccionada && this.esPrestamista(this.seleccionada);
  }

  get seleccionPrestamoRecibido(): boolean {
    return !!this.seleccionada && this.esPrestamoRecibido(this.seleccionada);
  }

  /** Préstamo (te prestaron) o prestamista (tú prestas): se puede corregir el desembolso. */
  get puedeCorregirMontoPrestamo(): boolean {
    return this.seleccionPrestamista || this.seleccionPrestamoRecibido;
  }

  get editandoDesembolsoPrestamo(): boolean {
    return this.editMovId != null
      && (this.mov.tipo || '').toUpperCase() === 'CARGO'
      && this.puedeCorregirMontoPrestamo;
  }

  /** CARGO de desembolso (el más antiguo / «Préstamo recibido»). */
  private movimientoDesembolso(): Movimiento | null {
    const cargos = this.movimientos.filter((m) => (m.tipo || '').toUpperCase() === 'CARGO');
    if (!cargos.length) return null;
    const preferido = cargos.find((m) =>
      /pr[eé]stamo recibido|desembolso/i.test(m.concepto || ''),
    );
    if (preferido) return preferido;
    return [...cargos].sort((a, b) => {
      const cmp = (a.fecha || '').localeCompare(b.fecha || '');
      if (cmp !== 0) return cmp;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    })[0];
  }

  /** Abre el desembolso en el formulario para corregir monto (deuda + disponible). */
  corregirMontoPrestamo(): void {
    const m = this.movimientoDesembolso();
    if (!m?.id) {
      this.error = 'No hay desembolso para editar. Registra un Cargo/Préstamo con el monto correcto.';
      return;
    }
    this.editarMovimiento(m);
  }

  /** Deudas propias con saldo: liquidar pagando menos (condona el resto). */
  get puedeLiquidar(): boolean {
    return !!this.seleccionada
      && !this.seleccionPrestamista
      && Number(this.seleccionada.saldoActual) > 0.005;
  }

  get montoLiquidarNum(): number {
    return parseDinero(this.montoLiquidar) || 0;
  }

  get montoCondonacionPreview(): number {
    const saldo = Number(this.seleccionada?.saldoActual) || 0;
    return Math.max(0, Math.round((saldo - this.montoLiquidarNum) * 100) / 100);
  }

  prepararLiquidar(): void {
    if (!this.puedeLiquidar) return;
    this.cancelarEdicionMov();
    this.liquidando = true;
    this.error = '';
    this.hoy = fechaHoyLocal();
    this.fechaLiquidar = this.hoy;
    this.montoLiquidar = '';
    this.enfocarMontoLiquidar();
  }

  cancelarLiquidar(): void {
    this.liquidando = false;
    this.montoLiquidar = '';
    this.fechaLiquidar = this.hoy;
  }

  alEscribirMontoLiquidar(v: string): void {
    this.montoLiquidar = formatDineroInput(v);
  }

  private enfocarMontoLiquidar(): void {
    setTimeout(() => {
      const el = this.host.nativeElement.querySelector(
        'input[name="montoLiquidar"]',
      ) as HTMLInputElement | null;
      el?.focus();
      el?.select();
    }, 40);
  }

  async confirmarLiquidar(): Promise<void> {
    if (!this.seleccionada?.id || !this.puedeLiquidar) return;
    this.error = '';
    this.hoy = fechaHoyLocal();
    if (!this.fechaLiquidar) this.fechaLiquidar = this.hoy;
    if (this.fechaLiquidar > this.hoy) {
      this.error = 'La fecha no puede ser mayor a hoy';
      return;
    }
    const pago = this.montoLiquidarNum;
    const saldo = Number(this.seleccionada.saldoActual) || 0;
    if (pago < 0 || pago > saldo + 1e-9) {
      this.error = 'El monto a pagar debe estar entre $0 y el saldo';
      return;
    }
    if (this.saldoDisponible != null && pago > this.saldoDisponible + 1e-9) {
      this.error = 'No te alcanza el disponible para liquidar';
      return;
    }
    const condona = this.montoCondonacionPreview;
    const ok = await this.confirmDlg.ask(
      condona > 0.005
        ? `¿Liquidar pagando ${formatDineroNumero(pago)}? Se condona ${formatDineroNumero(condona)} (no sale de tu disponible).`
        : `¿Liquidar pagando el saldo completo (${formatDineroNumero(pago)})?`,
      { titulo: 'Liquidar deuda', confirmarTexto: 'Liquidar' },
    );
    if (!ok) return;
    const cuentaId = this.seleccionada.id;
    this.api.liquidarCuenta(cuentaId, { fecha: this.fechaLiquidar, montoPago: pago }).subscribe({
      next: () => {
        this.cancelarLiquidar();
        this.abrir(cuentaId);
        this.cargarCuentas();
        this.cargarSaldoDisponible();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo liquidar'),
    });
  }

  /** Abono/reembolso a deuda propia: sí resta de tu disponible (efectivo teórico). */
  get esPagoConDisponible(): boolean {
    if (!this.seleccionada || this.seleccionPrestamista) return false;
    const t = (this.mov.tipo || '').toUpperCase();
    return t === 'ABONO' || t === 'REEMBOLSO';
  }

  get abonoSuperaDisponible(): boolean {
    if (!this.esPagoConDisponible || this.saldoDisponible == null) return false;
    const monto = parseDinero(this.montoMov);
    if (monto == null || !(monto > 0)) return false;
    const anterior =
      this.editMovId != null ? this.movimientos.find((x) => x.id === this.editMovId) : null;
    return !this.disponibleParaPagoDeuda(monto, anterior);
  }

  get liquidarSuperaDisponible(): boolean {
    if (this.saldoDisponible == null) return false;
    const pago = this.montoLiquidarNum;
    return pago > 0 && pago > this.saldoDisponible + 1e-9;
  }

  get misDeudasPendientes(): Cuenta[] {
    return this.cuentas
      .filter((c) => !this.esPrestamista(c) && Number(c.saldoActual) !== 0)
      .sort((a, b) => this.porNombre(a, b));
  }

  /** TDC / Tienda en $0: se quedan en su bloque, no en Saldadas. */
  private creditoComprasEnCero(tipo: 'TDC' | 'TIENDA'): Cuenta[] {
    return this.cuentas
      .filter((c) => (c.tipo || '').toUpperCase() === tipo && Number(c.saldoActual) === 0)
      .sort((a, b) => this.porNombre(a, b));
  }

  /** Mis deudas agrupadas por tipo; cada bloque ordenado A→Z. TDC/Tienda en $0 al final de su grupo. */
  get gruposMisDeudas(): { tipo: string; etiqueta: string; cuentas: Cuenta[] }[] {
    const orden = ['TDC', 'PRESTAMO', 'TIENDA', 'TERRENO', 'OTRO'];
    const mapa = new Map<string, Cuenta[]>();
    for (const c of this.misDeudasPendientes) {
      let t = (c.tipo || 'OTRO').toUpperCase();
      if (!orden.includes(t)) t = 'OTRO';
      const list = mapa.get(t) || [];
      list.push(c);
      mapa.set(t, list);
    }
    for (const tipo of ['TDC', 'TIENDA'] as const) {
      const cero = this.creditoComprasEnCero(tipo);
      if (cero.length) {
        const list = mapa.get(tipo) || [];
        list.push(...cero);
        mapa.set(tipo, list);
      }
    }
    return orden
      .filter((t) => (mapa.get(t) || []).length > 0)
      .map((t) => {
        const raw = mapa.get(t) || [];
        const cuentas =
          t === 'TDC' || t === 'TIENDA'
            ? [
                ...raw
                  .filter((c) => Number(c.saldoActual) !== 0)
                  .sort((a, b) => this.porNombre(a, b)),
                ...raw
                  .filter((c) => Number(c.saldoActual) === 0)
                  .sort((a, b) => this.porNombre(a, b)),
              ]
            : raw.slice().sort((a, b) => this.porNombre(a, b));
        return { tipo: t, etiqueta: this.etiquetaTipo(t), cuentas };
      });
  }

  get meDebenPendientes(): Cuenta[] {
    return this.cuentas
      .filter((c) => this.esPrestamista(c) && Number(c.saldoActual) !== 0)
      .sort((a, b) => this.porNombre(a, b));
  }

  get cuentasSaldadas(): Cuenta[] {
    return this.cuentas
      .filter((c) => Number(c.saldoActual) === 0 && !this.esCreditoCompras(c))
      .sort((a, b) => this.porNombre(a, b));
  }

  cargarSaldoDisponible(): void {
    this.api.saldo().subscribe({
      next: (r) => {
        const v = r?.esperado;
        this.saldoDisponible = v == null || v === undefined ? null : Number(v);
      },
      error: () => (this.saldoDisponible = null),
    });
  }

  /** Disponible efectivo para un CARGO prestamista, deshaciendo el movimiento en edición si aplica. */
  private disponibleParaCargo(monto: number, movAnterior?: Movimiento | null): boolean {
    if (this.saldoDisponible == null) return true;
    let disp = this.saldoDisponible;
    if (movAnterior && this.seleccionPrestamista) {
      const t = (movAnterior.tipo || '').toUpperCase();
      const m = Number(movAnterior.monto) || 0;
      if (t === 'CARGO') disp += m;
      else if (t === 'ABONO' || t === 'REEMBOLSO') disp -= m;
    }
    return disp + 1e-9 >= monto;
  }

  /** Abono/reembolso a deuda propia: resta de disponible (al editar, se “devuelve” el abono anterior). */
  private disponibleParaPagoDeuda(monto: number, movAnterior?: Movimiento | null): boolean {
    if (this.saldoDisponible == null) return true;
    let disp = this.saldoDisponible;
    if (movAnterior) {
      const t = (movAnterior.tipo || '').toUpperCase();
      const m = Number(movAnterior.monto) || 0;
      if (t === 'ABONO' || t === 'REEMBOLSO') disp += m;
    }
    return disp + 1e-9 >= monto;
  }

  cargarCuentas(): void {
    this.api.cuentas().subscribe({
      next: (r) => {
        this.cuentas = r;
        this.cdr.detectChanges();
        this.intentarScrollSeccion();
      },
      error: (e) => (this.error = e?.error?.error || 'Error al cargar cuentas'),
    });
  }

  /** Resumen “Ver todas” (Prestamista) → ancla en Deudas. */
  private intentarScrollSeccion(): void {
    const id = this.pendienteScrollSeccion;
    if (!id) return;
    if (id === 'prestamistas' && !this.meDebenPendientes.length) return;
    const aplicar = () => {
      const el = this.host.nativeElement.querySelector(`#${id}`) as HTMLElement | null;
      if (!el) return;
      this.pendienteScrollSeccion = null;
      this.scrollAElemento(el);
    };
    // Doble rAF + tick: el listado ya está en DOM (móvil/PC)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      aplicar();
      setTimeout(aplicar, 80);
    }));
  }

  abrir(id: number): void {
    this.cancelarEdicionMov();
    this.cancelarLiquidar();
    this.movilOpcionesAbiertas = true;
    this.movilCalendarioAbierto = true;
    this.movilHistorialAbierto = true;
    this.pagMovs.reset();
    this.api.cuenta(id).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.sincronizarTdcEdit(c);
        this.error = '';
        this.api.movimientos(id).subscribe({
          next: (m) => {
            this.movimientos = m;
            this.pagMovs.reset();
            this.cdr.markForCheck();
          },
        });
        // En móvil: dejar la deuda abierta a la altura del clic (cabecera visible arriba).
        if (this.esMovil) {
          this.cdr.detectChanges();
          const top = this.scrollTopAlClic;
          this.scrollTopAlClic = null;
          setTimeout(() => {
            if (top != null) {
              const hostEl = this.host.nativeElement;
              const max = Math.max(0, hostEl.scrollHeight - hostEl.clientHeight);
              hostEl.scrollTop = Math.min(top, max);
            }
            this.anclarCuentaEnVista(id, 'start');
          }, 50);
        }
      },
      error: (e) => {
        this.seleccionada = undefined;
        this.movimientos = [];
        this.pagMovs.reset();
        this.error = e?.error?.error || 'Cuenta no encontrada';
      },
    });
  }

  get movimientosPagina(): Movimiento[] {
    return this.pagMovs.slice(this.movimientos);
  }

  alCambiarPagMovs(pagina: number): void {
    this.pagMovs.alCambiarPagina(pagina, this.movimientos.length);
    this.cdr.markForCheck();
  }

  alCambiarTamMovs(tam: number): void {
    // Conservar scroll del panel: no recentrar ni mandar todo arriba.
    const det =
      (this.host.nativeElement.querySelector('.detalle-lateral') as HTMLElement | null) ||
      (this.host.nativeElement.querySelector('.detalle') as HTMLElement | null);
    const top = det?.scrollTop ?? 0;
    this.pagMovs.alCambiarTam(tam, this.movimientos.length);
    this.cdr.markForCheck();
    requestAnimationFrame(() => {
      if (!det) return;
      const max = Math.max(0, det.scrollHeight - det.clientHeight);
      det.scrollTop = Math.min(top, max);
    });
  }

  get puedeCrearCuenta(): boolean {
    return this.formNuevaOk;
  }

  get puedeRegistrarMovimiento(): boolean {
    return this.formMovOk;
  }

  refrescarFormNuevaOk(): void {
    const nombreOk = !!(this.nueva.nombre || '').trim();
    if (!nombreOk) {
      this.formNuevaOk = false;
      return;
    }
    // Toda TDC nueva: corte + límite de pago (desglose por ciclo / MSI).
    if ((this.nueva.tipo || '').toUpperCase() === 'TDC') {
      this.formNuevaOk =
        this.parseDiaMes(this.nuevaDiaCorte) != null &&
        this.parseDiaMes(this.nuevaDiaLimite) != null;
      return;
    }
    if (this.nuevaEsPrestamo) {
      const total = parseDinero(this.saldoNueva) || 0;
      const recibido = this.disponiblePrestamoPreview;
      this.formNuevaOk = total > 0 && recibido >= 0 && recibido <= total + 1e-9;
      return;
    }
    this.formNuevaOk = true;
  }

  refrescarFormMovOk(): void {
    if (this.usandoDeudaHoy) {
      const deudaHoy = parseDinero(this.montoMov);
      const actual = Number(this.seleccionada?.saldoActual) || 0;
      this.formMovOk = !!deudaHoy && deudaHoy > actual;
      return;
    }
    if (this.ajustandoRedito) {
      const objetivo = parseDinero(this.montoMov);
      if (objetivo == null || objetivo < 0 || !Number.isFinite(objetivo)) {
        this.formMovOk = false;
        return;
      }
      // Permitir "0" explícito
      if ((this.montoMov || '').trim() === '' && objetivo === 0) {
        this.formMovOk = false;
        return;
      }
      const actual = this.resumenPrestamo?.redito ?? 0;
      const delta = Math.round((objetivo - actual) * 100) / 100;
      this.formMovOk = Math.abs(delta) >= 0.005;
      return;
    }
    const monto = parseDinero(this.montoMov);
    // Al editar un rédito/interés se permite monto negativo (ajuste).
    if (this.editMovId != null && (this.mov.tipo || '').toUpperCase() === 'INTERES') {
      this.formMovOk = monto != null && Number.isFinite(monto) && Math.abs(monto) >= 0.005;
      return;
    }
    this.formMovOk = !!monto && monto > 0;
  }

  crearCuenta(): void {
    this.refrescarFormNuevaOk();
    if (!this.formNuevaOk) return;
    this.error = '';
    if ((this.nueva.tipo || '').toUpperCase() === 'TDC') {
      if (this.parseDiaMes(this.nuevaDiaCorte) == null || this.parseDiaMes(this.nuevaDiaLimite) == null) {
        this.error = 'Toda TDC necesita día de corte y día límite de pago';
        return;
      }
    }
    const saldo = parseDinero(this.saldoNueva);
    if ((this.nueva.tipo || '').toUpperCase() === 'PRESTAMO_OTORGADO' && saldo > 0) {
      if (this.saldoDisponible != null && saldo > this.saldoDisponible + 1e-9) {
        this.error = 'No te alcanza el disponible para prestar';
        return;
      }
    }
    let montoRecibido: number | null = null;
    let meses: number | null = null;
    if (this.nuevaEsPrestamo) {
      const recRaw = (this.recibidoNueva || '').trim();
      montoRecibido = recRaw ? parseDinero(this.recibidoNueva) : saldo;
      if (montoRecibido != null && saldo != null && montoRecibido > saldo + 1e-9) {
        this.error = 'Lo recibido no puede ser mayor al total a pagar';
        return;
      }
      const mRaw = (this.mesesNueva || '').replace(/\D/g, '');
      if (mRaw) {
        meses = Number(mRaw);
        if (!Number.isFinite(meses) || meses < 2 || meses > 48) {
          this.error = 'El plazo a meses debe ser entre 2 y 48';
          return;
        }
      }
    }
    const conCal = this.esConCalendario(this.nueva);
    const body: Cuenta = {
      ...this.nueva,
      saldoActual: saldo,
      montoRecibido: this.nuevaEsPrestamo ? montoRecibido : null,
      meses: this.nuevaEsPrestamo ? meses : null,
      diaCorte: conCal ? this.parseDiaMes(this.nuevaDiaCorte) : null,
      diaLimitePago: conCal ? this.parseDiaMes(this.nuevaDiaLimite) : null,
      frecuenciaPago: this.nuevaEsPrestamo && this.nuevaFrecuencia === 'QUINCENAL' ? 'QUINCENAL' : null,
      limiteCredito: this.nuevaEsTdcOTienda && this.nuevaLimite.trim()
        ? parseDinero(this.nuevaLimite)
        : null,
    };
    this.api.crearCuenta(body).subscribe({
      next: () => {
        this.nueva = { nombre: '', tipo: 'TDC', saldoActual: 0 };
        this.saldoNueva = '';
        this.recibidoNueva = '';
        this.mesesNueva = '';
        this.nuevaDiaCorte = '';
        this.nuevaDiaLimite = '';
        this.nuevaLimite = '';
        this.nuevaFrecuencia = 'MENSUAL';
        this.altaNuevaAbierta = false;
        this.refrescarFormNuevaOk();
        this.cargarCuentas();
        this.cargarSaldoDisponible();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo crear la cuenta'),
    });
  }

  alEscribirRecibidoNueva(v: string): void {
    this.recibidoNueva = formatDineroInput(v);
    this.refrescarFormNuevaOk();
  }

  alEscribirLimiteNuevo(v: string): void {
    this.nuevaLimite = formatDineroInput(v);
  }

  alEscribirLimiteEdit(v: string): void {
    this.tdcEdit.limiteCredito = formatDineroInput(v);
  }

  guardarDatosCalendario(): void {
    if (!this.seleccionada?.id || !this.esConCalendario(this.seleccionada) || this.guardandoTdc) return;
    this.error = '';
    const diaCorte = this.parseDiaMes(this.tdcEdit.diaCorte);
    const diaLimite = this.parseDiaMes(this.tdcEdit.diaLimitePago);
    if (this.esTdc(this.seleccionada) && (diaCorte == null || diaLimite == null)) {
      this.error = 'Toda TDC necesita día de corte y día límite de pago';
      return;
    }
    this.guardandoTdc = true;
    const limiteTxt = this.tdcEdit.limiteCredito.trim();
    const body: Cuenta = {
      ...this.seleccionada,
      diaCorte,
      diaLimitePago: diaLimite,
      limiteCredito: limiteTxt ? parseDinero(limiteTxt) : null,
      frecuenciaPago:
        this.seleccionPrestamoRecibido && this.tdcEdit.frecuenciaPago === 'QUINCENAL' ? 'QUINCENAL' : null,
    };
    this.api.actualizarCuenta(this.seleccionada.id, body).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.sincronizarTdcEdit(c);
        this.guardandoTdc = false;
        this.cargarCuentas();
      },
      error: (e) => {
        this.guardandoTdc = false;
        this.error = e?.error?.error || 'No se pudieron guardar corte / pago';
      },
    });
  }

  /** @deprecated */
  guardarDatosTdc(): void {
    this.guardarDatosCalendario();
  }

  /** Bloquea/desbloquea compras nuevas (TDC / Tienda). */
  toggleBloqueoTdc(): void {
    if (!this.seleccionada?.id || !this.esCreditoCompras(this.seleccionada) || this.guardandoBloqueo) return;
    this.error = '';
    this.guardandoBloqueo = true;
    const body: Cuenta = {
      ...this.seleccionada,
      bloqueada: !this.seleccionada.bloqueada,
    };
    this.api.actualizarCuenta(this.seleccionada.id, body).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.guardandoBloqueo = false;
        this.cargarCuentas();
      },
      error: (e) => {
        this.guardandoBloqueo = false;
        this.error = e?.error?.error || 'No se pudo actualizar el bloqueo';
      },
    });
  }

  cambiarTipo(tipo: string): void {
    if (!this.seleccionada?.id || this.guardandoTipo) return;
    if ((this.seleccionada.tipo || '') === tipo) return;
    this.error = '';
    this.guardandoTipo = true;
    const body: Cuenta = {
      ...this.seleccionada,
      tipo,
    };
    this.api.actualizarCuenta(this.seleccionada.id, body).subscribe({
      next: (c) => {
        this.seleccionada = c;
        this.sincronizarTdcEdit(c);
        this.guardandoTipo = false;
        this.cargarCuentas();
      },
      error: (e) => {
        this.guardandoTipo = false;
        this.error = e?.error?.error || 'No se pudo cambiar la categoría';
      },
    });
  }

  async eliminarCuenta(c?: Cuenta): Promise<void> {
    const cuenta = c || this.seleccionada;
    if (!cuenta?.id) return;
    if (this.esCreditoCompras(cuenta)) {
      this.error = 'Las TDC y tiendas no se eliminan; usa «Dejar de usar» para quitarlas de compras';
      return;
    }
    if (Number(cuenta.saldoActual) !== 0) {
      this.error = 'Solo puedes eliminar cuentas con saldo en $0';
      return;
    }
    const ok = await this.confirmDlg.ask(
      `¿Eliminar “${cuenta.nombre}”? Se quita de la lista; el historial de abonos se conserva y no cambia tu disponible.`,
      { titulo: 'Eliminar cuenta', confirmarTexto: 'Eliminar' },
    );
    if (!ok) return;
    this.error = '';
    const id = cuenta.id;
    this.api.eliminarCuenta(id).subscribe({
      next: () => {
        if (this.seleccionada?.id === id) {
          this.seleccionada = undefined;
          this.movimientos = [];
          void this.router.navigateByUrl('/cuentas');
        }
        this.cargarCuentas();
        this.cargarSaldoDisponible();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo eliminar'),
    });
  }

  editarMovimiento(m: Movimiento): void {
    if (!m.id) return;
    if (this.esCargoDesdeGasto(m)) {
      this.error = 'Este cargo viene de Gastos; edítalo ahí para que se actualicen Deudas y Mensuales.';
      return;
    }
    this.cancelarLiquidar();
    this.error = '';
    this.editMovId = m.id;
    this.editMovMeses = this.esCargoAMeses(m) ? Number(m.meses) || null : null;
    this.conceptoEdit = m.concepto?.trim() ? m.concepto.trim() : null;
    this.ajustandoRedito = false;
    this.mov = {
      fecha: (m.fecha || '').slice(0, 10) || fechaHoyLocal(),
      tipo: (m.tipo || 'ABONO').toUpperCase(),
    };
    this.montoMov = formatDineroNumero(Number(m.monto) || 0);
    if (this.esMovil) {
      this.movilHistorialAbierto = true;
    }
    this.refrescarFormMovOk();
    this.enfocarMontoMov();
  }

  cancelarEdicionMov(): void {
    this.editMovId = null;
    this.editMovMeses = null;
    this.conceptoEdit = null;
    this.ajustandoRedito = false;
    this.hoy = fechaHoyLocal();
    this.mov = { fecha: this.hoy, tipo: 'ABONO' };
    this.montoMov = '';
    this.error = '';
    this.refrescarFormMovOk();
  }

  private resolverMonto(): number | null {
    if (this.usandoDeudaHoy) {
      const deudaHoy = parseDinero(this.montoMov);
      const actual = Number(this.seleccionada?.saldoActual) || 0;
      if (!deudaHoy || deudaHoy <= 0) {
        this.error = 'Captura la deuda que marca hoy';
        return null;
      }
      const monto = Math.round((deudaHoy - actual) * 100) / 100;
      if (monto <= 0) {
        this.error = 'La deuda de hoy debe ser mayor al saldo registrado para calcular el interés';
        return null;
      }
      return monto;
    }
    if (this.ajustandoRedito) {
      const raw = (this.montoMov || '').trim();
      const objetivo = raw === '' ? NaN : parseDinero(this.montoMov);
      if (!Number.isFinite(objetivo) || objetivo < 0) {
        this.error = 'Captura el rédito que debe quedar (puede ser 0)';
        return null;
      }
      const actual = this.resumenPrestamo?.redito ?? 0;
      const delta = Math.round((objetivo - actual) * 100) / 100;
      if (Math.abs(delta) < 0.005) {
        this.error = 'El rédito ya está en ese monto';
        return null;
      }
      return delta;
    }
    const monto = parseDinero(this.montoMov);
    if (this.editMovId != null && (this.mov.tipo || '').toUpperCase() === 'INTERES') {
      if (!Number.isFinite(monto) || Math.abs(monto) < 0.005) {
        this.error = 'El monto del rédito no puede ser cero';
        return null;
      }
      return Math.round(monto * 100) / 100;
    }
    if (!monto || monto <= 0) {
      this.error = 'El monto debe ser mayor a cero';
      return null;
    }
    return monto;
  }

  agregarMovimiento(): void {
    this.refrescarFormMovOk();
    if (!this.seleccionada?.id || !this.formMovOk) return;
    this.error = '';
    this.hoy = fechaHoyLocal();
    if (!this.mov.fecha) {
      this.mov.fecha = this.hoy;
    }
    if (this.mov.fecha > this.hoy) {
      this.error = 'La fecha no puede ser mayor a hoy';
      return;
    }

    if (
      this.esTdc(this.seleccionada) &&
      (this.mov.tipo || '').toUpperCase() === 'CARGO' &&
      this.editMovId == null
    ) {
      this.error = 'En TDC las compras se registran en Gastos (pago con tarjeta)';
      return;
    }
    if (
      this.esTienda(this.seleccionada) &&
      this.seleccionada?.bloqueada &&
      (this.mov.tipo || '').toUpperCase() === 'CARGO' &&
      this.editMovId == null
    ) {
      this.error = 'Esta tienda está bloqueada; no admite compras nuevas';
      return;
    }

    const monto = this.resolverMonto();
    if (monto == null) return;

    const anterior = this.editMovId != null
      ? this.movimientos.find((x) => x.id === this.editMovId)
      : null;

    if (this.seleccionPrestamista && this.mov.tipo === 'CARGO') {
      if (!this.disponibleParaCargo(monto, anterior)) {
        this.error = 'No te alcanza el disponible para prestar';
        return;
      }
    }
    if (this.esPagoConDisponible && !this.disponibleParaPagoDeuda(monto, anterior)) {
      this.error = 'No te alcanza el disponible para este abono';
      return;
    }

    const body: Movimiento = {
      fecha: this.mov.fecha,
      tipo: this.mov.tipo,
      monto,
    };
    if (this.ajustandoRedito) {
      body.concepto = 'Ajuste de rédito';
    } else if (this.editMovId != null && this.conceptoEdit) {
      body.concepto = this.conceptoEdit;
    }

    const cuentaId = this.seleccionada.id;
    const req = this.editMovId != null
      ? this.api.actualizarMovimiento(cuentaId, this.editMovId, body)
      : this.api.agregarMovimiento(cuentaId, body);

    req.subscribe({
      next: () => {
        this.cancelarEdicionMov();
        this.abrir(cuentaId);
        this.cargarCuentas();
        this.cargarSaldoDisponible();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo guardar'),
    });
  }

  async eliminarMovimiento(m: Movimiento): Promise<void> {
    if (!this.seleccionada?.id || !m.id) return;
    if (this.esCargoDesdeGasto(m)) {
      this.error = 'Este cargo viene de Gastos; bórralo ahí para que se actualicen Deudas y Mensuales.';
      return;
    }
    const ok = await this.confirmDlg.ask(
      `¿Eliminar ${this.etiquetaMov(m.tipo, m.monto)} de ${formatDineroNumero(Number(m.monto) || 0)}?`,
      { titulo: 'Eliminar movimiento', confirmarTexto: 'Borrar' },
    );
    if (!ok) return;
    this.error = '';
    const cuentaId = this.seleccionada.id;
    this.api.eliminarMovimiento(cuentaId, m.id).subscribe({
      next: () => {
        if (this.editMovId === m.id) this.cancelarEdicionMov();
        this.abrir(cuentaId);
        this.cargarCuentas();
        this.cargarSaldoDisponible();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo eliminar'),
    });
  }
}
