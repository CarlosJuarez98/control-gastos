import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpHeaders, HttpRequest } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import {
  OfflineQueueItem,
  cacheDelete,
  cacheGet,
  cacheKeyFromUrl,
  cacheKeys,
  cacheSet,
  metaGet,
  metaSet,
  queueAdd,
  queueAll,
  queueCount,
  queueRemove,
} from './offline-db';

export type OfflineBanner = {
  modo: 'offline' | 'sync' | 'ok' | 'error';
  texto: string;
};

/**
 * Id temporal (negativo) estable por ítem de cola: el optimista en caché y el overlay de la cola
 * deben coincidir, si no la lista mostraba el alta duplicada.
 */
function tempIdDe(item: OfflineQueueItem): number {
  return -((item.createdAt % 1_000_000_000) || 1);
}

@Injectable({ providedIn: 'root' })
export class OfflineService {
  private readonly http = inject(HttpClient);

  readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  readonly pendientes = signal(0);
  readonly sincronizando = signal(false);
  readonly banner = signal<OfflineBanner | null>(null);
  readonly ultimoSyncOk = signal<number | null>(null);

  private syncLock: Promise<void> | null = null;
  private listenersListos = false;

  init(): void {
    if (this.listenersListos || typeof window === 'undefined') return;
    this.listenersListos = true;
    this.online.set(navigator.onLine);
    void this.refreshPendientes();

    window.addEventListener('online', () => {
      this.online.set(true);
      this.mostrar('ok', 'Conexión recuperada. Sincronizando…');
      void this.sincronizar();
    });
    window.addEventListener('offline', () => {
      this.online.set(false);
      this.mostrar('offline', 'Sin conexión. Puedes ver y guardar; queda en este dispositivo.');
    });

    if (!navigator.onLine) {
      this.mostrar('offline', 'Sin conexión. Puedes ver y guardar; queda en este dispositivo.');
    }
  }

  esOffline(): boolean {
    return !this.online();
  }

  async refreshPendientes(): Promise<void> {
    this.pendientes.set(await queueCount());
  }

  mostrar(modo: OfflineBanner['modo'], texto: string, ms = 4500): void {
    this.banner.set({ modo, texto });
    if (modo === 'offline') return;
    window.setTimeout(() => {
      const actual = this.banner();
      if (actual?.texto === texto) this.banner.set(null);
    }, ms);
  }

  ocultarBanner(): void {
    this.banner.set(null);
  }

  async guardarSesion(usuario: string, rol: string): Promise<void> {
    await metaSet('auth', { usuario, rol, autenticado: true, ts: Date.now() });
  }

  async leerSesion(): Promise<{ usuario: string; rol: string; autenticado: boolean } | null> {
    const s = await metaGet<{ usuario: string; rol: string; autenticado: boolean }>('auth');
    if (!s?.autenticado || !s.usuario) return null;
    return s;
  }

  async limpiarSesion(): Promise<void> {
    await metaSet('auth', null);
  }

  async guardarCache(url: string, body: unknown): Promise<void> {
    await cacheSet(cacheKeyFromUrl(url), { body, ts: Date.now() });
  }

  async leerCache<T>(url: string): Promise<T | undefined> {
    const hit = await cacheGet(cacheKeyFromUrl(url)) as { body: T } | undefined;
    const body = hit?.body;
    if (Array.isArray(body) || body === undefined) {
      const merged = await this.aplicarColaSobreLista(url, Array.isArray(body) ? body : []);
      if (Array.isArray(body)) return merged as T;
      if (merged.length > 0) return merged as T;
      return undefined;
    }
    return body;
  }

  /**
   * Como `leerCache`, pero si falta el detalle `/api/<recurso>/<id>` lo toma de la lista cacheada
   * (p. ej. abrir una cuenta nunca visitada o creada sin conexión).
   */
  async leerCacheODeLista<T>(url: string): Promise<T | undefined> {
    const directo = await this.leerCache<T>(url);
    if (directo !== undefined) return directo;
    const path = cacheKeyFromUrl(url).split('?')[0];
    const m = path.match(/^(\/api\/[^/]+)\/(-?\d+)$/);
    if (!m) return undefined;
    const lista = await this.leerCache<unknown[]>(m[1]);
    if (!Array.isArray(lista)) return undefined;
    const fila = lista.find((r) => Number((r as { id?: number }).id) === Number(m[2]));
    return fila as T | undefined;
  }

  /** Asegura que lo guardado offline se vea en la lista, no solo “pendiente de sync”. */
  private async aplicarColaSobreLista(listUrl: string, list: unknown[]): Promise<unknown[]> {
    const items = await queueAll();
    if (!items.length) return list;
    const path = cacheKeyFromUrl(listUrl).split('?')[0];
    let next = [...list];
    for (const item of items) {
      const itemPath = item.url.split('?')[0];
      const method = item.method.toUpperCase();
      if (method === 'POST' && itemPath === path) {
        const body =
          item.body && typeof item.body === 'object'
            ? { ...(item.body as Record<string, unknown>) }
            : {};
        const tempId = body['id'] ?? tempIdDe(item);
        const ya = next.some((row) => Number((row as { id?: number }).id) === Number(tempId));
        if (!ya) next.push({ ...body, id: tempId, _offline: true });
      } else if ((method === 'PUT' || method === 'PATCH') && itemPath.startsWith(`${path}/`)) {
        const id = Number(itemPath.slice(path.length + 1).split('/')[0]);
        if (!Number.isFinite(id)) continue;
        const body =
          item.body && typeof item.body === 'object' ? (item.body as Record<string, unknown>) : {};
        next = next.map((row) =>
          Number((row as { id?: number }).id) === id ? { ...(row as object), ...body, id } : row,
        );
      } else if (method === 'DELETE' && itemPath.startsWith(`${path}/`)) {
        const id = Number(itemPath.slice(path.length + 1).split('/')[0]);
        if (!Number.isFinite(id)) continue;
        next = next.filter((row) => Number((row as { id?: number }).id) !== id);
      }
    }
    return next;
  }

  async encolar(
    method: string,
    url: string,
    body: unknown,
  ): Promise<{ id: string; synthetic: unknown }> {
    const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const item: OfflineQueueItem = {
      id,
      method: method.toUpperCase(),
      url: cacheKeyFromUrl(url),
      body,
      createdAt: Date.now(),
    };

    // Editar/borrar algo creado offline (id temporal negativo): el servidor aún no lo conoce.
    // En vez de encolar un PUT/DELETE que daría 404 y bloquearía la cola, se fusiona con el alta.
    const sobreTemporal = await this.fusionarConAltaPendiente(item);
    if (sobreTemporal) return sobreTemporal;

    await queueAdd(item);
    await this.refreshPendientes();
    const synthetic = await this.aplicarOptimistic(item);
    return { id, synthetic };
  }

  private async fusionarConAltaPendiente(
    item: OfflineQueueItem,
  ): Promise<{ id: string; synthetic: unknown } | null> {
    const m = item.url.split('?')[0].match(/^(.*)\/(-\d+)$/);
    if (!m || !['PUT', 'PATCH', 'DELETE'].includes(item.method)) return null;
    const coleccion = m[1];
    const idTemp = Number(m[2]);
    const cola = await queueAll();
    const alta = cola.find(
      (q) =>
        q.method === 'POST' &&
        q.url.split('?')[0] === coleccion &&
        Number((q.body as { id?: number } | null)?.id ?? tempIdDe(q)) === idTemp,
    );
    if (!alta) return null;

    if (item.method === 'DELETE') {
      await queueRemove(alta.id);
      await this.patchListCache(coleccion, (list) =>
        list.filter((row) => Number((row as { id?: number }).id) !== idTemp),
      );
      await this.refreshPendientes();
      await this.invalidarAgregados();
      return { id: alta.id, synthetic: null };
    }

    const cambios = (item.body && typeof item.body === 'object' ? item.body : {}) as Record<string, unknown>;
    const base = ((alta.body as Record<string, unknown> | null) ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...base, ...cambios };
    // El id temporal nunca se manda al servidor (el alta lo genera).
    if (!('id' in base)) delete merged['id'];
    const fusionado: OfflineQueueItem = { ...alta, body: merged };
    await queueAdd(fusionado);
    const actualizado = { ...cambios, id: idTemp, _offline: true };
    await this.patchListCache(coleccion, (list) =>
      list.map((row) =>
        Number((row as { id?: number }).id) === idTemp ? { ...(row as object), ...actualizado } : row,
      ),
    );
    await this.refreshPendientes();
    await this.invalidarAgregados();
    return { id: alta.id, synthetic: actualizado };
  }

  private async invalidarAgregados(): Promise<void> {
    await this.borrarCachesQueEmpiecen('/api/resumen');
    await this.borrarCachesQueEmpiecen('/api/saldo');
  }

  async sincronizar(): Promise<void> {
    if (this.syncLock) return this.syncLock;
    if (!navigator.onLine) return;

    // Web Locks: dos pestañas/PWA abiertas no deben reproducir la misma cola a la vez
    // (duplicaba altas en el servidor). La cola se relee dentro del candado.
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    const correr = locks
      ? locks.request('cg-offline-sync', () => this.correrSync())
      : this.correrSync();
    this.syncLock = Promise.resolve(correr).then(() => undefined).finally(() => {
      this.syncLock = null;
    });
    return this.syncLock;
  }

  private async correrSync(): Promise<void> {
    const items = await queueAll();
    if (!items.length) {
      await this.refreshPendientes();
      return;
    }

    this.sincronizando.set(true);
    this.mostrar('sync', `Sincronizando ${items.length} cambio${items.length === 1 ? '' : 's'}…`, 8000);

    let ok = 0;
    let fail = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const creado = await this.reproducir(item);
        await queueRemove(item.id);
        ok++;
        await this.refreshPendientes();
        // Alta offline → id real: reescribe los ítems siguientes que colgaban del id temporal
        // (p. ej. movimientos de una cuenta creada sin conexión).
        const realId = Number((creado as { id?: number } | null)?.id);
        if (item.method === 'POST' && Number.isFinite(realId) && realId > 0) {
          const tmp = String(Number((item.body as { id?: number } | null)?.id ?? tempIdDe(item)));
          if (tmp.startsWith('-')) {
            const reUrl = new RegExp(`/${tmp}(?=/|\\?|$)`);
            for (let j = i + 1; j < items.length; j++) {
              const url = items[j].url.replace(reUrl, `/${realId}`);
              const b = items[j].body as Record<string, unknown> | null;
              const cuentaTemp = b && typeof b === 'object' && String(b['cuentaId']) === tmp;
              if (url !== items[j].url || cuentaTemp) {
                items[j] = {
                  ...items[j],
                  url,
                  body: cuentaTemp ? { ...b, cuentaId: realId } : items[j].body,
                };
                await queueAdd(items[j]);
              }
            }
          }
        }
      } catch {
        fail++;
        // Detenerse para no desordenar dependencias
        break;
      }
    }

    this.sincronizando.set(false);
    await this.refreshPendientes();

    if (fail === 0 && ok > 0) {
      this.ultimoSyncOk.set(Date.now());
      this.mostrar('ok', `Sincronizado: ${ok} cambio${ok === 1 ? '' : 's'}. Recargando…`);
      await this.invalidarListasPrincipales();
      // IDs temporales offline → reales: recargar para alinear UI con servidor.
      // Si la URL apunta a un id temporal (p. ej. /cuentas/-123) ya no existe: volver a la lista.
      const ruta = window.location.pathname;
      if (/\/-\d+(\/|$)/.test(ruta)) {
        window.history.replaceState(null, '', ruta.replace(/\/-\d+.*$/, '') || '/');
      }
      window.setTimeout(() => window.location.reload(), 600);
    } else if (fail > 0) {
      this.mostrar(
        'error',
        `Quedaron ${this.pendientes()} pendientes. Revisa la conexión e inténtalo de nuevo.`,
        8000,
      );
    }
  }

  private async reproducir(item: OfflineQueueItem): Promise<unknown> {
    const method = item.method.toUpperCase();
    const url = item.url;
    const headers = { 'X-Cg-Offline-Replay': '1' };
    if (method === 'DELETE') {
      return firstValueFrom(this.http.delete(url, { withCredentials: true, headers }));
    }
    if (method === 'POST') {
      return firstValueFrom(this.http.post(url, item.body ?? {}, { withCredentials: true, headers }));
    }
    if (method === 'PUT' || method === 'PATCH') {
      return firstValueFrom(
        this.http.request(method, url, { body: item.body ?? {}, withCredentials: true, headers }),
      );
    }
    throw new Error(`Método no soportado en cola: ${method}`);
  }

  /** Actualiza cachés de listas para que la UI vea el cambio al instante. */
  private async aplicarOptimistic(item: OfflineQueueItem): Promise<unknown> {
    const method = item.method.toUpperCase();
    const url = item.url;
    const body = (item.body && typeof item.body === 'object' ? { ...(item.body as object) } : {}) as Record<string, unknown>;

    // POST colección → append
    if (method === 'POST' && !/\/\d+(\/|$)/.test(url.replace(/\?.*$/, ''))) {
      const tempId = tempIdDe(item);
      const created = { ...body, id: tempId, _offline: true };
      await this.patchListCache(url, (list) => [...list, created]);
      // Invalidar resumen / saldo agregados
      await this.borrarCachesQueEmpiecen('/api/resumen');
      return created;
    }

    // POST acción (marcar-cuota, movimientos)
    if (method === 'POST') {
      const created = { ...body, id: body['id'] ?? tempIdDe(item), _offline: true };
      if (url.includes('/movimientos')) {
        await this.patchListCache(url, (list) => [...list, created]);
      }
      await this.borrarCachesQueEmpiecen('/api/resumen');
      await this.borrarCachesQueEmpiecen('/api/saldo');
      await this.borrarCachesQueEmpiecen('/api/cuentas');
      return created;
    }

    // PUT entidad /:id
    const putMatch = url.match(/^(.*)\/(\d+)(?:\?.*)?$/);
    if ((method === 'PUT' || method === 'PATCH') && putMatch) {
      const collection = putMatch[1];
      const id = Number(putMatch[2]);
      const updated = { ...body, id, _offline: true };
      await this.patchListCache(collection, (list) =>
        list.map((row) => {
          const r = row as Record<string, unknown>;
          return Number(r['id']) === id ? { ...r, ...updated } : row;
        }),
      );
      // También cache de detalle
      await this.guardarCache(url, updated);
      await this.borrarCachesQueEmpiecen('/api/resumen');
      if (url.includes('/saldo')) await this.borrarCachesQueEmpiecen('/api/saldo');
      return updated;
    }

    // PUT colección (saldo, denominaciones)
    if (method === 'PUT') {
      await this.guardarCache(url, body);
      await this.borrarCachesQueEmpiecen('/api/saldo');
      await this.borrarCachesQueEmpiecen('/api/resumen');
      return body;
    }

    // DELETE
    if (method === 'DELETE') {
      const delMatch = url.match(/^(.*)\/(\d+)(?:\?.*)?$/);
      if (delMatch) {
        const collection = delMatch[1];
        const id = Number(delMatch[2]);
        // movimientos: /api/cuentas/X/movimientos/Y
        if (url.includes('/movimientos/')) {
          const movsUrl = url.replace(/\/\d+$/, '');
          await this.patchListCache(movsUrl, (list) =>
            list.filter((row) => Number((row as { id?: number }).id) !== id),
          );
        } else {
          await this.patchListCache(collection, (list) =>
            list.filter((row) => Number((row as { id?: number }).id) !== id),
          );
        }
        await cacheDelete(cacheKeyFromUrl(url));
      }
      await this.borrarCachesQueEmpiecen('/api/resumen');
      await this.borrarCachesQueEmpiecen('/api/saldo');
      return null;
    }

    return body;
  }

  private async patchListCache(
    listUrl: string,
    mutator: (list: unknown[]) => unknown[],
  ): Promise<void> {
    const key = cacheKeyFromUrl(listUrl.split('?')[0]);
    // Actualizar todas las variantes con query de esa colección
    const keys = await cacheKeys();
    const targets = keys.filter((k) => k === key || k.startsWith(`${key}?`));
    if (!targets.length) {
      // Crear caché base
      const next = mutator([]);
      await cacheSet(key, { body: next, ts: Date.now() });
      return;
    }
    for (const k of targets) {
      const hit = (await cacheGet(k)) as { body: unknown } | undefined;
      const list = Array.isArray(hit?.body) ? hit!.body : [];
      await cacheSet(k, { body: mutator(list as unknown[]), ts: Date.now() });
    }
  }

  private async borrarCachesQueEmpiecen(prefix: string): Promise<void> {
    const keys = await cacheKeys();
    for (const k of keys) {
      if (k.startsWith(prefix)) await cacheDelete(k);
    }
  }

  private async invalidarListasPrincipales(): Promise<void> {
    await this.borrarCachesQueEmpiecen('/api/');
  }

  /** Utilidad para tests / debug. */
  asHttpRequest(item: OfflineQueueItem): HttpRequest<unknown> {
    return new HttpRequest(item.method, item.url, item.body, {
      headers: new HttpHeaders({ 'Content-Type': 'application/json' }),
    });
  }
}
