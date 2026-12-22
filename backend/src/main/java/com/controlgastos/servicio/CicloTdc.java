package com.controlgastos.servicio;

import com.controlgastos.modelo.Cuenta;

import java.time.LocalDate;
import java.time.YearMonth;

/**
 * Ciclo de corte TDC: día oficial del mes, o corte real si el usuario marcó
 * que el banco ya cortó (antes del día, o a cierta hora).
 */
public final class CicloTdc {

    private CicloTdc() {}

    public static boolean esTdc(Cuenta c) {
        return c != null && c.getTipo() != null && "TDC".equalsIgnoreCase(c.getTipo().trim());
    }

    /**
     * Corte real vigente: ya ocurrió y el siguiente corte oficial de ese ciclo
     * todavía no llega (p. ej. marcó el 15, corte oficial 16 → vale hasta el 16 del mes siguiente).
     */
    public static boolean corteRealVigente(Cuenta c, LocalDate hoy) {
        if (c == null || hoy == null || c.getFechaCorteReal() == null || c.getDiaCorte() == null) {
            return false;
        }
        LocalDate real = c.getFechaCorteReal();
        if (real.isAfter(hoy)) {
            return false;
        }
        LocalDate cicloCerrado = corteOficialEnODespues(c.getDiaCorte(), real);
        if (cicloCerrado == null) {
            return false;
        }
        LocalDate siguiente = corteOficialMesSiguiente(c.getDiaCorte(), cicloCerrado);
        return siguiente != null && hoy.isBefore(siguiente);
    }

    /** Último corte ya cerrado (oficial o el real, si está vigente). */
    public static LocalDate ultimoCorteCerrado(Cuenta c, LocalDate hoy) {
        if (c == null || c.getDiaCorte() == null || hoy == null) {
            return null;
        }
        if (corteRealVigente(c, hoy)) {
            return c.getFechaCorteReal();
        }
        return ultimoCorteOficial(c.getDiaCorte(), hoy);
    }

    /** Próximo corte del ciclo abierto. Si ya marcó corte, es el oficial del mes siguiente. */
    public static LocalDate proximoCorte(Cuenta c, LocalDate hoy) {
        if (c == null || c.getDiaCorte() == null || hoy == null) {
            return null;
        }
        if (corteRealVigente(c, hoy)) {
            LocalDate cicloCerrado = corteOficialEnODespues(c.getDiaCorte(), c.getFechaCorteReal());
            return corteOficialMesSiguiente(c.getDiaCorte(), cicloCerrado);
        }
        return proximoCorteOficial(c.getDiaCorte(), hoy);
    }

    /**
     * Corte al que cae una compra.
     * {@code nueva} = se está registrando ahora (después de marcar corte, hoy va al siguiente).
     */
    public static LocalDate corteDeCompra(Cuenta c, LocalDate fechaCompra, Long movimientoId, boolean nueva) {
        if (c == null || fechaCompra == null) {
            return null;
        }
        LocalDate oficial = corteDeCompraOficial(c.getDiaCorte(), fechaCompra);
        if (oficial == null || c.getFechaCorteReal() == null) {
            return oficial;
        }
        LocalDate real = c.getFechaCorteReal();
        LocalDate cicloCerrado = corteOficialEnODespues(c.getDiaCorte(), real);
        if (cicloCerrado == null) {
            return oficial;
        }
        LocalDate siguiente = corteOficialMesSiguiente(c.getDiaCorte(), cicloCerrado);
        if (oficial.isBefore(cicloCerrado)) {
            return oficial;
        }
        if (oficial.equals(cicloCerrado)) {
            if (fechaCompra.isBefore(real)) {
                return real;
            }
            if (fechaCompra.isAfter(real)) {
                return siguiente;
            }
            // Mismo día del corte real: lo ya registrado entra; lo nuevo va al siguiente.
            if (nueva) {
                return siguiente;
            }
            Long hasta = c.getCorteHastaMovId();
            if (movimientoId != null && hasta != null && movimientoId > hasta) {
                return siguiente;
            }
            return real;
        }
        return oficial;
    }

    public static LocalDate corteDeCompra(Cuenta c, LocalDate fechaCompra) {
        return corteDeCompra(c, fechaCompra, null, false);
    }

    /** Ciclo a pagar ahora: corte cerrado si ya pasó (o se marcó); si no, el corte abierto. */
    public static LocalDate cicloAPagar(Cuenta c, LocalDate hoy) {
        if (c == null || c.getDiaCorte() == null || hoy == null) {
            return null;
        }
        if (corteRealVigente(c, hoy) || hoy.getDayOfMonth() > c.getDiaCorte()) {
            return ultimoCorteCerrado(c, hoy);
        }
        return proximoCorte(c, hoy);
    }

    static LocalDate corteDeCompraOficial(Integer diaCorte, LocalDate fechaCompra) {
        if (diaCorte == null || fechaCompra == null || diaCorte < 1 || diaCorte > 31) {
            return null;
        }
        YearMonth ym = YearMonth.from(fechaCompra);
        if (fechaCompra.getDayOfMonth() > diaCorte) {
            ym = ym.plusMonths(1);
        }
        return DiaCobroMes.fechaEnMes(ym, diaCorte);
    }

    static LocalDate proximoCorteOficial(Integer diaCorte, LocalDate hoy) {
        if (diaCorte == null || diaCorte < 1 || diaCorte > 31 || hoy == null) {
            return null;
        }
        YearMonth ym = YearMonth.from(hoy);
        LocalDate corte = DiaCobroMes.fechaEnMes(ym, diaCorte);
        if (hoy.getDayOfMonth() > diaCorte) {
            ym = ym.plusMonths(1);
            corte = DiaCobroMes.fechaEnMes(ym, diaCorte);
        }
        return corte;
    }

    static LocalDate ultimoCorteOficial(Integer diaCorte, LocalDate hoy) {
        if (diaCorte == null || diaCorte < 1 || diaCorte > 31 || hoy == null) {
            return null;
        }
        YearMonth ym = YearMonth.from(hoy);
        LocalDate corte = DiaCobroMes.fechaEnMes(ym, diaCorte);
        if (corte.isAfter(hoy)) {
            ym = ym.minusMonths(1);
            corte = DiaCobroMes.fechaEnMes(ym, diaCorte);
        }
        return corte;
    }

    /** Corte oficial de este mes si aún no pasó el día; si ya pasó, el del mes siguiente. */
    static LocalDate corteOficialEnODespues(Integer diaCorte, LocalDate fecha) {
        return corteDeCompraOficial(diaCorte, fecha);
    }

    static LocalDate corteOficialMesSiguiente(Integer diaCorte, LocalDate corte) {
        if (corte == null || diaCorte == null) {
            return null;
        }
        return DiaCobroMes.fechaEnMes(YearMonth.from(corte).plusMonths(1), diaCorte);
    }
}
