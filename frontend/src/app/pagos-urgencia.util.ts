import { fechaConDia, formatoFechaCortaEs } from './tdc-calendario.util';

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

function claveDia(d: Date): number {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

export interface CubrirComprasOpts {
  hoy?: Date;
  /** Pago del corte que se cubre ahora, por cuenta. */
  pagoCicloPorCuenta?: Map<number, Date>;
  /** Cuentas cuyo estado de cuenta de este ciclo ya quedó en 0. */
  cicloCubiertoPorCuenta?: Set<number>;
}

/**
 * Reparte los abonos que ya hiciste a cada tarjeta (ciclo que se paga ahora) entre sus compras
 * de contado, de la más antigua a la más nueva. Devuelve los índices que quedan cubiertos.
 * No usa ciclos anteriores: el abono de este corte no se gasta en compras ya pagadas meses atrás.
 */
export function indicesComprasCubiertas(
  compras: CompraPagoRef[],
  abonadoPorCuenta: Map<number, number>,
  opts?: CubrirComprasOpts,
): Set<number> {
  const out = new Set<number>();
  const porCuenta = new Map<number, number[]>();
  compras.forEach((c, i) => {
    const l = porCuenta.get(c.cuentaId);
    if (l) l.push(i);
    else porCuenta.set(c.cuentaId, [i]);
  });
  const hoy = opts?.hoy ?? new Date();
  for (const [cuentaId, idxs] of porCuenta) {
    const pagoCiclo = opts?.pagoCicloPorCuenta?.get(cuentaId);
    const claveCiclo = pagoCiclo
      ? claveDia(pagoCiclo)
      : clavePagoCicloVigente(idxs.map((i) => compras[i].fechaPago), hoy);
    if (claveCiclo == null) continue;
    const ciclo = idxs
      .filter((i) => claveDia(compras[i].fechaPago) === claveCiclo)
      .sort((a, b) => compras[a].fechaCompra.localeCompare(compras[b].fechaCompra) || a - b);
    if (opts?.cicloCubiertoPorCuenta?.has(cuentaId)) {
      ciclo.forEach((i) => out.add(i));
      continue;
    }
    let restante = abonadoPorCuenta.get(cuentaId) ?? 0;
    if (!(restante > 0.005)) continue;
    for (const i of ciclo) {
      if (restante + 0.005 < compras[i].monto) break;
      out.add(i);
      restante -= compras[i].monto;
    }
  }
  return out;
}

/** Si el pago de este ciclo ya pasó y no hay fecha de cuenta, usa el más reciente; si no, el próximo. */
function clavePagoCicloVigente(fechas: Date[], hoy: Date): number | null {
  if (!fechas.length) return null;
  const h = claveDia(hoy);
  const claves = [...new Set(fechas.map(claveDia))].sort((a, b) => a - b);
  const futuros = claves.filter((k) => k >= h);
  if (futuros.length) return futuros[0];
  return claves[claves.length - 1];
}

/** Fecha de referencia de «esta» quincena (hoy) o de la siguiente. */
export function fechaDeQuincena(cual: 'esta' | 'siguiente', hoy: Date = new Date()): Date {
  if (cual === 'esta') return hoy;
  return hoy.getDate() <= 15
    ? new Date(hoy.getFullYear(), hoy.getMonth(), 16)
    : new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1);
}

/**
 * true si un gasto ligado ya pagó el periodo de `fecha`: el mes si el fijo tiene
 * día de pago, o la quincena si no lo tiene.
 */
export function fijoPagadoEn(
  g: { diaPago?: number | null; periodosPagados?: string[] },
  fecha: Date,
): boolean {
  const mes = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
  const clave = g.diaPago != null ? mes : `${mes}-Q${fecha.getDate() <= 15 ? 1 : 2}`;
  return !!g.periodosPagados?.includes(clave);
}

/**
 * Vencimiento ya pasado de un fijo que sigue sin gasto ligado; null si va al corriente.
 * Sigue la misma regla que el servidor (PeriodoFijo): solo avisa mientras un pago
 * hecho hoy todavía cuente para ese vencimiento.
 */
export function vencimientoAtrasado(
  g: { diaPago?: number | null; periodosPagados?: string[] },
  hoy: Date = new Date(),
): Date | null {
  const dia = g.diaPago != null ? Number(g.diaPago) : 0;
  if (!(dia >= 1 && dia <= 31)) return null;
  const anio = hoy.getFullYear();
  const mes = hoy.getMonth();
  // A 10 días o menos del siguiente, el pago ya cuenta como adelanto.
  if (diasDesdeHoy(fechaConDia(anio, mes + 1, dia), hoy) <= 10) return null;
  const delMes = fechaConDia(anio, mes, dia);
  const faltan = diasDesdeHoy(delMes, hoy);
  // Si el de este mes está a más de 20 días, se revisa el del mes anterior.
  const vencido = faltan > 20 ? fechaConDia(anio, mes - 1, dia) : delMes;
  if (diasDesdeHoy(vencido, hoy) >= 0 || fijoPagadoEn(g, vencido)) return null;
  return vencido;
}
