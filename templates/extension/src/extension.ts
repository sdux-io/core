import { ui } from '@sduxio/components';
import { asJsonSchema } from '@sduxio/core';
import type { SduxExtension } from '@sduxio/core/extension';

interface Project {
  id: string;
  name: string;
  owner: string;
}

// The portal checks a form against this before anything is sent, and shows
// the errors itself. Rules only you know are answered in `save`, below.
const projectSchema = asJsonSchema({
  type: 'object',
  required: ['name', 'owner'],
  properties: {
    name: { type: 'string', minLength: 2, maxLength: 40 },
    owner: { type: 'string', minLength: 1 },
  },
});

/**
 * The whole extension: it describes pages as data, and the portal draws
 * them. It runs in a worker, so there is no DOM here.
 */
export function start(ext: SduxExtension): void {
  // Stands in for your backend. To call one, name its site in the manifest's "network".
  const projects = new Map<string, Project>([
    ['apollo', { id: 'apollo', name: 'Apollo', owner: 'Ada' }],
    ['hermes', { id: 'hermes', name: 'Hermes', owner: 'Grace' }],
  ]);

  const save = async ({ values }: { values: { name: string; owner: string } }, _params: null, context: { id: string }) => {
    const project = projects.get(context.id);
    if (!project) return { errors: { name: 'This project no longer exists' } };
    const taken = [...projects.values()].some((other) => other.id !== project.id && other.name.toLowerCase() === values.name.toLowerCase());
    if (taken) return { errors: { name: 'Another project has this name' } };
    Object.assign(project, values);
    await ext.notify(`Saved ${project.name}`, { level: 'success' });
    return { ok: true };
  };

  // Routes are relative to wherever the portal mounts the extension.
  ext.route('/', async () => {
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Projects', level: 1 }),
        ui.table({
          id: 'projects',
          columns: [
            { key: 'name', label: 'Name' },
            { key: 'owner', label: 'Owner' },
          ],
          rows: [...projects.values()].map(({ id, name, owner }) => ({ id, name, owner })),
          onRowSelect: ext.action(({ row }: { row: { id: string } }) => ext.navigate(row.id)),
        }),
      ]),
    );
    return { title: 'Projects' };
  });

  ext.route('/:id', async ({ params }) => {
    const project = projects.get(params.id);
    // The portal draws the "not found" page, so every extension's looks alike.
    if (!project) return { notFound: true, message: `There is no project called “${params.id}”.` };
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: project.name, level: 1 }),
        ui.card({ title: 'Details' }, [
          ui.form({ id: 'details', submitLabel: 'Save', schema: projectSchema, context: { id: project.id }, onSubmit: ext.action(save) }, [
            ui.textInput({ name: 'name', label: 'Name', value: project.name }),
            ui.textInput({ name: 'owner', label: 'Owner', value: project.owner }),
          ]),
        ]),
        ui.link({ text: 'All projects', href: '' }),
      ]),
    );
    return { title: project.name, breadcrumbs: [{ label: project.name }] };
  });
}
