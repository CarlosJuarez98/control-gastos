package com.controlgastos.servicio;

import com.controlgastos.modelo.Cuenta;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;

import static org.junit.jupiter.api.Assertions.*;

class CicloTdcTest {

    private static Cuenta tdc(int corte) {
        Cuenta c = new Cuenta();
        c.setTipo("TDC");
        c.setDiaCorte(corte);
        c.setDiaLimitePago(Math.min(28, corte + 10));
        return c;
    }

    @Test
    void corteAnticipadoCierraElCicloAntesDelDiaOficial() {
        Cuenta c = tdc(16);
        c.setFechaCorteReal(LocalDate.of(2026, 12, 15));
        c.setCorteHastaMovId(10L);
        LocalDate hoy = LocalDate.of(2026, 12, 15);

        assertTrue(CicloTdc.corteRealVigente(c, hoy));
        assertEquals(LocalDate.of(2026, 12, 15), CicloTdc.ultimoCorteCerrado(c, hoy));
        assertEquals(LocalDate.of(2027, 1, 16), CicloTdc.proximoCorte(c, hoy));
        assertEquals(LocalDate.of(2026, 12, 15), CicloTdc.cicloAPagar(c, hoy));
    }

    @Test
    void compraDespuesDelCorteRealVaAlSiguienteAunqueSeaAntesDel16() {
        Cuenta c = tdc(16);
        c.setFechaCorteReal(LocalDate.of(2026, 12, 15));
        c.setCorteHastaMovId(10L);

        assertEquals(LocalDate.of(2026, 12, 15),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 14), 5L, false));
        assertEquals(LocalDate.of(2027, 1, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 16), 11L, false));
    }

    @Test
    void mismoDiaTrasMarcarCorteLasComprasNuevasVanAlOtroCiclo() {
        Cuenta c = tdc(16);
        c.setFechaCorteReal(LocalDate.of(2026, 12, 16));
        c.setCorteHastaMovId(10L);

        assertEquals(LocalDate.of(2026, 12, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 16), 10L, false));
        assertEquals(LocalDate.of(2027, 1, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 16), 11L, false));
        assertEquals(LocalDate.of(2027, 1, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 16), null, true));
    }

    @Test
    void sinMarcaSigueElDiaOficialInclusive() {
        Cuenta c = tdc(16);
        assertEquals(LocalDate.of(2026, 12, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 16)));
        assertEquals(LocalDate.of(2027, 1, 16),
                CicloTdc.corteDeCompra(c, LocalDate.of(2026, 12, 17)));
        assertFalse(CicloTdc.corteRealVigente(c, LocalDate.of(2026, 12, 15)));
    }
}
