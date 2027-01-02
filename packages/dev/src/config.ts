import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** A manifest as a preview is given it: everything but where the extension runs from. */
export type PreviewManifest = Record<string, unknown>;

export interface PreviewExtension {
  /** The extension's id, as a portal would register it. */
  id: string;
  /** Its built script: one bundled file. */
  script: string;
  /** The rest of its manifest: name, mount, resources, network, requires, permits, methods, tokens. */
  manifest?: PreviewManifest;
}

/** One ask the preview answers, with a stand-in for the real portal's picker. */
export interface PreviewAsk {
  /** What the author can answer with, by the label to show for it: `{ "One person": [{ "id": "u1" }] }`. */
  answers: Record<string, unknown>;
  /** From the real contract. The params are checked against it; without one, any are let through. */
  params?: boolean | Record<string, unknown>;
  /** From the real contract. The answer is checked against it; without one, any is let through. */
  result?: boolean | Record<string, unknown>;
  version?: number;
}

/** Somebody in the preview's directory, for its identity input. */
export interface PreviewIdentity {
  id: string;
  displayName: string;
  /** Default `user`. */
  kind?: 'user' | 'group' | 'service';
}

/** What `sdux.dev.json` holds. Paths are relative to the file. */
export interface PreviewConfig extends Partial<PreviewExtension> {
  /** Other extensions to load beside it: the ones it embeds, calls or is embedded by. */
  extensions?: PreviewExtension[];
  /** What each portal method answers: `{ "portal.getUser": { "name": "Ada" } }`. */
  methods?: Record<string, unknown>;
  /** What the portal can be asked for, by name, with the answers to choose from when it is. */
  asks?: Record<string, PreviewAsk>;
  /** Who can be found in an `sdux.identity-input`. Without any, the preview does not offer one, as some portals do not. */
  identities?: PreviewIdentity[];
  /** The metadata the portal hands every extension, e.g. `{ "theme": "dark" }`. */
  metadata?: Record<string, unknown>;
  /** Token resources the portal offers, by name. The preview issues unsigned tokens that prove nothing. */
  tokens?: Record<string, { audience: string; scopes?: string[] }>;
  /** The portal's port. Extensions are served from the next one up. Default 5170. */
  port?: number;
}

export interface ResolvedPreview {
  /** The extension being previewed first, then the others. Scripts are absolute paths. */
  extensions: PreviewExtension[];
  methods: Record<string, unknown>;
  asks: Record<string, PreviewAsk>;
  identities: PreviewIdentity[];
  metadata: Record<string, unknown>;
  tokens: Record<string, { audience: string; scopes?: string[] }>;
  port: number;
}

export const CONFIG_FILE = 'sdux.dev.json';
const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** An id from a package name: `@acme/Billing_UI` gives `billing-ui`. */
export function idFromPackageName(name: string): string | undefined {
  const id = name
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 64);
  return ID_PATTERN.test(id) ? id : undefined;
}

function packageName(cwd: string): string | undefined {
  try {
    const name: unknown = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

export interface ResolveOptions {
  cwd: string;
  /** From the command line: these win over the file. */
  script?: string;
  id?: string;
  port?: number;
  /** A config file other than `sdux.dev.json` in `cwd`. */
  config?: string;
}

/** Put the command line and the config file together, and check that what they name is there. */
export function resolvePreview(options: ResolveOptions): ResolvedPreview {
  const file = options.config === undefined ? join(options.cwd, CONFIG_FILE) : resolve(options.cwd, options.config);
  let config: PreviewConfig = {};
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, 'utf8')) as PreviewConfig;
    } catch (error) {
      throw new Error(`${file} is not valid JSON: ${(error as Error).message}`);
    }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error(`${file} must hold a JSON object`);
  } else if (options.config !== undefined) {
    throw new Error(`There is no config file at ${file}`);
  }
  const base = dirname(file);
  const at = (from: string, path: string) => (isAbsolute(path) ? path : resolve(from, path));

  const script = options.script !== undefined ? at(options.cwd, options.script) : config.script !== undefined ? at(base, config.script) : undefined;
  if (script === undefined) throw new Error(`Say which script to preview: sdux-dev dist/extension.js, or "script" in ${CONFIG_FILE}`);
  const id = options.id ?? config.id ?? idFromPackageName(packageName(options.cwd) ?? '') ?? 'extension';

  const extensions: PreviewExtension[] = [
    { id, script, ...(config.manifest === undefined ? {} : { manifest: config.manifest }) },
    ...(config.extensions ?? []).map((other, index) => {
      if (typeof other?.id !== 'string' || typeof other.script !== 'string') throw new Error(`${file}: extensions[${index}] needs an "id" and a "script"`);
      return { ...other, script: at(base, other.script) };
    }),
  ];
  const seen = new Set<string>();
  for (const extension of extensions) {
    if (!ID_PATTERN.test(extension.id)) throw new Error(`"${extension.id}" is not a usable extension id: use lowercase letters, digits and dashes`);
    if (seen.has(extension.id)) throw new Error(`Two extensions are called "${extension.id}"`);
    seen.add(extension.id);
    if (!existsSync(extension.script)) throw new Error(`There is no file at ${extension.script}. Build the extension first; the preview serves the built script.`);
  }
  for (const [name, ask] of Object.entries(config.asks ?? {})) {
    const answers: unknown = (ask as PreviewAsk | null)?.answers;
    if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) throw new Error(`${file}: asks["${name}"] needs "answers", an object of labels and what each one answers`);
  }
  const identities: unknown = config.identities ?? [];
  if (!Array.isArray(identities) || !identities.every((each) => typeof each?.id === 'string' && typeof each.displayName === 'string')) {
    throw new Error(`${file}: "identities" must be a list, and each one needs an "id" and a "displayName"`);
  }
  const port = options.port ?? config.port ?? 5170;
  if (!Number.isInteger(port) || port < 1 || port > 65534) throw new Error(`${port} is not a usable port`);
  return { extensions, methods: config.methods ?? {}, asks: config.asks ?? {}, identities, metadata: config.metadata ?? {}, tokens: config.tokens ?? {}, port };
}
