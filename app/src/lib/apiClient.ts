export const API_BASE_URL = (
  (import.meta.env.VITE_API_BASE_URL as string) || 'http://127.0.0.1:8000'
).replace(/\/+$/, '');

const SESSION_STORAGE_KEY = 'gw_docker_session_v1';

export interface ApiError {
  message: string;
  status?: number;
}

export interface User {
  id: string;
  email?: string;
  role?: string;
  organization_id?: string | null;
  name?: string;
  org_or_usn?: string | null;
  phone?: string | null;
  branch?: string | null;
  semester?: number | null;
  user_metadata: Record<string, unknown>;
  app_metadata?: { provider?: string; [key: string]: unknown };
  identities?: Array<Record<string, unknown>>;
}

export interface Session {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: User;
}

export type AuthChangeEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED';
type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

type FilterItem =
  | { col: string; op: string; val: unknown }
  | { or: FilterItem[] };

type OrderItem = { col: string; ascending: boolean; nulls_first?: boolean };

export interface QueryResult<T = any> {
  data: T;
  error: ApiError | null;
  count?: number | null;
}

function normalizeUser(raw: Record<string, unknown>, providerOverride?: string): User {
  const meta: Record<string, unknown> = {
    name: raw.name ?? undefined,
    org_or_usn: raw.org_or_usn ?? undefined,
    phone: raw.phone ?? undefined,
    branch: raw.branch ?? undefined,
    semester: raw.semester ?? undefined,
    role: raw.role ?? undefined,
    organization_id: raw.organization_id ?? undefined,
  };
  return {
    id: String(raw.id || ''),
    email: raw.email ? String(raw.email) : undefined,
    role: raw.role ? String(raw.role) : 'volunteer',
    organization_id: (raw.organization_id as string | null) ?? null,
    name: raw.name ? String(raw.name) : undefined,
    org_or_usn: (raw.org_or_usn as string | null) ?? null,
    phone: (raw.phone as string | null) ?? null,
    branch: (raw.branch as string | null) ?? null,
    semester: typeof raw.semester === 'number' ? raw.semester : null,
    user_metadata: meta,
    app_metadata: { provider: providerOverride || (typeof raw.auth_provider === 'string' ? raw.auth_provider : 'email') },
  };
}

function buildSessionFromPayload(payload: Record<string, unknown>): Session {
  const expiresIn = Number(payload.expires_in || 3600);
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    access_token: String(payload.access_token || ''),
    refresh_token: String(payload.refresh_token || ''),
    token_type: String(payload.token_type || 'bearer'),
    expires_in: expiresIn,
    expires_at: nowSec + expiresIn,
    user: normalizeUser((payload.user || {}) as Record<string, unknown>, typeof payload.provider === 'string' ? payload.provider : undefined),
  };
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const rec = body as Record<string, unknown>;
    if (typeof rec.detail === 'string') return rec.detail;
    if (typeof rec.message === 'string') return rec.message;
    if (Array.isArray(rec.detail) && rec.detail[0] && typeof rec.detail[0] === 'object') {
      const msg = (rec.detail[0] as Record<string, unknown>).msg;
      if (typeof msg === 'string') return msg;
    }
  }
  return fallback;
}

function parseOrString(expr: string): FilterItem[] {
  const parts = expr.split(',').map((s) => s.trim()).filter(Boolean);
  const items: FilterItem[] = [];
  for (const part of parts) {
    const segs = part.split('.');
    if (segs.length < 3) continue;
    const col = segs[0];
    const op = segs[1];
    const rawVal = segs.slice(2).join('.');
    const val = rawVal === 'null' ? null : rawVal === 'true' ? true : rawVal === 'false' ? false : rawVal;
    items.push({ col, op, val });
  }
  return items;
}

class QueryBuilder<T = any[]> implements PromiseLike<QueryResult<T>> {
  private _client: DockerApiClient;
  private _relation: string;
  private _action: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private _selectCols = '*';
  private _countMode: 'exact' | null = null;
  private _head = false;
  private _filters: FilterItem[] = [];
  private _orders: OrderItem[] = [];
  private _limitVal: number | null = null;
  private _offsetVal: number | null = null;
  private _singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
  private _payload: unknown = null;
  private _onConflict: string | null = null;
  private _ignoreDuplicates = false;
  private _returning: 'minimal' | 'representation' = 'minimal';

  constructor(client: DockerApiClient, relation: string) {
    this._client = client;
    this._relation = relation;
  }

  select(columns = '*', options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }): this {
    this._selectCols = columns || '*';
    if (options?.count === 'exact') this._countMode = 'exact';
    if (options?.head) this._head = true;
    if (this._action !== 'select') {
      this._returning = 'representation';
    }
    return this;
  }

  insert(rows: Record<string, unknown> | Record<string, unknown>[]): this {
    this._action = 'insert';
    this._payload = rows;
    return this;
  }

  upsert(
    rows: Record<string, unknown> | Record<string, unknown>[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean }
  ): this {
    this._action = 'upsert';
    this._payload = rows;
    this._onConflict = options?.onConflict ?? null;
    this._ignoreDuplicates = Boolean(options?.ignoreDuplicates);
    return this;
  }

  update(values: Record<string, unknown>): this {
    this._action = 'update';
    this._payload = values;
    return this;
  }

  delete(): this {
    this._action = 'delete';
    return this;
  }

  eq(col: string, val: unknown): this {
    this._filters.push({ col, op: 'eq', val });
    return this;
  }

  neq(col: string, val: unknown): this {
    this._filters.push({ col, op: 'neq', val });
    return this;
  }

  gt(col: string, val: unknown): this {
    this._filters.push({ col, op: 'gt', val });
    return this;
  }

  gte(col: string, val: unknown): this {
    this._filters.push({ col, op: 'gte', val });
    return this;
  }

  lt(col: string, val: unknown): this {
    this._filters.push({ col, op: 'lt', val });
    return this;
  }

  lte(col: string, val: unknown): this {
    this._filters.push({ col, op: 'lte', val });
    return this;
  }

  like(col: string, val: string): this {
    this._filters.push({ col, op: 'like', val });
    return this;
  }

  ilike(col: string, val: string): this {
    this._filters.push({ col, op: 'ilike', val });
    return this;
  }

  is(col: string, val: null | boolean): this {
    this._filters.push({ col, op: 'is', val });
    return this;
  }

  in(col: string, vals: unknown[]): this {
    this._filters.push({ col, op: 'in', val: vals });
    return this;
  }

  not(col: string, op: string, val: unknown): this {
    if (op === 'is') {
      this._filters.push({ col, op: 'not_is', val });
    } else if (op === 'eq') {
      this._filters.push({ col, op: 'neq', val });
    } else {
      this._filters.push({ col, op, val });
    }
    return this;
  }

  or(expr: string): this {
    const parsed = parseOrString(expr);
    if (parsed.length > 0) this._filters.push({ or: parsed });
    return this;
  }

  contains(col: string, val: unknown): this {
    this._filters.push({ col, op: 'contains', val });
    return this;
  }

  overlaps(col: string, val: unknown): this {
    this._filters.push({ col, op: 'overlaps', val });
    return this;
  }

  order(col: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this._orders.push({
      col,
      ascending: options?.ascending ?? true,
      ...(options?.nullsFirst !== undefined ? { nulls_first: options.nullsFirst } : {}),
    });
    return this;
  }

  limit(n: number): this {
    this._limitVal = n;
    return this;
  }

  range(from: number, to: number): this {
    this._offsetVal = Math.max(0, from);
    this._limitVal = Math.max(1, to - from + 1);
    return this;
  }

  single(): QueryBuilder<any> {
    this._singleMode = 'single';
    if (this._action !== 'select') this._returning = 'representation';
    return this as unknown as QueryBuilder<any>;
  }

  maybeSingle(): QueryBuilder<any> {
    this._singleMode = 'maybeSingle';
    if (this._action !== 'select') this._returning = 'representation';
    return this as unknown as QueryBuilder<any>;
  }

  private async _execute(): Promise<QueryResult<T>> {
    try {
      const token = await this._client.getValidAccessToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const base = `${API_BASE_URL}/api/db/${encodeURIComponent(this._relation)}`;
      let res: Response;

      if (this._action === 'select') {
        const params = new URLSearchParams();
        params.set('select', this._selectCols);
        if (this._filters.length > 0) params.set('filters', JSON.stringify(this._filters));
        if (this._orders.length > 0) params.set('order', JSON.stringify(this._orders));
        if (this._limitVal !== null) params.set('limit', String(this._limitVal));
        if (this._offsetVal !== null) params.set('offset', String(this._offsetVal));
        if (this._countMode) params.set('count', this._countMode);
        if (this._head) params.set('head', 'true');
        res = await fetch(`${base}?${params.toString()}`, { method: 'GET', headers });
      } else if (this._action === 'insert' || this._action === 'upsert') {
        res = await fetch(base, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            rows: this._payload,
            on_conflict: this._onConflict,
            ignore_duplicates: this._ignoreDuplicates,
            returning: this._returning,
          }),
        });
      } else if (this._action === 'update') {
        res = await fetch(base, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            values: this._payload,
            filters: this._filters,
            returning: this._returning,
          }),
        });
      } else {
        res = await fetch(base, {
          method: 'DELETE',
          headers,
          body: JSON.stringify({
            filters: this._filters,
            returning: this._returning,
          }),
        });
      }

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          data: null as T,
          count: null,
          error: { message: extractErrorMessage(json, `Request failed (${res.status})`), status: res.status },
        };
      }

      const rows = Array.isArray(json.data) ? json.data : [];
      const count = typeof json.count === 'number' ? json.count : null;

      if (this._head) {
        return { data: null as T, count, error: null };
      }
      if (this._singleMode === 'single') {
        if (rows.length !== 1) {
          return {
            data: null as T,
            count,
            error: { message: rows.length === 0 ? 'Row not found' : 'Multiple rows returned' },
          };
        }
        return { data: rows[0] as T, count, error: null };
      }
      if (this._singleMode === 'maybeSingle') {
        return { data: (rows[0] ?? null) as T, count, error: null };
      }
      return { data: rows as T, count, error: null };
    } catch (err) {
      return {
        data: null as T,
        count: null,
        error: { message: err instanceof Error ? err.message : 'Network error' },
      };
    }
  }

  then<TResult1 = QueryResult<T>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this._execute().then(onfulfilled, onrejected);
  }
}

class RealtimeChannelStub {
  on(_type: string, _filter: unknown, _cb: (payload: { new?: Record<string, unknown> }) => void): this {
    return this;
  }
  subscribe(): this {
    return this;
  }
}

export class DockerApiClient {
  private _session: Session | null = null;
  private _listeners = new Set<AuthListener>();
  private _refreshPromise: Promise<Session | null> | null = null;
  private _uploadedUrlCache = new Map<string, string>();

  constructor() {
    this._session = this._loadStoredSession();
  }

  private _loadStoredSession(): Session | null {
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Session;
      if (!parsed?.access_token || !parsed?.user?.id) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private _persistSession(session: Session | null, event: AuthChangeEvent): void {
    this._session = session;
    try {
      if (session) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage quota errors in restricted WebViews
    }
    for (const cb of this._listeners) {
      try {
        cb(event, session);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private async _refreshSession(): Promise<Session | null> {
    if (!this._session?.refresh_token) return null;
    if (this._refreshPromise) return this._refreshPromise;

    const rt = this._session.refresh_token;
    this._refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: rt }),
        });
        if (!res.ok) {
          this._persistSession(null, 'SIGNED_OUT');
          return null;
        }
        const payload = (await res.json()) as Record<string, unknown>;
        const next = buildSessionFromPayload(payload);
        this._persistSession(next, 'TOKEN_REFRESHED');
        return next;
      } catch {
        return this._session;
      } finally {
        this._refreshPromise = null;
      }
    })();

    return this._refreshPromise;
  }

  async getValidAccessToken(): Promise<string | null> {
    if (!this._session) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (this._session.expires_at - nowSec < 60 && this._session.refresh_token) {
      const refreshed = await this._refreshSession();
      return refreshed?.access_token ?? null;
    }
    return this._session.access_token;
  }

  from<T = any[]>(relation: string): QueryBuilder<T> {
    return new QueryBuilder<T>(this, relation);
  }

  async rpc<T = any>(fnName: string, args?: Record<string, unknown>): Promise<QueryResult<T>> {
    try {
      const token = await this.getValidAccessToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE_URL}/api/rpc/${encodeURIComponent(fnName)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(args || {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          data: null as T,
          error: { message: extractErrorMessage(json, `RPC '${fnName}' failed`), status: res.status },
        };
      }
      // Refresh JWT claims after role or org membership changes
      if (fnName === 'redeem_org_passkey' || fnName === 'join_org_by_code') {
        void this._refreshSession();
      }
      return { data: (json.data ?? null) as T, error: null };
    } catch (err) {
      return {
        data: null as T,
        error: { message: err instanceof Error ? err.message : 'Network error' },
      };
    }
  }

  channel(_name: string): RealtimeChannelStub {
    return new RealtimeChannelStub();
  }

  async removeChannel(_ch: unknown): Promise<'ok'> {
    return 'ok';
  }

  storage = {
    from: (_bucket: string) => ({
      upload: async (
        path: string,
        fileBody: Blob | File,
        _options?: { contentType?: string; upsert?: boolean }
      ): Promise<{ data: { path: string } | null; error: ApiError | null }> => {
        try {
          const firstSeg = path.split('/')[0]?.toLowerCase() || '';
          const folder = ['trees', 'survival', 'cutting-alerts', 'drones'].includes(firstSeg)
            ? firstSeg
            : 'trees';

          const form = new FormData();
          form.append('folder', folder);
          form.append('file', fileBody, path.split('/').pop() || 'upload.jpg');

          const token = await this.getValidAccessToken();
          const headers: Record<string, string> = {};
          if (token) headers.Authorization = `Bearer ${token}`;

          const res = await fetch(`${API_BASE_URL}/media/upload`, {
            method: 'POST',
            headers,
            body: form,
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) {
            return {
              data: null,
              error: { message: extractErrorMessage(json, 'Media upload failed'), status: res.status },
            };
          }

          const relUrl = String(json.url || '');
          const fullUrl = relUrl.startsWith('http') ? relUrl : `${API_BASE_URL}${relUrl}`;
          this._uploadedUrlCache.set(path, fullUrl);
          return { data: { path: String(json.path || path) }, error: null };
        } catch (err) {
          return {
            data: null,
            error: { message: err instanceof Error ? err.message : 'Upload network error' },
          };
        }
      },

      getPublicUrl: (path: string): { data: { publicUrl: string } } => {
        const cached = this._uploadedUrlCache.get(path);
        if (cached) return { data: { publicUrl: cached } };
        if (/^https?:\/\//i.test(path)) return { data: { publicUrl: path } };
        const clean = path.replace(/^\/+/, '');
        const publicUrl = clean.startsWith('media/')
          ? `${API_BASE_URL}/${clean}`
          : `${API_BASE_URL}/media/${clean}`;
        return { data: { publicUrl } };
      },
    }),
  };

  auth = {
    getSession: async (): Promise<{ data: { session: Session | null }; error: ApiError | null }> => {
      if (!this._session) return { data: { session: null }, error: null };
      const nowSec = Math.floor(Date.now() / 1000);
      if (this._session.expires_at - nowSec < 60 && this._session.refresh_token) {
        const refreshed = await this._refreshSession();
        return { data: { session: refreshed }, error: null };
      }
      return { data: { session: this._session }, error: null };
    },

    onAuthStateChange: (
      callback: AuthListener
    ): { data: { subscription: { unsubscribe: () => void } } } => {
      this._listeners.add(callback);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              this._listeners.delete(callback);
            },
          },
        },
      };
    },

    signUp: async (params: {
      email: string;
      password: string;
      options?: { data?: Record<string, unknown>; emailRedirectTo?: string };
    }): Promise<{ data: { user: User | null; session: Session | null }; error: ApiError | null }> => {
      try {
        const meta = params.options?.data || {};
        const semRaw = meta.semester;
        const semester =
          semRaw !== undefined && semRaw !== null && String(semRaw).trim() !== ''
            ? Number(semRaw)
            : null;

        const res = await fetch(`${API_BASE_URL}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: params.email,
            password: params.password,
            name: meta.name ?? null,
            org_or_usn: meta.org_or_usn ?? null,
            phone: meta.phone ?? null,
            branch: meta.branch ?? null,
            semester: Number.isFinite(semester) ? semester : null,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { user: null, session: null },
            error: { message: extractErrorMessage(json, 'Registration failed'), status: res.status },
          };
        }
        const session = buildSessionFromPayload(json as Record<string, unknown>);
        this._persistSession(session, 'SIGNED_IN');
        return { data: { user: session.user, session }, error: null };
      } catch (err) {
        return {
          data: { user: null, session: null },
          error: { message: err instanceof Error ? err.message : 'Network error during sign-up' },
        };
      }
    },

    signInWithPassword: async (params: {
      email: string;
      password: string;
    }): Promise<{ data: { user: User | null; session: Session | null }; error: ApiError | null }> => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: params.email, password: params.password }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { user: null, session: null },
            error: { message: extractErrorMessage(json, 'Invalid email or password'), status: res.status },
          };
        }
        const session = buildSessionFromPayload(json as Record<string, unknown>);
        this._persistSession(session, 'SIGNED_IN');
        return { data: { user: session.user, session }, error: null };
      } catch (err) {
        return {
          data: { user: null, session: null },
          error: { message: err instanceof Error ? err.message : 'Network error during sign-in' },
        };
      }
    },

    signOut: async (): Promise<{ error: ApiError | null }> => {
      const rt = this._session?.refresh_token;
      this._persistSession(null, 'SIGNED_OUT');
      if (rt) {
        fetch(`${API_BASE_URL}/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: rt }),
        }).catch(() => {});
      }
      return { error: null };
    },

    resend: async (_params: unknown): Promise<{ error: ApiError | null }> => {
      return { error: null };
    },

    signInWithOAuth: async (params?: {
      provider?: string;
      options?: { redirectTo?: string; skipBrowserRedirect?: boolean };
    }): Promise<{ data: { url: string | null }; error: ApiError | null }> => {
      if (params?.provider && params.provider !== 'google') {
        return {
          data: { url: null },
          error: { message: `OAuth provider '${params.provider}' is not supported.` },
        };
      }
      const redirectTo = params?.options?.redirectTo || window.location.origin;
      const url = `${API_BASE_URL}/auth/google/start?redirect_to=${encodeURIComponent(redirectTo)}`;
      if (!params?.options?.skipBrowserRedirect && typeof window !== 'undefined') {
        window.location.assign(url);
      }
      return { data: { url }, error: null };
    },

    exchangeCodeForSession: async (
      code: string
    ): Promise<{ data: { session: Session | null }; error: ApiError | null }> => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/google/exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            data: { session: null },
            error: { message: extractErrorMessage(json, 'Google sign-in failed'), status: res.status },
          };
        }
        const session = buildSessionFromPayload(json as Record<string, unknown>);
        this._persistSession(session, 'SIGNED_IN');
        return { data: { session }, error: null };
      } catch (err) {
        return {
          data: { session: null },
          error: { message: err instanceof Error ? err.message : 'Network error during Google sign-in' },
        };
      }
    },

    setSession: async (tokens: {
      access_token: string;
      refresh_token: string;
    }): Promise<{ data: { session: Session | null }; error: ApiError | null }> => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/me`, {
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        });
        if (!res.ok) return { data: { session: null }, error: { message: 'Invalid session token' } };
        const userRow = (await res.json()) as Record<string, unknown>;
        const session = buildSessionFromPayload({
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          expires_in: 3600,
          user: userRow,
        });
        this._persistSession(session, 'SIGNED_IN');
        return { data: { session }, error: null };
      } catch (err) {
        return { data: { session: null }, error: { message: err instanceof Error ? err.message : 'Session error' } };
      }
    },
  };
}

export type SupabaseClient = DockerApiClient;
export const apiClient = new DockerApiClient();