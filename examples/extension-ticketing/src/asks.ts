import { defineAsk } from '@sduxio/core';

/**
 * What other extensions can ask ticketing for. This file is what ticketing
 * would publish for their authors to import. It does not name ticketing: a
 * portal may have another product answering the same thing under that id.
 */
export const pickTicket = defineAsk({
  name: 'pickTicket',
  description: 'A ticket the user found, or has just created.',
  params: { type: 'object', additionalProperties: false, properties: { project: { type: 'string', maxLength: 64 } } },
  result: {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'project', 'title'],
    properties: { id: { type: 'string' }, project: { type: 'string' }, title: { type: 'string' } },
  },
});
