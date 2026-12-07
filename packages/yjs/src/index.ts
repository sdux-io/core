/**
 * The `yjs` channel protocol: how a Yjs document is kept in step across an
 * SDUX channel. Both ends import this package, so an extension and a portal
 * built separately agree on the wire.
 *
 * A message is a tag saying what it is, then its content:
 *
 * | Tag | Carries |
 * | --- | --- |
 * | `v` | A state vector: "this is what I have; send me what I lack" |
 * | `u` | A document update |
 * | `a` | An awareness update (who is here, cursors) |
 *
 * It goes out as one or more frames so that none exceeds the portal's limit:
 * `+` and a piece while more follow, then `.` and the last.
 *
 * Where both ends of the channel take bytes, frames are bytes: the marker,
 * the tag and the content as they are. Otherwise frames are text, with the
 * content in base64. Either end reads both.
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

/** The same message as byte frames, for a channel that takes them: nothing is encoded, so nothing grows. */
export function encodeBinaryMessage(kind: MessageKind, data: Uint8Array, frameLength = DEFAULT_FRAME_LENGTH): Uint8Array[] {
  const size = Math.max(1, frameLength - 1);
  const total = data.length + 1;
  const frames: Uint8Array[] = [];
  // The tag is the first byte of the message; `at` counts within tag + data.
  for (let at = 0; at < total; at += size) {
    const end = Math.min(total, at + size);
    const frame = new Uint8Array(end - at + 1);
    frame[0] = (end < total ? '+' : '.').charCodeAt(0);
    if (at === 0) {
      frame[1] = TAGS[kind].charCodeAt(0);
      frame.set(data.subarray(0, end - 1), 2);
    } else frame.set(data.subarray(at - 1, end - 1), 1);
    frames.push(frame);
  }
  return frames;
}

/**
 * Make a function that takes frames as they arrive, text or bytes, and
 * returns a message each time one is complete. Anything malformed is dropped:
 * a channel carries what an extension chose to send.
 */
export function createDecoder(maxMessageLength = 64_000_000): (frame: string | Uint8Array) => { kind: MessageKind; data: Uint8Array } | undefined {
  let pending = '';
  let chunks: Uint8Array[] = [];
  let length = 0;
  const reset = (): undefined => {
    pending = '';
    chunks = [];
    length = 0;
  };
  const binary = (frame: Uint8Array) => {
    const marker = String.fromCharCode(frame[0] ?? 0);
    // A message is all text or all bytes: one that changes midway is dropped.
    if ((marker !== '+' && marker !== '.') || pending !== '') return reset();
    chunks.push(frame.subarray(1));
    length += frame.length - 1;
    if (length > maxMessageLength) return reset();
    if (marker === '+') return undefined;
    const whole = chunks.length === 1 ? chunks[0]! : new Uint8Array(length);
    if (chunks.length > 1) {
      let at = 0;
      for (const chunk of chunks) {
        whole.set(chunk, at);
        at += chunk.length;
      }
    }
    reset();
    const kind = KINDS[String.fromCharCode(whole[0] ?? 0)];
    // A copy: the frame belongs to whoever delivered it, and other listeners may share it.
    return kind ? { kind, data: whole.slice(1) } : undefined;
  };
  return (frame) => {
    if (typeof frame !== 'string') return binary(frame);
    const more = frame[0] === '+';
    if ((!more && frame[0] !== '.') || chunks.length > 0) return reset();
    pending += frame.slice(1);
    if (pending.length > maxMessageLength) return reset();
    if (more) return undefined;
    const text = pending;
    reset();
    const kind = KINDS[text[0] ?? ''];
    if (!kind) return undefined;
    try {
      return { kind, data: fromBase64(text.slice(1)) };
    } catch {
      return undefined;
    }
  };
}
