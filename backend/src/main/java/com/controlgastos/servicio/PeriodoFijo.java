package com.controlgastos.servicio;

import java.time.LocalDate;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;

/**
 * Periodo que cubre el pago de un gasto fijo.
 *
 * @author Carlos Antonio Juarez Rodriguez
 */
public final class PeriodoFijo {

    /** Ultimo dia de la primera quincena. */
    private static final int FIN_PRIMERA_QUINCENA = 15;

    /** Dias antes del vencimiento siguiente en que el pago ya cuenta como adelanto. */
    private static final int DIAS_ADELANTO = 10;

    /** Si falta mas que esto para el vencimiento del mes, el pago es atraso del anterior. */
    private static final int DIAS_PARA_ATRASO = 20;

    private PeriodoFijo() {}

    /**
     * Con dia de pago regresa el mes de la fecha, salvo adelanto del siguiente
     * vencimiento o atraso del anterior; sin dia de pago regresa la quincena.
     *
     * @param fecha fecha del gasto
     * @param diaPago dia de pago del fijo; null si es quincenal
     * @return {@code yyyy-MM} o {@code yyyy-MM-Q1} / {@code yyyy-MM-Q2}
     */
    public static String clave(LocalDate fecha, Integer diaPago) {
        YearMonth mes = YearMonth.from(fecha);
        if (diaPago == null) {
            return mes + (fecha.getDayOfMonth() <= FIN_PRIMERA_QUINCENA ? "-Q1" : "-Q2");
        }
        if (diasHasta(fecha, mes.plusMonths(1), diaPago) <= DIAS_ADELANTO) {
            return mes.plusMonths(1).toString();
        }
        if (diasHasta(fecha, mes, diaPago) > DIAS_PARA_ATRASO) {
            return mes.minusMonths(1).toString();
        }
        return mes.toString();
    }

    private static long diasHasta(LocalDate fecha, YearMonth mes, Integer diaPago) {
        return ChronoUnit.DAYS.between(fecha, DiaCobroMes.fechaEnMes(mes, diaPago));
    }
}
