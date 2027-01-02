import type { ExtensionLink, OutcomeStatus } from '@sduxio/core';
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
  route: { url?: string; status?: OutcomeStatus; message?: string; link?: ExtensionLink },
): OutcomePage | undefined {
  const { url = 'this address', status, message, link } = route;
  const said = message === undefined ? {} : { message };
  if (status === 'forbidden') return { kind: status, title: 'You do not have access to this page', text: 'Ask whoever manages it for access.', ...said, retry: false };
  if (status === 'error') return { kind: status, title: 'This page could not be loaded', text: 'Something went wrong on the way. It may work if you try again.', ...said, retry: true };
  if (status !== 'notFound') return undefined;
  if (link) {
    // A link named a page of another application's. Either that application is not here, or it has no such page.
    const name = host.list().find(({ manifest }) => manifest.id === link.extension)?.manifest.name;
    return name === undefined
      ? { kind: status, title: `“${link.extension}” is not available`, text: 'This page belongs to an application that is not in this portal.', ...said, retry: false }
      : { kind: status, title: 'Page not found', text: `${name} has no page for this link.`, ...said, retry: false };
  }
  return { kind: status, title: 'Page not found', text: `Nothing lives at ${url}.`, ...said, retry: false };
}
