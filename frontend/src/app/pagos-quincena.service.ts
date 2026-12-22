import { Injectable, inject } from '@angular/core';
import { Observable, forkJoin, map, of } from 'rxjs';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { Cuenta, Gasto, GastoMensual } from './modelos';
import { calendarioCompraTdc, fechaPagoCicloAPagar, montoPagoCalendario, pagosPorQuincena, proximaFechaDia } from './tdc-calendario.util';
import { ChipPago, CompraPagoRef, chipPago, cuentaPagoCubierto, fechaDeQuincena, fijoPagadoEn, indicesComprasCubiertas, vencimientoAtrasado, venceProntoEn } from './pagos-urgencia.util';

/** Perfiles que solo contemplan compras TDC nuevas (no deuda histórica). */
const CALENDARIO_SOLO_COMPRAS_NUEVAS = new Set(['carlos']);
const CALENDARIO_COMPRAS_DESDE = '2026-09-10';

export interface TotalesQuincena {
  esta: number;
  siguiente: number;
}

/** Pago que vence hoy o en los próximos días (recordatorio). */
export interface ProximoPago {
  titulo: string;
  sub: string;
  monto: number;
  fecha: Date;
  chip: ChipPago;
  link: (string | number)[] | null;
  /** Parámetros del enlace (fijo que se va a pagar). */
  params?: { fijo: number };
}

export interface PanelPagos {
  totales: TotalesQuincena;
  proximos: ProximoPago[];
  /** Fijos vencidos sin pagar. */
  atrasados: ProximoPago[];
}

@Injectable({ providedIn: 'root' })
export class PagosQuincenaService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  usaSoloComprasNuevas(): boolean {
    const u = (this.auth.usuario || '').trim().toLowerCase();
    return !!u && CALENDARIO_SOLO_COMPRAS_NUEVAS.has(u);
  }

  /** Totales a pagar esta quincena / la otra (misma lógica que Mensuales). */
  cargarTotales(): Observable<TotalesQuincena> {
    const soloNuevas = this.usaSoloComprasNuevas();
    return forkJoin({
      mensuales: this.api.mensuales(),
      cuentas: this.api.cuentas(),
      gastos: soloNuevas ? this.api.gastos(CALENDARIO_COMPRAS_DESDE) : of([] as Gasto[]),
    }).pipe(
      map(({ mensuales, cuentas, gastos }) =>
        this.calcular(mensuales, cuentas, gastos, soloNuevas),
      ),
    );
  }

  /** Totales de la quincena + pagos que vencen en los próximos dentroDe días (una sola carga). */
  cargarPanel(dentroDe = 3): Observable<PanelPagos> {
    const soloNuevas = this.usaSoloComprasNuevas();
    return forkJoin({
      mensuales: this.api.mensuales(),
      cuentas: this.api.cuentas(),
      gastos: soloNuevas ? this.api.gastos(CALENDARIO_COMPRAS_DESDE) : of([] as Gasto[]),
    }).pipe(
      map(({ mensuales, cuentas, gastos }) => ({
        totales: this.calcular(mensuales, cuentas, gastos, soloNuevas),
        proximos: this.calcularProximos(mensuales, cuentas, gastos, soloNuevas, dentroDe),
        atrasados: this.calcularAtrasados(mensuales),
      })),
    );
  }

  /** Fijos con día de pago que ya vencieron y no tienen gasto ligado. */
  private calcularAtrasados(mensuales: GastoMensual[]): ProximoPago[] {
    const hoy = new Date();
    const out: ProximoPago[] = [];
    for (const g of mensuales) {
      if (g.activo === false || g.aMeses || g.id == null) continue;
      const fecha = vencimientoAtrasado(g, hoy);
      const chip = fecha ? chipPago(fecha, hoy) : null;
      if (!fecha || !chip) continue;
      out.push({
        titulo: g.motivo,
        sub: 'Fijo sin pagar',
        monto: Number(g.monto) || 0,
        fecha,
        chip,
        link: ['/gastos'],
        params: { fijo: g.id },
      });
    }
    return out.sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
  }

  private calcularProximos(
    mensuales: GastoMensual[],
    cuentas: Cuenta[],
    gastos: Gasto[],
    soloComprasNuevas: boolean,
    dentroDe: number,
  ): ProximoPago[] {
    const hoy = new Date();
    const out: ProximoPago[] = [];
    const agregar = (
      titulo: string,
      sub: string,
      monto: number,
      fecha: Date,
      link: (string | number)[] | null,
    ): void => {
      if (!venceProntoEn(fecha, dentroDe, hoy)) return;
      const chip = chipPago(fecha, hoy);
      if (chip) out.push({ titulo, sub, monto, fecha, chip, link });
    };

    for (const g of mensuales) {
      if (g.activo === false) continue;
      if (!soloComprasNuevas && this.ligadoADeudas(g)) continue; // ya va en el pago de su cuenta
      const dia = g.diaPago != null ? Number(g.diaPago) : null;
      if (dia == null || !Number.isFinite(dia) || dia < 1 || dia > 31) continue;
      const aMeses = !!(g.aMeses || (g.mesesTotales != null && g.mesesTotales > 1));
      const monto = Number(aMeses ? (g.montoCuotaActual ?? g.monto) : g.monto) || 0;
      if (monto <= 0) continue;
      if (aMeses && this.planCubiertoPorAbono(g, cuentas, gastos)) continue;
      const fecha = proximaFechaDia(dia, hoy);
      if (fijoPagadoEn(g, fecha)) continue; // ya se pagó con un gasto ligado
      agregar(g.motivo, aMeses ? 'A meses' : 'Fijo', monto, fecha, null);
    }

    if (soloComprasNuevas) {
      for (const c of this.comprasUnicas(cuentas, gastos)) {
        if (c.cubierto) continue;
        agregar(c.titulo, `Pago único · ${c.cuentaNombre}`, c.monto, c.fechaPago, null);
      }
    } else {
      const pagos = pagosPorQuincena(cuentas, hoy);
      for (const p of [...pagos.esta, ...pagos.siguiente, ...pagos.despues]) {
        if (cuentaPagoCubierto(p.cuenta)) continue;
        const monto = montoPagoCalendario(p);
        if (monto <= 0.005) continue; // ya cubierto
        agregar(p.cuenta.nombre, p.cuenta.tipo || '', monto, p.fechaPago, ['/cuentas', p.cuenta.id!]);
      }
    }

    return out.sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
  }

  private calcular(
    mensuales: GastoMensual[],
    cuentas: Cuenta[],
    gastos: Gasto[],
    soloComprasNuevas: boolean,
  ): TotalesQuincena {
    let esta = 0;
    let siguiente = 0;

    for (const g of mensuales) {
      if (g.activo === false) continue;
      if (!soloComprasNuevas && this.ligadoADeudas(g)) continue; // ya va en el pago de su cuenta
      if (g.aMeses && this.planCubiertoPorAbono(g, cuentas, gastos)) continue;
      if (!fijoPagadoEn(g, fechaDeQuincena('esta'))) {
        esta += this.montoCompromisoEnQuincena(g, 'esta');
      }
      if (!fijoPagadoEn(g, fechaDeQuincena('siguiente'))) {
        siguiente += this.montoCompromisoEnQuincena(g, 'siguiente');
      }
    }

    if (soloComprasNuevas) {
      for (const c of this.comprasUnicas(cuentas, gastos)) {
        if (c.cubierto) continue;
        if (c.quincena === 'esta') esta += c.monto;
        else if (c.quincena === 'siguiente') siguiente += c.monto;
      }
    } else {
      const pagos = pagosPorQuincena(cuentas);
      for (const p of pagos.esta) if (!cuentaPagoCubierto(p.cuenta)) esta += montoPagoCalendario(p);
      for (const p of pagos.siguiente) if (!cuentaPagoCubierto(p.cuenta)) siguiente += montoPagoCalendario(p);
    }

    return {
      esta: Math.round(esta * 100) / 100,
      siguiente: Math.round(siguiente * 100) / 100,
    };
  }

  /** Plan a meses que nació de una TDC o de un préstamo (vive en Deudas). */
  private ligadoADeudas(g: GastoMensual): boolean {
    return g.gastoOrigenId != null || g.cuentaOrigenId != null;
  }

  /** El abono de la cuenta ligada ya cubrió la cuota de este ciclo. */
  private planCubiertoPorAbono(g: GastoMensual, cuentas: Cuenta[], gastos: Gasto[]): boolean {
    let cuentaId = g.cuentaOrigenId ?? null;
    if (cuentaId == null && g.gastoOrigenId != null) {
      const origen = gastos.find((x) => x.id === g.gastoOrigenId);
      cuentaId = origen?.cuentaId ?? origen?.cuenta?.id ?? null;
    }
    if (cuentaId == null) return false;
    const cuenta = cuentas.find((c) => c.id === cuentaId);
    return !!cuenta && cuentaPagoCubierto(cuenta);
  }

  /**
   * Compras TDC de contado (no a meses) con su pago único.
   * cubierto = ya abonaste a la tarjeta lo suficiente para ese ciclo.
   */
  private comprasUnicas(
    cuentas: Cuenta[],
    gastos: Gasto[],
  ): {
    titulo: string;
    cuentaNombre: string;
    monto: number;
    fechaPago: Date;
    quincena: 'esta' | 'siguiente' | 'despues';
    cubierto: boolean;
  }[] {
    const porId = new Map(cuentas.filter((c) => c.id != null).map((c) => [c.id!, c]));
    const filas: {
      titulo: string;
      cuentaNombre: string;
      monto: number;
      fechaPago: Date;
      quincena: 'esta' | 'siguiente' | 'despues';
      cubierto: boolean;
    }[] = [];
    const refs: CompraPagoRef[] = [];
    for (const g of gastos) {
      if ((g.formaPago || '').toUpperCase() !== 'TARJETA') continue;
      if (g.meses != null && Number(g.meses) > 1) continue;
      const id = g.cuentaId ?? g.cuenta?.id;
      if (id == null) continue;
      const cuenta = porId.get(id) || g.cuenta;
      if (!cuenta) continue;
      const cal = calendarioCompraTdc(cuenta, g.fecha, { movimientoId: g.movimientoId ?? null });
      if (!cal) continue;
      const monto = Number(g.monto) || 0;
      filas.push({
        titulo: g.motivo || g.categoria || 'Compra TDC',
        cuentaNombre: cuenta.nombre || 'TDC',
        monto,
        fechaPago: cal.fechaPago,
        quincena: cal.quincenaPago,
        cubierto: false,
      });
      refs.push({ cuentaId: id, fechaCompra: (g.fecha || '').slice(0, 10), fechaPago: cal.fechaPago, monto });
    }
    const abonado = new Map<number, number>();
    const pagoCicloPorCuenta = new Map<number, Date>();
    const cicloCubiertoPorCuenta = new Set<number>();
    for (const c of cuentas) {
      if (c.id == null) continue;
      if (Number(c.abonadoAlCorte) > 0) abonado.set(c.id, Number(c.abonadoAlCorte));
      const pagoCiclo = fechaPagoCicloAPagar(c);
      if (pagoCiclo) pagoCicloPorCuenta.set(c.id, pagoCiclo);
      if (cuentaPagoCubierto(c)) cicloCubiertoPorCuenta.add(c.id);
    }
    indicesComprasCubiertas(refs, abonado, { pagoCicloPorCuenta, cicloCubiertoPorCuenta })
      .forEach((i) => (filas[i].cubierto = true));
    return filas;
  }

  private quincenaActual(): 1 | 2 {
    return new Date().getDate() <= 15 ? 1 : 2;
  }

  private montoCompromisoEnQuincena(g: GastoMensual, cual: 'esta' | 'siguiente'): number {
    const aMeses = !!(g.aMeses || (g.mesesTotales != null && g.mesesTotales > 1));
    const monto = Number(aMeses ? (g.montoCuotaActual ?? g.monto) : g.monto) || 0;
    if (monto <= 0) return 0;
    const dia = g.diaPago != null ? Number(g.diaPago) : null;
    if (dia == null || !Number.isFinite(dia) || dia < 1 || dia > 31) {
      return Math.round((monto / 2) * 100) / 100;
    }
    const qItem: 1 | 2 = dia <= 15 ? 1 : 2;
    const esEsta = qItem === this.quincenaActual();
    if (cual === 'esta') return esEsta ? monto : 0;
    return esEsta ? 0 : monto;
  }
}
