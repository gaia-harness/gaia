/** The model of a call, as the call itself or its agent's definition names it. */
import {capitalized} from './comment-format.js';
import {agentDefinition} from './machinery.js';
import type {CallSpec, ModelContext} from './model.js';

const AGENT = 'agent:';

/** What a call's record gives as its model: an agent's own is in its definition. */
export const recordedModel = ({
  agent,
  model,
}: Pick<CallSpec, 'agent' | 'model'>): string =>
  model ?? (agent === undefined ? 'default' : `${AGENT}${agent}`);

/** A recorded model as a person reads it, such as `Opus`; undefined when nothing names one. */
export const shownModel = (
  {effects, machineryRoot}: Pick<ModelContext, 'effects' | 'machineryRoot'>,
  recorded: string
): string | undefined => {
  const model =
    recorded.startsWith(AGENT) ?
      agentDefinition(effects, {
        machineryRoot,
        name: recorded.slice(AGENT.length),
      }).fields.get('model')
    : recorded;

  return model === undefined || model === 'default' ?
      undefined
    : capitalized(model);
};
