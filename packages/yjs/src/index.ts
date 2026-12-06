/**
 * The `yjs` channel protocol: how a Yjs document is kept in step across an
 * SDUX channel. Both ends import this package, so an extension and a portal
 * built separately agree on the wire.
 *
 * A message is one character saying what it is, then base64:
 *
 * | First | Carries |
 * | --- | --- |
 * | `v` | A state vector: "this is what I have; send me what I lack" |
 * | `u` | A document update |
 * | `a` | An awareness update (who is here, cursors) |
 *
 * A message goes out as one or more frames so that none exceeds the portal's
 * length limit: `+` and a piece while more follow, then `.` and the last.
 */

export const YJS_PROTOCOL = 'yjs';

export type MessageKind = 'vector' | 'update' | 'awareness';
const TAGS: Record<MessageKind, string> = { vector: 'v', update: 'u', awareness: 'a' };
const KINDS: Record<string, MessageKind> = { v: 'vector', u: 'update', a: 'awareness' };

/** Frames stay well under the host's default limit of 1 000 000 characters. */
export const DEFAULT_FRAME_LENGTH = 200_000;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In pieces: a large array spread into one call overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

/** Turn a message into the frames to send, in order. */
export function encodeMessage(kind: MessageKind, data: Uint8Array, frameLength = DEFAULT_FRAME_LENGTH): string[] {
  const text = TAGS[kind] + toBase64(data);
  const size = Math.max(1, frameLength - 1);
  const frames: string[] = [];
  for (let at = 0; at < text.length; at += size) frames.push((at + size < text.length ? '+' : '.') + text.slice(at, at + size));
  return frames;
}

/**
 * Make a function that takes frames as they arrive and returns a message each
 * time one is complete. Anything malformed is dropped: a channel carries what
 * an extension chose to send.
 */
export function createDecoder(maxMessageLength = 64_000_000): (frame: string) => { kind: MessageKind; data: Uint8Array } | undefined {
  let pending = '';
  return (frame) => {
    const more = frame[0] === '+';
    if (!more && frame[0] !== '.') return void (pending = '');
    pending += frame.slice(1);
    if (pending.length > maxMessageLength) return void (pending = '');
    if (more) return undefined;
    const text = pending;
    pending = '';
    const kind = KINDS[text[0] ?? ''];
    if (!kind) return undefined;
    try {
      return { kind, data: fromBase64(text.slice(1)) };
    } catch {
      return undefined;
    }
  };
}
