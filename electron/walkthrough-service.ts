import { readFile } from 'node:fs/promises';
import type { AgentPromptOverrides } from '../core/config/types.ts';
import type {
  CodophonLaunchOptions,
  NarrativeWalkthrough,
  NarrativeWalkthroughRequestOptions,
  NarrativeWalkthroughResult,
  RepositoryState,
} from '../core/types.ts';
import type { Agent, AgentOptions } from './agent.ts';
import {
  assertWalkthroughHunkIdsResolve,
  getNarrativeWalkthroughCacheKey,
  normalizeNarrativeWalkthrough,
  readNarrativeWalkthrough,
} from './narrative-walkthrough.ts';
import { diagnoseWalkthroughMismatch } from './walkthrough-diagnosis.ts';
import {
  readStoredWalkthrough,
  saveUnusableWalkthrough,
  writeStoredWalkthrough,
} from './walkthrough-store.ts';

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function applyWalkthroughFile(
  path: string,
  state: RepositoryState,
  agent: Agent,
): Promise<NarrativeWalkthroughResult> {
  let input: unknown;
  try {
    input = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    return {
      status: 'unavailable',
      reason: `Could not read walkthrough file: ${errorMessage(error)}`,
    };
  }
  try {
    assertWalkthroughHunkIdsResolve(input, state.files);
    return {
      status: 'ready',
      walkthrough: normalizeNarrativeWalkthrough(input, state.files, {
        agent: agent.id,
        branch: state.branch,
        generatedAt: state.generatedAt,
        root: state.root,
        source: state.source,
      }),
    };
  } catch (error) {
    const diagnosis = await diagnoseWalkthroughMismatch({
      hasFiles: state.files.length > 0,
      input,
      repositoryRoot: state.root,
    }).catch(() => null);
    return {
      status: 'unavailable',
      reason:
        diagnosis || `Walkthrough file could not be applied to this diff: ${errorMessage(error)}`,
    };
  }
}

export async function loadWalkthrough({
  agent,
  agentOptions,
  initial,
  launch,
  options,
  prompts,
  customPrompt,
  readState,
}: {
  agent: Agent;
  agentOptions: AgentOptions;
  initial?: NarrativeWalkthrough;
  launch: CodophonLaunchOptions;
  options?: NarrativeWalkthroughRequestOptions;
  prompts: AgentPromptOverrides;
  customPrompt?: string;
  readState: () => Promise<RepositoryState>;
}): Promise<NarrativeWalkthroughResult> {
  try {
    if (initial) {
      return { status: 'ready', walkthrough: { ...initial, agent: agent.id } };
    }
    const state = await readState();
    if (launch.walkthroughFile) {
      return await applyWalkthroughFile(launch.walkthroughFile, state, agent);
    }

    const context = launch.walkthroughContext ?? null;
    const model = agent.normalizeModel(agentOptions.model);
    const cacheKey = getNarrativeWalkthroughCacheKey(
      state,
      agent,
      model,
      context,
      customPrompt,
      prompts,
    );
    const cached = !options?.force && readStoredWalkthrough(cacheKey);
    if (cached) {
      return {
        status: 'ready',
        walkthrough: {
          ...cached,
          ...(context ? { context } : {}),
          agent: agent.id,
          repo: { branch: state.branch, root: state.root },
          source: state.source,
        },
      };
    }

    const result = await readNarrativeWalkthrough(
      state,
      agent,
      {
        ...agentOptions,
        model,
        onUnusableResponse: (details) => {
          const { baseSha, headSha, url } = state.source as {
            baseSha?: string;
            headSha?: string;
            url?: string;
          };
          saveUnusableWalkthrough(details, { baseSha, headSha, type: state.source.type, url });
        },
      },
      context,
      customPrompt,
      options?.previousWalkthrough,
      prompts,
    );
    if (result.status === 'ready') {
      try {
        const { context: _context, ...walkthrough } = result.walkthrough;
        writeStoredWalkthrough(cacheKey, walkthrough);
      } catch {
        // A cache failure must not hide a generated result.
      }
    }
    return result;
  } catch (error) {
    return { reason: errorMessage(error), status: 'unavailable' };
  }
}
