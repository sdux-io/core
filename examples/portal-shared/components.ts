import { defineComponent, type SduxChannel } from '@sdux/core';

/**
 * A component this portal offers beyond the standard set. The definition is
 * the whole contract: both portals implement it in their own way, and
 * extensions import it to get a typed builder. In practice a portal team
 * would publish a file like this as a small package.
 */
export const badge = defineComponent<{ text: string; tone?: 'neutral' | 'good' | 'bad' }>({
  type: 'acme.badge',
  description: 'A short status label.',
  props: {
    type: 'object',
    required: ['text'],
    properties: { text: { type: 'string', maxLength: 40 }, tone: { enum: ['neutral', 'good', 'bad'] } },
  },
  children: 'none',
});

/**
 * A rich-text editor for a document several people edit at once. The
 * document does not travel in the tree: `content` is a channel carrying a
 * Yjs document, and the editor works on the portal's copy of it. Only a
 * portal that has such an editor offers this type.
 */
export const richText = defineComponent<{ content: SduxChannel; placeholder?: string }>({
  type: 'acme.rich-text',
  description: 'A collaborative rich-text editor.',
  props: { type: 'object', properties: { placeholder: { type: 'string', maxLength: 200 } } },
  channels: { content: { protocol: 'yjs' } },
  children: 'none',
});
