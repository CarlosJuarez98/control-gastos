import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CurrencyPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../api.service';
import { AuthService } from '../../auth.service';
import { ConfirmDialogService } from '../../confirm-dialog.service';
import { AlertDialogService } from '../../alert-dialog.service';
import { AlertFeedback } from '../../alert-feedback';
import { Cuenta, Gasto, GastoMensual } from '../../modelos';
import { formatDineroInput, parseDinero, soloMontoKey } from '../../dinero.util';
import { EnterAvanceDirective } from '../../enter-avance.directive';
import { PaginadorComponent } from '../../compartido/paginador/paginador.component';
import { EstadoPaginacion } from '../../compartido/paginar.util';
import {
  CalendarioTdc,
  calendarioCompraTdc,
  fechaConDia,
  fechaPagoCicloAPagar,
  montoPagoCalendario,
  pagosPorQuincena,
  proximaFechaDia,
} from '../../tdc-calendario.util';
import {
  ChipPago,
  CompraPagoRef,
  chipPago,
  cuentaPagoCubierto,
  fechaDeQuincena,
  fijoPagadoEn,
  indicesComprasCubiertas,
  vencimientoAtrasado,
  venceProntoEn,
} from '../../pagos-urgencia.util';

/**
 * Perfiles que de momento solo contemplan pagos de quincena
 * con compras hechas desde CALENDARIO_COMPRAS_DESDE (no deuda histórica).
 * El resto de perfiles usa el saldo completo.
 */
const CALENDARIO_SOLO_COMPRAS_NUEVAS = new Set(['carlos']);
/** Inclusive: yyyy-MM-dd (después del 9 sep 2026). */
const CALENDARIO_COMPRAS_DESDE = '2026-09-10';

export interface CompraUnicaFila {
  id?: number;
  motivo: string;
  cuentaNombre: string;
  monto: number;
  etiqueta: string;
  fechaPagoCorta: string;
  fechaPago?: Date;
  cuentaId?: number;
  /** yyyy-MM-dd de la compra. */
  fechaCompra?: string;
  /** Ya abonaste a la tarjeta lo suficiente para cubrir esta compra. */
  cubierto?: boolean;
}

/** Fila unificada de «Pagos programados» (fijo, cuota a meses, compra TDC o pago de cuenta). */
export interface FilaPago {
  clave: string;
  titulo: string;
  sub: string;
  monto: number;
  fecha: Date | null;
  chip: ChipPago | null;
  link: (string | number)[] | null;
  /** Parámetros del enlace (fijo que se va a pagar). */
  params?: { fijo: number };
  /** Ya pagado (abono a la tarjeta): no suma ni avisa. */
  cubierto?: boolean;
}

@Component({
  selector: 'app-mensuales',
  standalone: true,
  imports: [FormsModule, CurrencyPipe, NgTemplateOutlet, EnterAvanceDirective, RouterLink, PaginadorComponent],
  templateUrl: './mensuales.component.html',
  styleUrl: './mensuales.component.css',
})
export class MensualesComponent implements OnInit, OnDestroy {
  items: GastoMensual[] = [];
  /** «Pagos programados» unificados y ordenados por fecha. */
  filasEsta: FilaPago[] = [];
  filasSiguiente: FilaPago[] = [];
  /** Lo que vence hoy o en los próximos 3 días. */
  venceProntoFilas: FilaPago[] = [];
  /** Fijos vencidos sin gasto ligado. */
  atrasadasFilas: FilaPago[] = [];
  readonly pagFijos = new EstadoPaginacion();
  readonly pagMeses = new EstadoPaginacion();
  cuentas: Cuenta[] = [];
  /** Gastos TDC (Carlos) para saber si el abono ya cubrió un plan ligado. */
  private gastosTdc: Gasto[] = [];
  /** Compras TDC de contado (pago único) agrupadas por quincena de vencimiento. */
  comprasUnicas: { esta: CompraUnicaFila[]; siguiente: CompraUnicaFila[]; despues: CompraUnicaFila[] } = {
    esta: [],
    siguiente: [],
    despues: [],
  };
  form: {
    motivo: string;
    monto: string;
    aMeses: boolean;
    /** Lo que aún debes del plan (si no recuerdas los meses). */
    falta: string;
    /** Día de pago opcional (1–31). */
    diaPago: string;
    /** quincenal = mitad en cada quincena; mensual = completo, una vez al mes (día obligatorio). */
    frecuencia: 'quincenal' | 'mensual';
  } = { motivo: '', monto: '', aMeses: false, falta: '', diaPago: '', frecuencia: 'quincenal' };
  editandoId: number | null = null;
  private readonly alerts = inject(AlertDialogService);
  private readonly _errorFb = new AlertFeedback(this.alerts, 'error');
  private readonly _okFb = new AlertFeedback(this.alerts, 'ok');
  get error(): string {
    return this._errorFb.valor;
  }
  set error(v: string) {
    this._errorFb.valor = v;
  }
  get ok(): string {
    return this._okFb.valor;
  }
  set ok(v: string) {
    this._okFb.valor = v;
  }
  guardando = false;
  /** Flag de formulario listo (se actualiza al teclear). */
  formOk = false;
  esMovil = false;
  altaAbierta = false;

  private media?: MediaQueryList;
  private onMedia?: () => void;

  constructor(
    private api: ApiService,
    private auth: AuthService,
    private confirmDlg: ConfirmDialogService,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.media = window.matchMedia('(max-width: 720px)');
    this.onMedia = () => {
      this.esMovil = !!this.media?.matches;
      this.cdr.markForCheck();
    };
    this.onMedia();
    this.media.addEventListener('change', this.onMedia);
    this.cargar();
    this.cargarCuentas();
    this.refrescarFormOk();
  }

  ngOnDestroy(): void {
    if (this.media && this.onMedia) {
      this.media.removeEventListener('change', this.onMedia);
    }
  }

  toggleAlta(): void {
    this.altaAbierta = !this.altaAbierta;
  }

  /** Carlos: solo compras nuevas. Otros perfiles: flujo completo (saldo). */
  get usaSoloComprasNuevas(): boolean {
    const u = (this.auth.usuario || '').trim().toLowerCase();
    return !!u && CALENDARIO_SOLO_COMPRAS_NUEVAS.has(u);
  }

  get fijos(): GastoMensual[] {
    return this.items.filter((i) => !this.esAMeses(i));
  }

  get aMeses(): GastoMensual[] {
    return this.items.filter((i) => this.esAMeses(i));
  }

  /** Muestra también las cuotas que ya cubriste con abonos. */
  verCubiertas = false;

  get aMesesCubiertas(): number {
    return this.aMeses.filter((g) => this.planCubiertoPorAbono(g)).length;
  }

  get aMesesVisibles(): GastoMensual[] {
    return this.verCubiertas ? this.aMeses : this.aMeses.filter((g) => !this.planCubiertoPorAbono(g));
  }

  get fijosPagina(): GastoMensual[] {
    return this.pagFijos.slice(this.fijos);
  }

  get aMesesPagina(): GastoMensual[] {
    return this.pagMeses.slice(this.aMesesVisibles);
  }

  alCambiarPagFijos(pagina: number): void {
    this.pagFijos.alCambiarPagina(pagina, this.fijos.length);
    this.cdr.markForCheck();
  }

  alCambiarTamFijos(tam: number): void {
    this.pagFijos.alCambiarTam(tam, this.fijos.length);
    this.cdr.markForCheck();
  }

  alCambiarPagMeses(pagina: number): void {
    this.pagMeses.alCambiarPagina(pagina, this.aMesesVisibles.length);
    this.cdr.markForCheck();
  }

  alCambiarTamMeses(tam: number): void {
    this.pagMeses.alCambiarTam(tam, this.aMesesVisibles.length);
    this.cdr.markForCheck();
  }

  get total(): number {
    return this.items.reduce((a, i) => a + Number(i.monto), 0);
  }

  get totalRestanteMeses(): number {
    return this.aMeses.reduce((a, i) => a + this.restanteDe(i), 0);
  }

  /** Aprox. al repartir el mes en 2 quincenas. */
  get porQuincena(): number {
    return Math.round((this.total / 2) * 100) / 100;
  }

  /** Cuentas a usar en el calendario (perfiles con flujo completo = saldo). */
  private cuentasParaCalendario(): Cuenta[] {
    if (this.usaSoloComprasNuevas) return [];
    return this.cuentas;
  }

  get pagosProgramados(): { esta: CalendarioTdc[]; siguiente: CalendarioTdc[]; despues: CalendarioTdc[] } {
    return pagosPorQuincena(this.cuentasParaCalendario());
  }

  get totalComprasUnicasEsta(): number {
    return this.sumaMontos(this.comprasUnicas.esta.filter((c) => !c.cubierto));
  }

  get totalComprasUnicasSiguiente(): number {
    return this.sumaMontos(this.comprasUnicas.siguiente.filter((c) => !c.cubierto));
  }

  /** Compromisos (fijos + a meses) repartidos en esta / la otra quincena. */
  get compromisosEstaQuincena(): { g: GastoMensual; monto: number; etiqueta: string }[] {
    return this.compromisosEnQuincena('esta');
  }

  get compromisosSiguienteQuincena(): { g: GastoMensual; monto: number; etiqueta: string }[] {
    return this.compromisosEnQuincena('siguiente');
  }

  get totalCompromisosEstaQuincena(): number {
    return this.sumaMontos(this.compromisosEstaQuincena.filter((c) => !this.saldado(c.g, 'esta')));
  }

  get totalCompromisosSiguienteQuincena(): number {
    return this.sumaMontos(this.compromisosSiguienteQuincena.filter((c) => !this.saldado(c.g, 'siguiente')));
  }

  get hayCompromisosMensuales(): boolean {
    return this.fijos.length > 0 || this.aMeses.length > 0;
  }

  /** Hay algo pendiente en esta quincena o en la otra. */
  get hayPagosProgramados(): boolean {
    return this.filasEsta.length > 0 || this.filasSiguiente.length > 0;
  }

  /** Deuda con fecha de pago en esta quincena (saldo completo u otros perfiles). */
  get totalDeudaEstaQuincena(): number {
    return this.sumaSaldos(this.pagosProgramados.esta);
  }

  /** Esta quincena: deuda + compras de contado + fijos/cuotas. */
  get totalEstaQuincenaProgramado(): number {
    return Math.round(
      (this.totalDeudaEstaQuincena + this.totalComprasUnicasEsta + this.totalCompromisosEstaQuincena) * 100,
    ) / 100;
  }

  get totalSiguienteQuincenaProgramado(): number {
    return Math.round(
      (this.sumaSaldos(this.pagosProgramados.siguiente) +
        this.totalComprasUnicasSiguiente +
        this.totalCompromisosSiguienteQuincena) *
        100,
    ) / 100;
  }

  private sumaSaldos(lista: CalendarioTdc[]): number {
    const pendientes = lista.filter((p) => !cuentaPagoCubierto(p.cuenta));
    return Math.round(pendientes.reduce((a, p) => a + montoPagoCalendario(p), 0) * 100) / 100;
  }

  /** Monto a mostrar en lista de pagos (al corte en TDC si aplica). */
  montoPagoCuenta(p: CalendarioTdc): number {
    return montoPagoCalendario(p);
  }

  private sumaMontos(lista: { monto: number }[]): number {
    return Math.round(lista.reduce((a, x) => a + x.monto, 0) * 100) / 100;
  }

  /** Quincena actual: 1 = días 1–15, 2 = 16–fin. */
  private quincenaActual(): 1 | 2 {
    return new Date().getDate() <= 15 ? 1 : 2;
  }

  private quincenaDeDia(dia: number): 1 | 2 {
    return dia <= 15 ? 1 : 2;
  }

  /**
   * Sin día: mitad en cada quincena.
   * Con día: monto completo en la quincena de ese día.
   */
  montoEnQuincena(g: GastoMensual, cual: 'esta' | 'siguiente'): number {
    const monto = this.esAMeses(g) ? this.cuotaDe(g) : Number(g.monto) || 0;
    if (monto <= 0) return 0;
    const dia = g.diaPago != null ? Number(g.diaPago) : null;
    if (dia == null || !Number.isFinite(dia) || dia < 1 || dia > 31) {
      return this.quincenaDe(monto);
    }
    const qItem = this.quincenaDeDia(dia);
    const qHoy = this.quincenaActual();
    const esEsta = qItem === qHoy;
    if (cual === 'esta') return esEsta ? monto : 0;
    return esEsta ? 0 : monto;
  }

  private compromisosEnQuincena(cual: 'esta' | 'siguiente'): { g: GastoMensual; monto: number; etiqueta: string }[] {
    const out: { g: GastoMensual; monto: number; etiqueta: string }[] = [];
    for (const g of [...this.fijos, ...this.aMeses]) {
      // Con flujo completo, el plan ligado a una deuda ya va dentro del pago de esa cuenta.
      if (this.ligadoYaIncluido(g)) continue;
      const monto = this.montoEnQuincena(g, cual);
      if (monto <= 0) continue;
      out.push({ g, monto, etiqueta: this.etiquetaCompromiso(g) });
    }
    return out;
  }

  /** Plan a meses que nació de una TDC o de un préstamo (vive en Deudas). */
  ligadoADeudas(g: GastoMensual): boolean {
    return g.gastoOrigenId != null || g.cuentaOrigenId != null;
  }

  planCubiertoPorAbono(g: GastoMensual): boolean {
    let cuentaId = g.cuentaOrigenId ?? null;
    if (cuentaId == null && g.gastoOrigenId != null) {
      const origen = this.gastosTdc.find((x) => x.id === g.gastoOrigenId);
      cuentaId = origen?.cuentaId ?? origen?.cuenta?.id ?? null;
    }
    if (cuentaId == null) return false;
    const cuenta = this.cuentas.find((c) => c.id === cuentaId);
    return !!cuenta && cuentaPagoCubierto(cuenta);
  }

  /** Ya pagado con un gasto ligado o cubierto por el abono a su cuenta. */
  private saldado(g: GastoMensual, cual: 'esta' | 'siguiente'): boolean {
    return fijoPagadoEn(g, fechaDeQuincena(cual)) || (this.esAMeses(g) && this.planCubiertoPorAbono(g));
  }

  /** Etiqueta del fijo en la lista cuando ya tiene un gasto ligado. */
  etiquetaPagado(g: GastoMensual): string | null {
    const hoy = new Date();
    if (fijoPagadoEn(g, hoy)) return g.diaPago != null ? 'Pagado este mes' : 'Pagado esta quincena';
    if (g.diaPago != null && fijoPagadoEn(g, proximaFechaDia(Number(g.diaPago), hoy))) {
      return 'Próximo ya pagado';
    }
    return null;
  }

  /** Lo que toca pagar de un fijo: completo si tiene día, la mitad si es quincenal. */
  porPagarFijo(g: GastoMensual): number {
    return g.diaPago != null ? Number(g.monto) || 0 : this.quincenaDe(g.monto);
  }

  /**
   * Perfiles con flujo completo (saldo de cada cuenta): la cuota de un plan ligado a Deudas
   * ya va en el pago de la cuenta, así que no se suma otra vez.
   */
  ligadoYaIncluido(g: GastoMensual): boolean {
    return !this.usaSoloComprasNuevas && this.ligadoADeudas(g);
  }

  etiquetaCompromiso(g: GastoMensual): string {
    const base = this.esAMeses(g) ? 'A meses' : 'Fijo';
    const dia = g.diaPago != null ? Number(g.diaPago) : null;
    if (dia != null && dia >= 1 && dia <= 31) return `${base} · mensual, día ${dia}`;
    return `${base} · cada quincena (mitad)`;
  }

  parseDiaPago(v: string): number | null {
    const n = Number(String(v || '').replace(/\D/g, ''));
    if (!Number.isFinite(n) || n < 1 || n > 31) return null;
    return n;
  }

  /** Vista previa: meses ≈ falta ÷ cuota. */
  get previewMeses(): number | null {
    if (!this.form.aMeses) return null;
    const cuota = parseDinero(this.form.monto);
    const falta = parseDinero(this.form.falta);
    if (!cuota || cuota <= 0 || !falta || falta <= 0) return null;
    return Math.max(2, Math.ceil(falta / cuota));
  }

  quincenaDe(monto: number | string): number {
    return Math.round((Number(monto) / 2) * 100) / 100;
  }

  esAMeses(g: GastoMensual): boolean {
    return !!(g.aMeses || (g.mesesTotales != null && g.mesesTotales > 1));
  }

  restanteDe(g: GastoMensual): number {
    if (g.montoRestante != null) return Number(g.montoRestante);
    const rest = Number(g.mesesRestantes) || 0;
    return Math.round(Number(g.monto) * rest * 100) / 100;
  }

  /** Cuota del mes actual (última puede diferir por centavos). */
  cuotaDe(g: GastoMensual): number {
    if (g.montoCuotaActual != null) return Number(g.montoCuotaActual);
    return Number(g.monto) || 0;
  }

  mesesPagados(g: GastoMensual): number {
    const tot = Number(g.mesesTotales) || 0;
    const rest = Number(g.mesesRestantes) || 0;
    return Math.max(0, tot - rest);
  }

  etiquetaMeses(g: GastoMensual): string {
    const tot = Number(g.mesesTotales) || 0;
    const rest = Number(g.mesesRestantes) || 0;
    const pag = this.mesesPagados(g);
    if (rest <= 0) return `Cerrado · era a ${tot} meses`;
    if (pag <= 0) return `≈ ${rest} meses · cuota / mes`;
    return `Restan ≈ ${rest} de ${tot} · ya ${pag}`;
  }

  etiquetaTipoCorto(tipo?: string): string {
    switch ((tipo || '').toUpperCase()) {
      case 'TDC': return 'TDC';
      case 'TIENDA': return 'Tienda';
      case 'PRESTAMO': return 'Préstamo';
      case 'TERRENO': return 'Terreno';
      default: return tipo || '';
    }
  }

  cargar(): void {
    this.api.mensuales().subscribe({
      next: (r) => {
        this.items = r;
        this.recalcularFilas();
      },
      error: (e) => (this.error = e?.error?.error || 'Error al cargar'),
    });
  }

  private cargarCuentas(): void {
    this.api.cuentas().subscribe({
      next: (r) => {
        this.cuentas = r;
        this.cargarComprasUnicas();
      },
      error: () => {
        this.cuentas = [];
        this.comprasUnicas = { esta: [], siguiente: [], despues: [] };
        this.recalcularFilas();
      },
    });
  }

  /**
   * Compras TDC de contado (no a meses): el pago único cae en la quincena
   * del vencimiento según corte / día de pago de la tarjeta.
   * Carlos: solo desde CALENDARIO_COMPRAS_DESDE. Otros: no listan aquí (usan saldo).
   */
  private cargarComprasUnicas(): void {
    if (!this.usaSoloComprasNuevas) {
      this.comprasUnicas = { esta: [], siguiente: [], despues: [] };
      this.cargarOrigenesDePlanes();
      return;
    }
    const porId = new Map(this.cuentas.map((c) => [c.id!, c]));
    this.api.gastos(CALENDARIO_COMPRAS_DESDE).subscribe({
      next: (gastos) => {
        this.gastosTdc = gastos;
        const esta: CompraUnicaFila[] = [];
        const siguiente: CompraUnicaFila[] = [];
        const despues: CompraUnicaFila[] = [];
        for (const g of gastos) {
          if ((g.formaPago || '').toUpperCase() !== 'TARJETA') continue;
          if (g.meses != null && Number(g.meses) > 1) continue; // a meses → cuota en compromisos
          const id = g.cuentaId ?? g.cuenta?.id;
          if (id == null) continue;
          const cuenta = porId.get(id) || g.cuenta;
          if (!cuenta) continue;
          const cal = calendarioCompraTdc(cuenta, g.fecha, { movimientoId: g.movimientoId ?? null });
          if (!cal) continue;
          const fila: CompraUnicaFila = {
            id: g.id,
            motivo: g.motivo || g.categoria || 'Compra TDC',
            cuentaNombre: cuenta.nombre || 'TDC',
            monto: Number(g.monto) || 0,
            etiqueta: `Pago único · ${cuenta.nombre} · ${cal.etiquetaPagoCorta}`,
            fechaPagoCorta: cal.etiquetaPagoCorta,
            fechaPago: cal.fechaPago,
            cuentaId: cuenta.id,
            fechaCompra: (g.fecha || '').slice(0, 10),
          };
          if (cal.quincenaPago === 'esta') esta.push(fila);
          else if (cal.quincenaPago === 'siguiente') siguiente.push(fila);
          else despues.push(fila);
        }
        this.marcarCubiertas([...esta, ...siguiente, ...despues]);
        this.comprasUnicas = { esta, siguiente, despues };
        this.recalcularFilas();
      },
      error: () => {
        this.gastosTdc = [];
        this.comprasUnicas = { esta: [], siguiente: [], despues: [] };
        this.recalcularFilas();
      },
    });
  }

  /** Compras que originaron planes a meses: dicen a qué tarjeta se le abona. */
  private cargarOrigenesDePlanes(): void {
    this.api.gastos().subscribe({
      next: (gastos) => {
        this.gastosTdc = gastos;
        this.recalcularFilas();
      },
      error: () => {
        this.gastosTdc = [];
        this.recalcularFilas();
      },
    });
  }

  /** Marca las compras que ya cubriste con abonos a la tarjeta (ciclo que se paga ahora). */
  private marcarCubiertas(filas: CompraUnicaFila[]): void {
    const abonado = new Map<number, number>();
    const pagoCicloPorCuenta = new Map<number, Date>();
    const cicloCubiertoPorCuenta = new Set<number>();
    for (const c of this.cuentas) {
      if (c.id == null) continue;
      if (Number(c.abonadoAlCorte) > 0) abonado.set(c.id, Number(c.abonadoAlCorte));
      const pagoCiclo = fechaPagoCicloAPagar(c);
      if (pagoCiclo) pagoCicloPorCuenta.set(c.id, pagoCiclo);
      if (cuentaPagoCubierto(c)) cicloCubiertoPorCuenta.add(c.id);
    }
    const refs: CompraPagoRef[] = [];
    const idx: number[] = [];
    filas.forEach((f, i) => {
      if (f.cuentaId == null || !f.fechaPago || !f.fechaCompra) return;
      refs.push({ cuentaId: f.cuentaId, fechaCompra: f.fechaCompra, fechaPago: f.fechaPago, monto: f.monto });
      idx.push(i);
    });
    const cubiertos = indicesComprasCubiertas(refs, abonado, { pagoCicloPorCuenta, cicloCubiertoPorCuenta });
    cubiertos.forEach((k) => (filas[idx[k]].cubierto = true));
  }

  /**
   * Arma las filas de «Pagos programados» (una sola lista por quincena, ordenada por fecha)
   * y las que vencen en los próximos 3 días.
   */
  private recalcularFilas(): void {
    const hoy = new Date();
    const construir = (cual: 'esta' | 'siguiente'): FilaPago[] => {
      const out: FilaPago[] = [];
      for (const c of this.compromisosEnQuincena(cual)) {
        const dia = c.g.diaPago != null ? Number(c.g.diaPago) : null;
        let fecha: Date | null = null;
        if (dia != null && Number.isFinite(dia) && dia >= 1 && dia <= 31) {
          fecha = cual === 'esta' ? fechaConDia(hoy.getFullYear(), hoy.getMonth(), dia) : proximaFechaDia(dia, hoy);
        }
        const cubierto = this.saldado(c.g, cual);
        const sePaga = !this.esAMeses(c.g) && c.g.id != null;
        out.push({
          clave: `m${c.g.id}`,
          titulo: c.g.motivo,
          sub: this.ligadoADeudas(c.g) ? `${c.etiqueta} · ligado a Deudas` : c.etiqueta,
          monto: c.monto,
          fecha,
          chip: cubierto ? { texto: 'Cubierto', nivel: 'cubierto' } : chipPago(fecha, hoy),
          link: sePaga ? ['/gastos'] : null,
          params: sePaga ? { fijo: c.g.id! } : undefined,
          cubierto,
        });
      }
      this.comprasUnicas[cual].forEach((c, i) => {
        const fecha = c.fechaPago ?? null;
        out.push({
          clave: `u${c.id ?? i}`,
          titulo: c.motivo,
          sub: c.etiqueta,
          monto: c.monto,
          fecha,
          chip: c.cubierto ? { texto: 'Cubierto', nivel: 'cubierto' } : chipPago(fecha, hoy),
          link: null,
          cubierto: c.cubierto,
        });
      });
      for (const p of this.pagosProgramados[cual]) {
        const monto = this.montoPagoCuenta(p);
        const cubierto = cuentaPagoCubierto(p.cuenta) || monto <= 0.005;
        out.push({
          clave: `c${p.cuenta.id}-${p.fechaPago.getTime()}`,
          titulo: p.cuenta.nombre,
          sub: `${this.etiquetaTipoCorto(p.cuenta.tipo)} · ${p.etiquetaPagoCorta}${p.factorMonto && p.factorMonto < 1 ? ' · quincenal (mitad)' : ''}`,
          monto,
          fecha: p.fechaPago,
          chip: cubierto ? { texto: 'Cubierto', nivel: 'cubierto' } : chipPago(p.fechaPago, hoy),
          link: ['/cuentas', p.cuenta.id!],
          cubierto,
        });
      }
      const t = (f: FilaPago) => (f.fecha ? f.fecha.getTime() : Number.MAX_SAFE_INTEGER);
      // Lo ya pagado o cubierto no se lista: solo lo que falta.
      return out.filter((f) => !f.cubierto).sort((a, b) => t(a) - t(b));
    };
    this.atrasadasFilas = this.fijos.flatMap((g) => {
      const fecha = vencimientoAtrasado(g, hoy);
      if (!fecha || g.id == null) return [];
      return [{
        clave: `a${g.id}`,
        titulo: g.motivo,
        sub: 'Fijo sin pagar',
        monto: Number(g.monto) || 0,
        fecha,
        chip: chipPago(fecha, hoy),
        link: ['/gastos'],
        params: { fijo: g.id },
      }];
    });
    this.filasEsta = construir('esta');
    this.filasSiguiente = construir('siguiente');
    const t = (f: FilaPago) => (f.fecha ? f.fecha.getTime() : Number.MAX_SAFE_INTEGER);
    this.venceProntoFilas = [...this.filasEsta, ...this.filasSiguiente]
      .filter((f) => !f.cubierto && venceProntoEn(f.fecha, 3, hoy))
      .sort((a, b) => t(a) - t(b));
    this.cdr.markForCheck();
  }

  soloMonto(ev: KeyboardEvent): void {
    soloMontoKey(ev);
  }

  alEscribirMonto(v: string): void {
    this.form.monto = formatDineroInput(v);
    this.refrescarFormOk();
  }

  alEscribirFalta(v: string): void {
    this.form.falta = formatDineroInput(v);
    this.refrescarFormOk();
  }

  editar(g: GastoMensual): void {
    if (!g.id) return;
    this.editandoId = g.id;
    if (this.esMovil) this.altaAbierta = true;
    this.form = {
      motivo: g.motivo || '',
      monto: formatDineroInput(String(g.monto ?? '')),
      aMeses: this.esAMeses(g),
      falta: this.esAMeses(g)
        ? formatDineroInput(String(this.restanteDe(g)))
        : '',
      diaPago: g.diaPago != null ? String(g.diaPago) : '',
      frecuencia: g.diaPago != null ? 'mensual' : 'quincenal',
    };
    this.error = '';
    this.ok = '';
    this.refrescarFormOk();
    this.cdr.markForCheck();
    queueMicrotask(() => {
      document.querySelector<HTMLElement>('form.alta')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  cancelarEdicion(): void {
    this.editandoId = null;
    this.form = { motivo: '', monto: '', aMeses: false, falta: '', diaPago: '', frecuencia: 'quincenal' };
    this.error = '';
    if (this.esMovil) this.altaAbierta = false;
    this.refrescarFormOk();
    this.cdr.markForCheck();
  }

  get puedeGuardar(): boolean {
    return this.formOk;
  }

  refrescarFormOk(): void {
    if (!this.form.motivo?.trim()) {
      this.formOk = false;
      return;
    }
    const cuota = parseDinero(this.form.monto);
    if (!cuota || cuota <= 0) {
      this.formOk = false;
      return;
    }
    if (this.form.aMeses) {
      const falta = parseDinero(this.form.falta);
      if (!falta || falta <= 0) {
        this.formOk = false;
        return;
      }
    }
    if (this.form.frecuencia === 'mensual') {
      const d = this.parseDiaPago((this.form.diaPago || '').trim());
      if (d == null) {
        this.formOk = false;
        return;
      }
    }
    this.formOk = true;
  }

  guardar(): void {
    this.refrescarFormOk();
    if (!this.formOk || this.guardando) return;
    const cuota = parseDinero(this.form.monto);
    if (!cuota || cuota <= 0) {
      this.error = 'El monto debe ser mayor a cero';
      return;
    }

    let diaPago: number | null = null;
    if (this.form.frecuencia === 'mensual') {
      diaPago = this.parseDiaPago(this.form.diaPago.trim());
      if (diaPago == null) {
        this.error = 'Si se paga una vez al mes, indica el día de pago (1 a 31)';
        return;
      }
    }

    let body: GastoMensual = {
      motivo: this.form.motivo.trim(),
      monto: cuota,
      diaPago,
    };

    if (this.form.aMeses) {
      const falta = parseDinero(this.form.falta);
      if (!falta || falta <= 0) {
        this.error = 'Captura cuánto te falta por pagar del plan';
        return;
      }
      const meses = Math.max(2, Math.ceil(falta / cuota));
      if (meses > 120) {
        this.error = 'Con esa cuota tardarías más de 120 meses; sube la cuota o revisa el monto';
        return;
      }
      body = {
        ...body,
        mesesTotales: meses,
        mesesRestantes: meses,
        montoTotal: falta,
      };
    }

    this.error = '';
    this.ok = '';
    this.guardando = true;
    const fueAMeses = !!body.mesesTotales;
    const req = this.editandoId != null
      ? this.api.actualizarMensual(this.editandoId, { ...body, id: this.editandoId })
      : this.api.crearMensual(body);

    req.subscribe({
      next: () => {
        this.guardando = false;
        this.cancelarEdicion();
        this.ok = fueAMeses
          ? 'Plan guardado · no suma deuda extra (la deuda vive en Deudas)'
          : 'Gasto fijo agregado';
        this.cargar();
        this.cdr.markForCheck();
      },
      error: (e) => {
        this.guardando = false;
        this.error = e?.error?.error || 'No se pudo guardar';
        this.cdr.markForCheck();
      },
    });
  }

  async marcarCuota(g: GastoMensual): Promise<void> {
    if (!g.id) return;
    const rest = Number(g.mesesRestantes) || 0;
    const ok = await this.confirmDlg.ask(
      rest <= 1
        ? `¿Marcar la última cuota de “${g.motivo}”? Se cerrará el plan.`
        : `¿Marcar 1 cuota pagada de “${g.motivo}”? Quedarían ≈ ${rest - 1} meses.`,
      { titulo: 'Cuota a meses', confirmarTexto: 'Marcar' },
    );
    if (!ok) return;
    this.error = '';
    this.api.marcarCuotaMensual(g.id).subscribe({
      next: (r) => {
        this.ok = r.activo === false
          ? `Plan cerrado: ${g.motivo}`
          : `Cuota marcada. Restan ≈ ${r.mesesRestantes} meses`;
        this.cargar();
      },
      error: (e) => (this.error = e?.error?.error || 'No se pudo marcar la cuota'),
    });
  }

  async eliminar(id?: number): Promise<void> {
    if (!id) return;
    const ok = await this.confirmDlg.ask('¿Quitar este gasto mensual?');
    if (!ok) return;
    this.api.eliminarMensual(id).subscribe({ next: () => this.cargar() });
  }
}
