---
paths:
  - "database/**"
  - "**/*.sql"
  - "backend/src/main/resources/*"
  - "backend/src/main/java/**/modelo/*.java"
  - "backend/src/main/java/**/repositorio/*.java"
---

# Oracle + datos (fuente de verdad en BD)

- **Oracle manda**: nada de Excel/JSON al arrancar ni reimportaciones. Semilla solo si `CG_USUARIO` está vacía (`SeedDataLoader`, `UsuarioBootstrap`, `APP_AUTH_USERNAME`/`APP_AUTH_PASSWORD`); no amplíes el bootstrap sin que lo pidan.
- Local: XE Docker `oracle-control-gastos`, `localhost:1522/XEPDB1`, usuario `controlgastos` (ver `database/SCHEMA.md`, `database/verify-schema.sql`). Nube: ATP con `docker-compose.cloud-atp.yml` + `.env.cloud` — **nunca** subas secretos ni `wallet*/`. En local `ddl-auto=update`; nunca `create-drop`.
- Tablas `CG_*` (mayúsculas, `CG_CUENTA`, `CG_USUARIO`...), dinero `precision=14 scale=2`, largos fijos (`nombre 120`, `tipo 40`, `propietario 80`). Columna nueva → entidad + `SCHEMA.md` + migrador en `config/` y explica cómo se rellena en BDs existentes.
- Retención anual (1 ene, cron `0 30 3 1 1 *`): archiva años anteriores en `CG_HISTORIAL_ANUAL` y borra el detalle; `POST /api/retencion/ejecutar` manual. No cambies el cron sin pedido.
- Sync **solo** con “sube datos” (`scripts/sync-datos-incremental.ps1` local→ATP, excepcional) o “baja datos” (`scripts/sync-datos-desde-nube.ps1` ATP→local, preferido). Sin esas frases, **cero sync** y nunca meter datos de prueba local a prod.
- H2 solo en dev/tests (`application-h2.properties`); en nube/prod nunca H2. Si agregas un perfil, documenta cuándo usarlo.
