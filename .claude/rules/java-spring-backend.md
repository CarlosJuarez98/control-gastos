---
paths:
  - "backend/src/main/java/**/*.java"
  - "backend/src/test/**/*.java"
---

# Backend Java + Spring Boot 3.5.16 (Java 25)

`backend/src/main/java/com/controlgastos/` — respeta estas capas, no inventes otras:

- `controlador/` (`@RestController`, `@RequestMapping("/api/...")`): delgado, solo recibe/delega al `servicio`. Records para request bodies si ya existen (ej. `CuentaController.LiquidarRequest`).
- `servicio/` (`@Service`, inyección por constructor): toda la lógica de negocio (disponible, saldos, cuotas, reparto). Usa `BigDecimal` (precision 14, scale 2) para dinero — **nunca** `double`/`float` para montos. Fechas con `LocalDate`/`LocalDateTime`.
- `modelo/` (`@Entity`, `@Table(name = "CG_...")`, `jakarta.persistence`): `@Column` explícito (`name`, `length`), `@Transient` para calculados (ej. `saldoAlCorte`). Entidad nueva → actualiza `database/SCHEMA.md` y, si aplica, un migrador en `config/` (patrón `*Migrator.java`).
- `repositorio/` interfaces `JpaRepository` (sin clase de implementación); `dto/` records o clases planas para la API; `config/` (`SecurityConfig`, `ApiExceptionHandler`, `SpaForwardController`...); `seguridad/` (`Sesion`, `PasswordDigests`).
- Seguridad: BCrypt en BD, SHA-256 en transporte (lo hace el front), sesión cookie `CGSESSION`. No agregues JWT ni cambies el esquema de sesión sin pedido explícito.
- Errores: deja que `ApiExceptionHandler` traduzca; en controladores/servicios devuelve el mensaje útil (`e.getMessage` o literal en español), no stack traces ni `System.out`.
- Tests: `backend/src/test/java/.../servicio/*Test.java` con `spring-boot-starter-test` (JUnit 5, sin Oracle salvo que sea integración). Para cambios de lógica agrega/actualiza el test de esa clase y corre `mvn -f backend/pom.xml -Dtest=ClaseTest test`.

Al editar, primero lee `controlador + servicio + repositorio + modelo` del flujo; no cambies firmas de servicio sin actualizar todos sus callers (`CuentaController` → `FinanzasService`).
