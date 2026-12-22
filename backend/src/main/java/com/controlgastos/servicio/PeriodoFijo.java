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

    private PeriodoFijo() {}

    /**
     * Con dia de pago regresa el mes del vencimiento mas cercano a la fecha;
     * sin dia de pago regresa la quincena de la fecha.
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
        YearMonth cercano = mes.minusMonths(1);
        for (YearMonth candidato : new YearMonth[] {mes, mes.plusMonths(1)}) {
            if (distancia(fecha, candidato, diaPago) < distancia(fecha, cercano, diaPago)) {
                cercano = candidato;
            }
        }
        return cercano.toString();
    }

    private static long distancia(LocalDate fecha, YearMonth mes, Integer diaPago) {
        return Math.abs(ChronoUnit.DAYS.between(fecha, DiaCobroMes.fechaEnMes(mes, diaPago)));
    }
}
