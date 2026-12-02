import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { runApi } from './runApi';
import type { RunProgress } from './types';

/**
 * The progress panel at the top of a run's diagram, data-testid
 * "run-progress-panel": the task's state in plain words, what it is doing
 * now, how many steps are done, how far through its structure it is (or that
 * the remaining work is unknown), the allowance used, how long it has run,
 * when it last made progress and how often it was resumed. It never shows a
 * percentage.
 */

vi.mock('./config', () => ({
  backend: {
    url: 'http://localhost:8000',
    token: 'test-token',
    user: { id: 'user-1', name: 'Test User', email: 'test@test.com' },
  },
  updateFrontend: () => {},
}));

let mockProgress: RunProgress;

vi.mock('@clarion-app/frontend-base', () => ({
  createBackendConfig: () => ({
    backend: { url: 'http://localhost:8000', user: { id: 'user-1', name: '', email: '' } },
    updateFrontend: () => {},
  }),
  createBaseQuery: () => async (args: any) => {
    const url = typeof args === 'string' ? args : (args?.url ?? '');
    if (/^\/agent-runs\/[^/]+\/progress$/.test(String(url).split('?')[0])) {
      return { data: mockProgress };
    }
    return { data: {} };
  },
  registerUserChannelHandler: () => {},
}));

const { RunProgressPanel } = await import('./RunProgressPanel');

function progress(overrides: Record<string, unknown> = {}): RunProgress {
  return {
    run_id: 'run-1',
    state: 'working',
    activity: { kind: 'running_tool', label: 'codingWorkspace.writeFile' },
    steps_completed: 37,
    structure: { kind: 'stages', completed: 2, total: 5, label: 'stage 3 of 5' },
    remaining: null,
    allowance: { steps_used: 38, max_steps: 200, label: 'allowance used' },
    started_at: '2026-10-12T10:00:00.000000Z',
    elapsed_ms: 1843000,
    last_progress_at: '2026-10-12T10:30:41.120000Z',
    resume_count: 1,
    interrupted_at: null,
    next_attempt_at: null,
    ...overrides,
  } as RunProgress;
}

function renderPanel(runId = 'run-1') {
  const store = configureStore({
    reducer: { [runApi.reducerPath]: runApi.reducer },
    middleware: (getDefault) => getDefault().concat(runApi.middleware),
  });
  return render(
    <Provider store={store}>
      <RunProgressPanel runId={runId} />
    </Provider>,
  );
}

async function panelText(): Promise<string> {
  const panel = await screen.findByTestId('run-progress-panel');
  await waitFor(() => expect(panel.textContent ?? '').toMatch(/steps completed/i));
  return panel.textContent ?? '';
}

/** The time of day as the panel may show it: the UTC and the local hour and minute. */
function timeOfDay(iso: string): RegExp {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  const utc = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  const local = `0?${date.getHours()}:${pad(date.getMinutes())}`;
  return new RegExp(`${utc}|${local}`);
}

describe('RunProgressPanel', () => {
  beforeEach(() => {
    cleanup();
    mockProgress = progress();
  });

  afterEach(() => {
    cleanup();
  });

  it('says what the task is doing, in words and never by a raw kind', async () => {
    renderPanel();

    const text = await panelText();

    expect(text).toContain('running codingWorkspace.writeFile');
    expect(text).not.toMatch(/running_tool|waiting_for_model|between_steps|waiting_to_retry|waiting_on_helpers/);
  });

  it('shows helpers finished while it waits on them', async () => {
    mockProgress = progress({ activity: { kind: 'waiting_on_helpers', label: '2 of 3 helpers finished' } });
    renderPanel();

    expect(await panelText()).toContain('2 of 3 helpers finished');
  });

  it('shows the steps completed, the stage it is in, the allowance, the time taken and the resumes', async () => {
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(/steps completed\D{0,6}37|37\D{0,6}steps completed/i);
    expect(text).toContain('stage 3 of 5');
    expect(text).toContain('allowance used');
    expect(text).toMatch(/38\D+200/);
    expect(text).toMatch(/elapsed/i);
    expect(text).toMatch(/30\D+43/);
    expect(text).toMatch(/last progress/i);
    expect(text).toMatch(timeOfDay('2026-10-12T10:30:41.120000Z'));
    expect(text).toMatch(/resumes?\D{0,12}1\b/i);
    expect(text).not.toMatch(/Remaining work: unknown/);
  });

  it('says the remaining work is unknown when the task has no structure', async () => {
    mockProgress = progress({ structure: null, remaining: 'unknown' });
    renderPanel();

    const text = await panelText();

    expect(text).toContain('Remaining work: unknown');
    expect(text).not.toMatch(/stage \d+ of \d+/);
  });

  it('omits the allowance when the run has no task', async () => {
    mockProgress = progress();
    delete (mockProgress as any).allowance;
    renderPanel();

    expect(await panelText()).not.toContain('allowance used');
  });

  it('says an interrupted task will resume by itself, and when the interruption was found', async () => {
    mockProgress = progress({ state: 'interrupted', activity: { kind: 'between_steps' }, interrupted_at: '2026-10-12T10:12:00.000000Z' });
    renderPanel();

    const text = await panelText();

    expect(text).toContain('interrupted — will resume automatically');
    expect(text).toMatch(timeOfDay('2026-10-12T10:12:00.000000Z'));
  });

  it('says a task waiting on the provider is waiting to retry, and when the next attempt is due', async () => {
    mockProgress = progress({ state: 'waiting_provider_retry', activity: { kind: 'waiting_to_retry' }, next_attempt_at: '2026-10-12T10:41:10.000000Z' });
    renderPanel();

    const text = await panelText();

    expect(text).toContain('waiting to retry the model provider');
    expect(text).toMatch(timeOfDay('2026-10-12T10:41:10.000000Z'));
  });

  it.each([
    ['working', /working/i],
    ['resuming', /resuming|continuing/i],
    ['waiting_on_user', /waiting for you/i],
    ['finished', /finished/i],
    ['failed', /failed/i],
    ['cancelled', /cancelled/i],
  ] as const)('puts the %s state into words', async (state, words) => {
    mockProgress = progress({ state, activity: { kind: state === 'finished' || state === 'failed' || state === 'cancelled' ? 'none' : 'between_steps' } });
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(words);
    expect(text).not.toMatch(/waiting_on_user|waiting_provider_retry/);
  });

  it('no_percent_for_unstructured_run: no percent sign anywhere in the panel', async () => {
    mockProgress = progress({ structure: null, remaining: 'unknown' });
    renderPanel();

    const text = await panelText();

    expect(text).not.toContain('%');
    expect(screen.getByTestId('run-progress-panel').innerHTML).not.toMatch(/%|percent/i);
  });

  it('shows no percent sign for a structured run either', async () => {
    renderPanel();

    expect(await panelText()).not.toContain('%');
  });

  it('reads the progress of the run it is given', async () => {
    mockProgress = progress({ run_id: 'run-other' });
    renderPanel('run-other');

    expect(await panelText()).toContain('stage 3 of 5');
  });
});

/**
 * A single long action: the panel shows how long it has been running and when
 * it last showed a sign of life, and says so plainly when it has gone quiet
 * (never as a failure). "Now" is fixed so the durations are exact.
 */
describe('RunProgressPanel — a long single action', () => {
  const NOW = '2026-10-12T10:30:41.000Z';

  beforeEach(() => {
    cleanup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    mockProgress = progress();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function runningAction(extra: Record<string, unknown> = {}): RunProgress {
    return progress({
      activity: {
        kind: 'running_tool',
        label: 'codingWorkspace.runCommand',
        started_at: '2026-10-12T10:10:41.000000Z',
        last_alive_at: '2026-10-12T10:30:21.000000Z',
        silent_since: null,
        ...extra,
      },
    });
  }

  it('shows "Running for" the time since the action began', async () => {
    mockProgress = runningAction();
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(/running for\s*20m 00s/i);
  });

  it('shows "Last sign of activity" as how long ago the action last showed one', async () => {
    mockProgress = runningAction();
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(/last sign of activity\s*[^]*\bago\b/i);
    expect(text).toMatch(/last sign of activity\s*(20s|20 s|20 seconds)/i);
    expect(text).not.toMatch(/none yet/i);
  });

  it('says "none yet" when the action has not shown a sign of life', async () => {
    mockProgress = runningAction({ last_alive_at: null });
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(/last sign of activity\s*none yet/i);
  });

  it('says "No sign of activity since" in place of the normal activity wording once the action has gone quiet', async () => {
    mockProgress = runningAction({ last_alive_at: '2026-10-12T10:26:41.000000Z', silent_since: '2026-10-12T10:26:41.000000Z' });
    renderPanel();

    const text = await panelText();

    expect(text).toMatch(/no sign of activity since\s+\S+/i);
    expect(text).not.toContain('running codingWorkspace.runCommand');
    expect(text).not.toMatch(/failed|interrupted|error|stopped/i);
    expect(text).toMatch(/working/i);
  });

  it('keeps the normal activity wording while the action is alive', async () => {
    mockProgress = runningAction();
    renderPanel();

    const text = await panelText();

    expect(text).toContain('running codingWorkspace.runCommand');
    expect(text).not.toMatch(/no sign of activity since/i);
  });

  it('renders a payload without the new keys exactly as before', async () => {
    mockProgress = progress();
    renderPanel();

    const text = await panelText();

    expect(text).toContain('running codingWorkspace.writeFile');
    expect(text).not.toMatch(/running for/i);
    expect(text).not.toMatch(/last sign of activity/i);
    expect(text).not.toMatch(/none yet/i);
    expect(text).not.toMatch(/no sign of activity/i);
  });

  it('shows no percent sign for a long action', async () => {
    mockProgress = runningAction({ silent_since: '2026-10-12T10:26:41.000000Z' });
    renderPanel();

    await panelText();

    expect(screen.getByTestId('run-progress-panel').innerHTML).not.toMatch(/%|percent/i);
  });
});

/**
 * Telling every state apart (US5): what a task waiting on the user waits for
 * refines the state line, and a stopped task says whether the user or its
 * limits stopped it. The wording is the messaging status's own (the headline
 * on line 1 of the status message), so the two surfaces read alike, and none
 * of it reads as "working".
 */
describe('RunProgressPanel — waiting for you, and how a task was stopped', () => {
  beforeEach(() => {
    cleanup();
    mockProgress = progress();
  });

  afterEach(() => {
    cleanup();
  });

  /** The state line: the first thing in the panel. */
  async function stateLine(): Promise<string> {
    const panel = await screen.findByTestId('run-progress-panel');
    await waitFor(() => expect(panel.textContent ?? '').toMatch(/steps completed/i));
    return (panel.firstElementChild?.textContent ?? '').trim();
  }

  const WAITING: [string, string][] = [
    ['question', 'Waiting for your answer'],
    ['question_stopped', 'Stopped \u2014 waiting for your answer'],
    ['confirmation', 'Waiting for your confirmation'],
    ['budget_ceiling', "Waiting for your decision on this task's limits"],
  ];

  it.each(WAITING)('says what a task waiting on %s waits for', async (waitingOn, words) => {
    mockProgress = progress({ state: 'waiting_on_user', waiting_on: waitingOn, activity: { kind: 'between_steps' } });
    renderPanel();

    expect((await stateLine()).toLowerCase()).toBe(words.toLowerCase());
  });

  it.each([
    ['user_stopped', 'Stopped by you'],
    ['budget_stopped', "Stopped at this task's limits"],
  ])('says a task that ended with %s was stopped in those words', async (endDetail, words) => {
    mockProgress = progress({ state: 'cancelled', end_detail: endDetail, activity: { kind: 'none' } });
    renderPanel();

    expect((await stateLine()).toLowerCase()).toBe(words.toLowerCase());
  });

  it('gives every one of these states a line of its own, none of them the working line', async () => {
    const lines: string[] = [];
    const cases: Record<string, unknown>[] = [
      { state: 'working' },
      ...WAITING.map(([waiting_on]) => ({ state: 'waiting_on_user', waiting_on })),
      { state: 'cancelled', end_detail: 'user_stopped' },
      { state: 'cancelled', end_detail: 'budget_stopped' },
    ];
    for (const overrides of cases) {
      cleanup();
      mockProgress = progress({ activity: { kind: 'none' }, ...overrides });
      renderPanel();
      lines.push((await stateLine()).toLowerCase());
    }

    expect(new Set(lines).size).toBe(lines.length);
    for (const line of lines.slice(1)) {
      expect(line).not.toMatch(/^working/);
    }
  });

  it('never shows the raw detail names', async () => {
    mockProgress = progress({ state: 'waiting_on_user', waiting_on: 'budget_ceiling', activity: { kind: 'between_steps' } });
    renderPanel();

    const text = (await panelText()).toLowerCase();
    expect(text).not.toMatch(/budget_ceiling|question_stopped|user_stopped|budget_stopped/);
  });
});
