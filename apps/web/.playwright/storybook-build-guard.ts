import {fileURLToPath} from 'node:url';
import {requireDevPorts} from '../dev-ports';
import {findRunInProgressMessage} from '../dev-ports-reuse';

// Runs before the Storybook build in `pnpm pw` and `pnpm pw-ui`: the build
// deletes `storybook-static` first, which fails a run already serving it.

const ports = requireDevPorts(fileURLToPath(new URL('..', import.meta.url)));
const message = await findRunInProgressMessage({
  port: ports.storybookPort,
  treeRoot: ports.treeRoot,
});

if (message !== undefined) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
