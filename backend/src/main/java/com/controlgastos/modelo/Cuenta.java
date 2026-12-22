package com.controlgastos.modelo;

import jakarta.persistence.*;
import java.math.BigDecimal;
import java.time.LocalDate;

@Entity
@Table(name = "CG_CUENTA")
public class Cuenta {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 120)
    private String nombre;

    @Column(nullable = false, length = 40)
    private String tipo;

    @Column(nullable = false, precision = 14, scale = 2)
    private BigDecimal saldoActual = BigDecimal.ZERO;

    @Column(name = "PROPIETARIO", length = 80)
    private String propietario;

    /**
     * Cuenta quitada de la lista (saldada). Los movimientos se conservan
     * para no alterar el saldo disponible histórico.
     */
    @Column
    private Boolean archivada = Boolean.FALSE;

    /** Día del mes de corte (1–31). Solo útil en TDC; no altera el saldo. */
    @Column(name = "DIA_CORTE")
    private Integer diaCorte;

    /** Día del mes límite de pago (1–31). Solo útil en TDC. */
    @Column(name = "DIA_LIMITE_PAGO")
    private Integer diaLimitePago;

    /**
     * Cómo se paga: null/MENSUAL = una vez al mes; QUINCENAL = dos pagos al mes
     * (mitad cada quincena). Solo se usa en PRESTAMO.
     */
    @Column(name = "FRECUENCIA_PAGO", length = 10)
    private String frecuenciaPago;

    /** Límite de crédito de la TDC. Null = sin capturar. */
    @Column(name = "LIMITE_CREDITO", precision = 14, scale = 2)
    private BigDecimal limiteCredito;

    /**
     * TDC sin compras nuevas (sigue en Deudas y se puede abonar).
     * Null/false = compras permitidas.
     */
    @Column(name = "BLOQUEADA")
    private Boolean bloqueada = Boolean.FALSE;

    /**
     * Fecha en que el usuario marcó que el banco ya cortó (puede ser antes del día
     * oficial, o el mismo día a cierta hora). Null = se usa solo {@code diaCorte}.
     */
    @Column(name = "FECHA_CORTE_REAL")
    private LocalDate fechaCorteReal;

    /**
     * Último movimiento que entra en el corte real. Cargos posteriores del mismo
     * día van al ciclo siguiente (corte a media jornada).
     */
    @Column(name = "CORTE_HASTA_MOV_ID")
    private Long corteHastaMovId;

    /**
     * Saldo del estado de cuenta (al último corte cerrado).
     * = deuda total − cargos/intereses posteriores al corte. Solo TDC con día de corte.
     */
    @Transient
    private BigDecimal saldoAlCorte;

    /** Compras después del último corte (aún no entran al estado de cuenta). */
    @Transient
    private BigDecimal saldoDespuesCorte;

    /**
     * Abonos registrados después del corte del ciclo a pagar (antes del límite).
     * Sirve para tip: «faltan X de Y (abonaste Z)».
     */
    @Transient
    private BigDecimal abonadoAlCorte;

    /**
     * Solo alta de PRESTAMO: efectivo que te dan (suma a disponible).
     * {@code saldoActual} = total a pagar (puede ser mayor por interés).
     */
    @Transient
    private BigDecimal montoRecibido;

    /** Solo alta de PRESTAMO: plazo del plan (2–48). Null/1 = sin plan en Mensuales. */
    @Transient
    private Integer meses;

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public String getNombre() { return nombre; }
    public void setNombre(String nombre) { this.nombre = nombre; }
    public String getTipo() { return tipo; }
    public void setTipo(String tipo) { this.tipo = tipo; }
    public BigDecimal getSaldoActual() { return saldoActual; }
    public void setSaldoActual(BigDecimal saldoActual) { this.saldoActual = saldoActual; }
    public String getPropietario() { return propietario; }
    public void setPropietario(String propietario) { this.propietario = propietario; }

    public boolean isArchivada() {
        return Boolean.TRUE.equals(archivada);
    }

    public void setArchivada(boolean archivada) {
        this.archivada = archivada;
    }

    public Integer getDiaCorte() { return diaCorte; }
    public void setDiaCorte(Integer diaCorte) { this.diaCorte = diaCorte; }
    public Integer getDiaLimitePago() { return diaLimitePago; }
    public void setDiaLimitePago(Integer diaLimitePago) { this.diaLimitePago = diaLimitePago; }
    public String getFrecuenciaPago() { return frecuenciaPago; }
    public void setFrecuenciaPago(String frecuenciaPago) { this.frecuenciaPago = frecuenciaPago; }

    @Transient
    public boolean isPagoQuincenal() {
        return frecuenciaPago != null && "QUINCENAL".equalsIgnoreCase(frecuenciaPago.trim());
    }

    public BigDecimal getLimiteCredito() { return limiteCredito; }
    public void setLimiteCredito(BigDecimal limiteCredito) { this.limiteCredito = limiteCredito; }

    public boolean isBloqueada() {
        return Boolean.TRUE.equals(bloqueada);
    }

    public void setBloqueada(boolean bloqueada) {
        this.bloqueada = bloqueada;
    }

    public LocalDate getFechaCorteReal() { return fechaCorteReal; }
    public void setFechaCorteReal(LocalDate fechaCorteReal) { this.fechaCorteReal = fechaCorteReal; }
    public Long getCorteHastaMovId() { return corteHastaMovId; }
    public void setCorteHastaMovId(Long corteHastaMovId) { this.corteHastaMovId = corteHastaMovId; }

    public BigDecimal getSaldoAlCorte() { return saldoAlCorte; }
    public void setSaldoAlCorte(BigDecimal saldoAlCorte) { this.saldoAlCorte = saldoAlCorte; }
    public BigDecimal getSaldoDespuesCorte() { return saldoDespuesCorte; }
    public void setSaldoDespuesCorte(BigDecimal saldoDespuesCorte) { this.saldoDespuesCorte = saldoDespuesCorte; }
    public BigDecimal getAbonadoAlCorte() { return abonadoAlCorte; }
    public void setAbonadoAlCorte(BigDecimal abonadoAlCorte) { this.abonadoAlCorte = abonadoAlCorte; }

    public BigDecimal getMontoRecibido() { return montoRecibido; }
    public void setMontoRecibido(BigDecimal montoRecibido) { this.montoRecibido = montoRecibido; }
    public Integer getMeses() { return meses; }
    public void setMeses(Integer meses) { this.meses = meses; }

    /** Crédito disponible = límite − deuda (saldo). Null si no hay límite. */
    @Transient
    public BigDecimal getCreditoDisponible() {
        if (limiteCredito == null || saldoActual == null) {
            return null;
        }
        return limiteCredito.subtract(saldoActual);
    }
}
