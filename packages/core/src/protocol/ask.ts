import type { JsonSchema } from '../schema/json-schema';
import type { Json, JsonObject } from './jsonrpc';
import type { OverlayKind, OverlaySize } from './messages';

/**
 * Asks: an extension asks for something only a person can answer, and waits.
 * Whoever is asked shows its own interface for it, and the extension gets
 * back the agreed result and nothing else.
 */

/** How an ask ended. `dismissed`: the user or the portal closed it, so there is no value. Never read it as an answer. */
export type AskResult<T = Json> = { dismissed: true; value?: undefined } | { dismissed: false; value: T };

/** Names of asks: words joined by dots, e.g. `lookupIdentities` or `ticket.pick`. */
export const ASK_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}(\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,3}$/;

/** Sent with `sdux.ask`. Without `extension` the portal is asked. The answer comes when the user has given one, however long that takes. */
export type AskParams = { name: string; params?: Json; extension?: string } & JsonObject;

/** One thing an extension answers, as it tells the host: the contract, and the frame it would like. */
export type AnswerInfo = {
  version?: number;
  params?: JsonSchema;
  result: JsonSchema;
  title?: string;
  frame?: OverlayKind;
  size?: OverlaySize;
};

/** What an extension said it answers, by name. It is as untrusted as anything else an extension sends. */
export function readAnswers(reply: Json | undefined): [name: string, info: JsonObject][] {
  const answers = typeof reply === 'object' && reply !== null && !Array.isArray(reply) ? reply.answers : undefined;
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) return [];
  return Object.entries(answers)
    .filter((entry): entry is [string, JsonObject] => ASK_NAME_PATTERN.test(entry[0]) && typeof entry[1] === 'object' && entry[1] !== null && !Array.isArray(entry[1]))
    .slice(0, 200);
}
