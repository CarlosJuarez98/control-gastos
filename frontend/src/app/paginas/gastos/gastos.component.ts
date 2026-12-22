import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, inject } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { ApiService } from '../../api.service';
import { ConfirmDialogService } from '../../confirm-dialog.service';
import { AlertDialogService } from '../../alert-dialog.service';
import { AlertFeedback } from '../../alert-feedback';
import { Cuenta, Gasto, GastoMensual } from '../../modelos';
import { formatDineroInput, formatDineroInputFlexible, formatDineroNumero, parseDineroSuma, soloMontoKey, cursorAlFinalTrasUpdate, cursorAlFinal } from '../../dinero.util';
import { formatFechaCorta, fechaHoyLocal } from '../../fecha.util';
import { EnterAvanceDirective } from '../../enter-avance.directive';
import { PaginadorComponent } from '../../compartido/paginador/paginador.component';
import { PaginasPorClave } from '../../compartido/paginar.util';
import {
  calendarioCompraTdc,
  creditoDisponibleDe,
  recomendarTdcs,
  RecomendacionTdc,
  CalendarioTdc,
} from '../../tdc-calendario.util';

export interface GastoFila {
  id?: number;
  fechaIso: string;
  fechaTxt: string;
  categoria: string;
  motivo?: string;
  montoTxt: string;
  pago: string;
  meses?: number | null;
  totalDeuda?: number | null;
}

export interface GrupoQuincena {
  clave: string;
  etiqueta: string;
  totalTxt: string;
  cuantos: number;
  abierta: boolean;
  items: GastoFila[];
}

@Component({
  selector: 'app-gastos',
  standalone: true,
  imports: [FormsModule, CurrencyPipe, EnterAvanceDirective, PaginadorComponent],
  templateUrl: './gastos.component.html',
  styleUrl: './gastos.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GastosComponent implements OnInit, OnDestroy {
  items: Gasto[] = [];
  cuentas: Cuenta[] = [];
  cuentasTdc: Cuenta[] = [];
  /** Gastos fijos que se pueden pagar desde el alta. */
  fijos: GastoMensual[] = [];
  /** Fijo por precargar al llegar desde Mensuales (?fijo=id). */
  private pendienteFijoId: number | null = null;
  /** true si el usuario eligió otra TDC distinta de la 1ª sugerida. */
  private tdcElegidaManual = false;
  /** Cache de recomendaciones (evitar recalcular en cada CD). */
  recomendacionesTdc: RecomendacionTdc[] = [];
  private tdcCtxTimer: ReturnType<typeof setTimeout> | null = null;
  /** Guía «con cuál compro» (sin registrar gasto). Contraída por defecto. */
  guiaTdcAbierta = false;
  guiaFecha = fechaHoyLocal();
  guiaMonto = '';
  /** Motivo opcional que se pasa al alta con «+ Gasto». */
  guiaMotivo = '';
  /** Entró desde «Ver guía»: el alta va contraída también en escritorio. */
  altaOculta = false;
  recomendacionesGuia: RecomendacionTdc[] = [];
  private guiaTimer: ReturnType<typeof setTimeout> | null = null;
  grupos: GrupoQuincena[] = [];
  total = 0;
  totalQuincenaActual = 0;
  etiquetaQuincenaActual = '';

  form: {
    fecha: string;
    categoria: string;
    monto: string;
    motivo: string;
    formaPago: 'EFECTIVO' | 'TARJETA' | 'DISPOSICION';
    cuentaId: number | null;
    aMeses: boolean;
    meses: string;
    /** Solo disposición a meses: total que cobra el banco. */
    totalDeuda: string;
    /** Gasto fijo que se paga con este gasto. */
    gastoMensualId: number | null;
  } = {
    fecha: fechaHoyLocal(),
    categoria: 'Yo',
    monto: '',
    motivo: '',
    formaPago: 'EFECTIVO',
    cuentaId: null,
    aMeses: false,
    meses: '',
    totalDeuda: '',
    gastoMensualId: null,
  };
  categorias = ['Yo', 'Familia', 'Vehiculos', 'Casa', 'Mama', 'Otro'];
  filtro = '';
  /** total = todas las quincenas; quincena = solo la actual. */
  vista: 'total' | 'quincena' = 'quincena';
  private readonly alerts = inject(AlertDialogService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _errorFb = new AlertFeedback(this.alerts, 'error');
  get error(): string {
    return this._errorFb.valor;
  }
  set error(v: string) {
    this._errorFb.valor = v;
  }
  private readonly _okFb = new AlertFeedback(this.alerts, 'ok');
  set ok(v: string) {
    this._okFb.valor = v;
  }
  get ok(): string {
    return this._okFb.valor;
  }
  editandoId: number | null = null;
  guardando = false;
  hoy = fechaHoyLocal();
  esMovil = false;
  /** En móvil el alta va contraída para priorizar la lista. */
  altaAbierta = false;

  private claveHoy = '';
  private filtroTimer: ReturnType<typeof setTimeout> | null = null;
  /** Filas por quincena; solo se montan en el DOM si el grupo está abierto. */
  private filasPorClave = new Map<string, GastoFila[]>();
  private abiertas = new Set<string>();
  readonly paginas = new PaginasPorClave();
  private media?: MediaQueryList;
  private onMedia?: () => void;
  private routeSub?: Subscription;
  /** Abrir edición al llegar con ?edit=id (desde Deudas). */
  private pendienteEditId: number | null = null;

  private readonly meses = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  ];

  constructor(
    private api: ApiService,
    private confirmDlg: ConfirmDialogService,
    private cdr: ChangeDetectorRef,
    private route: ActivatedRoute,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.media = window.matchMedia('(max-width: 720px)');
    this.onMedia = () => {
      this.esMovil = !!this.media?.matches;
      this.cdr.markForCheck();
    };
    this.onMedia();
    this.media.addEventListener('change', this.onMedia);

    this.hoy = fechaHoyLocal();
    this.guiaFecha = this.hoy;
    this.form.fecha = this.hoy;
    this.claveHoy = this.claveQuincena(this.hoy);
    this.etiquetaQuincenaActual = this.etiquetaDeClave(this.claveHoy);
    this.routeSub = this.route.queryParamMap.subscribe((pm) => {
      const raw = pm.get('edit') || pm.get('id');
      const id = Number(raw);
      if (Number.isFinite(id) && id > 0) {
        this.abrirGastoDesdeRuta(id);
      }
      this.atenderAtajosDesdeResumen(pm);
      const fijo = Number(pm.get('fijo'));
      if (Number.isFinite(fijo) && fijo > 0) this.pendienteFijoId = fijo;
    });
    this.cargar();
    this.cargarTarjetas();
    this.cargarFijos();
  }

  ngOnDestroy(): void {
    if (this.media && this.onMedia) {
      this.media.removeEventListener('change', this.onMedia);
    }
    if (this.filtroTimer) clearTimeout(this.filtroTimer);
    if (this.tdcCtxTimer) clearTimeout(this.tdcCtxTimer);
    if (this.guiaTimer) clearTimeout(this.guiaTimer);
    this.routeSub?.unsubscribe();
  }

  /** El alta es plegable en móvil y, en escritorio, cuando se entra desde «Ver guía». */
  get altaPlegable(): boolean {
    return this.esMovil || this.altaOculta;
  }

  toggleAlta(): void {
    this.altaAbierta = !this.altaAbierta;
  }

  /** Atajo desde Resumen (Mejor TDC): ?guia=1 → guía abierta y a la vista. */
  private atenderAtajosDesdeResumen(pm: ParamMap): void {
    if (!pm.has('guia')) return;
    this.guiaTdcAbierta = true;
    this.altaOculta = true;
    this.altaAbierta = false;
    this.actualizarGuiaTdc();
    this.cdr.markForCheck();

    // Limpia la URL (un refresh no debe repetir el atajo).
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    setTimeout(() => this.irA('.guia-tdc'), 300);
  }

  /**
   * Desplaza solo el contenedor de esta pantalla (:host). `scrollIntoView` movía
   * también los ancestros con overflow:hidden (shell/body) y la pantalla se «subía».
   */
  private irA(selector: string): void {
    const host = this.host.nativeElement;
    const el = host.querySelector<HTMLElement>(selector);
    if (!el) return;
    // Deshace cualquier desplazamiento previo de los ancestros.
    for (let p: HTMLElement | null = host.parentElement; p; p = p.parentElement) {
      if (p.scrollTop !== 0) p.scrollTop = 0;
    }
    if (document.scrollingElement && document.scrollingElement.scrollTop !== 0) {
      document.scrollingElement.scrollTop = 0;
    }
    const top = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    host.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
  }

  /**
   * Desde la guía de score: abre el alta con Tarjeta y esa TDC ya elegida
   * (usa también la fecha y el monto que ya pusiste en la guía).
   */
  agregarGastoConTdc(cuentaId: number | null | undefined): void {
    if (cuentaId == null) return;
    this.editandoId = null;
    this.form.formaPago = 'TARJETA';
    this.form.aMeses = false;
    this.form.meses = '';
    this.form.totalDeuda = '';
    if (this.form.categoria === 'Disposición') this.form.categoria = 'Yo';
    this.form.cuentaId = cuentaId;
    this.tdcElegidaManual = true;
    if (this.guiaFecha) this.form.fecha = this.guiaFecha;
    if (this.guiaMonto.trim()) this.form.monto = this.guiaMonto;
    if (this.guiaMotivo.trim()) this.form.motivo = this.guiaMotivo.trim();
    this.altaAbierta = true;
    // Ya pasaron al formulario: la guía queda limpia y contraída.
    this.guiaMonto = '';
    this.guiaMotivo = '';
    this.guiaTdcAbierta = false;
    this.actualizarGuiaTdc();
    this.cdr.markForCheck();
    setTimeout(() => {
      this.irA('form.alta');
      if (!this.esMovil) this.enfocarMonto();
    }, 200);
  }
  toggleGuiaTdc(): void {
    this.guiaTdcAbierta = !this.guiaTdcAbierta;
    if (this.guiaTdcAbierta) this.actualizarGuiaTdc();
  }

  /** Mejor TDC usable (libre > 0) según fecha/monto/modo de la guía. */
  get mejorTdcGuia(): RecomendacionTdc | null {
    return this.recomendacionesGuia.find((r) => r.usable) ?? null;
  }

  alCambiarGuiaFecha(): void {
    this.actualizarGuiaTdc();
  }

  alEscribirGuiaMonto(v: string): void {
    this.guiaMonto = formatDineroInputFlexible(v);
    if (this.guiaTimer) clearTimeout(this.guiaTimer);
    this.guiaTimer = setTimeout(() => this.actualizarGuiaTdc(), 120);
  }

  soloMontoGuia(ev: KeyboardEvent): void {
    soloMontoKey(ev);
  }

  private actualizarGuiaTdc(): void {
    const fecha = (this.guiaFecha || this.hoy || fechaHoyLocal()).slice(0, 10);
    const monto = parseDineroSuma(this.guiaMonto).total;
    this.recomendacionesGuia = recomendarTdcs(
      this.cuentas.filter((c) => (c.tipo || '').toUpperCase() === 'TDC'),
      fecha,
      monto,
    );
    this.cdr.markForCheck();
  }

  private cargarFijos(): void {
    this.api.mensuales().subscribe({
      next: (r) => {
        this.fijos = r.filter((m) => m.activo !== false && !m.aMeses);
        this.precargarFijo();
        this.cdr.markForCheck();
      },
      error: () => {
        this.fijos = [];
        this.cdr.markForCheck();
      },
    });
  }

  /** Deja el alta lista para pagar el fijo; falta elegir efectivo o tarjeta. */
  private precargarFijo(): void {
    const fijo = this.fijos.find((f) => f.id === this.pendienteFijoId);
    if (!fijo) return;
    this.pendienteFijoId = null;
    const monto = Number(fijo.monto) || 0;
    this.form.gastoMensualId = fijo.id!;
    this.form.motivo = fijo.motivo;
    // Sin día de pago se paga la mitad en cada quincena.
    this.form.monto = formatDineroInput(String(fijo.diaPago != null ? monto : Math.round(monto * 50) / 100));
    this.altaAbierta = true;
    this.alCambiarContextoTdc();
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    setTimeout(() => this.irA('form.alta'), 200);
  }

  /** Misma lista que Deudas → cuentas tipo TDC (activas), orden por conveniencia. */
  private cargarTarjetas(autoSeleccionar = true, avisarCuentaId: number | null = null): void {
    this.api.cuentas().subscribe({
      next: (r) => {
        this.cuentas = r;
        this.ordenarYSincronizarTdcs(autoSeleccionar);
        this.actualizarGuiaTdc();
        if (avisarCuentaId != null) this.avisarLimite(avisarCuentaId);
        this.cdr.markForCheck();
      },
      error: () => {
        this.cuentas = [];
        this.cuentasTdc = [];
        this.recomendacionesGuia = [];
        this.cdr.markForCheck();
      },
    });
  }

  /** Dice cuánto queda en la tarjeta usada y cuál conviene para la siguiente compra. */
  private avisarLimite(cuentaId: number): void {
    const cuenta = this.cuentas.find((c) => c.id === cuentaId);
    if (!cuenta) return;
    const pesos = (n: number) => `$${formatDineroNumero(n)}`;
    const libre = creditoDisponibleDe(cuenta);
    let texto =
      libre == null
        ? `Gasto guardado. ${cuenta.nombre} no tiene límite capturado.`
        : `Gasto guardado. En ${cuenta.nombre} te quedan ${pesos(libre)}` +
          (cuenta.limiteCredito != null ? ` de ${pesos(Number(cuenta.limiteCredito))}.` : '.');
    const sugerida = this.recomendacionesTdc.find((r) => r.usable)?.cuenta;
    if (sugerida && sugerida.id !== cuentaId) texto += ` Ahora la sugerida es ${sugerida.nombre}.`;
    this.ok = texto;
  }

  /** Ordena todas las TDC por conveniencia; preelige la 1ª solo si aún no elegiste. */
  private ordenarYSincronizarTdcs(autoSeleccionar: boolean): void {
    const monto = parseDineroSuma(this.form.monto).total;
    const recs = recomendarTdcs(
      this.cuentas.filter((c) => (c.tipo || '').toUpperCase() === 'TDC'),
      this.form.fecha,
      monto,
      Number.POSITIVE_INFINITY,
      this.optsRecomendacionTdc(),
    );
    this.recomendacionesTdc = recs;
    this.cuentasTdc = recs.map((r) => r.cuenta);
    if (
      this.form.cuentaId != null &&
      !this.cuentasTdc.some((c) => c.id === this.form.cuentaId)
    ) {
      this.form.cuentaId = null;
      this.tdcElegidaManual = false;
    }
    // Sugerida = 1ª; si ya tocaste otra, se respeta.
    if (
      this.esConTdc &&
      autoSeleccionar &&
      (!this.tdcElegidaManual || this.form.cuentaId == null)
    ) {
      this.form.cuentaId = this.cuentasTdc[0]?.id ?? null;
    }
  }

  private optsRecomendacionTdc(): {
    permitirSobregiro?: boolean;
    modo: 'score';
  } {
    return {
      modo: 'score',
      ...(this.esDisposicion ? { permitirSobregiro: true } : {}),
    };
  }

  /** Compra o disposición: usan TDC. */
  get esConTdc(): boolean {
    return this.form.formaPago === 'TARJETA' || this.form.formaPago === 'DISPOSICION';
  }

  get esDisposicion(): boolean {
    return this.form.formaPago === 'DISPOSICION';
  }

  alCambiarFormaPago(): void {
    this.form.cuentaId = null;
    this.form.aMeses = false;
    this.form.meses = '';
    this.form.totalDeuda = '';
    this.tdcElegidaManual = false;
    if (this.esDisposicion) {
      this.form.categoria = 'Disposición';
    } else if (this.form.categoria === 'Disposición') {
      this.form.categoria = 'Yo';
    }
    if (this.esConTdc) {
      this.cargarTarjetas(true);
    }
  }

  /** Al activar/desactivar “A meses”. */
  alToggleAMeses(): void {
    this.form.aMeses = !this.form.aMeses;
    if (!this.form.aMeses) {
      this.form.meses = '';
    }
  }

  /** Interés / cuotas según total banco (contado o a meses). */
  get previewDisposicion(): {
    total: number;
    interes: number;
    cuota: number;
    ultima: number;
    meses: number;
    recibido: number;
    aMeses: boolean;
  } | null {
    if (!this.esDisposicion) return null;
    const total = parseDineroSuma(this.form.totalDeuda).total;
    const recibido = parseDineroSuma(this.form.monto).total;
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(recibido) || recibido <= 0) {
      return null;
    }
    const interes = Math.round((total - recibido) * 100) / 100;
    if (!this.form.aMeses) {
      return { total, interes, cuota: total, ultima: total, meses: 1, recibido, aMeses: false };
    }
    const meses = Number(String(this.form.meses).replace(/\D/g, ''));
    if (!meses || meses < 2) return null;
    let cuota = Math.round((total / meses) * 100) / 100;
    let ultima = Math.round((total - cuota * (meses - 1)) * 100) / 100;
    if (ultima <= 0) {
      cuota = Math.floor((total / meses) * 100) / 100;
      ultima = Math.round((total - cuota * (meses - 1)) * 100) / 100;
    }
    return { total, interes, cuota, ultima, meses, recibido, aMeses: true };
  }

  /** Al cambiar monto o fecha, reordena; si no elegiste a mano, deja la 1ª. */
  alCambiarContextoTdc(): void {
    if (!this.esConTdc) return;
    if (!this.cuentas.length) {
      this.cargarTarjetas(true);
      return;
    }
    this.ordenarYSincronizarTdcs(true);
    this.cdr.markForCheck();
  }

  /** Hay monto pero ninguna TDC con crédito libre suficiente (no aplica a disposición). */
  get sinTdcParaMonto(): boolean {
    if (!this.esConTdc || this.esDisposicion) return false;
    const monto = parseDineroSuma(this.form.monto).total;
    if (!(monto > 0) || !this.cuentasTdc.length) return false;
    return this.recomendacionesTdc.every((r) => !r.cubreMonto);
  }

  /** Compra/disposición de contado: ciclo de pago según corte de la TDC elegida. */
  get calendarioPagoUnico(): CalendarioTdc | null {
    if (!this.esConTdc || this.form.aMeses) return null;
    if (this.form.cuentaId == null) return null;
    const c = this.cuentasTdc.find((x) => x.id === this.form.cuentaId);
    if (!c) return null;
    return calendarioCompraTdc(c, this.form.fecha, { nueva: true });
  }

  usarRecomendacionTdc(id: number | null | undefined): void {
    if (id == null) return;
    this.tdcElegidaManual = true;
    this.form.cuentaId = id;
    this.cdr.markForCheck();
  }

  private fechaLocal(d = new Date()): string {
    return fechaHoyLocal(d);
  }

  soloMonto(ev: KeyboardEvent): void {
    soloMontoKey(ev);
  }

  alEscribirMonto(v: string): void {
    this.form.monto = formatDineroInputFlexible(v);
    // En móvil: debounce para no recalcular cards/TDC en cada tecla (traba el teclado).
    if (this.esMovil && this.esConTdc) {
      if (this.tdcCtxTimer) clearTimeout(this.tdcCtxTimer);
      this.tdcCtxTimer = setTimeout(() => this.alCambiarContextoTdc(), 320);
    } else {
      this.alCambiarContextoTdc();
    }
    this.cdr.markForCheck();
  }

  alEscribirTotalDeuda(v: string): void {
    this.form.totalDeuda = formatDineroInputFlexible(v);
    this.cdr.markForCheck();
  }

  /** En móvil el teclado decimal no trae +; botón del campo. */
  insertarMasMonto(): void {
    let cur = String(this.form.monto ?? '').trimEnd();
    if (!cur) return;
    if (!/[+;]$/.test(cur)) {
      this.form.monto = formatDineroInputFlexible(cur + '+');
    }
    this.alCambiarContextoTdc();
    this.cdr.detectChanges();
    setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>('form.alta input[name="monto"]');
      if (!el) return;
      el.focus();
      cursorAlFinal(el);
      el.scrollLeft = el.scrollWidth;
    }, 0);
  }

  /** Debounce del filtro para no reagrupar en cada tecla. */
  alFiltrar(v: string): void {
    this.filtro = v;
    if (this.filtroTimer) clearTimeout(this.filtroTimer);
    this.filtroTimer = setTimeout(() => {
      this.recalcular();
      this.cdr.markForCheck();
    }, 120);
  }

  cargar(): void {
    this.api.gastos().subscribe({
      next: (r) => {
        this.items = r;
        this.recalcular();
        if (this.pendienteEditId != null) {
          const id = this.pendienteEditId;
          this.pendienteEditId = null;
          this.abrirGastoDesdeRuta(id);
        }
        this.cdr.markForCheck();
      },
      error: (e) => {
        this.error = e?.error?.error || 'Error al cargar gastos';
        this.cdr.markForCheck();
      },
    });
  }

  /** Deep-link desde Deudas: /gastos?edit=123 */
  private abrirGastoDesdeRuta(id: number): void {
    if (!this.items.length) {
      this.pendienteEditId = id;
      return;
    }
    const original = this.items.find((x) => x.id === id);
    if (!original) {
      this.error = 'No se encontró ese gasto (¿ya se borró?)';
      this.limpiarQueryEdit();
      this.cdr.markForCheck();
      return;
    }
    const clave = this.claveQuincena((original.fecha || '').slice(0, 10));
    if (this.vista === 'quincena' && clave && clave !== this.claveHoy) {
      this.vista = 'total';
      this.abiertas.clear();
    }
    if (clave) this.abiertas.add(clave);
    this.recalcular();
    const filas = this.filasPorClave.get(clave) || [];
    const idx = filas.findIndex((f) => f.id === id);
    if (idx >= 0 && clave) {
      const pagina = Math.floor(idx / this.paginas.tam) + 1;
      this.paginas.setPagina(clave, pagina, filas.length);
    }
    this.editar({ id } as GastoFila);
    this.limpiarQueryEdit();
  }

  private limpiarQueryEdit(): void {
    if (!this.route.snapshot.queryParamMap.has('edit') && !this.route.snapshot.queryParamMap.has('id')) {
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {},
      replaceUrl: true,
    });
  }

  seleccionarVista(v: 'total' | 'quincena'): void {
    if (this.vista === v) return;
    this.vista = v;
    this.abiertas.clear();
    this.recalcular();
  }

  toggleGrupo(clave: string): void {
    if (this.abiertas.has(clave)) {
      this.abiertas.delete(clave);
    } else {
      this.abiertas.add(clave);
    }
    this.sincronizarGruposAbiertos();
    this.cdr.markForCheck();
  }

  itemsPagina(grupo: GrupoQuincena): GastoFila[] {
    return this.paginas.slice(grupo.clave, grupo.items);
  }

  paginaDe(clave: string): number {
    return this.paginas.paginaDe(clave);
  }

  alCambiarPaginaGrupo(clave: string, pagina: number, total: number): void {
    this.paginas.setPagina(clave, pagina, total);
    this.cdr.markForCheck();
  }

  alCambiarTamPagina(tam: number): void {
    this.paginas.setTam(tam);
    this.cdr.markForCheck();
  }

  private sincronizarGruposAbiertos(): void {
    this.grupos = this.grupos.map((g) => {
      const abierta = this.abiertas.has(g.clave);
      return {
        ...g,
        abierta,
        items: abierta ? this.filasPorClave.get(g.clave) || [] : [],
      };
    });
  }

  private recalcular(): void {
    const q = this.filtro.trim().toLowerCase();
    const base = !q
      ? this.items
      : this.items.filter((g) =>
          `${g.categoria} ${g.motivo || ''} ${g.formaPago || ''} ${g.cuenta?.nombre || ''}`
            .toLowerCase()
            .includes(q)
        );

    let total = 0;
    let totalQ = 0;
    for (const g of base) {
      const monto = Number(g.monto) || 0;
      total += monto;
      if (this.claveQuincena(g.fecha || '') === this.claveHoy) {
        totalQ += monto;
      }
    }
    this.total = total;
    this.totalQuincenaActual = totalQ;

    const list =
      this.vista === 'quincena'
        ? base.filter((g) => this.claveQuincena(g.fecha || '') === this.claveHoy)
        : base;

    const map = new Map<string, GastoFila[]>();
    const totales = new Map<string, number>();

    for (const g of list) {
      const clave = this.claveQuincena(g.fecha || '');
      if (!clave) continue;
      if (!map.has(clave)) {
        map.set(clave, []);
        totales.set(clave, 0);
      }
      const monto = Number(g.monto) || 0;
      map.get(clave)!.push({
        id: g.id,
        fechaIso: (g.fecha || '').slice(0, 10),
        fechaTxt: formatFechaCorta(g.fecha),
        categoria: g.categoria,
        motivo: g.motivo,
        montoTxt: `$${formatDineroNumero(monto)}`,
        pago: this.etiquetaPago(g),
        meses: g.meses && g.meses > 1 ? g.meses : null,
        totalDeuda: g.totalDeuda && g.totalDeuda > 0 ? Number(g.totalDeuda) : null,
      });
      totales.set(clave, (totales.get(clave) || 0) + monto);
    }

    this.filasPorClave = map;
    for (const items of map.values()) {
      items.sort((a, b) => (b.fechaIso || '').localeCompare(a.fechaIso || ''));
    }

    const claves = [...map.keys()].sort((a, b) => b.localeCompare(a));

    // En Total: solo la quincena actual (o la más reciente) abierta → menos DOM al scrollear
    if (this.vista === 'quincena') {
      this.abiertas = new Set(claves);
    } else if (!this.abiertas.size) {
      const preferida = claves.includes(this.claveHoy) ? this.claveHoy : claves[0];
      if (preferida) this.abiertas.add(preferida);
    } else {
      for (const k of [...this.abiertas]) {
        if (!map.has(k)) this.abiertas.delete(k);
      }
      if (!this.abiertas.size && claves[0]) this.abiertas.add(claves[0]);
    }

    this.paginas.limpiar(claves);
    this.grupos = claves.map((clave) => {
      const items = map.get(clave) || [];
      const abierta = this.abiertas.has(clave);
      return {
        clave,
        etiqueta: this.etiquetaDeClave(clave),
        totalTxt: `$${formatDineroNumero(totales.get(clave) || 0)}`,
        cuantos: items.length,
        abierta,
        items: abierta ? items : [],
      };
    });
  }

  /** yyyy-MM-Q1 | yyyy-MM-Q2 */
  private claveQuincena(fecha: string): string {
    const f = (fecha || '').slice(0, 10);
    if (f.length < 10) return '';
    const day = Number(f.slice(8, 10));
    if (!Number.isFinite(day) || day < 1) return '';
    const mes = f.slice(0, 7);
    return `${mes}-Q${day <= 15 ? 1 : 2}`;
  }

  private etiquetaDeClave(clave: string): string {
    const m = /^(\d{4})-(\d{2})-Q([12])$/.exec(clave);
    if (!m) return clave;
    const anio = Number(m[1]);
    const mesNum = Number(m[2]);
    const mesIdx = mesNum - 1;
    const q = m[3];
    const nombreMes = this.meses[mesIdx] || m[2];
    if (q === '1') {
      return `1ª quincena · ${nombreMes} ${anio} (1–15)`;
    }
    const ultimoDia = new Date(anio, mesNum, 0).getDate();
    return `2ª quincena · ${nombreMes} ${anio} (16–${ultimoDia})`;
  }

  private etiquetaPago(g: Gasto): string {
    const forma = (g.formaPago || 'EFECTIVO').toUpperCase();
    if (forma === 'TARJETA' || forma === 'DISPOSICION') {
      const tipo = forma === 'DISPOSICION' ? 'Disposición' : 'Tarjeta';
      const base = g.cuenta?.nombre ? `${tipo} · ${g.cuenta.nombre}` : tipo;
      if (g.meses && g.meses > 1) {
        if (forma === 'DISPOSICION' && g.totalDeuda && g.totalDeuda > 0) {
          let cuota = Math.round((g.totalDeuda / g.meses) * 100) / 100;
          let ultima = Math.round((g.totalDeuda - cuota * (g.meses - 1)) * 100) / 100;
          if (ultima <= 0) {
            cuota = Math.floor((g.totalDeuda / g.meses) * 100) / 100;
            ultima = Math.round((g.totalDeuda - cuota * (g.meses - 1)) * 100) / 100;
          }
          if (ultima !== cuota) {
            return `${base} · ${g.meses - 1}×$${formatDineroNumero(cuota)}+$${formatDineroNumero(ultima)}`;
          }
          return `${base} · ${g.meses}×$${formatDineroNumero(cuota)}`;
        }
        return `${base} · ${g.meses} meses`;
      }
      if (forma === 'DISPOSICION' && g.totalDeuda && g.totalDeuda > 0) {
        return `${base} · total $${formatDineroNumero(Number(g.totalDeuda))}`;
      }
      return base;
    }
    return 'Efectivo';
  }

  /** Vista previa de la cuota MSI. */
  get puedeGuardarMonto(): boolean {
    const txt = String(this.form.monto ?? '').trim();
    if (!txt) return false;
    const { total } = parseDineroSuma(txt);
    return Number.isFinite(total) && total > 0;
  }

  get puedeGuardar(): boolean {
    if (!this.puedeGuardarMonto) return false;
    if (this.esConTdc) {
      if (!this.form.cuentaId) return false;
      if (this.form.aMeses) {
        const m = Number(String(this.form.meses).replace(/\D/g, ''));
        if (!m || m < 2 || m > 48) return false;
      }
      if (this.esDisposicion) {
        const total = parseDineroSuma(this.form.totalDeuda).total;
        const recibido = parseDineroSuma(this.form.monto).total;
        if (!Number.isFinite(total) || total <= 0) return false;
        if (total < recibido) return false;
      }
    }
    return true;
  }

  editar(g: GastoFila): void {
    if (!g.id) return;
    const original = this.items.find((x) => x.id === g.id);
    if (!original) return;
    this.error = '';
    this.editandoId = g.id;
    if (this.altaPlegable) this.altaAbierta = true;
    const raw = (original.formaPago || 'EFECTIVO').toUpperCase();
    const forma = (raw === 'TARJETA' || raw === 'DISPOSICION' ? raw : 'EFECTIVO') as
      | 'EFECTIVO'
      | 'TARJETA'
      | 'DISPOSICION';
    const meses = original.meses && original.meses > 1 ? original.meses : null;
    const conTdc = forma === 'TARJETA' || forma === 'DISPOSICION';
    const cuentaId = conTdc ? (original.cuentaId ?? original.cuenta?.id ?? null) : null;
    const totalDeudaTxt =
      forma === 'DISPOSICION' && original.totalDeuda && original.totalDeuda > 0
        ? formatDineroInput(String(original.totalDeuda))
        : '';
    this.form = {
      fecha: (original.fecha || '').slice(0, 10) || fechaHoyLocal(),
      categoria: forma === 'DISPOSICION' ? 'Disposición' : (original.categoria || 'Yo'),
      monto: formatDineroInput(String(original.monto)),
      motivo: original.motivo || '',
      formaPago: forma,
      cuentaId,
      aMeses: conTdc && !!meses,
      meses: meses ? String(meses) : '',
      totalDeuda: totalDeudaTxt,
      gastoMensualId: original.gastoMensualId ?? null,
    };
    this.tdcElegidaManual = conTdc && cuentaId != null;
    this.cargarTarjetas(false);
    this.cdr.markForCheck();
    queueMicrotask(() => {
      this.irA('form.alta');
    });
  }

  cancelarEdicion(): void {
    this.editandoId = null;
    this.error = '';
    this.hoy = fechaHoyLocal();
    this.tdcElegidaManual = false;
    this.form = {
      fecha: this.hoy,
      categoria: 'Yo',
      monto: '',
      motivo: '',
      formaPago: 'EFECTIVO',
      cuentaId: null,
      aMeses: false,
      meses: '',
      totalDeuda: '',
      gastoMensualId: null,
    };
    if (this.altaPlegable) this.altaAbierta = false;
    this.cdr.markForCheck();
  }

  guardar(): void {
    if (this.guardando || !this.puedeGuardar) return;
    this.error = '';
    this.hoy = fechaHoyLocal();
    this.claveHoy = this.claveQuincena(this.hoy);
    this.etiquetaQuincenaActual = this.etiquetaDeClave(this.claveHoy);
    if (!this.form.fecha) {
      this.form.fecha = this.hoy;
    }
    if (this.form.fecha > this.hoy) {
      this.error = 'La fecha no puede ser mayor a hoy';
      this.cdr.markForCheck();
      return;
    }
    if (!this.montoOk()) {
      return;
    }
    const { total: monto } = parseDineroSuma(this.form.monto);
    if (this.esConTdc) {
      if (!this.form.cuentaId) {
        this.error = this.cuentasTdc.length
          ? 'Elige una TDC de la lista'
          : 'No hay tarjetas TDC en Deudas; crea una con tipo TDC';
        this.cdr.markForCheck();
        return;
      }
      const tdc = this.cuentasTdc.some((c) => c.id === this.form.cuentaId);
      if (!tdc) {
        this.error = 'Solo puedes usar una tarjeta de crédito (TDC)';
        this.cdr.markForCheck();
        return;
      }
      if (this.form.aMeses) {
        const m = Number(String(this.form.meses).replace(/\D/g, ''));
        if (!m || m < 2 || m > 48) {
          this.error = 'El plazo a meses debe ser entre 2 y 48';
          this.cdr.markForCheck();
          return;
        }
        this.form.meses = String(m);
      }
      if (this.esDisposicion) {
        const total = parseDineroSuma(this.form.totalDeuda).total;
        if (!Number.isFinite(total) || total <= 0) {
          this.error = 'Indica el total que cobra el banco (incluye interés)';
          this.cdr.markForCheck();
          return;
        }
        if (total < monto) {
          this.error = 'El total del banco debe ser al menos el monto recibido';
          this.cdr.markForCheck();
          return;
        }
      }
    }

    const meses =
      this.esConTdc && this.form.aMeses
        ? Number(this.form.meses)
        : null;

    const totalDeuda =
      this.esDisposicion
        ? parseDineroSuma(this.form.totalDeuda).total
        : null;

    const body: Gasto = {
      fecha: this.form.fecha,
      categoria: this.esDisposicion ? 'Disposición' : this.form.categoria,
      motivo: this.form.motivo,
      monto,
      formaPago: this.form.formaPago,
      cuentaId: this.esConTdc ? this.form.cuentaId : null,
      meses,
      totalDeuda,
      gastoMensualId: this.esDisposicion ? null : this.form.gastoMensualId,
    };

    this.guardando = true;
    this.cdr.markForCheck();
    const fechaGuardada = this.form.fecha;
    const categoriaGuardada = this.form.categoria;
    const formaGuardada = this.form.formaPago;
    const cuentaGuardada = this.form.cuentaId;
    const req = this.editandoId
      ? this.api.actualizarGasto(this.editandoId, body)
      : this.api.crearGasto(body);
    const eraAlta = this.editandoId == null;
    req.subscribe({
      next: () => {
        this.guardando = false;
        this.cdr.markForCheck();
        if (eraAlta) {
          // Misma fecha (y categoría/pago) lista para otro gasto del día
          this.editandoId = null;
          this.form = {
            fecha: fechaGuardada,
            categoria: categoriaGuardada,
            monto: '',
            motivo: '',
            formaPago: formaGuardada,
            cuentaId: null,
            aMeses: false,
            meses: '',
            totalDeuda: '',
            gastoMensualId: null,
          };
          if (this.altaPlegable) this.altaAbierta = true;
        } else {
          this.cancelarEdicion();
          if (this.altaPlegable) this.altaAbierta = false;
        }
        this.claveHoy = this.claveQuincena(this.hoy);
        this.etiquetaQuincenaActual = this.etiquetaDeClave(this.claveHoy);
        this.cargar();
        // Con el saldo nuevo cambian el libre y la tarjeta sugerida.
        this.tdcElegidaManual = false;
        const usaTdc = formaGuardada === 'TARJETA' || formaGuardada === 'DISPOSICION';
        this.cargarTarjetas(true, usaTdc ? cuentaGuardada : null);
      },
      error: (e) => {
        this.guardando = false;
        this.error = e?.error?.error || 'No se pudo guardar';
        this.cdr.markForCheck();
      },
    });
  }

  /** Monto obligatorio y > 0; enfoca el campo si falla. */
  private montoOk(): boolean {
    const txt = String(this.form.monto ?? '').trim();
    if (!txt) {
      this.error = 'El monto no puede ir vacío';
      this.enfocarMonto();
      this.cdr.markForCheck();
      return false;
    }
    const { total: monto } = parseDineroSuma(txt);
    if (!Number.isFinite(monto) || monto <= 0) {
      this.error = 'El monto debe ser mayor a cero';
      this.enfocarMonto();
      this.cdr.markForCheck();
      return false;
    }
    return true;
  }

  private enfocarMonto(): void {
    queueMicrotask(() => {
      const el = document.querySelector<HTMLInputElement>('form.alta input[name="monto"]');
      el?.focus();
      cursorAlFinalTrasUpdate(el);
    });
  }

  async eliminar(id?: number): Promise<void> {
    if (!id) return;
    const ok = await this.confirmDlg.ask('¿Eliminar este gasto?');
    if (!ok) return;
    this.api.eliminarGasto(id).subscribe({
      next: () => {
        if (this.editandoId === id) this.cancelarEdicion();
        this.cargar();
        this.cargarTarjetas(false);
      },
      error: (e) => {
        this.error = e?.error?.error || 'No se pudo eliminar';
        this.cdr.markForCheck();
      },
    });
  }
}
