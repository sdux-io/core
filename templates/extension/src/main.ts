// The file a portal runs. It connects to whatever started it and hands over
// to `start`; everything the extension does is in extension.ts, where the
// tests can reach it too.
import { connect } from '@sduxio/core/extension';
import { start } from './extension';

connect().then(start, (error) => console.error('the extension could not start', error));
