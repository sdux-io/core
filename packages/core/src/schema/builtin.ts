import type { CoreComponents } from './components';
import { defineComponent, type AnyComponentDefinition } from './definition';

/**
 * Definitions of the two component types the host gives meaning to. They are
 * declared exactly as any other definition is; what sets them apart is that
 * the host fills a partial and the form controller runs a form.
 */

export const formDefinition = defineComponent<CoreComponents['sdux.form']>({
  type: 'sdux.form',
  description: 'Groups fields. The portal owns the values while the user edits and checks them against `schema` before submitting.',
  props: { type: 'object', properties: { submitLabel: { type: 'string' } } },
  events: { onSubmit: { type: 'object', properties: { values: { type: 'object' } }, required: ['values'] } },
});

export const partialDefinition = defineComponent<CoreComponents['sdux.partial']>({
  type: 'sdux.partial',
  description: 'A slot filled by another extension. The host fills in the content; the embedder sends only these two props.',
  props: {
    type: 'object',
    properties: { extension: { type: 'string', minLength: 1 }, route: { type: 'string', minLength: 1 } },
    required: ['extension', 'route'],
  },
  children: 'none',
});

/** Both of them, for a portal that offers nothing else or builds its whole vocabulary itself. */
export const coreDefinitions: AnyComponentDefinition[] = [formDefinition, partialDefinition];
