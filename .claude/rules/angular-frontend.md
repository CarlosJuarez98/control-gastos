---
paths:
  - "frontend/src/**/*.ts"
  - "frontend/src/**/*.html"
  - "frontend/src/**/*.css"
---

# Frontend Angular 19 (standalone, strict, sin NgModules)

- Componentes nuevos: `standalone: true`, `selector: 'app-*'`, `templateUrl`+`styleUrl` colocados (.ts/.html/.css juntos). `imports` explícitos en el decorador (`[FormsModule, CurrencyPipe, FechaCortaPipe, RouterLink, NgTemplateOutlet, EnterAvanceDirective, PaginadorComponent]`, según use). Páginas en `frontend/src/app/paginas/<modulo>/`, compartidos en `compartido/`.
- Entrada: `main.ts` + `app.config.ts` (`provideRouter`, `provideHttpClient` con `[offlineInterceptor, credentialsInterceptor]`, `ServiceWorker`, `APP_INITIALIZER` auth/offline). Rutas en `app.routes.ts` con `authGuard`/`adminGuard`/`guestGuard` y `** → login`. No agregues rutas sin guarda ni saltes el inicializador.
- Datos: todo por `ApiService` (`base = '/api'`, relativo) tipado con las interfaces de `modelos.ts`; `HttpParams` para queries; errores como `e?.error?.error` (mensaje en español); UX con `LoadingDialogService` / `ConfirmDialogService` / `AlertDialogService`+`AlertFeedback`. No hagas `fetch` ni URLs absolutas en componentes — agrega el método a `ApiService`.
- Reutiliza utilidades existentes, no las dupliques: `fecha.util` (`fechaHoyLocal`, `FechaCortaPipe`), `dinero.util` (`parseDinero`, `formatDinero*`), `tdc-calendario.util` / `pagos-urgencia.util`, `compartido/paginar.util` + `reparto-enteros.util`. Formato de fecha corto `08-sep-2026` vía `FechaCortaPipe`.
- Offline/PWA vive en `offline/` (`offline-db.ts` IndexedDB, `offline.interceptor.ts`, `offline.service.ts`); el `ServiceWorker` solo en prod (`enabled: !isDevMode()`).
- Tipos: `tsconfig` con `strict`/`strictTemplates: true` — no relajes con `any` o `!` sin justificación; respeta `noPropertyAccessFromIndexSignature` y `noImplicitReturns`.
- CSS: colocada, evita romper budgets de `angular.json` (`initial 1MB/1.5MB`, `anyComponentStyle 32kB/48kB`); móvil con breakpoint `860px` y contención de scroll del host ya establecida (no pongas scroll global).
- Tests: Jasmine/Karma colocados (`*.spec.ts`, ej. `tdc-calendario.util.spec.ts`, `reparto-enteros.util.spec.ts`); corre `npm test` en `frontend/`.
