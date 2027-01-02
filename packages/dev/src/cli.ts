#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { CONFIG_FILE, resolvePreview } from './config';
import { startPreview } from './server';

const HELP = `sdux-dev: preview an SDUX extension in a local portal

  sdux-dev [script] [options]

  script             The extension's built script, e.g. dist/extension.js.
                     May be left out when ${CONFIG_FILE} names one.

  --id <id>          The extension's id. Default: from ${CONFIG_FILE}, else the package name.
  --port <port>      The portal's port; scripts are served from the next one up. Default 5170.
  --config <file>    A config file other than ./${CONFIG_FILE}.
  --no-watch         Do not reload the extension when its script is rebuilt.
  --cert <file>      Serve over https with this certificate (PEM), with --key.
  --key <file>       The certificate's private key (PEM).
  -h, --help

The preview serves the built script and reloads the extension when the file
changes, so run your bundler in watch mode beside it.

${CONFIG_FILE} (all optional) adds the rest of the manifest, what the portal's
methods and pickers answer, and other extensions to load beside yours:

  {
    "id": "billing",
    "script": "dist/extension.js",
    "manifest": { "name": "Billing", "network": ["https://api.example.com"] },
    "methods": { "portal.getUser": { "name": "Ada" } },
    "asks": { "lookupIdentities": { "answers": { "One person": [{ "id": "1" }] } } },
    "identities": [{ "id": "1", "displayName": "Ada Lovelace" }],
    "extensions": [{ "id": "customers", "script": "../customers/dist/extension.js" }]
  }

To run your copy in a deployed portal instead, its registry offers you a
profile whose script is the "Served at" address printed at startup; choose it
in that portal's developer tools. A portal on https needs --cert and --key in
browsers that refuse http from it (Safari): mkcert localhost 127.0.0.1
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      id: { type: 'string' },
      port: { type: 'string' },
      config: { type: 'string' },
      'no-watch': { type: 'boolean' },
      cert: { type: 'string' },
      key: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return void process.stdout.write(HELP);
  if (positionals.length > 1) throw new Error('Give one script. Other extensions go in the config file.');

  const preview = resolvePreview({
    cwd: process.cwd(),
    ...(positionals[0] === undefined ? {} : { script: positionals[0] }),
    ...(values.id === undefined ? {} : { id: values.id }),
    ...(values.port === undefined ? {} : { port: Number(values.port) }),
    ...(values.config === undefined ? {} : { config: values.config }),
  });
  if ((values.cert === undefined) !== (values.key === undefined)) throw new Error('Give --cert and --key together.');
  const tls = values.cert !== undefined && values.key !== undefined ? { cert: readFileSync(values.cert, 'utf8'), key: readFileSync(values.key, 'utf8') } : undefined;
  const running = await startPreview(preview, { watch: !values['no-watch'], ...(tls ? { tls } : {}) });
  const [first, ...others] = preview.extensions;
  const mount = typeof first!.manifest?.mount === 'string' ? first!.manifest.mount : `/${first!.id}`;
  process.stdout.write(
    `\n  SDUX preview\n\n  Open        ${running.url}${mount}\n  Extension   ${first!.id}  (${first!.script})\n${others.map((other) => `  Beside it   ${other.id}  (${other.script})\n`).join('')}  Registry    ${running.registryUrl}\n${preview.extensions.map(({ id }) => `  Served at   ${running.scripts[id]}\n`).join('')}\n  The extension runs in a worker the portal started, under the network policy in its manifest.\n  ${values['no-watch'] ? 'Reload the page after a rebuild.' : 'It is reloaded when its script is rebuilt.'} Ctrl+C to stop.\n\n`,
  );
  const stop = () => void running.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error: Error) => {
  process.stderr.write(`sdux-dev: ${error.message}\n`);
  process.exit(1);
});
