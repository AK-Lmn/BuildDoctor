'use client';

import { useCallback, useReducer, useRef } from 'react';
import { streamDiagnosis } from '@/lib/stream-client';
import type {
  AppPhase,
  DeterministicFinding,
  DiagnoseEvent,
  DiagnoseInput,
  DiagnoseResponse,
  DiagnoseStage,
  GithubRateLimit,
} from '@/lib/types';

export interface StepState {
  stage: DiagnoseStage;
  status: 'pending' | 'active' | 'done';
  detail?: string;
  /** Server-measured time this step took, from its start and done events. */
  durationMs?: number;
  startedAtMs?: number;
}

export interface DiagnosisState {
  phase: AppPhase;
  steps: StepState[];
  liveFindings: DeterministicFinding[];
  /** From GitHub's response headers; undefined until the server reports it (and for log-only runs). */
  githubRateLimit?: GithubRateLimit;
  result: DiagnoseResponse | null;
  /** True while `result` is the deterministic report and the AI is still working. */
  aiPending: boolean;
  /** Set when the stream fails after a report was already shown. The report is kept. */
  notice?: string;
  error: string | null;
  lastInput: DiagnoseInput | null;
}

const initial: DiagnosisState = {
  phase: 'editing', steps: [], liveFindings: [], result: null, aiPending: false, error: null, lastInput: null,
};

type Action =
  | { type: 'start'; input: DiagnoseInput }
  | { type: 'event'; event: DiagnoseEvent }
  | { type: 'failed'; message: string }
  | { type: 'cancelled' }
  | { type: 'reset' };

function mergeFindings(current: DeterministicFinding[], incoming: DeterministicFinding[]): DeterministicFinding[] {
  const byId = new Map(current.map(f => [f.id, f]));
  for (const f of incoming) byId.set(f.id, f);
  return [...byId.values()];
}

export function reducer(state: DiagnosisState, action: Action): DiagnosisState {
  switch (action.type) {
    case 'start':
      return { ...initial, phase: 'validating', lastInput: action.input };
    case 'failed':
      // Once a report is on screen, a late failure must not take it away.
      if (state.result) {
        return { ...state, phase: 'report', aiPending: false, notice: `AI synthesis did not finish: ${action.message}. Showing the deterministic report.` };
      }
      return { ...state, phase: 'error', error: action.message, aiPending: false };
    case 'cancelled':
      return { ...state, phase: 'editing', aiPending: false };
    case 'reset':
      return initial;
    case 'event': {
      const event = action.event;
      switch (event.type) {
        case 'plan':
          return {
            ...state,
            phase: event.stages.includes('repository') ? 'fetching-repository' : 'analyzing',
            steps: event.stages.map(stage => ({ stage, status: 'pending' as const })),
          };
        case 'stage':
          return {
            ...state,
            steps: state.steps.map(step => {
              if (step.stage !== event.stage) return step;
              if (event.status === 'start') return { ...step, status: 'active', startedAtMs: event.elapsedMs };
              return {
                ...step,
                status: 'done',
                detail: event.detail,
                durationMs: Math.max(0, event.elapsedMs - (step.startedAtMs ?? event.elapsedMs)),
              };
            }),
          };
        case 'github':
          return { ...state, githubRateLimit: event.rateLimit };
        case 'findings':
          return { ...state, liveFindings: mergeFindings(state.liveFindings, event.findings) };
        case 'preliminary':
          return { ...state, phase: 'report', result: event.response, aiPending: true, liveFindings: event.response.deterministicFindings };
        case 'complete':
          return { ...state, phase: 'report', result: event.response, aiPending: false };
        default:
          return state;
      }
    }
  }
}

export function useDiagnosis() {
  const [state, dispatch] = useReducer(reducer, initial);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);

  const submit = useCallback(async (input: DiagnoseInput) => {
    if (busyRef.current) return; // prevent duplicate submissions
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: 'start', input });
    try {
      await streamDiagnosis(input, event => dispatch({ type: 'event', event }), { signal: controller.signal });
    } catch (err) {
      if ((err as Error).name === 'AbortError') dispatch({ type: 'cancelled' });
      else dispatch({ type: 'failed', message: (err as Error).message || 'Network error. Please try again.' });
    } finally {
      busyRef.current = false;
    }
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    dispatch({ type: 'reset' });
  }, []);

  const retry = useCallback(() => {
    if (state.lastInput) void submit(state.lastInput);
  }, [state.lastInput, submit]);

  return { state, submit, cancel, reset, retry };
}
