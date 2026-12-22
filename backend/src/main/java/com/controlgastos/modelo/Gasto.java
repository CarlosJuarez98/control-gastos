package com.controlgastos.modelo;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import jakarta.persistence.*;
import java.math.BigDecimal;
import java.time.LocalDate;

@Entity
@Table(name = "CG_GASTO")
public class Gasto {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private LocalDate fecha;

    @Column(nullable = false, length = 80)
    private String categoria;

    @Column(nullable = false, precision = 14, scale = 2)
    private BigDecimal monto;

    @Column(length = 200)
    private String motivo;

    /** EFECTIVO, TARJETA o DISPOSICION (null = EFECTIVO, datos viejos). */
    @Column(length = 20)
    private String formaPago;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "cuenta_id")
    @JsonIgnoreProperties({"hibernateLazyInitializer", "handler"})
    private Cuenta cuenta;

    /** Movimiento CARGO ligado si se pagó con tarjeta. */
    @Column(name = "movimiento_id")
    private Long movimientoId;

    /** Plazo MSI si se compró a meses con TDC (null/1 = de contado). */
    @Column(name = "MESES")
    private Integer meses;

    /**
     * Disposición a meses: total que cobra el banco (incluye interés).
     * {@code monto} = efectivo recibido (disponible); la cuota del plan es total ÷ meses.
     * Columna legacy {@code CUOTA_MENSUAL} (antes se guardaba la cuota; ahora el total).
     */
    @Column(name = "CUOTA_MENSUAL", precision = 14, scale = 2)
    private BigDecimal totalDeuda;

    /** Gasto fijo mensual que se paga con este gasto (opcional). */
    @Column(name = "GASTO_MENSUAL_ID")
    private Long gastoMensualId;

    @Column(name = "PROPIETARIO", length = 80)
    private String propietario;

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    public LocalDate getFecha() { return fecha; }
    public void setFecha(LocalDate fecha) { this.fecha = fecha; }
    public String getCategoria() { return categoria; }
    public void setCategoria(String categoria) { this.categoria = categoria; }
    public BigDecimal getMonto() { return monto; }
    public void setMonto(BigDecimal monto) { this.monto = monto; }
    public String getMotivo() { return motivo; }
    public void setMotivo(String motivo) { this.motivo = motivo; }
    public String getFormaPago() { return formaPago; }
    public void setFormaPago(String formaPago) { this.formaPago = formaPago; }
    public Cuenta getCuenta() { return cuenta; }
    public void setCuenta(Cuenta cuenta) { this.cuenta = cuenta; }
    public Long getMovimientoId() { return movimientoId; }
    public void setMovimientoId(Long movimientoId) { this.movimientoId = movimientoId; }
    public Integer getMeses() { return meses; }
    public void setMeses(Integer meses) { this.meses = meses; }
    public BigDecimal getTotalDeuda() { return totalDeuda; }
    public void setTotalDeuda(BigDecimal totalDeuda) { this.totalDeuda = totalDeuda; }
    /**
     * Gasto fijo que paga este gasto.
     * @return id del fijo; null si no paga ninguno
     */
    public Long getGastoMensualId() { return gastoMensualId; }
    /**
     * Liga el gasto con un fijo mensual.
     * @param gastoMensualId id del fijo; null para quitar la liga
     */
    public void setGastoMensualId(Long gastoMensualId) { this.gastoMensualId = gastoMensualId; }
    public String getPropietario() { return propietario; }
    public void setPropietario(String propietario) { this.propietario = propietario; }

    /** Para JSON de entrada: { "cuentaId": 3 }. */
    @Transient
    public Long getCuentaId() {
        return cuenta != null ? cuenta.getId() : null;
    }

    public void setCuentaId(Long cuentaId) {
        if (cuentaId == null) {
            this.cuenta = null;
            return;
        }
        Cuenta ref = new Cuenta();
        ref.setId(cuentaId);
        this.cuenta = ref;
    }
}
