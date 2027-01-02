import type { Json, JsonObject } from './jsonrpc';

/**
 * Asks: an extension asks for something only a person can answer, and waits.
 * Whoever is asked shows its own interface for it, and the extension gets
 * back the agreed result and nothing else.
 */

/** How an ask ended. `dismissed`: the user or the portal closed it, so there is no value. Never read it as an answer. */
export type AskResult<T = Json> = { dismissed: true; value?: undefined } | { dismissed: false; value: T };

/** Names of asks: words joined by dots, e.g. `lookupIdentities` or `ticket.pick`. */
export const ASK_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}(\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,3}$/;

/** Sent with `sdux.ask`. The answer comes when the user has given one, however long that takes. */
export type AskParams = { name: string; params?: Json } & JsonObject;
