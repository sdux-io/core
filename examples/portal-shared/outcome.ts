import type { OutcomeStatus, ResourceRef } from '@sduxio/core';
import type { SduxHost } from '@sduxio/core/host';

/** A page the portal draws itself, because there is no page of an extension's to show. */
export interface OutcomePage {
  kind: OutcomeStatus;
  title: string;
  /** The portal's own words. */
  text: string;
  /** What the owner wanted the user told. Plain text, shown as it is. */
  message?: string;
  /** Whether trying again could help. */
  retry: boolean;
}

/**
 * The portal's wording for each way a page can be missing. Every extension's
 * missing pages look and read the same, and each can add a sentence of its own.
 */
export function describeOutcome(
  host: SduxHost,
  route: { url?: string; status?: OutcomeStatus; message?: string; resource?: ResourceRef },
): OutcomePage | undefined {
  const { url = 'this address', status, message, resource } = route;
  const said = message === undefined ? {} : { message };
  if (status === 'forbidden') return { kind: status, title: 'You do not have access to this page', text: 'Ask whoever manages it for access.', ...said, retry: false };
  if (status === 'error') return { kind: status, title: 'This page could not be loaded', text: 'Something went wrong on the way. It may work if you try again.', ...said, retry: true };
  if (status !== 'notFound') return undefined;
  if (resource) {
    // A link named a resource by type and id, and no application here manages that type.
    const label = host.resourceTypes().find(({ type }) => type === resource.type)?.label ?? resource.type;
    return { kind: status, title: `${label} “${resource.id}” is not available`, text: 'No application in this portal manages this kind of resource.', ...said, retry: false };
  }
  return { kind: status, title: 'Page not found', text: `Nothing lives at ${url}.`, ...said, retry: false };
}
