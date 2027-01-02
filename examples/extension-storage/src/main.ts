import { ui } from '@sduxio/components';
import { asJsonSchema, type JsonSchema, type SduxNode } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';

/**
 * Set by the build, to tell one build of this source from another on the page: the registry offers a second
 * build as the `canary` profile, and whatever a developer is serving from their own machine as `local`.
 */
declare const __BUILD_NOTE__: string | undefined;
const buildNote = typeof __BUILD_NOTE__ === 'undefined' ? '' : __BUILD_NOTE__;

// One extension for a kind of application; each instance of it is a URL. The portal learns about
// the kind once, when it is added from the catalogue, and never has to hear about an instance.
interface Settings {
  replication: 'LRS' | 'ZRS' | 'GRS';
  tier: 'hot' | 'cool';
  minimumTls: '1.2' | '1.3';
  publicAccess: boolean;
}
interface Instance {
  name: string;
  region: string;
  settings: Settings;
}

// What the backend holds. In a real extension this is a service call per instance.
const instances: Record<string, Instance> = {
  media: { name: 'media', region: 'West Europe', settings: { replication: 'GRS', tier: 'hot', minimumTls: '1.2', publicAccess: true } },
  backups: { name: 'backups', region: 'North Europe', settings: { replication: 'ZRS', tier: 'cool', minimumTls: '1.3', publicAccess: false } },
  logs: { name: 'logs', region: 'East US', settings: { replication: 'LRS', tier: 'cool', minimumTls: '1.2', publicAccess: false } },
  // Two that do not open, to show what the portal does when a page cannot be shown.
  payroll: { name: 'payroll', region: 'West Europe', settings: { replication: 'GRS', tier: 'hot', minimumTls: '1.3', publicAccess: false } },
  archive: { name: 'archive', region: 'Southeast Asia', settings: { replication: 'LRS', tier: 'cool', minimumTls: '1.2', publicAccess: false } },
};
// Stands in for a backend that does not answer the first time it is asked.
let archiveAnswers = false;

// The side menu is data: one entry per page of an instance. Each is a URL of its own, so the
// browser's back button, a reload and a pasted link all land on the same place.
const sections = [
  { id: 'overview', label: 'Overview' },
  { id: 'configuration', label: 'Configuration', group: 'Settings' },
  { id: 'access', label: 'Access control', group: 'Settings' },
] as const;
type SectionId = (typeof sections)[number]['id'];

const settingsSchema: JsonSchema = asJsonSchema({
  type: 'object',
  required: ['replication', 'tier', 'minimumTls'],
  properties: {
    replication: { enum: ['LRS', 'ZRS', 'GRS'] },
    tier: { enum: ['hot', 'cool'] },
    minimumTls: { enum: ['1.2', '1.3'] },
    publicAccess: { type: 'boolean' },
  },
});

const href = (id: string, section: SectionId = 'overview') => (section === 'overview' ? `instances/${id}` : `instances/${id}/${section}`);

async function main(ext: SduxExtension) {
  // One handler for every instance's form: which instance comes from the form's own context.
  const save = async ({ values }: { values: Settings }, _params: null, context: { instance: string }) => {
    const instance = instances[context.instance];
    if (!instance) return { errors: { replication: 'This account no longer exists' } };
    if (values.publicAccess && values.minimumTls !== '1.3') return { errors: { minimumTls: 'Public accounts need TLS 1.3' } };
    instance.settings = { ...values, publicAccess: values.publicAccess === true };
    await ext.notify(`Saved configuration for ${instance.name}`, { level: 'success' });
    return { ok: true };
  };

  const overview = ({ region, settings }: Instance): SduxNode =>
    ui.card({ title: 'Essentials' }, [
      ui.text({ text: `Region: ${region}` }),
      ui.text({ id: 'summary-replication', text: `Replication: ${settings.replication}` }),
      ui.text({ text: `Access tier: ${settings.tier}` }),
      ui.text({ text: `Minimum TLS version: ${settings.minimumTls}` }),
      ui.text({ text: `Public access: ${settings.publicAccess ? 'allowed' : 'blocked'}` }),
    ]);

  const configuration = (id: string, { settings }: Instance): SduxNode =>
    ui.form({ id: 'configuration', submitLabel: 'Save', schema: settingsSchema, context: { instance: id }, onSubmit: ext.action(save) }, [
      ui.select({
        name: 'replication',
        label: 'Replication',
        value: settings.replication,
        options: [
          { value: 'LRS', label: 'Locally redundant (LRS)' },
          { value: 'ZRS', label: 'Zone redundant (ZRS)' },
          { value: 'GRS', label: 'Geo redundant (GRS)' },
        ],
      }),
      ui.select({ name: 'tier', label: 'Access tier', value: settings.tier, options: [{ value: 'hot', label: 'Hot' }, { value: 'cool', label: 'Cool' }] }),
      ui.select({ name: 'minimumTls', label: 'Minimum TLS version', value: settings.minimumTls, options: [{ value: '1.2', label: 'TLS 1.2' }, { value: '1.3', label: 'TLS 1.3' }] }),
      ui.checkbox({ name: 'publicAccess', label: 'Allow public access', checked: settings.publicAccess }),
    ]);

  // This page belongs to somebody else. Who may do what is the access application's business, so
  // its own card is placed here: its data, its actions, its sandbox. Storage never sees inside it.
  const accessControl = ext.extension('access');
  const assignments = (id: string) => `/resources/account/${id}/assignments`;
  const access = (id: string): SduxNode => ui.partial({ id: 'assignments', extension: 'access', route: assignments(id) });
  /** The account whose access page is on screen, to draw it again when access control comes or goes. */
  let onAccessPage: string | undefined;
  accessControl.onChange(() => void (onAccessPage !== undefined && show(onAccessPage, 'access')));
  ext.onLeave(() => (onAccessPage = undefined));

  /** Every page of an instance: the same frame and menu, with one section inside. */
  const show = async (id: string, section: SectionId) => {
    onAccessPage = section === 'access' ? id : undefined;
    const instance = instances[id];
    const entry = sections.find((item) => item.id === section);
    // When the whole page cannot be shown, say why and let the portal draw it: every application's
    // missing pages then look alike. The message is the one thing only this extension knows.
    if (!instance) return { notFound: true, message: `There is no storage account called “${id}”. It may have been deleted.` };
    if (!entry) return { notFound: true };
    if (id === 'payroll') return { status: 'forbidden' as const, message: 'Only the finance team can open “payroll”.' };
    if (id === 'archive' && !archiveAnswers) {
      archiveAnswers = true; // it answers when asked again
      return { status: 'error' as const, message: 'The Southeast Asia region did not answer in time.' };
    }

    const page = (content: SduxNode) =>
      ui.page(
        {
          title: instance.name,
          subtitle: `Storage account · ${instance.region}`,
          menu: { label: 'Storage account', active: section, items: sections.map((item) => ({ ...item, href: href(id, item.id) })) },
        },
        [content],
      );

    if (section === 'access') {
      // Applications come and go while the portal runs. Part of a page can be missing and the page still
      // stand, so ask for the application this section leans on, and say so if it is not there.
      const there = await accessControl.supports.partial(assignments(id));
      if (onAccessPage !== id) return; // the user moved on meanwhile
      await ext.render(
        'main',
        page(
          there
            ? access(id)
            : ui.status({
                id: 'no-access',
                kind: 'notFound',
                title: 'Access control is not available',
                text: 'Add the Access control application to this portal to manage who can use this account.',
              }),
        ),
      );
    } else {
      await ext.render('main', page(section === 'overview' ? overview(instance) : configuration(id, instance)));
    }

    return {
      title: section === 'overview' ? instance.name : `${entry.label} · ${instance.name}`,
      // The trail below this application's own name, which the portal already shows.
      breadcrumbs: [{ label: instance.name, href: href(id) }, ...(section === 'overview' ? [] : [{ label: entry.label }])],
    };
  };

  const openInstance = ({ row }: { row: { name: string } }) => ext.navigate(href(row.name));

  ext.route('/', async () => {
    onAccessPage = undefined;
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Storage accounts', level: 1 }),
        ...(buildNote ? [ui.text({ text: buildNote })] : []),
        ui.table({
          id: 'instances',
          columns: [
            { key: 'name', label: 'Name' },
            { key: 'region', label: 'Region' },
            { key: 'replication', label: 'Replication' },
          ],
          rows: Object.values(instances).map(({ name, region, settings }) => ({ name, region, replication: settings.replication })),
          onRowSelect: ext.action(openInstance),
        }),
      ]),
    );
    return { title: 'Storage accounts' };
  });
  // `link` names a page for others to link to. Only this extension knows its routes; they know the name.
  ext.route('/instances/:id', ({ params }) => show(params.id, 'overview'), { link: 'account' });
  ext.route('/instances/:id/access', ({ params }) => show(params.id, 'access'), { link: 'account.access' });
  ext.route('/instances/:id/:section', ({ params }) => show(params.id, params.section as SectionId));
}

connect().then(main, (error) => console.error('storage extension failed to start', error));
