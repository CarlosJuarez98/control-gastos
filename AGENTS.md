# AGENTS.md — control-gastos

Stack único (no inventar otros): **Java 25 + Spring Boot 3.5.16 (Maven) + Oracle (XE local / ATP nube) + Angular 19 + TypeScript estricto + PWA**.

| Capa | Dónde | Puertos fijos |
| :--- | :--- | :--- |
| Frontend Angular | `frontend/` | **4201** (`0.0.0.0:4201` no; es `127.0.0.1:4201` con proxy) |
| API Spring | `backend/` | **8081** (nunca mover) |
| Oracle | Docker local | **1522** (`XEPDB1`) |

- Responde en español; código/identificadores en inglés según convención existente (paquetes `controlador/servicio/modelo/repositorio`).
- No propongas React/Vue/NgModule ni migrar Maven↔Gradle sin que lo pidas. Este repo es **Maven**; si tu otro repo usa Gradle, el agente de build lo detecta por sus archivos.
- Detalle por capa en `.cursor/rules/*.mdc` (se aplican solos al abrir el archivo). Guía de subagentes en `.cursor/agents/`.

**Agentes (invocables con `/nombre` o delegación automática):**
`/java-spring-backend` backend · `/maven-gradle-pom` build `pom`/`gradle` · `/angular-frontend` Angular · `/oracle-datos` Oracle/JPA · `/build-verifier` verificación (`mvn test` + `ng build`)

**Comandos canónicos (verificar antes de dar por terminado):**
- Backend: `mvn -f backend/pom.xml test` · `mvn -f backend/pom.xml -DskipTests package` (requiere `frontend/dist` si vas a empaquetar el jar — primero `npm run build` en `frontend/`)
- Frontend: `cd frontend && npm run build` · `npm start` (proxy a `:8081`) · `npm test`
- Errores: reporta comando exacto + salida clave; no repitas dos veces el mismo comando fallido sin cambiar nada.

**Prohibiciones duras:** no ejecutar `deploy-nube.ps1`/bats de deploy (lo corre el usuario), no sincronizar datos salvo “sube datos”/“baja datos”, no subir secretos (`/.env.cloud`, `wallet/`) ni `target/`, `dist/`, `node_modules/`. Ramas y datos: ver `.cursor/rules/local-nube-branches.mdc` y `BRANCHES.md`.
