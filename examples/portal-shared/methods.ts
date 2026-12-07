import { defineMethod } from '@sdux/core';

/**
 * A method the example portals offer to every extension. Like the component
 * definitions next door, an extension author imports this to call it with
 * the right types; the host checks what the portal's handler returns.
 */
export const getUser = defineMethod<undefined, { name: string }>({
  name: 'portal.getUser',
  description: 'The person using the portal.',
  result: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 200 } } },
});
