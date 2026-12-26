import {buildForeignServerMessage, findListenerOwner} from './dev-ports';

/** The `/__ready` body that names the server Playwright runs for the built Storybook. */
export const STORYBOOK_SERVER_MARKER = 'gaia-storybook-static';

/** The readiness path of that server. */
export const STORYBOOK_READY_PATH = '/__ready';

const READY_PROBE_TIMEOUT_MILLISECONDS = 2000;

const readReadyBody = async (port: number): Promise<string | undefined> => {
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}${STORYBOOK_READY_PATH}`,
      {
        signal: AbortSignal.timeout(READY_PROBE_TIMEOUT_MILLISECONDS),
      }
    );

    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The refusal text when a Playwright run in this tree is serving
 * the built Storybook, which a new build would delete under it; else undefined.
 * Another tree's server is left to `decideServerReuse`, and this tree's own
 * `pnpm storybook` to the server start, so each keeps its own message. An owner
 * that cannot be told still refuses on the marker: the port is this tree's.
 */
export const findRunInProgressMessage = async ({
  port,
  probe = findListenerOwner,
  treeRoot,
}: {
  port: number;
  probe?: typeof findListenerOwner;
  treeRoot: string | undefined;
}): Promise<string | undefined> => {
  const owner = probe({port, treeRoot});

  if (owner.kind === 'free' || owner.kind === 'foreign') return undefined;
  if ((await readReadyBody(port)) !== STORYBOOK_SERVER_MARKER) return undefined;

  const processNote = owner.kind === 'own' ? ` (PID ${owner.pid})` : '';

  return `GAIA: a Playwright run is in progress in this tree: its Storybook server is on port ${port}${processNote}, and a new build would delete the files it is serving. Wait for that run to end, then run this again. If no run is going, a run that was killed left that server behind or someone started it by hand: ask the user before stopping it${processNote}.`;
};

/**
 * Decides whether Playwright may reuse a server already listening on its port.
 * Only a server this tree owns is reused; one another tree owns is refused
 * loudly, because a spec run against another tree's code proves nothing.
 */
export const decideServerReuse = ({
  isContinuousIntegration,
  port,
  probe = findListenerOwner,
  treeRoot,
}: {
  isContinuousIntegration: boolean;
  port: number;
  probe?: typeof findListenerOwner;
  treeRoot: string | undefined;
}): boolean => {
  if (isContinuousIntegration) return false;

  const owner = probe({port, treeRoot});

  if (owner.kind === 'foreign') {
    throw new Error(
      buildForeignServerMessage({ownerPath: owner.ownerPath, port})
    );
  }

  return owner.kind === 'own';
};
