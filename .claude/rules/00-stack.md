# Stack global — control-gastos (único stack)

**Java 25 + Spring Boot 3.5.16 (Maven, `backend/pom.xml`) + Oracle (XE local 1522 / ATP nube) + Angular 19 standalone + TypeScript `strict` + RxJS 7.8 + PWA (ngsw).**

- Puertos fijos: **Angular `127.0.0.1:4201`** · **API `8081`** · **Oracle `1522`**. No los cambies ni hardcodees otra URL.
- Frontend habla con la API por **ruta relativa `/api`** (`proxy.conf.json` → `http://127.0.0.1:8081` en dev; en prod la sirve el propio Spring como estáticos). Nunca `http://localhost:8081` en `.ts`.
- Convención de paquetes en español ya existente: `com.controlgastos.{config, controlador, dto, modelo, repositorio, seguridad, servicio}`. No renombres paquetes ni muevas clases de capa.
- Datos: **Oracle es la fuente de verdad** (BD manda, no Excel/JSON). No reimportes ni reinicies datos al arrancar. Semilla solo si `CG_USUARIO` está vacía (ver `oracle-datos.md`).
- Al terminar cualquier cambio, verifica con el comando de su capa antes de afirmar que funciona: `mvn -f backend/pom.xml test` (backend) y `npm run build` en `frontend/` (frontend). Si tocaste ambos, corre ambos.
- Respuestas en español; comentarios nuevos en español como los existentes; identificadores en inglés tal como ya están.
- Nunca subas secretos (`.env.cloud`, `wallet*/`, `*.tar.gz`) ni artefactos (`backend/target/`, `frontend/dist/`, `frontend/node_modules/`).

> Ramas `local`/`nube`, merge a la nube y sync de datos: ver `.claude/rules/local-nube-branches.md` (ese archivo manda sobre esto). Reglas por capa: `java-spring-backend.md`, `maven-gradle-pom.md`, `angular-frontend.md`, `angular-config-pwa.md`, `oracle-datos.md`.
