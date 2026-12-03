/**
 * A bidirectional, ordered message pipe between exactly two parties.
 * Everything above this layer is transport-agnostic.
 */
export interface Transport {
  send(message: unknown): void;
  /** Subscribe to inbound messages. Returns an unsubscribe function. */
  onMessage(listener: (message: unknown) => void): () => void;
  close(): void;
}
