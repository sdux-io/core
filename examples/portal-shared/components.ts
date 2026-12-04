import { defineComponent } from '@sdux/core';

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
