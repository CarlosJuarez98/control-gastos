package com.controlgastos.servicio;

import com.controlgastos.dto.ResumenResponse;
import com.controlgastos.modelo.*;
import com.controlgastos.repositorio.*;
import com.controlgastos.seguridad.Sesion;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;
import java.util.stream.Collectors;

@Service
public class FinanzasService {

    private final IngresoRepository ingresoRepository;
    private final GastoRepository gastoRepository;
    private final GastoMensualRepository gastoMensualRepository;
    private final CuentaRepository cuentaRepository;
    private final MovimientoCuentaRepository movimientoRepository;
    private final SaldoSnapshotRepository saldoRepository;
    private final DenominacionEfectivoRepository denominacionRepository;
    private final HistorialAnualRepository historialAnualRepository;
    private final PersonaCompartidaRepository personaCompartidaRepository;
    /** Solo CARGOs PRESTAMO con fecha ≥ esta fecha suman a disponible. */
    private final LocalDate prestamoDisponibleDesde;

    public FinanzasService(
            IngresoRepository ingresoRepository,
            GastoRepository gastoRepository,
            GastoMensualRepository gastoMensualRepository,
            CuentaRepository cuentaRepository,
            MovimientoCuentaRepository movimientoRepository,
            SaldoSnapshotRepository saldoRepository,
            DenominacionEfectivoRepository denominacionRepository,
            HistorialAnualRepository historialAnualRepository,
            PersonaCompartidaRepository personaCompartidaRepository,
            @Value("${app.prestamo.disponible-desde:2026-10-20}") String prestamoDisponibleDesde) {
        this.ingresoRepository = ingresoRepository;
        this.gastoRepository = gastoRepository;
        this.gastoMensualRepository = gastoMensualRepository;
        this.cuentaRepository = cuentaRepository;
        this.movimientoRepository = movimientoRepository;
        this.saldoRepository = saldoRepository;
        this.denominacionRepository = denominacionRepository;
        this.historialAnualRepository = historialAnualRepository;
        this.personaCompartidaRepository = personaCompartidaRepository;
        this.prestamoDisponibleDesde = LocalDate.parse(prestamoDisponibleDesde.trim());
    }

    @Transactional(readOnly = true)
    public ResumenResponse resumen(LocalDate desde, LocalDate hasta) {
        String u = Sesion.usuario();
        BigDecimal ingresos = (desde != null && hasta != null)
                ? ingresoRepository.sumaEntre(u, desde, hasta)
                : ingresoRepository.sumaTotal(u);

        BigDecimal gastosAdicionales = (desde != null && hasta != null)
                ? gastoRepository.sumaLiquidaEntre(u, desde, hasta)
                : gastoRepository.sumaLiquidaTotal(u);
        BigDecimal pagosDeuda = (desde != null && hasta != null)
                ? movimientoRepository.sumaAbonosEntre(u, desde, hasta)
                : movimientoRepository.sumaAbonosTotal(u);
        // Balance = ingresos − (gastos en efectivo + abonos a deudas).
        // Compras con tarjeta no restan liquidez aquí: suben la deuda vía CARGO.
        BigDecimal gastos = nullSafe(gastosAdicionales).add(nullSafe(pagosDeuda));

        BigDecimal mensuales = gastoMensualRepository.findByPropietarioAndActivoTrueOrderByMotivoAsc(u).stream()
                .map(GastoMensual::getMonto)
                .reduce(BigDecimal.ZERO, BigDecimal::add);

        SaldoSnapshot saldo = saldoRepository.findFirstByPropietarioOrderByFechaDescIdDesc(u).orElse(null);
        // Deuda al cierre del mes: saldo actual de cuentas, deshaciendo movimientos posteriores
        BigDecimal deuda = deudaAlCierre(u, hasta);

        List<Object[]> filasCat = (desde != null && hasta != null)
                ? gastoRepository.sumaPorCategoriaEntre(u, desde, hasta)
                : gastoRepository.sumaPorCategoria(u);
        Map<String, BigDecimal> mapaCat = filasCat.stream()
                .collect(Collectors.toMap(
                        row -> CategoriaGastoNormalizer.normalizar((String) row[0]),
                        row -> toBigDecimal(row[1]),
                        BigDecimal::add,
                        LinkedHashMap::new
                ));
        if (nullSafe(pagosDeuda).compareTo(BigDecimal.ZERO) > 0) {
            mapaCat.merge("Pagos de deuda", nullSafe(pagosDeuda), BigDecimal::add);
        }
        List<Map<String, Object>> porCat = mapaCat.entrySet().stream()
                .sorted(Map.Entry.<String, BigDecimal>comparingByValue().reversed())
                .map(e -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("categoria", e.getKey());
                    m.put("total", e.getValue());
                    return m;
                })
                .collect(Collectors.toList());

        List<Map<String, Object>> topCuentas = cuentaRepository.findActivasByPropietario(u).stream()
                .filter(c -> c.getTipo() == null || !"PRESTAMO_OTORGADO".equalsIgnoreCase(c.getTipo()))
                .filter(c -> c.getSaldoActual() != null
                        && c.getSaldoActual().compareTo(BigDecimal.ZERO) != 0)
                .sorted(Comparator.comparing(
                        c -> c.getNombre() == null ? "" : c.getNombre(),
                        String.CASE_INSENSITIVE_ORDER))
                .map(c -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", c.getId());
                    m.put("nombre", c.getNombre());
                    m.put("tipo", c.getTipo());
                    m.put("saldoActual", c.getSaldoActual());
                    return m;
                })
                .collect(Collectors.toList());

        List<Map<String, Object>> prestamistas = cuentaRepository.findActivasByPropietario(u).stream()
                .filter(c -> c.getTipo() != null && "PRESTAMO_OTORGADO".equalsIgnoreCase(c.getTipo()))
                .filter(c -> c.getSaldoActual() != null
                        && c.getSaldoActual().compareTo(BigDecimal.ZERO) != 0)
                .sorted(Comparator.comparing(
                        c -> c.getNombre() == null ? "" : c.getNombre(),
                        String.CASE_INSENSITIVE_ORDER))
                .map(c -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", c.getId());
                    m.put("nombre", c.getNombre());
                    m.put("tipo", c.getTipo());
                    m.put("saldoActual", c.getSaldoActual());
                    return m;
                })
                .collect(Collectors.toList());

        BigDecimal meDeben = nullSafe(cuentaRepository.sumaPrestamista(u));

        List<Map<String, Object>> historialAnual = historialAnualRepository
                .findByPropietarioOrderByAnioDesc(u).stream()
                .map(h -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("anio", h.getAnio());
                    m.put("totalIngresos", nullSafe(h.getTotalIngresos()));
                    m.put("totalGastos", nullSafe(h.getTotalGastos()));
                    m.put("balance", nullSafe(h.getTotalIngresos()).subtract(nullSafe(h.getTotalGastos())));
                    return m;
                })
                .collect(Collectors.toList());

        List<Map<String, Object>> guardaditoPorPersona = new ArrayList<>();
        BigDecimal guardaditoTotal = BigDecimal.ZERO.setScale(2);
        for (PersonaCompartida p : personaCompartidaRepository.findAllByPropietario(u)) {
            BigDecimal g = nullSafe(p.getEfectivoGuardado());
            if (g.compareTo(BigDecimal.ZERO) <= 0) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", p.getId());
            m.put("nombre", p.getNombre());
            m.put("monto", g);
            guardaditoPorPersona.add(m);
            guardaditoTotal = guardaditoTotal.add(g);
        }

        EsperadoDesglose disp = calcularEsperadoDesglose();

        return new ResumenResponse(
                ingresos,
                gastos,
                ingresos.subtract(gastos),
                mensuales,
                deuda,
                meDeben,
                disp.total(),
                disp.propios(),
                disp.compartido(),
                saldo != null ? saldo.getTotalFisico() : null,
                porCat,
                topCuentas,
                prestamistas,
                historialAnual,
                guardaditoTotal,
                guardaditoPorPersona
        );
    }

    /**
     * Deuda al final de {@code hasta}: parte del saldo actual de cuentas y revierte
     * abonos/cargos posteriores, para que al cambiar de mes se vea el decremento.
     */
    private BigDecimal deudaAlCierre(String u, LocalDate hasta) {
        BigDecimal actual = nullSafe(cuentaRepository.sumaDeudas(u));
        if (hasta == null) {
            return actual;
        }
        BigDecimal pagosPosteriores = nullSafe(movimientoRepository.sumaPagosDespues(u, hasta));
        BigDecimal cargosPosteriores = nullSafe(movimientoRepository.sumaCargosDespues(u, hasta));
        return actual.add(pagosPosteriores).subtract(cargosPosteriores);
    }

    private static BigDecimal nullSafe(BigDecimal value) {
        return value != null ? value : BigDecimal.ZERO;
    }

    private static void exigirPropietario(String esperado, String actual) {
        if (actual == null || !actual.equals(esperado)) {
            throw new IllegalArgumentException("Recurso no encontrado");
        }
    }

    public List<Ingreso> listarIngresos(LocalDate desde, LocalDate hasta) {
        String u = Sesion.usuario();
        if (desde != null && hasta != null) {
            return ingresoRepository.findByPropietarioAndFechaBetweenOrderByFechaDescIdDesc(u, desde, hasta);
        }
        return ingresoRepository.findByPropietarioOrderByFechaDescIdDesc(u);
    }

    public Ingreso guardarIngreso(Ingreso ingreso) {
        String u = Sesion.usuario();
        if (ingreso.getFecha() != null && ingreso.getFecha().isAfter(LocalDate.now())) {
            throw new IllegalArgumentException("La fecha no puede ser mayor a hoy");
        }
        if (ingreso.getId() != null) {
            Ingreso existing = ingresoRepository.findById(ingreso.getId())
                    .orElseThrow(() -> new IllegalArgumentException("Ingreso no encontrado"));
            exigirPropietario(u, existing.getPropietario());
        }
        ingreso.setPropietario(u);
        return ingresoRepository.save(ingreso);
    }

    public void eliminarIngreso(Long id) {
        String u = Sesion.usuario();
        Ingreso existing = ingresoRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Ingreso no encontrado"));
        exigirPropietario(u, existing.getPropietario());
        ingresoRepository.delete(existing);
    }

    public List<Gasto> listarGastos(LocalDate desde, LocalDate hasta) {
        String u = Sesion.usuario();
        if (desde != null && hasta != null) {
            return gastoRepository.findByPropietarioAndFechaBetweenOrderByFechaDescIdDesc(u, desde, hasta);
        }
        return gastoRepository.findByPropietarioOrderByFechaDescIdDesc(u);
    }

    /**
     * Registra o actualiza un gasto, su cargo a TDC y la liga con un gasto fijo.
     * @param gasto datos capturados
     * @return gasto guardado
     */
    @Transactional
    public Gasto guardarGasto(Gasto gasto) {
        String u = Sesion.usuario();
        if (gasto.getFecha() != null && gasto.getFecha().isAfter(LocalDate.now())) {
            throw new IllegalArgumentException("La fecha no puede ser mayor a hoy");
        }
        if (gasto.getMonto() == null || gasto.getMonto().compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("El monto debe ser mayor a cero");
        }

        Gasto existing = null;
        if (gasto.getId() != null) {
            existing = gastoRepository.findById(gasto.getId())
                    .orElseThrow(() -> new IllegalArgumentException("Gasto no encontrado"));
            exigirPropietario(u, existing.getPropietario());
            // Conservar vínculo al cargo TDC si el cliente no lo manda
            if (gasto.getMovimientoId() == null) {
                gasto.setMovimientoId(existing.getMovimientoId());
            }
        }

        gasto.setCategoria(CategoriaGastoNormalizer.normalizar(gasto.getCategoria()));
        String forma = gasto.getFormaPago() == null || gasto.getFormaPago().isBlank()
                ? "EFECTIVO"
                : gasto.getFormaPago().trim().toUpperCase(Locale.ROOT);
        if (!forma.equals("EFECTIVO") && !forma.equals("TARJETA") && !forma.equals("DISPOSICION")) {
            throw new IllegalArgumentException("Forma de pago inválida");
        }
        gasto.setFormaPago(forma);
        gasto.setPropietario(u);
        if (forma.equals("DISPOSICION")) {
            gasto.setGastoMensualId(null);
        } else if (gasto.getGastoMensualId() != null
                && (existing == null || !gasto.getGastoMensualId().equals(existing.getGastoMensualId()))) {
            validarFijoLigado(u, gasto.getGastoMensualId());
        }

        boolean conTdc = forma.equals("TARJETA") || forma.equals("DISPOSICION");
        if (forma.equals("DISPOSICION")) {
            gasto.setCategoria("Disposición");
        }

        String concepto = gasto.getMotivo() != null && !gasto.getMotivo().isBlank()
                ? gasto.getMotivo()
                : (forma.equals("DISPOSICION")
                        ? "Disposición de efectivo"
                        : "Gasto " + gasto.getCategoria());

        if (conTdc) {
            Long cuentaId = gasto.getCuentaId();
            if (cuentaId == null) {
                throw new IllegalArgumentException(
                        forma.equals("DISPOSICION")
                                ? "Elige la TDC de la disposición"
                                : "Elige la TDC con la que pagaste");
            }
            Cuenta cuenta = obtenerCuenta(cuentaId);
            if (!"TDC".equalsIgnoreCase(cuenta.getTipo())) {
                throw new IllegalArgumentException("Solo puedes usar una tarjeta de crédito (TDC)");
            }
            boolean mismaTdc =
                    existing != null
                            && existing.getCuentaId() != null
                            && existing.getCuentaId().equals(cuentaId);
            if (cuenta.isBloqueada() && !mismaTdc) {
                throw new IllegalArgumentException(
                        "La tarjeta «" + cuenta.getNombre() + "» está bloqueada; no admite movimientos nuevos");
            }

            normalizarMesesTarjeta(gasto);
            normalizarTotalDeudaDisposicion(gasto);
            BigDecimal cargo = montoCargoTdc(gasto);
            String conceptoCargo = conceptoCargoTdc(gasto, concepto, cargo);

            if (existing == null || existing.getMovimientoId() == null) {
                MovimientoCuenta mov = new MovimientoCuenta();
                mov.setCuenta(cuenta);
                mov.setFecha(gasto.getFecha());
                mov.setTipo("CARGO");
                mov.setMonto(cargo);
                mov.setPropietario(u);
                mov.setConcepto(conceptoCargo);
                MovimientoCuenta savedMov = movimientoRepository.save(mov);
                aplicarSaldo(cuenta, "CARGO", cargo);
                cuentaRepository.save(cuenta);
                gasto.setMovimientoId(savedMov.getId());
            } else {
                MovimientoCuenta mov = movimientoRepository.findById(existing.getMovimientoId()).orElse(null);
                if (mov == null) {
                    // Gasto apunta a un movimiento borrado: recrear el cargo (evita huérfanos).
                    MovimientoCuenta nuevo = new MovimientoCuenta();
                    nuevo.setCuenta(cuenta);
                    nuevo.setFecha(gasto.getFecha());
                    nuevo.setTipo("CARGO");
                    nuevo.setMonto(cargo);
                    nuevo.setPropietario(u);
                    nuevo.setConcepto(conceptoCargo);
                    MovimientoCuenta savedMov = movimientoRepository.save(nuevo);
                    aplicarSaldo(cuenta, "CARGO", cargo);
                    cuentaRepository.save(cuenta);
                    gasto.setMovimientoId(savedMov.getId());
                } else {
                    exigirPropietario(u, mov.getPropietario());
                    Cuenta cuentaAnterior = mov.getCuenta();
                    revertirSaldo(cuentaAnterior, mov.getTipo(), mov.getMonto());
                    Cuenta destino = cuentaAnterior.getId().equals(cuenta.getId()) ? cuentaAnterior : cuenta;
                    if (!cuentaAnterior.getId().equals(cuenta.getId())) {
                        cuentaRepository.save(cuentaAnterior);
                    }
                    mov.setCuenta(destino);
                    mov.setFecha(gasto.getFecha());
                    mov.setMonto(cargo);
                    mov.setConcepto(conceptoCargo);
                    movimientoRepository.save(mov);
                    aplicarSaldo(destino, "CARGO", cargo);
                    cuentaRepository.save(destino);
                    gasto.setMovimientoId(mov.getId());
                    gasto.setCuenta(destino);
                }
            }
            if (gasto.getCuenta() == null) {
                gasto.setCuenta(cuenta);
            }
        } else {
            if (existing != null && existing.getMovimientoId() != null) {
                movimientoRepository.findById(existing.getMovimientoId()).ifPresent(mov -> {
                    exigirPropietario(u, mov.getPropietario());
                    Cuenta c = mov.getCuenta();
                    revertirSaldo(c, mov.getTipo(), mov.getMonto());
                    cuentaRepository.save(c);
                    movimientoRepository.delete(mov);
                });
            }
            gasto.setCuenta(null);
            gasto.setMovimientoId(null);
            gasto.setMeses(null);
            gasto.setTotalDeuda(null);
        }

        Gasto guardado = gastoRepository.save(gasto);
        sincronizarPlanMeses(guardado, concepto);
        return guardado;
    }

    private void normalizarMesesTarjeta(Gasto gasto) {
        Integer m = gasto.getMeses();
        if (m == null || m <= 1) {
            gasto.setMeses(null);
            return;
        }
        if (m > 48) {
            throw new IllegalArgumentException("El plazo a meses debe ser entre 2 y 48");
        }
        gasto.setMeses(m);
    }

    /**
     * Disposición: total que cobra el banco (con interés), a meses o de contado.
     * El monto del gasto sigue siendo lo recibido (disponible).
     */
    private void normalizarTotalDeudaDisposicion(Gasto gasto) {
        if (!esFormaDisposicion(gasto.getFormaPago())) {
            gasto.setTotalDeuda(null);
            return;
        }
        gasto.setTotalDeuda(DisposicionTdc.normalizarTotalBanco(gasto.getTotalDeuda(), gasto.getMonto()));
    }

    /**
     * Disponible usa {@code gasto.monto} (efectivo recibido).
     * El cargo TDC en disposición es el total del banco (con o sin meses).
     */
    private static BigDecimal montoCargoTdc(Gasto gasto) {
        return DisposicionTdc.cargoTdc(
                esFormaDisposicion(gasto.getFormaPago()), gasto.getTotalDeuda(), gasto.getMonto());
    }

    private static String conceptoCargoTdc(Gasto gasto, String concepto, BigDecimal cargo) {
        if (!esFormaDisposicion(gasto.getFormaPago())) {
            return concepto;
        }
        return DisposicionTdc.conceptoConInteres(concepto, cargo, gasto.getMonto());
    }

    /**
     * Si el gasto TDC es a N meses, crea/actualiza un mensual con la cuota
     * y el contador de meses restantes. Si deja de ser a meses, desactiva el plan.
     */
    private void sincronizarPlanMeses(Gasto guardado, String concepto) {
        String u = Sesion.usuario();
        boolean aMeses = esFormaConTdc(guardado.getFormaPago())
                && guardado.getMeses() != null
                && guardado.getMeses() > 1;

        List<GastoMensual> planes = gastoMensualRepository.findByGastoOrigenId(guardado.getId());
        GastoMensual plan = planes.stream().filter(GastoMensual::isActivo).findFirst()
                .orElse(planes.isEmpty() ? null : planes.get(0));

        if (!aMeses) {
            for (GastoMensual p : planes) {
                if (p.isActivo()) {
                    p.setActivo(false);
                    gastoMensualRepository.save(p);
                }
            }
            return;
        }

        int meses = guardado.getMeses();
        BigDecimal totalDeuda = montoCargoTdc(guardado);
        CuotasPlan.Resultado cuotas = CuotasPlan.deTotal(totalDeuda, meses);
        BigDecimal cuota = cuotas.cuotaRegular();
        String tdc = "TDC";
        Long cid = guardado.getCuentaId();
        if (cid != null) {
            tdc = cuentaRepository.findById(cid).map(Cuenta::getNombre).orElse("TDC");
        }
        String motivo = truncar(
                (esFormaDisposicion(guardado.getFormaPago()) ? "Disposición" : concepto)
                        + " - " + meses + " meses (" + tdc + ")",
                120);

        if (plan == null) {
            plan = new GastoMensual();
            plan.setGastoOrigenId(guardado.getId());
            plan.setMesesRestantes(meses);
            plan.setActivo(true);
        } else {
            plan.setActivo(true);
            Integer prevTot = plan.getMesesTotales();
            Integer prevRest = plan.getMesesRestantes();
            if (prevTot == null || prevTot.intValue() != meses) {
                if (prevTot != null && prevRest != null && prevTot > 0) {
                    int pagadas = Math.max(0, prevTot - prevRest);
                    plan.setMesesRestantes(Math.max(0, meses - pagadas));
                } else {
                    plan.setMesesRestantes(meses);
                }
            }
            if (plan.getMesesRestantes() == null || plan.getMesesRestantes() < 0) {
                plan.setMesesRestantes(meses);
            }
        }
        plan.setMotivo(motivo);
        plan.setMonto(cuota);
        plan.setMesesTotales(meses);
        plan.setMontoTotal(totalDeuda);
        plan.setPropietario(u);
        if (plan.getMesesRestantes() != null && plan.getMesesRestantes() == 0) {
            plan.setActivo(false);
        }
        gastoMensualRepository.save(plan);
    }

    private static String truncar(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }

    @Transactional
    public void eliminarGasto(Long id) {
        String u = Sesion.usuario();
        Gasto gasto = gastoRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Gasto no encontrado"));
        exigirPropietario(u, gasto.getPropietario());
        if (gasto.getMovimientoId() != null) {
            movimientoRepository.findById(gasto.getMovimientoId()).ifPresent(mov -> {
                exigirPropietario(u, mov.getPropietario());
                Cuenta cuenta = mov.getCuenta();
                // Reversa del CARGO
                aplicarSaldo(cuenta, "ABONO", mov.getMonto());
                cuentaRepository.save(cuenta);
                movimientoRepository.delete(mov);
            });
        }
        for (GastoMensual p : gastoMensualRepository.findByGastoOrigenId(gasto.getId())) {
            if (p.isActivo()) {
                p.setActivo(false);
                gastoMensualRepository.save(p);
            }
        }
        gastoRepository.delete(gasto);
    }

    /**
     * Mensuales activos con los periodos que ya pagan los gastos ligados.
     * @return lista del usuario en sesion
     */
    public List<GastoMensual> listarMensuales() {
        String u = Sesion.usuario();
        List<GastoMensual> mensuales = gastoMensualRepository.findByPropietarioAndActivoTrueOrderByMotivoAsc(u);
        LocalDate hoy = LocalDate.now();
        // Desde el mes anterior: cubre pagos adelantados del vencimiento en curso.
        List<Gasto> pagos = gastoRepository.findByPropietarioAndFechaBetweenOrderByFechaDescIdDesc(
                u, hoy.minusMonths(1).withDayOfMonth(1), hoy);
        for (GastoMensual m : mensuales) {
            m.setPeriodosPagados(pagos.stream()
                    .filter(g -> Objects.equals(g.getGastoMensualId(), m.getId()))
                    .map(g -> PeriodoFijo.clave(g.getFecha(), m.getDiaPago()))
                    .distinct()
                    .toList());
        }
        return mensuales;
    }

    /**
     * Valida que el fijo ligado sea del usuario, este activo y no sea a meses.
     * @param u usuario en sesion
     * @param gastoMensualId fijo elegido
     */
    private void validarFijoLigado(String u, Long gastoMensualId) {
        GastoMensual fijo = gastoMensualRepository.findById(gastoMensualId)
                .orElseThrow(() -> new IllegalArgumentException("Gasto fijo no encontrado"));
        exigirPropietario(u, fijo.getPropietario());
        if (!fijo.isActivo() || fijo.isAMeses()) {
            throw new IllegalArgumentException("Solo puedes ligar un gasto fijo activo");
        }
    }

    public GastoMensual guardarMensual(GastoMensual g) {
        String u = Sesion.usuario();
        Long gastoOrigenConservar = null;
        Long servicioFijoConservar = null;
        if (g.getId() != null) {
            GastoMensual existing = gastoMensualRepository.findById(g.getId())
                    .orElseThrow(() -> new IllegalArgumentException("Gasto mensual no encontrado"));
            exigirPropietario(u, existing.getPropietario());
            gastoOrigenConservar = existing.getGastoOrigenId();
            servicioFijoConservar = existing.getServicioFijoCompartidoId();
        }

        if (g.getMotivo() == null || g.getMotivo().isBlank()) {
            throw new IllegalArgumentException("El motivo es obligatorio");
        }
        if (g.getMonto() == null || g.getMonto().compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("El monto debe ser mayor a cero");
        }

        Integer mesesTot = g.getMesesTotales();
        Integer mesesRest = g.getMesesRestantes();
        boolean aMeses = mesesTot != null && mesesTot > 1;
        if (aMeses) {
            if (mesesTot < 2 || mesesTot > 120) {
                throw new IllegalArgumentException("El plazo a meses debe ser entre 2 y 120");
            }
            if (mesesRest == null || mesesRest < 1) {
                mesesRest = mesesTot;
            }
            if (mesesRest > mesesTot) {
                mesesRest = mesesTot;
            }
            g.setMesesTotales(mesesTot);
            g.setMesesRestantes(mesesRest);
            if (g.getMontoTotal() == null || g.getMontoTotal().compareTo(BigDecimal.ZERO) <= 0) {
                g.setMontoTotal(g.getMonto().multiply(BigDecimal.valueOf(mesesRest))
                        .setScale(2, java.math.RoundingMode.HALF_UP));
            }
        } else {
            g.setMesesTotales(null);
            g.setMesesRestantes(null);
            g.setMontoTotal(null);
        }

        Integer diaPago = g.getDiaPago();
        if (diaPago != null) {
            if (diaPago < 1 || diaPago > 31) {
                throw new IllegalArgumentException("El día de pago debe ser entre 1 y 31");
            }
            g.setDiaPago(diaPago);
        } else {
            g.setDiaPago(null);
        }

        // Alta manual o corrección: conservar vínculos
        g.setGastoOrigenId(gastoOrigenConservar);
        if (g.getServicioFijoCompartidoId() == null) {
            g.setServicioFijoCompartidoId(servicioFijoConservar);
        }
        g.setPropietario(u);
        g.setActivo(true);
        return gastoMensualRepository.save(g);
    }

    /**
     * Espeja en Mensuales la cuota del principal cuando en Compartido «otro paga».
     * Si ya no aplica, desactiva el fijo vinculado.
     */
    @Transactional
    public void sincronizarMensualDesdeCompartido(
            Long servicioFijoId,
            String concepto,
            BigDecimal cuotaPrincipal,
            Integer diaPago,
            boolean activo) {
        String u = Sesion.usuario();
        if (servicioFijoId == null) return;

        GastoMensual g = gastoMensualRepository
                .findByServicioFijoCompartidoIdAndPropietario(servicioFijoId, u)
                .orElse(null);

        boolean debeExistir = activo
                && cuotaPrincipal != null
                && cuotaPrincipal.compareTo(BigDecimal.ZERO) > 0;

        if (!debeExistir) {
            if (g != null && g.isActivo()) {
                g.setActivo(false);
                gastoMensualRepository.save(g);
            }
            return;
        }

        if (g == null) {
            g = new GastoMensual();
            g.setPropietario(u);
            g.setServicioFijoCompartidoId(servicioFijoId);
        }
        g.setMotivo("Compartido - " + (concepto == null || concepto.isBlank() ? "servicio" : concepto.trim())
                + " (mi parte)");
        if (g.getMotivo().length() > 120) {
            g.setMotivo(g.getMotivo().substring(0, 120));
        }
        g.setMonto(cuotaPrincipal.setScale(0, java.math.RoundingMode.HALF_UP)
                .setScale(2, java.math.RoundingMode.UNNECESSARY));
        g.setMesesTotales(null);
        g.setMesesRestantes(null);
        g.setMontoTotal(null);
        g.setGastoOrigenId(null);
        g.setDiaPago(diaPago);
        g.setActivo(true);
        g.setServicioFijoCompartidoId(servicioFijoId);
        g.setPropietario(u);
        gastoMensualRepository.save(g);
    }

    /** Marca una cuota MSI como pagada (resta 1 mes). Al llegar a 0 desactiva el plan. */
    @Transactional
    public GastoMensual marcarCuotaMensual(Long id) {
        String u = Sesion.usuario();
        GastoMensual g = gastoMensualRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Gasto mensual no encontrado"));
        exigirPropietario(u, g.getPropietario());
        if (!g.isActivo()) {
            throw new IllegalArgumentException("Ese plan ya no está activo");
        }
        if (!g.isAMeses()) {
            throw new IllegalArgumentException("Solo aplica a compras a meses");
        }
        int rest = g.getMesesRestantes() == null ? 0 : g.getMesesRestantes();
        if (rest <= 0) {
            g.setActivo(false);
            return gastoMensualRepository.save(g);
        }
        g.setMesesRestantes(rest - 1);
        // Resta la cuota que correspondía a este mes (última si restaba 1)
        BigDecimal cuotaPagada = CuotasPlan.cuotaActual(
                g.getMonto(), g.getMontoTotal(), g.getMesesTotales(), rest);
        if (g.getMontoTotal() != null) {
            BigDecimal nuevo = g.getMontoTotal().subtract(cuotaPagada);
            g.setMontoTotal(nuevo.compareTo(BigDecimal.ZERO) < 0 ? BigDecimal.ZERO : nuevo);
        }
        if (g.getMesesRestantes() <= 0) {
            g.setActivo(false);
            g.setMontoTotal(BigDecimal.ZERO);
        }
        return gastoMensualRepository.save(g);
    }

    public void eliminarMensual(Long id) {
        String u = Sesion.usuario();
        gastoMensualRepository.findById(id).ifPresent(g -> {
            exigirPropietario(u, g.getPropietario());
            g.setActivo(false);
            gastoMensualRepository.save(g);
        });
    }

    public List<Cuenta> listarCuentas() {
        String u = Sesion.usuario();
        return cuentaRepository.findActivasByPropietario(u).stream()
                .peek(this::enriquecerSaldoAlCorte)
                .sorted(Comparator
                        .comparing((Cuenta c) -> c.getSaldoActual() == null
                                || c.getSaldoActual().compareTo(BigDecimal.ZERO) == 0)
                        .thenComparing(c -> c.getNombre() == null ? "" : c.getNombre(),
                                String.CASE_INSENSITIVE_ORDER))
                .collect(Collectors.toList());
    }

    public Cuenta obtenerCuenta(Long id) {
        String u = Sesion.usuario();
        Cuenta cuenta = cuentaRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Cuenta no encontrada"));
        exigirPropietario(u, cuenta.getPropietario());
        if (cuenta.isArchivada()) {
            throw new IllegalArgumentException("Cuenta no encontrada");
        }
        enriquecerSaldoAlCorte(cuenta);
        return cuenta;
    }

    /**
     * Desglose TDC: saldoAlCorte = a pagar del corte cerrado/actual
     * (total − MSI / compras de cortes posteriores).
     * Pasado el día de corte, el umbral es el corte recién cerrado (p. ej. 14-oct
     * con corte 13 → octubre), no el siguiente mes.
     */
    private void enriquecerSaldoAlCorte(Cuenta c) {
        if (c == null || c.getId() == null) {
            return;
        }
        if (!esCuentaTdc(c) || c.getDiaCorte() == null) {
            enriquecerAbonadoCicloPago(c);
            c.setSaldoAlCorte(null);
            c.setSaldoDespuesCorte(null);
            return;
        }
        LocalDate hoy = LocalDate.now();
        LocalDate ciclo = CicloTdc.cicloAPagar(c, hoy);
        if (ciclo == null) {
            c.setSaldoAlCorte(null);
            c.setSaldoDespuesCorte(null);
            c.setAbonadoAlCorte(null);
            return;
        }
        String u = c.getPropietario() != null ? c.getPropietario() : Sesion.usuario();
        List<MovimientoCuenta> movs =
                movimientoRepository.findByPropietarioAndCuentaIdOrderByFechaDescIdDesc(u, c.getId());
        enriquecerMovimientosConGasto(movs);

        // Abonos desde el último corte cerrado (pagan el estado / ciclo a cubrir).
        LocalDate desdeAbonos = CicloTdc.ultimoCorteCerrado(c, hoy);
        if (desdeAbonos == null) {
            desdeAbonos = ciclo;
        }

        BigDecimal futuros = BigDecimal.ZERO;
        BigDecimal abonado = BigDecimal.ZERO;
        for (MovimientoCuenta m : movs) {
            if (m.getTipo() == null || m.getFecha() == null) continue;
            String tipo = m.getTipo().trim().toUpperCase(Locale.ROOT);
            BigDecimal monto = nullSafe(m.getMonto());
            if (monto.compareTo(BigDecimal.ZERO) <= 0) continue;

            // Abono en o después del corte cerrado → baja lo “a pagar”.
            if ("ABONO".equals(tipo) && !m.getFecha().isBefore(desdeAbonos)) {
                abonado = abonado.add(monto);
                continue;
            }

            if (!"CARGO".equals(tipo) && !"INTERES".equals(tipo)) continue;

            Integer meses = m.getMeses();
            if (meses != null && meses > 1) {
                List<LocalDate> cortes = cortesPlanMeses(c, m.getFecha(), m.getId(), meses);
                List<BigDecimal> cuotas = cuotasDeTotal(monto, meses);
                for (int i = 0; i < cortes.size(); i++) {
                    if (cortes.get(i).isAfter(ciclo)) {
                        futuros = futuros.add(cuotas.get(i));
                    }
                }
            } else {
                LocalDate corteCompra = CicloTdc.corteDeCompra(c, m.getFecha(), m.getId(), false);
                if (corteCompra != null && corteCompra.isAfter(ciclo)) {
                    futuros = futuros.add(monto);
                }
            }
        }
        if (futuros.compareTo(BigDecimal.ZERO) < 0) {
            futuros = BigDecimal.ZERO;
        }
        BigDecimal total = nullSafe(c.getSaldoActual());
        BigDecimal alCorte = total.subtract(futuros);
        if (alCorte.compareTo(BigDecimal.ZERO) < 0) {
            alCorte = BigDecimal.ZERO;
        }
        if (alCorte.compareTo(total) > 0) {
            alCorte = total;
        }
        BigDecimal despues = total.subtract(alCorte);
        if (despues.compareTo(BigDecimal.ZERO) < 0) {
            despues = BigDecimal.ZERO;
        }
        c.setSaldoAlCorte(alCorte.setScale(2, RoundingMode.HALF_UP));
        c.setSaldoDespuesCorte(despues.setScale(2, RoundingMode.HALF_UP));
        c.setAbonadoAlCorte(abonado.setScale(2, RoundingMode.HALF_UP));
    }

    /**
     * Préstamo / tienda / terreno: abonos desde el día siguiente al pago anterior.
     * Si ya abonaste este ciclo, el recordatorio de «vence pronto» puede ocultarse.
     */
    private void enriquecerAbonadoCicloPago(Cuenta c) {
        if (c == null || c.getId() == null || !esCuentaConCalendarioPago(c)) {
            if (c != null) {
                c.setAbonadoAlCorte(null);
            }
            return;
        }
        LocalDate hoy = LocalDate.now();
        LocalDate desde = inicioCicloPago(c, hoy);
        String u = c.getPropietario() != null ? c.getPropietario() : Sesion.usuario();
        List<MovimientoCuenta> movs =
                movimientoRepository.findByPropietarioAndCuentaIdOrderByFechaDescIdDesc(u, c.getId());
        BigDecimal abonado = BigDecimal.ZERO;
        for (MovimientoCuenta m : movs) {
            if (m.getTipo() == null || m.getFecha() == null) continue;
            if (!"ABONO".equalsIgnoreCase(m.getTipo().trim())) continue;
            BigDecimal monto = nullSafe(m.getMonto());
            if (monto.compareTo(BigDecimal.ZERO) <= 0) continue;
            if (!m.getFecha().isBefore(desde)) {
                abonado = abonado.add(monto);
            }
        }
        c.setAbonadoAlCorte(abonado.setScale(2, RoundingMode.HALF_UP));
    }

    private static boolean esCuentaConCalendarioPago(Cuenta c) {
        if (c == null || c.getTipo() == null) return false;
        String t = c.getTipo().trim().toUpperCase(Locale.ROOT);
        return "TIENDA".equals(t) || "PRESTAMO".equals(t) || "TERRENO".equals(t);
    }

    /** Primer día que cuenta como pago de este ciclo (día siguiente al vencimiento anterior). */
    private static LocalDate inicioCicloPago(Cuenta c, LocalDate hoy) {
        Integer dia = c.getDiaLimitePago() != null ? c.getDiaLimitePago() : c.getDiaCorte();
        if (dia == null || dia < 1 || dia > 31) {
            return hoy.withDayOfMonth(1);
        }
        LocalDate pagoEsteMes = DiaCobroMes.fechaEnMes(YearMonth.from(hoy), dia);
        LocalDate pagoCiclo = !hoy.isAfter(pagoEsteMes)
                ? pagoEsteMes
                : DiaCobroMes.fechaEnMes(YearMonth.from(hoy).plusMonths(1), dia);
        LocalDate pagoAnterior = DiaCobroMes.fechaEnMes(YearMonth.from(pagoCiclo).minusMonths(1), dia);
        return pagoAnterior.plusDays(1);
    }

    private static List<LocalDate> cortesPlanMeses(Cuenta c, LocalDate fechaCompra, Long movId, int meses) {
        if (meses <= 1 || fechaCompra == null || c == null) {
            return List.of();
        }
        LocalDate primero = CicloTdc.corteDeCompra(c, fechaCompra, movId, false);
        if (primero == null) {
            return List.of();
        }
        List<LocalDate> out = new ArrayList<>(meses);
        Integer diaCorte = c.getDiaCorte();
        // El 1.er corte puede ser la fecha real; los siguientes siguen el día oficial.
        YearMonth ym = YearMonth.from(primero);
        out.add(primero);
        ym = ym.plusMonths(1);
        for (int i = 1; i < meses; i++) {
            out.add(DiaCobroMes.fechaEnMes(ym, diaCorte));
            ym = ym.plusMonths(1);
        }
        return out;
    }

    private static List<BigDecimal> cuotasDeTotal(BigDecimal total, int meses) {
        CuotasPlan.Resultado plan = CuotasPlan.deTotal(total, meses);
        List<BigDecimal> out = new ArrayList<>(meses);
        for (int i = 0; i < meses - 1; i++) {
            out.add(plan.cuotaRegular());
        }
        out.add(plan.cuotaUltima());
        return out;
    }

    @Transactional
    public Cuenta guardarCuenta(Cuenta cuenta) {
        String u = Sesion.usuario();
        boolean nueva = cuenta.getId() == null;
        if (!nueva) {
            Cuenta existing = cuentaRepository.findById(cuenta.getId())
                    .orElseThrow(() -> new IllegalArgumentException("Cuenta no encontrada"));
            exigirPropietario(u, existing.getPropietario());
            if (existing.isArchivada()) {
                throw new IllegalArgumentException("Cuenta no encontrada");
            }
            cuenta.setArchivada(false);
            // El saldo solo lo mueven los movimientos; no confiar en el body del cliente.
            cuenta.setSaldoActual(existing.getSaldoActual());
            // El corte real solo lo cambian marcar/deshacer; un PUT de nombre/calendario no lo borra.
            cuenta.setFechaCorteReal(existing.getFechaCorteReal());
            cuenta.setCorteHastaMovId(existing.getCorteHastaMovId());
        } else {
            cuenta.setArchivada(false);
            cuenta.setFechaCorteReal(null);
            cuenta.setCorteHastaMovId(null);
        }
        BigDecimal inicialPrestamoOtorgado = BigDecimal.ZERO;
        BigDecimal totalPrestamoRecibido = BigDecimal.ZERO;
        BigDecimal efectivoPrestamoRecibido = BigDecimal.ZERO;
        Integer mesesPrestamo = null;
        if (nueva && esPrestamoOtorgado(cuenta.getTipo())) {
            inicialPrestamoOtorgado = nullSafe(cuenta.getSaldoActual());
            if (inicialPrestamoOtorgado.compareTo(BigDecimal.ZERO) > 0) {
                exigirSaldoDisponible(u, inicialPrestamoOtorgado);
            }
        } else if (nueva && esPrestamoRecibido(cuenta.getTipo())) {
            totalPrestamoRecibido = nullSafe(cuenta.getSaldoActual());
            efectivoPrestamoRecibido = cuenta.getMontoRecibido() != null
                    ? nullSafe(cuenta.getMontoRecibido())
                    : totalPrestamoRecibido;
            if (efectivoPrestamoRecibido.compareTo(BigDecimal.ZERO) < 0) {
                throw new IllegalArgumentException("El monto recibido no puede ser negativo");
            }
            if (totalPrestamoRecibido.compareTo(BigDecimal.ZERO) < 0) {
                throw new IllegalArgumentException("El total a pagar no puede ser negativo");
            }
            if (efectivoPrestamoRecibido.compareTo(totalPrestamoRecibido) > 0) {
                throw new IllegalArgumentException(
                        "Lo recibido no puede ser mayor al total a pagar");
            }
            if (totalPrestamoRecibido.compareTo(BigDecimal.ZERO) > 0
                    && efectivoPrestamoRecibido.compareTo(BigDecimal.ZERO) == 0) {
                // Solo capturaron el total: asume que recibieron eso (compat).
                efectivoPrestamoRecibido = totalPrestamoRecibido;
            }
            mesesPrestamo = normalizarMesesPrestamo(cuenta.getMeses());
            cuenta.setSaldoActual(totalPrestamoRecibido);
        }
        // No persistir transients en la entidad guardada.
        cuenta.setMontoRecibido(null);
        cuenta.setMeses(null);
        cuenta.setPropietario(u);
        normalizarDatosTdc(cuenta, nueva);
        // Pago quincenal solo aplica a préstamos recibidos; el resto es mensual (null).
        cuenta.setFrecuenciaPago(esPrestamoRecibido(cuenta.getTipo()) && cuenta.isPagoQuincenal() ? "QUINCENAL" : null);
        Cuenta saved = cuentaRepository.save(cuenta);
        if (!nueva && esPrestamoRecibido(saved.getTipo())) {
            // Si cambió mensual/quincenal, el plan a meses ligado cambia su día de pago.
            for (GastoMensual p : gastoMensualRepository.findByCuentaOrigenId(saved.getId())) {
                Integer dia = saved.isPagoQuincenal() ? null : saved.getDiaLimitePago();
                if (!Objects.equals(p.getDiaPago(), dia)) {
                    p.setDiaPago(dia);
                    gastoMensualRepository.save(p);
                }
            }
        }
        if (nueva && inicialPrestamoOtorgado.compareTo(BigDecimal.ZERO) > 0) {
            // Tú prestas: CARGO resta del disponible.
            MovimientoCuenta mov = new MovimientoCuenta();
            mov.setCuenta(saved);
            mov.setFecha(LocalDate.now());
            mov.setTipo("CARGO");
            mov.setMonto(inicialPrestamoOtorgado);
            mov.setConcepto("Desembolso");
            mov.setPropietario(u);
            movimientoRepository.save(mov);
        } else if (nueva && totalPrestamoRecibido.compareTo(BigDecimal.ZERO) > 0) {
            // Te prestaron: CARGO = efectivo (disponible); INTERÉS = total − recibido (solo deuda).
            LocalDate hoy = LocalDate.now();
            if (efectivoPrestamoRecibido.compareTo(new BigDecimal("0.005")) > 0) {
                MovimientoCuenta mov = new MovimientoCuenta();
                mov.setCuenta(saved);
                mov.setFecha(hoy);
                mov.setTipo("CARGO");
                mov.setMonto(efectivoPrestamoRecibido);
                mov.setConcepto("Préstamo recibido");
                mov.setPropietario(u);
                movimientoRepository.save(mov);
            }
            BigDecimal interes = totalPrestamoRecibido.subtract(efectivoPrestamoRecibido);
            if (interes.compareTo(new BigDecimal("0.005")) > 0) {
                MovimientoCuenta mov = new MovimientoCuenta();
                mov.setCuenta(saved);
                mov.setFecha(hoy);
                mov.setTipo("INTERES");
                mov.setMonto(interes);
                mov.setConcepto("Costo / interés del préstamo");
                mov.setPropietario(u);
                movimientoRepository.save(mov);
            }
            sincronizarPlanPrestamo(saved, mesesPrestamo, totalPrestamoRecibido);
        }
        enriquecerSaldoAlCorte(saved);
        return saved;
    }

    /**
     * Marca que el banco ya cortó hoy: las compras posteriores (mismo día, después
     * de este momento) entran al ciclo siguiente.
     */
    @Transactional
    public Cuenta marcarCorteTdc(Long id) {
        Cuenta cuenta = obtenerCuenta(id);
        if (!esCuentaTdc(cuenta) || cuenta.getDiaCorte() == null) {
            throw new IllegalArgumentException("Solo una TDC con día de corte puede marcar el corte");
        }
        LocalDate hoy = LocalDate.now();
        if (CicloTdc.corteRealVigente(cuenta, hoy)) {
            throw new IllegalArgumentException("El corte de este ciclo ya está marcado");
        }
        if (hoy.getDayOfMonth() > cuenta.getDiaCorte()) {
            throw new IllegalArgumentException(
                    "El corte oficial de este mes ya pasó; el ciclo ya está cerrado");
        }
        String u = Sesion.usuario();
        List<MovimientoCuenta> movs =
                movimientoRepository.findByPropietarioAndCuentaIdOrderByFechaDescIdDesc(u, cuenta.getId());
        long hasta = 0L;
        for (MovimientoCuenta m : movs) {
            if (m.getId() != null && m.getId() > hasta) {
                hasta = m.getId();
            }
        }
        cuenta.setFechaCorteReal(hoy);
        cuenta.setCorteHastaMovId(hasta);
        Cuenta saved = cuentaRepository.save(cuenta);
        enriquecerSaldoAlCorte(saved);
        return saved;
    }

    @Transactional
    public Cuenta deshacerCorteTdc(Long id) {
        Cuenta cuenta = obtenerCuenta(id);
        if (!esCuentaTdc(cuenta)) {
            throw new IllegalArgumentException("Solo una TDC puede deshacer el corte");
        }
        cuenta.setFechaCorteReal(null);
        cuenta.setCorteHastaMovId(null);
        Cuenta saved = cuentaRepository.save(cuenta);
        enriquecerSaldoAlCorte(saved);
        return saved;
    }

    private static Integer normalizarMesesPrestamo(Integer meses) {
        if (meses == null || meses <= 1) {
            return null;
        }
        if (meses > 48) {
            throw new IllegalArgumentException("El plazo a meses debe ser entre 2 y 48");
        }
        return meses;
    }

    /** Plan en Mensuales para préstamo a N meses (cuota = total ÷ meses). */
    private void sincronizarPlanPrestamo(Cuenta cuenta, Integer meses, BigDecimal totalDeuda) {
        String u = Sesion.usuario();
        List<GastoMensual> planes = gastoMensualRepository.findByCuentaOrigenId(cuenta.getId());
        boolean aMeses = meses != null && meses > 1 && totalDeuda != null
                && totalDeuda.compareTo(BigDecimal.ZERO) > 0;
        if (!aMeses) {
            for (GastoMensual p : planes) {
                if (p.isActivo()) {
                    p.setActivo(false);
                    gastoMensualRepository.save(p);
                }
            }
            return;
        }
        CuotasPlan.Resultado cuotas = CuotasPlan.deTotal(totalDeuda, meses);
        BigDecimal cuota = cuotas.cuotaRegular();
        String motivo = truncar(
                "Préstamo - " + cuenta.getNombre() + " (" + meses + " meses)",
                120);
        GastoMensual plan = planes.stream().filter(GastoMensual::isActivo).findFirst()
                .orElse(planes.isEmpty() ? null : planes.get(0));
        if (plan == null) {
            plan = new GastoMensual();
            plan.setCuentaOrigenId(cuenta.getId());
            plan.setMesesRestantes(meses);
            plan.setActivo(true);
        } else {
            plan.setActivo(true);
            plan.setCuentaOrigenId(cuenta.getId());
            if (plan.getMesesRestantes() == null || plan.getMesesTotales() == null
                    || !plan.getMesesTotales().equals(meses)) {
                plan.setMesesRestantes(meses);
            }
        }
        plan.setMotivo(motivo);
        plan.setMonto(cuota);
        plan.setMesesTotales(meses);
        plan.setMontoTotal(totalDeuda);
        // Quincenal: sin día fijo para que el plan se reparta mitad en cada quincena.
        plan.setDiaPago(cuenta.isPagoQuincenal() ? null : cuenta.getDiaLimitePago());
        plan.setPropietario(u);
        if (plan.getMesesRestantes() != null && plan.getMesesRestantes() == 0) {
            plan.setActivo(false);
        }
        gastoMensualRepository.save(plan);
    }

    /**
     * Toda TDC nueva exige corte + límite de pago (desglose por ciclo / MSI).
     * Las ya existentes sin calendario pueden seguir hasta que se capturen.
     */
    private void normalizarDatosTdc(Cuenta cuenta, boolean nueva) {
        boolean tdc = cuenta.getTipo() != null && "TDC".equalsIgnoreCase(cuenta.getTipo().trim());
        if (!tdc) {
            // Otros tipos no usan estos campos; se dejan como estén (pueden quedar null).
            return;
        }
        if (nueva && (cuenta.getDiaCorte() == null || cuenta.getDiaLimitePago() == null)) {
            throw new IllegalArgumentException(
                    "Toda TDC necesita día de corte y día límite de pago (ej. 13 y 23)");
        }
        cuenta.setDiaCorte(validarDiaMes(cuenta.getDiaCorte(), "Día de corte"));
        cuenta.setDiaLimitePago(validarDiaMes(cuenta.getDiaLimitePago(), "Día límite de pago"));
        if (cuenta.getLimiteCredito() != null && cuenta.getLimiteCredito().compareTo(BigDecimal.ZERO) < 0) {
            throw new IllegalArgumentException("El límite de crédito no puede ser negativo");
        }
    }

    private static Integer validarDiaMes(Integer dia, String etiqueta) {
        if (dia == null) {
            return null;
        }
        if (dia < 1 || dia > 31) {
            throw new IllegalArgumentException(etiqueta + " debe ser entre 1 y 31");
        }
        return dia;
    }

    /**
     * Quita de la lista una cuenta en $0. No borra movimientos:
     * los abonos/cargos siguen contando en el saldo disponible.
     * TDC / Tienda no se archivan: se dejan de usar (bloqueo de compras).
     */
    @Transactional
    public void archivarCuenta(Long id) {
        Cuenta cuenta = obtenerCuenta(id);
        if (esCreditoCompras(cuenta)) {
            throw new IllegalArgumentException(
                    "Las TDC y tiendas no se eliminan; usa «Dejar de usar» para quitarlas de compras");
        }
        BigDecimal saldo = nullSafe(cuenta.getSaldoActual());
        if (saldo.compareTo(BigDecimal.ZERO) != 0) {
            throw new IllegalArgumentException("Solo puedes eliminar cuentas con saldo en $0");
        }
        cuenta.setArchivada(true);
        cuentaRepository.save(cuenta);
    }

    public List<MovimientoCuenta> movimientosDeCuenta(Long cuentaId) {
        String u = Sesion.usuario();
        obtenerCuenta(cuentaId);
        List<MovimientoCuenta> movs =
                movimientoRepository.findByPropietarioAndCuentaIdOrderByFechaDescIdDesc(u, cuentaId);
        enriquecerMovimientosConGasto(movs);
        return movs;
    }

    /** Marca cargos ligados a gasto TDC (meses / disposición) para la UI de Deudas. */
    private void enriquecerMovimientosConGasto(List<MovimientoCuenta> movs) {
        if (movs == null || movs.isEmpty()) {
            return;
        }
        List<Long> ids = movs.stream()
                .map(MovimientoCuenta::getId)
                .filter(Objects::nonNull)
                .toList();
        if (ids.isEmpty()) {
            return;
        }
        Map<Long, Long> cuentaPorMov = new HashMap<>();
        for (MovimientoCuenta m : movs) {
            if (m.getId() != null && m.getCuenta() != null) {
                cuentaPorMov.put(m.getId(), m.getCuenta().getId());
            }
        }
        Map<Long, Gasto> porMov = new HashMap<>();
        for (Gasto g : gastoRepository.findByMovimientoIdIn(ids)) {
            Long mid = g.getMovimientoId();
            if (mid == null) {
                continue;
            }
            Gasto prev = porMov.get(mid);
            if (prev == null) {
                porMov.put(mid, g);
                continue;
            }
            Long cuentaMov = cuentaPorMov.get(mid);
            boolean prevOk = cuentaMov != null && cuentaMov.equals(prev.getCuentaId());
            boolean curOk = cuentaMov != null && cuentaMov.equals(g.getCuentaId());
            if (curOk && !prevOk) {
                porMov.put(mid, g);
            } else if (curOk == prevOk && g.getId() < prev.getId()) {
                porMov.put(mid, g);
            }
        }
        for (MovimientoCuenta m : movs) {
            Gasto g = porMov.get(m.getId());
            if (g == null) {
                continue;
            }
            m.setGastoId(g.getId());
            m.setFormaPagoGasto(g.getFormaPago());
            if (g.getMeses() != null && g.getMeses() > 1) {
                m.setMeses(g.getMeses());
            }
        }
    }

    @Transactional
    public MovimientoCuenta agregarMovimiento(Long cuentaId, MovimientoCuenta mov) {
        String u = Sesion.usuario();
        validarMovimientoEntrada(mov);
        Cuenta cuenta = obtenerCuenta(cuentaId);
        if (esCuentaTdc(cuenta) && "CARGO".equals(mov.getTipo())) {
            throw new IllegalArgumentException(
                    "En TDC las compras se registran en Gastos (pago con tarjeta)");
        }
        if (esCuentaTienda(cuenta) && cuenta.isBloqueada() && "CARGO".equals(mov.getTipo())) {
            throw new IllegalArgumentException(
                    "La tienda «" + cuenta.getNombre() + "» está bloqueada; no admite compras nuevas");
        }
        if (esPrestamoOtorgado(cuenta.getTipo()) && esCargoPrestamo(mov.getTipo())) {
            exigirSaldoDisponible(u, mov.getMonto());
        }
        if (!esPrestamoOtorgado(cuenta.getTipo())
                && ("ABONO".equals(mov.getTipo()) || "REEMBOLSO".equals(mov.getTipo()))) {
            exigirSaldoDisponible(u, mov.getMonto());
        }
        mov.setId(null);
        mov.setCuenta(cuenta);
        mov.setPropietario(u);
        if (mov.getConcepto() == null || mov.getConcepto().isBlank()) {
            mov.setConcepto(null);
        }
        MovimientoCuenta saved = movimientoRepository.save(mov);
        aplicarSaldo(cuenta, mov.getTipo(), mov.getMonto());
        sincronizarSaldoPrestamoOtorgado(cuenta);
        cuentaRepository.save(cuenta);
        if ("ABONO".equals(saved.getTipo())) {
            autoMarcarCuotasTrasPrimerAbonoDelMes(cuenta, saved.getFecha());
        }
        return saved;
    }

    /**
     * Primer abono del mes en esa deuda/TDC: marca 1 cuota en cada plan «a meses»
     * ligado (disposición/MSI o préstamo). Así no hay que pulsar «Pagué 1 cuota»
     * si ya registraste el pago de la tarjeta.
     */
    private void autoMarcarCuotasTrasPrimerAbonoDelMes(Cuenta cuenta, LocalDate fechaAbono) {
        if (cuenta == null || cuenta.getId() == null || esPrestamoOtorgado(cuenta.getTipo())) {
            return;
        }
        LocalDate fecha = fechaAbono != null ? fechaAbono : LocalDate.now();
        YearMonth ym = YearMonth.from(fecha);
        long abonosMes = movimientoRepository.countAbonosCuentaEntre(
                Sesion.usuario(), cuenta.getId(), ym.atDay(1), ym.atEndOfMonth());
        if (abonosMes != 1) {
            return;
        }
        for (GastoMensual plan : planesAMesesDeCuenta(cuenta.getId())) {
            if (!plan.isActivo() || !plan.isAMeses()) continue;
            Integer rest = plan.getMesesRestantes();
            if (rest == null || rest <= 0) continue;
            marcarCuotaMensual(plan.getId());
        }
    }

    private List<GastoMensual> planesAMesesDeCuenta(Long cuentaId) {
        List<GastoMensual> out = new ArrayList<>(gastoMensualRepository.findByCuentaOrigenId(cuentaId));
        String u = Sesion.usuario();
        for (GastoMensual g : gastoMensualRepository.findByPropietarioAndActivoTrueOrderByMotivoAsc(u)) {
            if (g.getGastoOrigenId() == null || !g.isAMeses()) continue;
            if (out.stream().anyMatch(x -> Objects.equals(x.getId(), g.getId()))) continue;
            gastoRepository.findById(g.getGastoOrigenId()).ifPresent(gasto -> {
                if (cuentaId.equals(gasto.getCuentaId())) {
                    out.add(g);
                }
            });
        }
        return out;
    }

    @Transactional
    public MovimientoCuenta actualizarMovimiento(Long cuentaId, Long movimientoId, MovimientoCuenta cambios) {
        String u = Sesion.usuario();
        validarMovimientoEntrada(cambios);
        Cuenta cuenta = obtenerCuenta(cuentaId);
        MovimientoCuenta existing = movimientoRepository.findById(movimientoId)
                .orElseThrow(() -> new IllegalArgumentException("Movimiento no encontrado"));
        exigirPropietario(u, existing.getPropietario());
        if (existing.getCuenta() == null || !cuentaId.equals(existing.getCuenta().getId())) {
            throw new IllegalArgumentException("El movimiento no pertenece a esta cuenta");
        }

        if (gastoDeMovimiento(movimientoId).isPresent()) {
            throw new IllegalArgumentException(
                    "Este cargo viene de Gastos; edítalo ahí para que se actualicen Deudas y Mensuales.");
        }

        if (esPrestamoOtorgado(cuenta.getTipo()) && esCargoPrestamo(cambios.getTipo())) {
            BigDecimal disponible = nullSafe(calcularEsperadoActual(u))
                    .subtract(efectoLiquidezPrestamo(existing.getTipo(), existing.getMonto()));
            if (disponible.compareTo(cambios.getMonto()) < 0) {
                throw new IllegalArgumentException("Saldo insuficiente");
            }
        }
        String tipoNuevo = cambios.getTipo().trim().toUpperCase(Locale.ROOT);
        if (!esPrestamoOtorgado(cuenta.getTipo())
                && ("ABONO".equals(tipoNuevo) || "REEMBOLSO".equals(tipoNuevo))) {
            BigDecimal disponible = nullSafe(calcularEsperadoActual(u));
            String tipoPrev = existing.getTipo() == null ? "" : existing.getTipo().trim().toUpperCase(Locale.ROOT);
            if ("ABONO".equals(tipoPrev) || "REEMBOLSO".equals(tipoPrev)) {
                disponible = disponible.add(nullSafe(existing.getMonto()));
            }
            if (disponible.compareTo(cambios.getMonto()) < 0) {
                throw new IllegalArgumentException("Saldo insuficiente");
            }
        }

        revertirSaldo(cuenta, existing.getTipo(), existing.getMonto());
        existing.setFecha(cambios.getFecha());
        existing.setTipo(cambios.getTipo().trim().toUpperCase(Locale.ROOT));
        existing.setMonto(cambios.getMonto());
        if (cambios.getConcepto() == null || cambios.getConcepto().isBlank()) {
            existing.setConcepto(null);
        } else {
            existing.setConcepto(cambios.getConcepto());
        }
        MovimientoCuenta saved = movimientoRepository.save(existing);
        aplicarSaldo(cuenta, saved.getTipo(), saved.getMonto());
        sincronizarSaldoPrestamoOtorgado(cuenta);
        cuentaRepository.save(cuenta);
        sincronizarGastoDesdeMovimiento(saved);
        return saved;
    }

    @Transactional
    public void eliminarMovimiento(Long cuentaId, Long movimientoId) {
        String u = Sesion.usuario();
        Cuenta cuenta = obtenerCuenta(cuentaId);
        MovimientoCuenta existing = movimientoRepository.findById(movimientoId)
                .orElseThrow(() -> new IllegalArgumentException("Movimiento no encontrado"));
        exigirPropietario(u, existing.getPropietario());
        if (existing.getCuenta() == null || !cuentaId.equals(existing.getCuenta().getId())) {
            throw new IllegalArgumentException("El movimiento no pertenece a esta cuenta");
        }
        // Si el cargo nació de un gasto TDC, borra también gasto + plan (sin tocar saldo 2 veces)
        gastoDeMovimiento(movimientoId).ifPresent(g -> {
            for (GastoMensual p : gastoMensualRepository.findByGastoOrigenId(g.getId())) {
                if (p.isActivo()) {
                    p.setActivo(false);
                    gastoMensualRepository.save(p);
                }
            }
            g.setMovimientoId(null);
            gastoRepository.delete(g);
        });
        revertirSaldo(cuenta, existing.getTipo(), existing.getMonto());
        movimientoRepository.delete(existing);
        sincronizarSaldoPrestamoOtorgado(cuenta);
        cuentaRepository.save(cuenta);
    }

    /**
     * Un cargo TDC ligado a un gasto: al editar la deuda se actualiza el gasto
     * y el plan a meses (misma compra, un solo monto en deuda).
     */
    private void sincronizarGastoDesdeMovimiento(MovimientoCuenta mov) {
        if (mov.getId() == null) {
            return;
        }
        gastoDeMovimiento(mov.getId()).ifPresent(g -> {
            if (esFormaDisposicion(g.getFormaPago())) {
                // Cargo = total del banco (con interés). El efectivo recibido no cambia aquí.
                g.setTotalDeuda(mov.getMonto());
                String base = g.getMotivo() != null && !g.getMotivo().isBlank()
                        ? g.getMotivo()
                        : "Disposición de efectivo";
                mov.setConcepto(conceptoCargoTdc(g, base, mov.getMonto()));
                movimientoRepository.save(mov);
            } else {
                g.setMonto(mov.getMonto());
                if (mov.getConcepto() != null && !mov.getConcepto().isBlank()) {
                    g.setMotivo(mov.getConcepto());
                }
            }
            g.setFecha(mov.getFecha());
            if (mov.getCuenta() != null) {
                g.setCuenta(mov.getCuenta());
            }
            Gasto guardado = gastoRepository.save(g);
            String concepto = guardado.getMotivo() != null && !guardado.getMotivo().isBlank()
                    ? guardado.getMotivo()
                    : "Gasto " + guardado.getCategoria();
            sincronizarPlanMeses(guardado, concepto);
        });
    }

    /**
     * Resuelve el gasto ligado a un cargo. Si por datos viejos hay más de uno,
     * conserva el de la misma TDC (o el más viejo) y suelta el resto.
     */
    private java.util.Optional<Gasto> gastoDeMovimiento(Long movimientoId) {
        if (movimientoId == null) {
            return java.util.Optional.empty();
        }
        List<Gasto> ligados = gastoRepository.findByMovimientoIdOrderByIdAsc(movimientoId);
        if (ligados.isEmpty()) {
            return java.util.Optional.empty();
        }
        if (ligados.size() == 1) {
            return java.util.Optional.of(ligados.get(0));
        }
        Long cuentaId = movimientoRepository.findById(movimientoId)
                .map(MovimientoCuenta::getCuenta)
                .map(Cuenta::getId)
                .orElse(null);
        Gasto keep = ligados.stream()
                .filter(g -> cuentaId != null && cuentaId.equals(g.getCuentaId()))
                .findFirst()
                .orElse(ligados.get(0));
        for (Gasto g : ligados) {
            if (!g.getId().equals(keep.getId())) {
                g.setMovimientoId(null);
                gastoRepository.save(g);
            }
        }
        return java.util.Optional.of(keep);
    }

    private void validarMovimientoEntrada(MovimientoCuenta mov) {
        if (mov.getFecha() != null && mov.getFecha().isAfter(LocalDate.now())) {
            throw new IllegalArgumentException("La fecha no puede ser mayor a hoy");
        }
        if (mov.getMonto() == null || mov.getMonto().compareTo(BigDecimal.ZERO) == 0) {
            throw new IllegalArgumentException("El monto no puede ser cero");
        }
        if (mov.getTipo() == null || mov.getTipo().isBlank()) {
            throw new IllegalArgumentException("El tipo de movimiento es obligatorio");
        }
        String tipo = mov.getTipo().trim().toUpperCase(Locale.ROOT);
        if (!Set.of("ABONO", "CARGO", "INTERES", "REEMBOLSO", "CONDONACION").contains(tipo)) {
            throw new IllegalArgumentException("Tipo de movimiento inválido");
        }
        // INTERES puede ser negativo (ajuste/condonación de rédito); el resto debe ser > 0.
        if (!"INTERES".equals(tipo) && mov.getMonto().compareTo(BigDecimal.ZERO) < 0) {
            throw new IllegalArgumentException("El monto debe ser mayor a cero");
        }
        mov.setTipo(tipo);
    }

    private void exigirSaldoDisponible(String u, BigDecimal monto) {
        BigDecimal disponible = nullSafe(calcularEsperadoActual(u));
        if (disponible.compareTo(monto) < 0) {
            throw new IllegalArgumentException("No te alcanza el disponible");
        }
    }

    /** Efecto en liquidez de un movimiento prestamista: CARGO negativo, cobro positivo. */
    private static BigDecimal efectoLiquidezPrestamo(String tipo, BigDecimal monto) {
        if (tipo == null || monto == null) {
            return BigDecimal.ZERO;
        }
        return switch (tipo.toUpperCase(Locale.ROOT)) {
            case "CARGO" -> monto.negate();
            case "ABONO", "REEMBOLSO" -> monto;
            default -> BigDecimal.ZERO;
        };
    }

    private static boolean esPrestamoOtorgado(String tipo) {
        return tipo != null && "PRESTAMO_OTORGADO".equalsIgnoreCase(tipo.trim());
    }

    private static boolean esPrestamoRecibido(String tipo) {
        return tipo != null && "PRESTAMO".equalsIgnoreCase(tipo.trim());
    }

    private static boolean esCuentaTdc(Cuenta cuenta) {
        return cuenta != null && cuenta.getTipo() != null
                && "TDC".equalsIgnoreCase(cuenta.getTipo().trim());
    }

    private static boolean esCuentaTienda(Cuenta cuenta) {
        return cuenta != null && cuenta.getTipo() != null
                && "TIENDA".equalsIgnoreCase(cuenta.getTipo().trim());
    }

    /** TDC / Tienda: crédito para compras; no se archivan. */
    private static boolean esCreditoCompras(Cuenta cuenta) {
        return esCuentaTdc(cuenta) || esCuentaTienda(cuenta);
    }

    private static boolean esCargoPrestamo(String tipo) {
        return tipo != null && "CARGO".equalsIgnoreCase(tipo.trim());
    }

    private void aplicarSaldo(Cuenta cuenta, String tipo, BigDecimal monto) {
        if (tipo == null) return;
        switch (tipo.toUpperCase(Locale.ROOT)) {
            case "ABONO", "REEMBOLSO", "CONDONACION" ->
                    cuenta.setSaldoActual(cuenta.getSaldoActual().subtract(monto));
            case "CARGO", "INTERES" -> cuenta.setSaldoActual(cuenta.getSaldoActual().add(monto));
            default -> { }
        }
    }

    /**
     * Prestamista: el saldo debe cuadrar con el ledger (misma cifra que «Te deben»).
     * Reconstruye desde movimientos por si hubo desfase histórico.
     */
    private void sincronizarSaldoPrestamoOtorgado(Cuenta cuenta) {
        if (cuenta == null || cuenta.getId() == null || !esPrestamoOtorgado(cuenta.getTipo())) {
            return;
        }
        String u = cuenta.getPropietario();
        if (u == null || u.isBlank()) {
            return;
        }
        BigDecimal saldo = BigDecimal.ZERO;
        for (MovimientoCuenta m : movimientoRepository
                .findByPropietarioAndCuentaIdOrderByFechaDescIdDesc(u, cuenta.getId())) {
            if (m.getMonto() == null || m.getTipo() == null) continue;
            String tipo = m.getTipo().trim().toUpperCase(Locale.ROOT);
            switch (tipo) {
                case "CARGO", "INTERES" -> saldo = saldo.add(m.getMonto());
                case "ABONO", "REEMBOLSO", "CONDONACION" -> saldo = saldo.subtract(m.getMonto());
                default -> { }
            }
        }
        cuenta.setSaldoActual(saldo.setScale(2, RoundingMode.HALF_UP));
    }

    private void revertirSaldo(Cuenta cuenta, String tipo, BigDecimal monto) {
        if (tipo == null) return;
        switch (tipo.toUpperCase(Locale.ROOT)) {
            case "ABONO", "REEMBOLSO", "CONDONACION" ->
                    cuenta.setSaldoActual(cuenta.getSaldoActual().add(monto));
            case "CARGO", "INTERES" -> cuenta.setSaldoActual(cuenta.getSaldoActual().subtract(monto));
            default -> { }
        }
    }

    /**
     * Liquidación anticipada (estilo Coppel): pagas menos que el saldo;
     * el resto se condona (baja deuda, no toca disponible).
     */
    @Transactional
    public Map<String, Object> liquidarCuenta(Long cuentaId, LocalDate fecha, BigDecimal montoPago) {
        String u = Sesion.usuario();
        Cuenta cuenta = obtenerCuenta(cuentaId);
        if (esPrestamoOtorgado(cuenta.getTipo())) {
            throw new IllegalArgumentException("Usa cobros normales en cuentas prestamista");
        }
        BigDecimal saldo = nullSafe(cuenta.getSaldoActual());
        if (saldo.compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Esta deuda ya está en $0");
        }
        if (fecha == null) {
            fecha = LocalDate.now();
        }
        if (fecha.isAfter(LocalDate.now())) {
            throw new IllegalArgumentException("La fecha no puede ser mayor a hoy");
        }
        BigDecimal pago = nullSafe(montoPago);
        if (pago.compareTo(BigDecimal.ZERO) < 0) {
            throw new IllegalArgumentException("El monto a pagar no puede ser negativo");
        }
        if (pago.compareTo(saldo) > 0) {
            throw new IllegalArgumentException("El monto a pagar no puede ser mayor al saldo");
        }
        if (pago.compareTo(new BigDecimal("0.005")) > 0) {
            exigirSaldoDisponible(u, pago);
        }
        BigDecimal condona = saldo.subtract(pago);
        MovimientoCuenta abonoMov = null;
        MovimientoCuenta condonaMov = null;

        if (pago.compareTo(new BigDecimal("0.005")) > 0) {
            MovimientoCuenta mov = new MovimientoCuenta();
            mov.setCuenta(cuenta);
            mov.setPropietario(u);
            mov.setFecha(fecha);
            mov.setTipo("ABONO");
            mov.setMonto(pago);
            mov.setConcepto("Liquidación");
            abonoMov = movimientoRepository.save(mov);
            aplicarSaldo(cuenta, "ABONO", pago);
        }
        if (condona.compareTo(new BigDecimal("0.005")) > 0) {
            MovimientoCuenta mov = new MovimientoCuenta();
            mov.setCuenta(cuenta);
            mov.setPropietario(u);
            mov.setFecha(fecha);
            mov.setTipo("CONDONACION");
            mov.setMonto(condona);
            mov.setConcepto("Condonación por liquidación");
            condonaMov = movimientoRepository.save(mov);
            aplicarSaldo(cuenta, "CONDONACION", condona);
        }
        if (abonoMov == null && condonaMov == null) {
            throw new IllegalArgumentException("Indica un monto a pagar o condona el saldo");
        }
        // Cierre limpio a $0 (evita residuos de centavos).
        cuenta.setSaldoActual(BigDecimal.ZERO.setScale(2));
        cuentaRepository.save(cuenta);
        enriquecerSaldoAlCorte(cuenta);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cuenta", cuenta);
        out.put("montoPagado", pago);
        out.put("montoCondonado", condona.max(BigDecimal.ZERO));
        out.put("abonoId", abonoMov != null ? abonoMov.getId() : null);
        out.put("condonacionId", condonaMov != null ? condonaMov.getId() : null);
        return out;
    }

    public SaldoSnapshot saldoActual() {
        String u = Sesion.usuario();
        return saldoRepository.findFirstByPropietarioOrderByFechaDescIdDesc(u).orElse(null);
    }

    public List<SaldoSnapshot> listarSaldos() {
        String u = Sesion.usuario();
        return saldoRepository.findByPropietarioOrderByFechaDescIdDesc(u);
    }

    /**
     * Disponible / “Debería tener” =
     *   dinero contado en el último corte (efectivo + apps)
     *   + ingresos + disposiciones TDC + cargos de préstamo recibido
     *   − gastos líquidos − abonos − préstamos otorgados + cobros
     *     posteriores a ese corte.
     * <p>
     * Así, al guardar un corte no se pone en 0: partes del efectivo que
     * acabas de contar y luego sumas/restas lo nuevo. Los gastos TDC no entran;
     * las disposiciones y el desembolso de un préstamo (tipo PRESTAMO) sí suman.
     */
    @Transactional
    public BigDecimal calcularEsperadoActual() {
        return calcularEsperadoActual(Sesion.usuario());
    }

    /**
     * Dos ledgers independientes (misma base del último corte).
     * <p>
     * Al pagar una TDC de $500 con cargos mixtos, el pago se parte así:
     * <ol>
     *   <li>Hasta el total de cargos «Compartido - …» en esa tarjeta → lado compartidos</li>
     *   <li>El resto del pago → tu dinero (gastos personales en la misma TDC)</li>
     * </ol>
     * Del lado compartidos, el efectivo solo baja hasta lo que te hayan abonado;
     * si cubriste tú su parte, eso resta de propios.
     */
    public record EsperadoDesglose(BigDecimal total, BigDecimal propios, BigDecimal compartido) {}

    @Transactional
    public EsperadoDesglose calcularEsperadoDesglose() {
        String u = Sesion.usuario();
        SaldoSnapshot corte = saldoRepository.findFirstByPropietarioOrderByFechaDescIdDesc(u).orElse(null);
        BigDecimal base = BigDecimal.ZERO;
        long ingId = 0L;
        long gasId = 0L;
        long movId = 0L;
        if (corte != null) {
            asegurarMarcasCorte(u, corte);
            base = dineroContadoDelCorte(corte);
            ingId = corte.getUltimoIngresoId() == null ? 0L : corte.getUltimoIngresoId();
            gasId = corte.getUltimoGastoId() == null ? 0L : corte.getUltimoGastoId();
            movId = corte.getUltimoMovimientoId() == null ? 0L : corte.getUltimoMovimientoId();
        }

        BigDecimal ingAll = ingId <= 0
                ? nullSafe(ingresoRepository.sumaTotal(u))
                : nullSafe(ingresoRepository.sumaDespuesDeId(u, ingId));
        BigDecimal ingComp = ingId <= 0
                ? nullSafe(ingresoRepository.sumaCompartidoTotal(u))
                : nullSafe(ingresoRepository.sumaCompartidoDespuesDeId(u, ingId));
        BigDecimal gasAll = gasId <= 0
                ? nullSafe(gastoRepository.sumaLiquidaTotal(u))
                : nullSafe(gastoRepository.sumaLiquidaDespuesDeId(u, gasId));
        BigDecimal gasComp = gasId <= 0
                ? nullSafe(gastoRepository.sumaLiquidaCompartidoTotal(u))
                : nullSafe(gastoRepository.sumaLiquidaCompartidoDespuesDeId(u, gasId));
        // Cargos Compartido en TDC: total histórico (pueden ser de cortes previos).
        BigDecimal cargosCompTdc = nullSafe(gastoRepository.sumaTarjetaCompartidoTotal(u));
        BigDecimal disposiciones = gasId <= 0
                ? nullSafe(gastoRepository.sumaDisposicionesTotal(u))
                : nullSafe(gastoRepository.sumaDisposicionesDespuesDeId(u, gasId));
        BigDecimal abonosAll = movId <= 0
                ? nullSafe(movimientoRepository.sumaAbonosTotal(u))
                : nullSafe(movimientoRepository.sumaAbonosDespuesDeId(u, movId));
        BigDecimal abonosACuentasCompTotal = nullSafe(movimientoRepository.sumaAbonosCuentasCompartidoTotal(u));
        BigDecimal abonosACuentasComp = movId <= 0
                ? abonosACuentasCompTotal
                : nullSafe(movimientoRepository.sumaAbonosCuentasCompartidoDespuesDeId(u, movId));
        BigDecimal prestamos = movId <= 0
                ? nullSafe(movimientoRepository.sumaPrestamosOtorgadosTotal(u))
                : nullSafe(movimientoRepository.sumaPrestamosOtorgadosDespuesDeId(u, movId));
        BigDecimal cobros = movId <= 0
                ? nullSafe(movimientoRepository.sumaCobrosPrestamoOtorgadoTotal(u))
                : nullSafe(movimientoRepository.sumaCobrosPrestamoOtorgadoDespuesDeId(u, movId));
        BigDecimal prestamosRecibidos = movId <= 0
                ? nullSafe(movimientoRepository.sumaCargosPrestamoRecibidoTotal(u, prestamoDisponibleDesde))
                : nullSafe(movimientoRepository.sumaCargosPrestamoRecibidoDespuesDeId(
                        u, prestamoDisponibleDesde, movId));

        // Pago a la TDC: solo la parte que cubre cargos Compartido aún no cubiertos.
        // Ej. TDC $500 = $300 Netflix compartido + $200 tuyos → del pago, máx. $300 a compartidos.
        BigDecimal abonosPreviosACuentas = abonosACuentasCompTotal.subtract(abonosACuentasComp);
        if (abonosPreviosACuentas.compareTo(BigDecimal.ZERO) < 0) {
            abonosPreviosACuentas = BigDecimal.ZERO;
        }
        BigDecimal cargosCompPendientes = cargosCompTdc.subtract(abonosPreviosACuentas);
        if (cargosCompPendientes.compareTo(BigDecimal.ZERO) < 0) {
            cargosCompPendientes = BigDecimal.ZERO;
        }
        BigDecimal pagoHaciaCargosComp = abonosACuentasComp.min(cargosCompPendientes);

        // Efectivo de personas: solo baja el pool hasta lo abonado.
        BigDecimal poolBruto = ingComp.subtract(gasComp);
        if (poolBruto.compareTo(BigDecimal.ZERO) < 0) {
            poolBruto = BigDecimal.ZERO;
        }
        BigDecimal pagadoConDineroCompartido = pagoHaciaCargosComp.min(poolBruto);
        BigDecimal compartido = poolBruto.subtract(pagadoConDineroCompartido);

        // Tu dinero paga: abonos personales + parte personal de la TDC + lo que flotaste de compartidos
        BigDecimal abonosDesdePropios = abonosAll.subtract(pagadoConDineroCompartido);

        BigDecimal propios = base
                .add(ingAll.subtract(ingComp))
                .add(disposiciones)
                .add(prestamosRecibidos)
                .subtract(gasAll.subtract(gasComp))
                .subtract(abonosDesdePropios)
                .subtract(prestamos)
                .add(cobros);

        BigDecimal total = propios.add(compartido);
        return new EsperadoDesglose(total, propios, compartido);
    }

    private BigDecimal calcularEsperadoActual(String u) {
        SaldoSnapshot corte = saldoRepository.findFirstByPropietarioOrderByFechaDescIdDesc(u).orElse(null);
        if (corte == null) {
            return flujoDisponible(u, 0L, 0L, 0L);
        }
        asegurarMarcasCorte(u, corte);
        long ingId = corte.getUltimoIngresoId() == null ? 0L : corte.getUltimoIngresoId();
        long gasId = corte.getUltimoGastoId() == null ? 0L : corte.getUltimoGastoId();
        long movId = corte.getUltimoMovimientoId() == null ? 0L : corte.getUltimoMovimientoId();
        return dineroContadoDelCorte(corte).add(flujoDisponible(u, ingId, gasId, movId));
    }

    /** Efectivo + apps del corte (Tuve). Si no hay montos, usa saldoTotal. */
    private BigDecimal dineroContadoDelCorte(SaldoSnapshot corte) {
        BigDecimal contado = nullSafe(corte.getTotalFisico())
                .add(nullSafe(corte.getDineroBbva()))
                .add(nullSafe(corte.getDineroMercadoLibre()))
                .add(nullSafe(corte.getDineroNu()))
                .add(nullSafe(corte.getDineroDidi()));
        if (contado.compareTo(BigDecimal.ZERO) == 0) {
            return nullSafe(corte.getSaldoTotal());
        }
        return contado;
    }

    /** Flujo después de los ids (0 = desde el inicio). Sin base del corte. */
    private BigDecimal flujoDisponible(String u, long despuesIngresoId, long despuesGastoId, long despuesMovId) {
        BigDecimal ingresos = despuesIngresoId <= 0
                ? nullSafe(ingresoRepository.sumaTotal(u))
                : nullSafe(ingresoRepository.sumaDespuesDeId(u, despuesIngresoId));
        BigDecimal gastos = despuesGastoId <= 0
                ? nullSafe(gastoRepository.sumaLiquidaTotal(u))
                : nullSafe(gastoRepository.sumaLiquidaDespuesDeId(u, despuesGastoId));
        BigDecimal disposiciones = despuesGastoId <= 0
                ? nullSafe(gastoRepository.sumaDisposicionesTotal(u))
                : nullSafe(gastoRepository.sumaDisposicionesDespuesDeId(u, despuesGastoId));
        BigDecimal abonos = despuesMovId <= 0
                ? nullSafe(movimientoRepository.sumaAbonosTotal(u))
                : nullSafe(movimientoRepository.sumaAbonosDespuesDeId(u, despuesMovId));
        BigDecimal prestamos = despuesMovId <= 0
                ? nullSafe(movimientoRepository.sumaPrestamosOtorgadosTotal(u))
                : nullSafe(movimientoRepository.sumaPrestamosOtorgadosDespuesDeId(u, despuesMovId));
        BigDecimal cobros = despuesMovId <= 0
                ? nullSafe(movimientoRepository.sumaCobrosPrestamoOtorgadoTotal(u))
                : nullSafe(movimientoRepository.sumaCobrosPrestamoOtorgadoDespuesDeId(u, despuesMovId));
        BigDecimal prestamosRecibidos = despuesMovId <= 0
                ? nullSafe(movimientoRepository.sumaCargosPrestamoRecibidoTotal(u, prestamoDisponibleDesde))
                : nullSafe(movimientoRepository.sumaCargosPrestamoRecibidoDespuesDeId(
                        u, prestamoDisponibleDesde, despuesMovId));
        return ingresos.add(disposiciones).add(prestamosRecibidos)
                .subtract(gastos).subtract(abonos).subtract(prestamos).add(cobros);
    }

    /** Cada guardado es un corte nuevo (historial); no sobrescribe el anterior. */
    @Transactional
    public SaldoSnapshot guardarSaldo(SaldoSnapshot saldo) {
        String u = Sesion.usuario();
        validarCorteNoVacio(saldo);
        saldo.setId(null);
        saldo.setPropietario(u);
        marcarPuntoDeCorte(u, saldo);
        return saldoRepository.save(saldo);
    }

    public SaldoSnapshot actualizarSaldo(Long id, SaldoSnapshot datos) {
        String u = Sesion.usuario();
        SaldoSnapshot existing = saldoRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Corte no encontrado"));
        exigirPropietario(u, existing.getPropietario());
        validarCorteNoVacio(datos);
        existing.setFecha(datos.getFecha());
        existing.setSaldoTotal(datos.getSaldoTotal() != null ? datos.getSaldoTotal() : BigDecimal.ZERO);
        existing.setTotalFisico(datos.getTotalFisico());
        existing.setDineroBbva(datos.getDineroBbva());
        existing.setDineroMercadoLibre(datos.getDineroMercadoLibre());
        existing.setDineroNu(datos.getDineroNu());
        existing.setDineroDidi(datos.getDineroDidi());
        return saldoRepository.save(existing);
    }

    /**
     * Cortes sin marcas (o con el backfill ingenuo de "inicio del día"):
     * se infiere qué movimientos del mismo día ya venían en el saldoTotal
     * comparando con el corte anterior.
     */
    private void asegurarMarcasCorte(String u, SaldoSnapshot corte) {
        LocalDate fecha = corte.getFecha() != null ? corte.getFecha() : LocalDate.now();
        Long inicioDiaGasto = gastoRepository.maxIdAntesDe(u, fecha);
        boolean incompleto = corte.getUltimoGastoId() == null
                || corte.getUltimoIngresoId() == null
                || corte.getUltimoMovimientoId() == null;
        boolean backfillIngenuo = corte.getUltimoGastoId() != null
                && corte.getUltimoGastoId().equals(inicioDiaGasto);
        if (!incompleto && !backfillIngenuo) {
            return;
        }

        Long[] marcas = inferirMarcasDesdeCorteAnterior(u, corte, fecha, inicioDiaGasto);
        corte.setUltimoIngresoId(marcas[0]);
        corte.setUltimoGastoId(marcas[1]);
        corte.setUltimoMovimientoId(marcas[2]);
        saldoRepository.save(corte);
    }

    /**
     * @return [ultimoIngresoId, ultimoGastoId, ultimoMovimientoId]
     */
    private Long[] inferirMarcasDesdeCorteAnterior(
            String u, SaldoSnapshot corte, LocalDate fecha, Long inicioDiaGasto) {
        Long markIng = ingresoRepository.maxIdAntesDe(u, fecha);
        Long markGas = inicioDiaGasto;
        Long markMov = movimientoRepository.maxIdAntesDe(u, fecha);

        SaldoSnapshot prev = corteAnterior(u, corte);
        if (prev == null) {
            return new Long[]{markIng, markGas, markMov};
        }

        // Reducción neta ya reflejada en este corte respecto al anterior.
        BigDecimal netoEnCorte = nullSafe(prev.getSaldoTotal()).subtract(nullSafe(corte.getSaldoTotal()));
        if (netoEnCorte.compareTo(BigDecimal.ZERO) == 0) {
            return new Long[]{markIng, markGas, markMov};
        }

        List<Gasto> liquidosDia = gastoRepository
                .findByPropietarioAndFechaBetweenOrderByFechaDescIdDesc(u, fecha, fecha)
                .stream()
                .filter(this::esGastoLiquido)
                .sorted((a, b) -> Long.compare(a.getId(), b.getId()))
                .toList();

        BigDecimal acc = BigDecimal.ZERO;
        for (Gasto g : liquidosDia) {
            acc = acc.add(nullSafe(g.getMonto()));
            markGas = g.getId();
            if (acc.compareTo(netoEnCorte) == 0) {
                break;
            }
            if (acc.compareTo(netoEnCorte) > 0) {
                // No cuadra solo con gastos: dejar marca de inicio de día.
                markGas = inicioDiaGasto;
                break;
            }
        }
        return new Long[]{markIng, markGas, markMov};
    }

    private SaldoSnapshot corteAnterior(String u, SaldoSnapshot corte) {
        if (corte.getId() == null) {
            return null;
        }
        for (SaldoSnapshot s : saldoRepository.findByPropietarioOrderByFechaDescIdDesc(u)) {
            if (s.getId() != null && s.getId() < corte.getId()) {
                return s;
            }
        }
        return null;
    }

    private boolean esGastoLiquido(Gasto g) {
        return !esFormaConTdc(g.getFormaPago());
    }

    private static boolean esFormaConTdc(String formaPago) {
        if (formaPago == null || formaPago.isBlank()) return false;
        String fp = formaPago.trim().toUpperCase(Locale.ROOT);
        return "TARJETA".equals(fp) || "DISPOSICION".equals(fp);
    }

    private static boolean esFormaDisposicion(String formaPago) {
        return formaPago != null && "DISPOSICION".equalsIgnoreCase(formaPago.trim());
    }

    private void marcarPuntoDeCorte(String u, SaldoSnapshot saldo) {
        saldo.setUltimoIngresoId(ingresoRepository.maxId(u));
        saldo.setUltimoGastoId(gastoRepository.maxId(u));
        saldo.setUltimoMovimientoId(movimientoRepository.maxId(u));
    }

    public void eliminarSaldo(Long id) {
        String u = Sesion.usuario();
        SaldoSnapshot existing = saldoRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Corte no encontrado"));
        exigirPropietario(u, existing.getPropietario());
        saldoRepository.delete(existing);
    }

    private static void validarCorteNoVacio(SaldoSnapshot s) {
        BigDecimal real = nz(s.getTotalFisico())
                .add(nz(s.getDineroBbva()))
                .add(nz(s.getDineroMercadoLibre()))
                .add(nz(s.getDineroNu()))
                .add(nz(s.getDineroDidi()));
        if (real.compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("No se puede guardar un corte vacío: captura al menos un monto real");
        }
    }

    private static BigDecimal nz(BigDecimal v) {
        return v != null ? v : BigDecimal.ZERO;
    }

    public List<DenominacionEfectivo> listarDenominaciones() {
        String u = Sesion.usuario();
        return denominacionRepository.findByPropietarioOrderByValorDesc(u);
    }

    @Transactional
    public List<DenominacionEfectivo> guardarDenominaciones(List<DenominacionEfectivo> items) {
        String u = Sesion.usuario();
        denominacionRepository.deleteByPropietario(u);
        for (DenominacionEfectivo d : items) {
            d.setId(null);
            d.setPropietario(u);
        }
        return denominacionRepository.saveAll(items);
    }

    /** Unifica categorías duplicadas ya guardadas (Yo/yo, etc.) del usuario actual. */
    @Transactional
    public int normalizarCategoriasExistentes() {
        String u = Sesion.usuario();
        int cambios = 0;
        for (Gasto g : gastoRepository.findByPropietarioOrderByFechaDescIdDesc(u)) {
            String canonica = CategoriaGastoNormalizer.normalizar(g.getCategoria());
            if (!canonica.equals(g.getCategoria())) {
                g.setCategoria(canonica);
                gastoRepository.save(g);
                cambios++;
            }
        }
        return cambios;
    }

    private static BigDecimal toBigDecimal(Object value) {
        if (value == null) return BigDecimal.ZERO;
        if (value instanceof BigDecimal bd) return bd;
        return new BigDecimal(value.toString());
    }
}
