import { ErrorCode, RpcError } from '../protocol/errors';
import type { JsonObject } from '../protocol/jsonrpc';
import { SELF_TOKEN, type HandshakeResult, type TokenResult } from '../protocol/messages';
import type { ExtensionManifest } from './manifest';

/**
 * Tokens are always issued by the portal. An extension asks for one by the
 * name of a resource; the portal's configuration says what that name means
 * (its audience) and the portal's `acquire` function does whatever exchange
 * its identity system needs. An extension can ask for:
 *
 * - `self`: a token for its own backend, if its manifest gives an audience;
 * - the portal's default resource, if there is one;
 * - any other named resource its manifest lists under `requires.tokens`.
 */

/** What a resource name stands for. */
export interface TokenResource {
  /** Who the token is for: the value the issued token's audience must carry. */
  audience: string;
  /** Scopes asked for when the extension names none. */
  scopes?: string[];
  /**
   * Origins the token is meant to be sent to, e.g. `https://api.example.com`.
   * The SDK's `ext.fetch` refuses any other. This guards against mistakes; it
   * cannot stop an extension that reads the token with `ext.getToken`.
   */
  origins?: string[];
}

/** Handed to the portal's `acquire` function. Every field has been checked by the host. */
export interface TokenRequest {
  /** The extension asking, as identified by its channel. */
  extensionId: string;
  /** The resource name, `self` for the extension's own backend. */
  resource: string;
  audience: string;
  scopes: string[];
  /** The extension believes its current token is no longer good; do not answer from a cache. */
  forceRefresh: boolean;
  /**
   * The registry profile the extension is running from, when it is not the
   * default. What the portal's page says is running, so a hint for the
   * issuer (a narrower token for a `local` build), not proof.
   */
  profile?: string;
}

/** What `acquire` returns. */
export interface TokenGrant {
  token: string;
  /** When the token stops being valid, in milliseconds since the epoch. */
  expiresAt: number;
  /** Default `Bearer`. */
  tokenType?: string;
  /** The scopes actually granted, if they differ from those requested. */
  scopes?: string[];
}

export interface TokenOptions {
  /** Shared resources, by name. Extensions list the ones they need under `requires.tokens`. */
  resources?: Record<string, TokenResource>;
  /** A resource every extension may use without declaring it. */
  default?: string;
  /**
   * Get a token. This is where the portal talks to its identity provider.
   * It must return a token for `audience` only, never the portal's own
   * session token. A rejection is reported to the extension without detail.
   */
  acquire(request: TokenRequest): TokenGrant | Promise<TokenGrant>;
  /** Time allowed for `acquire`, which may involve the user. Default 60 000 ms. */
  timeoutMs?: number;
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_SCOPES = 32;
const MAX_SCOPE_LENGTH = 256;
const MAX_TOKEN_LENGTH = 16_384;

function isOrigin(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

/** Check one resource definition. Throws with a message naming the problem. */
export function validateTokenResource(where: string, resource: TokenResource): void {
  if (typeof resource?.audience !== 'string' || resource.audience.length === 0) {
    throw new Error(`${where} needs an audience`);
  }
  if (resource.scopes !== undefined && !isScopeList(resource.scopes)) throw new Error(`${where} scopes must be a list of strings`);
  for (const origin of resource.origins ?? []) {
    if (!isOrigin(origin)) throw new Error(`${where} origin "${String(origin)}" must look like "https://host"`);
  }
}

export function isTokenResourceName(name: unknown): name is string {
  return typeof name === 'string' && NAME.test(name) && name !== SELF_TOKEN;
}

function isScopeList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_SCOPES &&
    value.every((scope) => typeof scope === 'string' && scope.length > 0 && scope.length <= MAX_SCOPE_LENGTH)
  );
}

export function validateTokenOptions(options: TokenOptions): void {
  if (typeof options.acquire !== 'function') throw new Error('tokens.acquire must be a function');
  for (const [name, resource] of Object.entries(options.resources ?? {})) {
    if (!isTokenResourceName(name)) throw new Error(`Token resource name "${name}" is not valid`);
    validateTokenResource(`Token resource "${name}"`, resource);
  }
  if (options.default !== undefined && !options.resources?.[options.default]) {
    throw new Error(`Default token resource "${options.default}" is not defined`);
  }
}

/** Decides which tokens an extension may have and fetches them through the portal's `acquire`. */
export class TokenBroker {
  private readonly pending = new Map<string, Promise<TokenResult>>();

  constructor(private readonly options: TokenOptions | undefined) {
    if (options) validateTokenOptions(options);
  }

  /** Names of the shared resources the portal defines. */
  get resourceNames(): string[] {
    return Object.keys(this.options?.resources ?? {});
  }

  /** The resource a name stands for, for this extension; undefined if it may not have it. */
  private resolve(manifest: ExtensionManifest, name: string): TokenResource | undefined {
    if (!this.options) return undefined;
    if (name === SELF_TOKEN) return manifest.tokens?.self;
    const granted = name === this.options.default || (manifest.requires?.tokens ?? []).includes(name);
    return granted ? this.options.resources?.[name] : undefined;
  }

  /** What the extension is told at handshake: the names it may ask for and where each token belongs. */
  describe(manifest: ExtensionManifest): HandshakeResult['tokens'] {
    const resources: HandshakeResult['tokens']['resources'] = {};
    const names = [SELF_TOKEN, ...(this.options?.default === undefined ? [] : [this.options.default]), ...(manifest.requires?.tokens ?? [])];
    for (const name of names) {
      const resource = this.resolve(manifest, name);
      if (resource) resources[name] = resource.origins ? { origins: [...resource.origins] } : {};
    }
    const fallback = this.options?.default;
    return { resources, ...(fallback === undefined ? {} : { default: fallback }) };
  }

  /** Serve `sdux.getToken`. */
  get(manifest: ExtensionManifest, body: JsonObject): Promise<TokenResult> {
    const options = this.options;
    const name = body.resource ?? options?.default;
    if (name === undefined) return Promise.reject(new RpcError(ErrorCode.InvalidParams, 'No token resource named and the portal has no default'));
    if (typeof name !== 'string') return Promise.reject(new RpcError(ErrorCode.InvalidParams, '"resource" must be a string'));
    if (body.scopes !== undefined && !isScopeList(body.scopes)) {
      return Promise.reject(new RpcError(ErrorCode.InvalidParams, '"scopes" must be a short list of strings'));
    }
    const resource = this.resolve(manifest, name);
    if (!options || !resource) {
      return Promise.reject(new RpcError(ErrorCode.Forbidden, `Token resource "${name.slice(0, 64)}" is not available to this extension`));
    }
    const request: TokenRequest = {
      extensionId: manifest.id,
      resource: name,
      audience: resource.audience,
      scopes: [...((body.scopes as string[] | undefined) ?? resource.scopes ?? [])],
      forceRefresh: body.forceRefresh === true,
      ...(manifest.profile === undefined ? {} : { profile: manifest.profile }),
    };

    // Several parts of an extension asking at once share one trip to the identity provider.
    const key = JSON.stringify([request.extensionId, request.resource, [...request.scopes].sort(), request.forceRefresh]);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.acquire(options, request).finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return pending;
  }

  private async acquire(options: TokenOptions, request: TokenRequest): Promise<TokenResult> {
    // Whatever goes wrong inside the portal's identity code stays there.
    const unavailable = () => new RpcError(ErrorCode.TokenUnavailable, `Could not get a token for "${request.resource}"`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grant: TokenGrant;
    try {
      grant = await Promise.race([
        Promise.resolve().then(() => options.acquire(request)),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), options.timeoutMs ?? 60_000))),
      ]);
    } catch {
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
    const valid =
      typeof grant?.token === 'string' &&
      grant.token.length > 0 &&
      grant.token.length <= MAX_TOKEN_LENGTH &&
      typeof grant.expiresAt === 'number' &&
      Number.isFinite(grant.expiresAt) &&
      grant.expiresAt > Date.now() &&
      (grant.tokenType === undefined || (typeof grant.tokenType === 'string' && /^[A-Za-z][A-Za-z0-9-]{0,31}$/.test(grant.tokenType))) &&
      (grant.scopes === undefined || isScopeList(grant.scopes));
    if (!valid) throw unavailable();
    return {
      token: grant.token,
      tokenType: grant.tokenType ?? 'Bearer',
      expiresAt: grant.expiresAt,
      scopes: [...(grant.scopes ?? request.scopes)],
    };
  }
}
