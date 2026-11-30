import type { DiagnoseStage } from './types';

/** Human labels for each real pipeline stage: `active` while running, `done` once finished. */
export const STAGE_LABELS: Record<DiagnoseStage, { active: string; done: string }> = {
  input: { active: 'Checking input', done: 'Input accepted' },
  log: { active: 'Parsing build log', done: 'Build log parsed' },
  repository: { active: 'Fetching repository metadata', done: 'Repository metadata fetched' },
  tree: { active: 'Fetching file tree', done: 'File tree fetched' },
  files: { active: 'Fetching config files', done: 'Config files fetched' },
  checks: { active: 'Running deterministic checks', done: 'Issues found' },
  synthesis: { active: 'Synthesizing fix plan', done: 'Fix plan ready' },
};
