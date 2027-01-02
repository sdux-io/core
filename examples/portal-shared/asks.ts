import { defineAsk, type AskParamsOf, type AskValueOf } from '@sduxio/core';

/**
 * What the example portals ask their user on an extension's behalf. Like the
 * methods next door, an extension author imports this to ask with the right
 * types. sdux defines no asks itself: each portal decides what it answers.
 */
export const lookupIdentities = defineAsk({
  name: 'lookupIdentities',
  description: 'People, groups and services, chosen by the user from the directory.',
  params: {
    type: 'object',
    additionalProperties: false,
    properties: {
      /** Whether more than one may be chosen. */
      multiple: { type: 'boolean' },
      /** What may be chosen. Everything, if left out. */
      kinds: { type: 'array', items: { type: 'string', enum: ['user', 'group', 'service'] } },
      /** Ids to start with. */
      selected: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 200 } },
      /** Shown to the user as the extension's words. */
      reason: { type: 'string', maxLength: 200 },
    },
  },
  result: {
    type: 'array',
    maxItems: 200,
    items: {
      type: 'object',
      // Nothing else the directory knows can slip through.
      additionalProperties: false,
      required: ['id', 'displayName', 'kind'],
      properties: {
        id: { type: 'string' },
        displayName: { type: 'string' },
        kind: { type: 'string', enum: ['user', 'group', 'service'] },
      },
    },
  },
});

export type LookupParams = AskParamsOf<typeof lookupIdentities>;
export type Identity = AskValueOf<typeof lookupIdentities>[number];
