import { formatoFechaCortaEs } from './tdc-calendario.util';

/** Qué tan cerca está un pago (para colorear la etiqueta). */
export type NivelPago = 'hoy' | 'urgente' | 'pronto' | 'normal' | 'pasado' | 'cubierto';

export interface ChipPago {
  texto: string;
  nivel: NivelPago;
}

/** Días de calendario entre hoy y `fecha` (negativo = ya pasó). */
export function diasDesdeHoy(fecha: Date, hoy: Date = new Date()): number {
  const a = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()).getTime();
  const b = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()).getTime();
  return Math.round((a - b) / 86_400_000);
}

/** Etiqueta corta según los días que faltan: «Hoy», «Mañana», «En 3 días · 5 dic», «Pasó el 2 dic». */
export function chipPago(fecha: Date | null, hoy: Date = new Date()): ChipPago | null {
  if (!fecha) return null;
  const dias = diasDesdeHoy(fecha, hoy);
  const corta = formatoFechaCortaEs(fecha);
  if (dias < 0) return { texto: `Pasó el ${corta}`, nivel: 'pasado' };
  if (dias === 0) return { texto: 'Hoy', nivel: 'hoy' };
  if (dias === 1) return { texto: 'Mañana', nivel: 'urgente' };
  if (dias <= 3) return { texto: `En ${dias} días · ${corta}`, nivel: 'pronto' };
  return { texto: `En ${dias} días · ${corta}`, nivel: 'normal' };
}

/** true si vence hoy o en los próximos `dentroDe` días (incluye hoy). */
export function venceProntoEn(fecha: Date | null, dentroDe = 3, hoy: Date = new Date()): boolean {
  if (!fecha) return false;
  const d = diasDesdeHoy(fecha, hoy);
  return d >= 0 && d <= dentroDe;
}

/**
 * Ya cubriste el pago de este ciclo: TDC sin saldo al corte, u otra deuda
 * con abono desde el vencimiento anterior.
 */
export function cuentaPagoCubierto(c: {
  tipo?: string;
  saldoActual?: number;
  saldoAlCorte?: number | null;
  abonadoAlCorte?: number | null;
}): boolean {
  const tipo = (c.tipo || '').toUpperCase();
  if (tipo === 'TDC' && c.saldoAlCorte != null) {
    return !(Number(c.saldoAlCorte) > 0.005);
  }
  if (Number(c.abonadoAlCorte) > 0.005) return true;
  return !(Number(c.saldoActual) > 0.005);
}

/** Compra TDC de contado cuyo pago único cae en un ciclo de la tarjeta. */
export interface CompraPagoRef {
  cuentaId: number;
  /** yyyy-MM-dd de la compra. */
  fechaCompra: string;
  fechaPago: Date;
  monto: number;
}

/**
 * Reparte los abonos que ya hiciste a cada tarjeta (ciclo que se paga ahora) entre sus compras
 * de contado, de la más antigua a la más nueva. Devuelve los índices que quedan cubiertos.
 * Solo cuenta el pago más próximo de cada tarjeta; las compras de ciclos posteriores no se cubren.
 */
export function indicesComprasCubiertas(
  compras: CompraPagoRef[],
  abonadoPorCuenta: Map<number, number>,
): Set<number> {
  const out = new Set<number>();
  const porCuenta = new Map<number, number[]>();
  compras.forEach((c, i) => {
    const l = porCuenta.get(c.cuentaId);
    if (l) l.push(i);
    else porCuenta.set(c.cuentaId, [i]);
  });
  for (const [cuentaId, idxs] of porCuenta) {
    let restante = abonadoPorCuenta.get(cuentaId) ?? 0;
    if (!(restante > 0.005)) continue;
    const primerPago = Math.min(...idxs.map((i) => compras[i].fechaPago.getTime()));
    const ciclo = idxs
      .filter((i) => compras[i].fechaPago.getTime() === primerPago)
      .sort((a, b) => compras[a].fechaCompra.localeCompare(compras[b].fechaCompra) || a - b);
    for (const i of ciclo) {
      if (restante + 0.005 < compras[i].monto) break;
      out.add(i);
      restante -= compras[i].monto;
    }
  }
  return out;
}