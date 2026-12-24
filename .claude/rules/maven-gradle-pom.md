---
paths:
  - "backend/pom.xml"
  - "pom.xml"
  - "**/pom.xml"
  - "**/build.gradle"
  - "**/build.gradle.kts"
  - "**/settings.gradle"
  - "**/settings.gradle.kts"
---

# Build: Maven vs Gradle (se detecta por archivos, nunca se migra entre ellos)

**Este repo (control-gastos) es Maven.** Si ves `backend/pom.xml` con `spring-boot-starter-parent 3.5.16` y `<java.version>25</java.version>`, usa Maven:

- Comandos desde la raíz del repo: `mvn -f backend/pom.xml test` · `mvn -f backend/pom.xml -DskipTests compile` · `mvn -f backend/pom.xml -DskipTests package` → `backend/target/control-gastos-1.0.0.jar`.
- **No hay wrapper** (`mvnw`/`gradlew` no existen aquí): usa `mvn` del sistema. Si llegas a un repo con wrapper, usa `./gradlew[.bat]` o `./mvnw[.bat]` en vez del instalado.
- El `maven-resources-plugin` copia `frontend/dist/frontend/browser` → `static` en `prepare-package`. Si `dist/` no existe, primero `cd frontend && npm run build` o el empaquetado llevará estáticos viejos.
- Al tocar el `pom`: verifica grupo/artefacto/versión y `scope`; revisa que no duplique dependencias ya traídas por el parent; tras agregar algo corre `mvn -f backend/pom.xml test` y reporta qué dependencia agregaste y por qué. Haz lo mismo en Gradle (`gradle dependencies` / `--info` solo si hay conflicto).
- Nunca edites `backend/target/` ni `frontend/dist/` (generados, en `.gitignore`).

**Si el repo es Gradle** (hay `build.gradle[.kts]` + wrapper): `./gradlew[.bat] test`, `./gradlew[.bat] build`, `./gradlew[.bat] bootRun` (API) — no mezcles `mvn` en ese repo ni `gradlew` en este. Detecta el sistema por qué archivo existe y di cuál usaste antes de correr.

**Angular/npm no es Maven/Gradle:** no corras `mvn` para cambiar el front ni `npm` para el back. Comandos front en `angular-config-pwa.md`.
