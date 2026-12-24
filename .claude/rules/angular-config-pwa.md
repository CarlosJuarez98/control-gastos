---
paths:
  - "frontend/package.json"
  - "frontend/angular.json"
  - "frontend/tsconfig.json"
  - "frontend/tsconfig.app.json"
  - "frontend/tsconfig.spec.json"
  - "frontend/ngsw-config.json"
  - "frontend/proxy.conf.json"
---

# Frontend config: npm / angular.json / PWA / proxy

- Scripts de `package.json` (Angular `^19.2`, `@angular-devkit/* ^19.2.27`, TS `~5.7.2`, RxJS `~7.8`): `start` → `ng serve --host 127.0.0.1 --port 4201 --proxy-config proxy.conf.json` · `build` → `ng build` · `watch` → `ng build --watch --configuration development` · `test` → `ng test`. Corre todo con cwd `frontend/`. No cambies host/puerto.
- `angular.json`: builder `application`, `outputPath: dist/frontend` (consumido por Maven a `static`), `production` con budgets + `serviceWorker: ngsw-config.json` y `outputHashing: all`, `development` sin optimización + sourcemaps. Si subes `maximumWarning/maximumError` justifica el porqué; si bajas, verifica con `npm run build`.
- `proxy.conf.json`: `/api` → `http://127.0.0.1:8081` (`secure:false`, `changeOrigin:true`). En prod todo es **relativo `/api`**; no hardcodees `8081` en el TS. No crees otro proxy ni cambies el target sin coordinar con el puerto del API.
- `tsconfig.json`: `strict`, `strictTemplates`, `target/module ES2022`, `moduleResolution: bundler`, `skipLibCheck`; `tsconfig.app.json` extiende app y `tsconfig.spec.json` para tests. No relajes `strict`.
- `ngsw-config.json` es **solo prod** (en dev `isDevMode()` lo desactiva en `app.config.ts`). Si tocas el PWA, verifica con `npm run build` (prod) y no en `ng serve`.
- Al agregar/quitar deps: edita `package.json`, corre `npm install` (nunca edites `package-lock.json` a mano) y reporta impacto (¿suben bundles? ¿nuevo polyfill?). No agregues librerías sustitutas de Angular (Redux/NgRx, UI kits) sin pedido explícito.
