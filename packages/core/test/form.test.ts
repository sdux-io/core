import { describe, expect, it, vi } from 'vitest';
import type { JsonSchema } from '../src';
import { ui } from '../src/extension';
import { FormController } from '../src/host';

const isTeam: JsonSchema = { properties: { plan: { const: 'team' } }, required: ['plan'] };
const schema: JsonSchema = {
  type: 'object',
  required: ['name', 'plan'],
  properties: {
    name: { type: 'string', minLength: 2 },
    plan: { enum: ['free', 'team'] },
    seats: { type: 'integer', minimum: 1 },
    address: { type: 'object', properties: { city: { type: 'string', minLength: 2 } } },
  },
  if: isTeam,
  then: { required: ['seats'] },
};

const seats = ui.numberInput({ name: 'seats', label: 'Seats' });
const teamSection = ui.card({ title: 'Team', visibleWhen: isTeam }, [seats]);
const form = (overrides: { name?: string; extra?: ReturnType<typeof ui.text>[] } = {}) =>
  ui.form({ id: 'f', schema }, [
    ui.textInput({ name: 'name', label: 'Name', value: overrides.name }),
    ui.select({ name: 'plan', label: 'Plan', value: 'free', options: [] }),
    teamSection,
    ui.textInput({ name: 'address.city', label: 'City' }),
    // Any node with a name is a field, including portal-specific ones with JSON values.
    { type: 'acme.token-field', props: { name: 'token', value: { csrf: 'abc' } } },
    ui.button({ label: 'Invite', enabledWhen: isTeam }),
    ...(overrides.extra ?? []),
  ]);

describe('FormController', () => {
  it('starts from the values the extension supplied', () => {
    const c = new FormController(form({ name: 'Ada' }));
    expect(c.fieldNames).toEqual(['name', 'plan', 'seats', 'address.city', 'token']);
    expect(c.getValues()).toEqual({ name: 'Ada', plan: 'free', token: { csrf: 'abc' } });
  });

  it('nests dotted names and omits empty strings', () => {
    const c = new FormController(form());
    c.setValue('address.city', 'Oslo');
    c.setValue('name', '');
    expect(c.getValues()).toEqual({ plan: 'free', address: { city: 'Oslo' }, token: { csrf: 'abc' } });
  });

  it('shows errors only once a field is touched or the form submitted', () => {
    const c = new FormController(form());
    expect(c.valid).toBe(false);
    expect(c.errorFor('name')).toBeUndefined();
    c.setValue('name', 'A');
    c.touch('name');
    expect(c.errorFor('name')).toBe('Must be at least 2 characters');
    c.setValue('name', 'Ada');
    expect(c.errorFor('name')).toBeUndefined();
    expect(c.isRequired('name')).toBe(true);
    expect(c.isRequired('address.city')).toBe(false);
  });

  it('evaluates visibleWhen and enabledWhen against the current values', () => {
    const c = new FormController(form({ name: 'Ada' }));
    const invite = form().children!.at(-1)!;
    expect([c.isVisible(teamSection), c.isFieldVisible('seats'), c.isEnabled(invite)]).toEqual([false, false, false]);
    expect(c.isRequired('seats')).toBe(false);
    c.setValue('plan', 'team');
    expect([c.isVisible(teamSection), c.isFieldVisible('seats'), c.isEnabled(invite)]).toEqual([true, true, true]);
    expect(c.isRequired('seats')).toBe(true);
    expect(c.isVisible(seats)).toBe(true); // no condition of its own
  });

  it('keeps and submits hidden values without letting their errors block', () => {
    const c = new FormController(form({ name: 'Ada' }));
    c.setValue('plan', 'team');
    c.setValue('seats', 0); // invalid while visible
    expect(c.beginSubmit()).toBeUndefined();
    expect(c.errorFor('seats')).toBe('Must be at least 1');

    c.setValue('plan', 'free'); // hides seats; the bad value stays
    expect(c.errorFor('seats')).toBeUndefined();
    expect(c.beginSubmit()).toEqual({ values: { name: 'Ada', plan: 'free', seats: 0, token: { csrf: 'abc' } } });
    expect(c.pending).toBe(true);
    expect(c.beginSubmit()).toBeUndefined(); // no double submit
  });

  it('gives other actions the current values without validating or submitting', () => {
    const c = new FormController(form());
    c.setValue('name', 'A'); // too short to submit
    const event = c.actionEvent();
    expect(event.values).toMatchObject({ name: 'A' });
    expect(c.pending).toBe(false);
    expect(c.errorFor('name')).toBeUndefined(); // untouched fields stay quiet
    c.setValue('name', 'Ada');
    expect(event.values).toMatchObject({ name: 'A' }); // a copy, not a live view
  });

  it('shows errors returned by the extension and clears them on edit', () => {
    const c = new FormController(form({ name: 'Ada' }));
    c.beginSubmit();
    expect(c.endSubmit({ errors: { name: 'Already in use', seats: 'Too many', nope: 'Unknown' }, formError: 'Could not save.' })).toBe(false);
    expect(c.pending).toBe(false);
    expect(c.errorFor('name')).toBe('Already in use');
    // Errors for hidden or unknown fields surface at form level rather than vanish.
    expect(c.formError).toBe('Could not save. seats: Too many nope: Unknown');
    c.setValue('name', 'Grace');
    expect(c.errorFor('name')).toBeUndefined();

    c.beginSubmit();
    expect(c.formError).toBeUndefined();
    expect(c.endSubmit(null)).toBe(true);
    c.beginSubmit();
    expect(c.endSubmit({ ok: true })).toBe(true);
    c.beginSubmit();
    c.failSubmit('The extension did not respond.');
    expect([c.pending, c.formError]).toEqual([false, 'The extension did not respond.']);
  });

  it('reports schema errors that match no field at form level', () => {
    const c = new FormController(ui.form({ schema: { required: ['ghost'] } }, [ui.textInput({ name: 'name' })]));
    expect(c.formError).toBeUndefined();
    expect(c.beginSubmit()).toBeUndefined();
    expect(c.formError).toBe('ghost: This field is required');
  });

  it('keeps user input across re-renders unless the extension changes the value', () => {
    const c = new FormController(form({ name: 'Ada' }));
    const listener = vi.fn();
    c.subscribe(listener);
    c.setValue('name', 'Grace');
    c.setValue('address.city', 'Oslo');

    c.sync(form({ name: 'Ada', extra: [ui.textInput({ name: 'note', value: 'hi' })] })); // same initial: keep input
    expect(c.getValues()).toMatchObject({ name: 'Grace', address: { city: 'Oslo' }, note: 'hi' });

    c.sync(form({ name: 'Linus' })); // extension pushed a new value; `note` is gone
    expect(c.getValues()).toEqual({ name: 'Linus', plan: 'free', address: { city: 'Oslo' }, token: { csrf: 'abc' } });
    expect(listener).toHaveBeenCalled();
  });
});
