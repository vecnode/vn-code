(() => {
  'use strict';

  /* ── Small data builders ────────────────────────────────────────────── */

  const U = (id, time, text) => ({ id, kind: 'user', time, text });
  const TH = (id, time, preview, bodyText) => ({
    id, kind: 'think', time, preview, bodyText,
    meta: `${bodyText.split('\n').filter((line) => line.trim()).length} lines`,
  });
  const A = (id, time, preview, body, meta = '1 line') => ({
    id, kind: 'assistant', time, preview, body, meta, defaultOpen: true,
  });
  const T = (id, time, name, status, preview, args = '', result = '') => ({
    id, kind: 'tool', time, name, status, preview, args, result,
  });
  const D = (id, time, agentIds) => ({
    id, kind: 'delegation', time, agentIds, defaultOpen: true,
  });
  const N = (id, time, level, title, preview, bodyText) => ({
    id, kind: 'notice', time, level, title, preview, bodyText,
  });

  const WORKSPACE_PATHS = {
    'vn-code': String.raw`C:\Users\luisarandas\Desktop\github\vn-code`,
    'marketing-pt': String.raw`C:\Users\luisarandas\Desktop\github\Marketing.pt`,
    'dsh-rust-sdk': String.raw`C:\Users\luisarandas\Desktop\github\dsh-rust-sdk`,
    'deepseek-harness': String.raw`C:\Users\luisarandas\Desktop\github\deepseek-harness`,
  };

  /* ── Agent runs: synthetic demo data shaped like real DSH child sessions ─ */

  const sdkCapability = {
    id: 'sdk-capability', name: 'sdk-capability', label: 'Audit subagent discovery in SDK 0.2.6',
    state: 'done', mode: 'continuable', wave: '11:46',
    started: '11:46:08', ended: '11:50:21', elapsed: '4m 13s', tools: 22, replies: 17,
    prompt: 'Inspect the pinned attach surface of deepseek-harness-sdk 0.2.6. Can vn-code discover child agents, their parentage, names and timing without adding another transport? List the supported fields and the gaps.',
    outcome: '`session/list` exposes `origin`, `parentSessionId`, `running` and a raw `projections` block. The `subagentCatalog` projection adds names, labels and creation times. There is no dedicated agents API in the attach adapter.',
    activity: [
      { time: '11:46:14', kind: 'read', text: 'Read the attach contract and public types' },
      { time: '11:47:02', kind: 'grep', text: 'Trace `parentSessionId` and `subagentCatalog`' },
      { time: '11:49:34', kind: 'read', text: 'Compare snapshot header fields with `SessionSummary`' },
      { time: '11:50:21', kind: 'think', text: 'Record supported fields and the external-child gap' },
    ],
  };

  const pickerBlueprint = {
    id: 'picker-blueprint', name: 'picker-blueprint', label: 'Draft the workspace and session picker',
    state: 'done', mode: 'continuable', wave: '11:46',
    started: '11:46:10', ended: '11:51:36', elapsed: '5m 26s', tools: 11, replies: 10,
    prompt: 'Propose the smallest professional selector for workspace + session. It must make the current scope obvious, allow arbitrary visible sessions, and not fight a live stream by moving the reader unasked.',
    outcome: 'One two-pane palette: workspace sets scope, the session list commits the choice. Search covers both panes. Choosing a session pins the view; following newest stays an explicit switch.',
    activity: [
      { time: '11:46:18', kind: 'think', text: 'Outline the two-pane palette against two loose dropdowns' },
      { time: '11:48:00', kind: 'draft', text: 'Compare a workspace rail with a combined list' },
      { time: '11:49:40', kind: 'draft', text: 'Write the pinned and auto-follow states' },
      { time: '11:51:36', kind: 'choose', text: 'Settle on two panes with one search field' },
    ],
  };

  const frameTrace = {
    id: 'frame-trace', name: 'frame-trace', label: 'Trace child follow frames',
    state: 'done', mode: 'continuable', wave: '11:46',
    started: '11:46:12', ended: '11:49:50', elapsed: '3m 38s', tools: 16, replies: 12,
    prompt: 'Verify how to reconstruct start time, activity and completion of a known subagent session with only the attach API.',
    outcome: 'A child follow opens with a snapshot (header, cursor, records), then live durable records and assistant deltas. `createdAt` gives the start; record timestamps give the working timeline; completion comes from `running` flipping false.',
    activity: [
      { time: '11:46:20', kind: 'read', text: 'Read the session/follow frame union' },
      { time: '11:47:05', kind: 'trace', text: 'Join a snapshot header to its child summary' },
      { time: '11:48:31', kind: 'think', text: 'Check how completion and end-of-turn differ' },
      { time: '11:49:50', kind: 'write', text: 'Record the start, activity and finish rules' },
    ],
  };

  const workerBoundary = {
    id: 'worker-boundary', name: 'worker-boundary', label: 'Audit worker boundary and bounded queues',
    state: 'running', mode: 'continuable', wave: '12:10',
    started: '12:10:42', ended: null, elapsed: '7m 38s', tools: 9, replies: 6,
    prompt: 'Audit the proposed single-worker fan-out against native/AGENTS.md. Focus on cancellation on scope change, per-child backpressure, bounded channels and keeping every await off the egui thread.',
    progress: 'Reading the cancellation path in `live_comms.rs`; next check is per-child backpressure and a bounded UI delta queue.',
    activity: [
      { time: '12:10:53', kind: 'read', text: 'Read native/AGENTS.md and live_comms.rs' },
      { time: '12:12:16', kind: 'read', text: 'Check FollowHandle cancellation and lag semantics' },
      { time: '12:14:08', kind: 'think', text: 'Map the egui-to-worker command boundary' },
      { time: '12:17:52', kind: 'edit', text: 'Draft the command and delta shape for review' },
    ],
  };

  const renderReview = {
    id: 'render-review', name: 'render-review', label: 'Review the first render at desktop width',
    state: 'done', mode: 'continuable', wave: '12:10',
    started: '12:11:15', ended: '12:15:02', elapsed: '3m 47s', tools: 14, replies: 9,
    prompt: 'Render the mockup at 1280, 1440 and 1582 CSS pixels. Check hierarchy, horizontal overflow, touch-independent controls, focus states and contrast.',
    outcome: 'The picker reads clearly at 1582, 1440 and 1280. One issue fixed: the session subtitle now truncates before the state pill, never under it.',
    activity: [
      { time: '12:11:22', kind: 'render', text: 'Capture 1582 × 1044 and inspect the first frame' },
      { time: '12:12:04', kind: 'check', text: 'Compare 1280 and 1440 for overflow and wrapping' },
      { time: '12:13:16', kind: 'edit', text: 'Fix the session subtitle truncation order' },
      { time: '12:15:02', kind: 'sign off', text: 'No open visual blockers in this pass' },
    ],
  };

  const glossario = {
    id: 'glossario-f1', name: 'glossario-f1', label: 'Build the 60-term glossary',
    state: 'done', mode: 'continuable', wave: '12:02',
    started: '12:02:14', ended: '12:07:09', elapsed: '4m 55s', tools: 51, replies: 39,
    prompt: 'Create only `ferramentas/conteudos/referencia-glossario.json`: 60 terms in European Portuguese, six categories, with the existing legacy entries preserved.',
    outcome: 'Wrote `referencia-glossario.json` with 60 terms and 60 unique slugs; validated all 34 internal URLs.',
    activity: [
      { time: '12:02:20', kind: 'read', text: 'Read the content schema and existing glossary' },
      { time: '12:03:51', kind: 'write', text: 'Write the 60-term glossary' },
      { time: '12:06:12', kind: 'validate', text: 'Check slugs, categories and internal links' },
      { time: '12:07:09', kind: 'reply', text: 'Return the validated glossary file' },
    ],
  };

  const perguntas = {
    id: 'perguntas-f1', name: 'perguntas-f1', label: 'Write 30 practical Q&As',
    state: 'done', mode: 'continuable', wave: '12:02',
    started: '12:02:15', ended: '12:11:57', elapsed: '9m 43s', tools: 94, replies: 74,
    prompt: 'Create only `ferramentas/conteudos/referencia-perguntas.json`: 30 question-and-answer pages in European Portuguese, each with three sections and sources.',
    outcome: 'Wrote 30 entries with 90 sections, 180 paragraphs and 109 sources; validated related articles and terms.',
    activity: [
      { time: '12:02:24', kind: 'read', text: 'Read the question schema and link targets' },
      { time: '12:05:16', kind: 'write', text: 'Draft the first ten question pages' },
      { time: '12:09:40', kind: 'validate', text: 'Validate counts, sources and related articles' },
      { time: '12:11:57', kind: 'reply', text: 'Return the validated question file' },
    ],
  };

  const guias = {
    id: 'guias-f2', name: 'guias-f2', label: 'Write four cornerstone guides',
    state: 'running', mode: 'continuable', wave: '12:02',
    started: '12:02:14', ended: null, elapsed: '16m 06s', tools: 37, replies: 28,
    prompt: 'Create only `ferramentas/conteudos/guias.json`: four cornerstone guides in European Portuguese with seven sections each, about 1,900 words per guide.',
    progress: 'Validating cross-links and word counts in `guias.json`; all four guides are drafted.',
    activity: [
      { time: '12:02:29', kind: 'read', text: 'Read the guide schema and reference terms' },
      { time: '12:07:11', kind: 'write', text: 'Draft the four guide bodies' },
      { time: '12:13:52', kind: 'write', text: 'Add sources and cross-links to guides' },
      { time: '12:17:42', kind: 'validate', text: 'Check word counts and internal links' },
    ],
  };

  const projectionMap = {
    id: 'projection-map', name: 'projection-map', label: 'Map the projections behind session/list',
    state: 'done', mode: 'continuable', wave: '10:15',
    started: '10:15:08', ended: '10:21:29', elapsed: '6m 21s', tools: 15, replies: 11,
    prompt: 'Audit the raw projections returned by session/list. Which values are typed by the Rust SDK, which need defensive parsing, and where does subagent discovery come from?',
    outcome: '`title`, `sessionListMetadata` and `subagentCatalog` are served through raw projections. `session/list` does not hide subagent rows on this build.',
    activity: [
      { time: '10:15:16', kind: 'read', text: 'Read the session-list projection types' },
      { time: '10:17:02', kind: 'trace', text: 'Follow subagentCatalog from parent catalog events' },
      { time: '10:19:40', kind: 'check', text: 'Compare the Web client list with the host response' },
      { time: '10:21:29', kind: 'write', text: 'Summarise raw fields and safe parsing points' },
    ],
  };

  const DEFAULT_AGENTS = [sdkCapability, pickerBlueprint, frameTrace, workerBoundary, renderReview];
  const MARKETING_AGENTS = [glossario, perguntas, guias];
  const HARNESS_AGENTS = [projectionMap];

  /* ── Workspaces and sessions: synthetic sample data ───────────────────── */

  const defaultTurns = [
    {
      id: 3, steps: 18, tokens: '842k', cache: '98%', elapsed: '4m 05s',
      entries: [
        U('u3', '11:45:56', 'Audit what the attach API can expose for subagents before we change any native code.'),
        TH('th3', '11:46:01', 'Check session/list first; a separate agent API may not be needed.',
          'Check `session/list` first. If child sessions already carry `parentSessionId` and `origin`, a separate agent API is unnecessary.\n\nThen verify whether one follow handle can stay open per child without blocking the UI thread.'),
        D('d3', '11:46:08', ['sdk-capability', 'picker-blueprint', 'frame-trace']),
        A('a3', '11:51:44', 'Three checks are running in parallel.',
          '<p>Three checks are running in parallel. <code>sdk-capability</code> is reading the attach contract, <code>picker-blueprint</code> is sketching the source control, and <code>frame-trace</code> is following a child stream to see how much timing the frames carry.</p>',
          '2 lines'),
      ],
    },
    {
      id: 4, steps: 11, tokens: '406k', cache: '99%', elapsed: '2m 18s',
      entries: [
        U('u4', '11:58:32', 'Show me the picker before writing any native code.'),
        TH('th4', '11:58:36', 'One palette, not two free-floating dropdowns.',
          'One palette, not two free-floating dropdowns. Workspace sets scope; the session list commits the exact conversation.\n\nA manual pick should pin the view so streaming ticks cannot pull the reader elsewhere.'),
        A('a4', '12:02:10', 'Workspace sets scope; the session list commits.',
          '<p>The picker is one palette rather than two dropdowns: workspace sets the scope, and the session list commits the exact conversation. Choosing a session <strong>pins</strong> the view and switches off auto-follow, so the page cannot jump away while you are reading it.</p>',
          '3 lines'),
        T('t4', '12:03:02', 'read', 'done', 'Review the picker and agent-ledger mockup',
          'mockups/comms-ledger/index.html\nmockups/comms-ledger/styles.css',
          'Selector rendered at 1582 × 1044. Agent rows, empty state and focus rings are present.'),
        A('a4b', '12:03:20', 'The agent ledger groups children by start time.',
          '<p>The agent side follows the same rule. Each child is grouped by when it was started; opening it shows its outcome, working timeline and task prompt.</p>',
          '1 line'),
      ],
    },
    {
      id: 5, steps: 9, tokens: '312k', cache: '99%', elapsed: null, live: true,
      entries: [
        U('u5', '12:10:31', 'Pressure-test the worker boundary and get a visual review of the first render.'),
        TH('th5', '12:10:34', 'Audit the single-worker fan-out and review at three desktop widths.',
          'The risk is not rendering the tree; it is feeding it without stalling egui. Audit the worker split, bounded follow buffers and cancellation on scope change.\n\nIn parallel, have a visual pass check overflow and hierarchy at 1582, 1440 and 1280.'),
        A('a5', '12:10:40', 'The interaction is settled. I am pressure-testing the boundary now.',
          '<p>The interaction is settled. I am having the worker split audited in parallel while the first render goes through a visual pass. <code>worker-boundary</code> is still reading the cancellation path.</p>',
          '2 lines'),
        D('d5', '12:10:42', ['worker-boundary', 'render-review']),
        T('t5', '12:11:54', 'pwsh', 'done', 'Render the mockup at three desktop widths',
          'node tools/render.mjs --sizes 1582x1044,1440x900,1280x820',
          'Rendered 3 frames. No horizontal overflow. Two low-contrast metadata labels were adjusted.'),
      ],
    },
  ];

  const workspaces = [
    {
      id: 'vn-code', name: 'vn-code', path: WORKSPACE_PATHS['vn-code'],
      sessions: [
        {
          id: 'session-7f0c3a92-6b2d-4f19-8b62-d04a3e135a77',
          title: 'Comms control desk', state: 'live', updated: 'just now',
          branch: 'feat/comms-monitor-parity',
          turns: defaultTurns, agents: DEFAULT_AGENTS,
          agentWaves: [
            { label: 'Started 11:46', agentIds: ['sdk-capability', 'picker-blueprint', 'frame-trace'] },
            { label: 'Started 12:10', agentIds: ['worker-boundary', 'render-review'] },
          ],
        },
        {
          id: 'session-1a8db4f0-742c-4e1a-90fd-51ca51d49a21',
          title: 'Release 0.2.1 verification', state: 'done', updated: '3h ago', branch: 'main',
          turns: [
            {
              id: 1, steps: 6, tokens: '188k', cache: '93%', elapsed: '42s',
              entries: [
                U('u1', '14:02:11', 'Verify the v0.2.1 release tag, published assets and checksum.'),
                TH('th1', '14:02:15', 'Compare the tagged release with the local build output.',
                  'Compare the tagged release against the assets built from this checkout.\n\nIf the checksum matches, there is nothing for an agent to fix.'),
                T('t1', '14:02:22', 'pwsh', 'done', 'Inspect the tagged release, assets and checksum',
                  'gh release view v0.2.1 --repo vecnode/vn-code --json tagName,assets\nGet-FileHash .\\dist\\vncode-0.2.1.zip',
                  'tagName: v0.2.1\nassets: vncode-0.2.1.zip, source archive\nsha256: matches dist/SHA256SUMS'),
                A('a1', '14:02:53', 'Release checks passed; no subagents were needed.',
                  '<p>The <code>v0.2.1</code> tag, zip and checksum all line up. The release workflow completed on its first attempt.</p><p>No subagents were created in this session.</p>',
                  '2 lines'),
              ],
            },
          ],
          agents: [], agentWaves: [],
        },
      ],
    },
    {
      id: 'marketing-pt', name: 'Marketing.pt', path: WORKSPACE_PATHS['marketing-pt'],
      sessions: [
        {
          id: 'session-9c20c5b7-53e7-4a61-9ecd-0a59aa0f4ec4',
          title: 'Reference layer & authority', state: 'live', updated: 'just now',
          branch: 'fase-2-autoridade-e-casos',
          turns: [
            {
              id: 1, steps: 26, tokens: '1.6M', cache: '98%', elapsed: '6m 42s', live: true,
              entries: [
                U('u1', '12:02:05', 'Draft the glossary, question set and cornerstone guides in parallel; wait for the drafts before opening the PR.'),
                TH('th1', '12:02:09', 'Keep the content sets independent; integration happens after the agents return.',
                  'Three independent content sets. Let the agents work in parallel, then check cross-links and word counts before opening a PR.'),
                D('d1', '12:02:14', ['glossario-f1', 'perguntas-f1', 'guias-f2']),
                A('a1', '12:12:30', 'Two sets have returned; the guides are still in progress.',
                  '<p>The glossary and the question set are back and validated. <code>guias-f2</code> is still checking word counts and internal links in the four cornerstone guides.</p>',
                  '2 lines'),
              ],
            },
          ],
          agents: MARKETING_AGENTS,
          agentWaves: [
            { label: 'Started 12:02', agentIds: ['glossario-f1', 'perguntas-f1', 'guias-f2'] },
          ],
        },
      ],
    },
    {
      id: 'dsh-rust-sdk', name: 'dsh-rust-sdk', path: WORKSPACE_PATHS['dsh-rust-sdk'],
      sessions: [
        {
          id: 'session-3f42e6b9-67a1-4d94-b6dc-8c12826ddc4b',
          title: 'Attach adapter 0.2.6', state: 'done', updated: '2d ago', branch: 'main',
          turns: [
            {
              id: 1, steps: 9, tokens: '502k', cache: '96%', elapsed: '4m 12s',
              entries: [
                U('u1', '09:14:02', 'Check session/follow parity for the attach adapter and report any missing reads.'),
                TH('th1', '09:14:08', 'The adapter only exposes reads. Look for a gap between the wire type and what the UI needs.',
                  'The adapter only exposes session/list and session/follow. Check the types against what the Web UI can read, without asking for a mutation path.'),
                T('t1', '09:14:44', 'pwsh', 'done', 'Run the attach feature tests',
                  'cargo test --features attach',
                  'test result: ok. 22 passed; 0 failed; 1 ignored.'),
                A('a1', '09:18:14', 'The attach surface is read-only and consistent with the pinned web contract.',
                  '<p><code>session/list</code> and <code>session/follow</code> match the pinned contract. The adapter does not need a mutation path for Comms.</p><p>No subagents were created in this session.</p>',
                  '2 lines'),
              ],
            },
          ],
          agents: [], agentWaves: [],
        },
      ],
    },
    {
      id: 'deepseek-harness', name: 'deepseek-harness', path: WORKSPACE_PATHS['deepseek-harness'],
      sessions: [
        {
          id: 'session-84aa0e4d-5c31-4f0c-92e7-c4fd8c8f3f10',
          title: 'Session projections audit', state: 'done', updated: '4d ago', branch: 'main',
          turns: [
            {
              id: 1, steps: 12, tokens: '430k', cache: '97%', elapsed: '3m 06s',
              entries: [
                U('u1', '10:14:56', 'Map which projections back the session list, and where subagent discovery lives.'),
                TH('th1', '10:15:01', 'Start with the summary projection; check whether it is typed in the Rust SDK.',
                  'Start with the session-list summary projection. Check whether the Rust SDK types these values or leaves them as raw JSON.'),
                D('d1', '10:15:08', ['projection-map']),
                A('a1', '10:22:05', 'Titles and the subagent catalog arrive through raw projections.',
                  '<p><code>title</code>, <code>sessionListMetadata</code> and <code>subagentCatalog</code> are not typed by the SDK. Read them defensively; they are where agent discovery gets its names and labels.</p>',
                  '2 lines'),
              ],
            },
          ],
          agents: HARNESS_AGENTS,
          agentWaves: [{ label: 'Started 10:15', agentIds: ['projection-map'] }],
        },
      ],
    },
  ];

  /* ── State and helpers ───────────────────────────────────────────────── */

  const state = {
    workspaceId: 'vn-code',
    sessionId: workspaces[0].sessions[0].id,
    autoFollow: true,
    turnId: null,
    filter: 'all',
    query: '',
    turnsCollapsed: false,
    panelMode: 'split',
    agentFilter: 'all',
    expandedAgents: new Set(),
    expandedEntries: new Set(),
    initializedTurns: new Set(),
    dialogWorkspaceId: 'vn-code',
    dialogQuery: '',
  };

  const dom = {
    root: document.documentElement,
    title: document.querySelector('.page-head'),
    workspaceTriggerValue: document.getElementById('workspaceTriggerValue'),
    workspaceTriggerPath: document.getElementById('workspaceTriggerPath'),
    sessionTriggerTitle: document.getElementById('sessionTriggerTitle'),
    sessionTriggerState: document.getElementById('sessionTriggerState'),
    sessionTriggerId: document.getElementById('sessionTriggerId'),
    followSwitch: document.getElementById('followSwitch'),
    followLabel: document.getElementById('followLabel'),
    followSub: document.getElementById('followSub'),
    agentsToggle: document.getElementById('agentsToggle'),
    agentsToggleCount: document.getElementById('agentsToggleCount'),
    stage: document.getElementById('stage'),
    transcriptPane: document.getElementById('transcriptPane'),
    transcriptExpand: document.getElementById('transcriptExpand'),
    transcriptSearch: document.getElementById('transcriptSearch'),
    transcriptScroll: document.getElementById('transcriptScroll'),
    turnShelf: document.getElementById('turnShelf'),
    turnShelfToggle: document.getElementById('turnShelfToggle'),
    turnList: document.getElementById('turnList'),
    turnSummary: document.getElementById('turnSummary'),
    agentPane: document.getElementById('agentPane'),
    sourceDialog: document.getElementById('sourceDialog'),
    sourceSearch: document.getElementById('sourceSearch'),
    workspaceList: document.getElementById('workspaceList'),
    sessionList: document.getElementById('sessionList'),
    workspaceCount: document.getElementById('workspaceCount'),
    sessionListLabel: document.getElementById('sessionListLabel'),
    sessionListCount: document.getElementById('sessionListCount'),
    dialogFollowSlot: document.getElementById('dialogFollowSlot'),
    toast: document.getElementById('toast'),
  };

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));

  const md = (value) => escapeHtml(value)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count === 1 ? singular : pluralForm}`;
  const stateText = (value) => ({
    live: 'Live', done: 'Done', running: 'Working', error: 'Failed', attention: 'Attention',
  }[value] || String(value || '').replace(/^./, (char) => char.toUpperCase()));

  const shortSessionId = (id) => `${id.slice(0, 16)}…`;
  const htmlToText = (html) => {
    const holder = document.createElement('div');
    holder.innerHTML = html;
    return holder.textContent || '';
  };

  function workspaceById(id) { return workspaces.find((workspace) => workspace.id === id) || null; }
  function currentWorkspace() { return workspaceById(state.workspaceId) || workspaces[0]; }
  function workspaceOfSession(session) { return workspaces.find((workspace) => workspace.sessions.includes(session)) || currentWorkspace(); }
  function sessionById(workspace, id) { return workspace.sessions.find((session) => session.id === id) || null; }
  function currentSession() { return sessionById(currentWorkspace(), state.sessionId) || currentWorkspace().sessions[0]; }
  function currentTurn(session = currentSession()) {
    return session.turns.find((turn) => turn.id === state.turnId) || session.turns[session.turns.length - 1];
  }
  function findAgent(session, id) { return (session.agents || []).find((agent) => agent.id === id) || null; }
  function latestTurn(session) { return session.turns[session.turns.length - 1]; }
  function entryKey(turnId, entryId) { return `${turnId}:${entryId}`; }
  function turnKey(turnId) { return `${state.sessionId}:${turnId}`; }

  function ensureTurnDefaults(session, turn) {
    if (!turn) return;
    const key = turnKey(turn.id);
    if (state.initializedTurns.has(key)) return;
    state.initializedTurns.add(key);
    for (const entry of turn.entries) {
      if (entry.defaultOpen) state.expandedEntries.add(entryKey(turn.id, entry.id));
    }
  }

  function resetSessionView(session) {
    const turn = latestTurn(session);
    state.turnId = turn.id;
    state.filter = 'all';
    state.query = '';
    state.agentFilter = 'all';
    state.expandedEntries.clear();
    state.initializedTurns.clear();
    state.expandedAgents.clear();
    ensureTurnDefaults(session, turn);
  }

  let toastTimer = null;
  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add('visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => dom.toast.classList.remove('visible'), 2800);
  }

  /* ── Focus bar + header ──────────────────────────────────────────────── */

  function renderFocusBar() {
    const workspace = currentWorkspace();
    const session = currentSession();
    dom.workspaceTriggerValue.textContent = workspace.name;
    dom.workspaceTriggerPath.textContent = workspace.path;
    dom.workspaceTriggerPath.title = workspace.path;
    dom.sessionTriggerTitle.textContent = session.title;
    dom.sessionTriggerState.className = `state-pill ${session.state}`;
    const stateCopy = dom.sessionTriggerState.lastElementChild;
    if (stateCopy) stateCopy.textContent = stateText(session.state);
    dom.sessionTriggerId.textContent = shortSessionId(session.id);
    dom.sessionTriggerId.title = session.id;

    dom.followSwitch.setAttribute('aria-checked', String(state.autoFollow));
    dom.followLabel.textContent = state.autoFollow ? 'Following newest' : 'Pinned view';
    dom.followSub.textContent = state.autoFollow ? 'Newest in this workspace' : 'Selection stays put';
  }

  function setPanelMode(mode) {
    if (!['split', 'transcript', 'agents'].includes(mode) || state.panelMode === mode) return;
    state.panelMode = mode;
    renderHeader();
  }

  function syncPanelControls() {
    const session = currentSession();
    const mode = state.panelMode;
    const transcriptExpanded = mode === 'transcript';
    const agentsExpanded = mode === 'agents';
    const agentsVisible = mode !== 'transcript';
    const pick = (icon) => `<svg class="icon"><use href="#${icon}"></use></svg>`;

    dom.transcriptExpand.setAttribute('aria-pressed', String(transcriptExpanded));
    dom.transcriptExpand.setAttribute('aria-label', transcriptExpanded ? 'Restore split view' : 'Expand transcript to full width');
    dom.transcriptExpand.title = transcriptExpanded ? 'Restore split view' : 'Expand transcript to full width';
    dom.transcriptExpand.innerHTML = pick(transcriptExpanded ? 'i-chevrons-left' : 'i-chevrons-right');

    const agentToggle = dom.agentPane.querySelector('[data-action="toggle-agents-expand"]');
    if (agentToggle) {
      agentToggle.setAttribute('aria-pressed', String(agentsExpanded));
      agentToggle.setAttribute('aria-label', agentsExpanded ? 'Restore split view' : 'Expand agents to full width');
      agentToggle.title = agentsExpanded ? 'Restore split view' : 'Expand agents to full width';
      agentToggle.innerHTML = pick(agentsExpanded ? 'i-chevrons-right' : 'i-chevrons-left');
    }

    const action = mode === 'agents' ? 'Restore split view' : agentsVisible ? 'Hide agents panel' : 'Show agents panel';
    dom.agentsToggleCount.textContent = String(session.agents.length);
    dom.agentsToggle.setAttribute('aria-pressed', String(agentsVisible));
    dom.agentsToggle.title = action;
    dom.agentsToggle.setAttribute('aria-label', `Agents panel — ${plural(session.agents.length, 'subagent')}. ${action}.`);
  }

  function renderHeader() {
    const session = currentSession();
    dom.stage.dataset.panel = state.panelMode;
    dom.transcriptPane.hidden = state.panelMode === 'agents';
    dom.agentPane.hidden = state.panelMode === 'transcript';
    syncPanelControls();
    document.title = `${session.title} · Comms · vn-code mockup`;
  }

  /* ── Transcript ──────────────────────────────────────────────────────── */

  const FILTER_OF = {
    user: 'replies', assistant: 'replies', think: 'think',
    tool: 'tools', delegation: 'tools', notice: 'issues',
  };

  function entryPlainText(entry, session) {
    switch (entry.kind) {
      case 'user': return entry.text;
      case 'think': return `${entry.preview} ${entry.bodyText || ''}`;
      case 'assistant': return `${entry.preview} ${htmlToText(entry.body || '')}`;
      case 'tool': return `Tool call ${entry.name} ${entry.status} ${entry.preview} ${entry.args || ''} ${entry.result || ''}`;
      case 'delegation': return `Delegation ${entry.agentIds.map((id) => {
        const agent = findAgent(session, id);
        return agent ? `${agent.name} ${agent.label} ${agent.outcome || agent.progress || ''}` : id;
      }).join(' ')}`;
      case 'notice': return `${entry.title} ${entry.bodyText || ''} ${entry.preview || ''}`;
      default: return '';
    }
  }

  function entryMatches(entry, filter, query, session) {
    if (filter !== 'all' && FILTER_OF[entry.kind] !== filter) return false;
    if (!query) return true;
    return entryPlainText(entry, session).toLowerCase().includes(query);
  }

  function metricLine(turn) {
    const parts = [`${turn.steps} steps`, `${turn.tokens} tok`, `${turn.cache} cache`];
    parts.push(turn.live ? 'in progress' : turn.elapsed);
    return parts.join(' · ');
  }

  let turnShelfState = null;

  function renderTurnShelf(session, activeQuery, matchCount, matchingGroups) {
    const active = !activeQuery;
    dom.turnList.innerHTML = session.turns.map((turn) => {
      const isActive = active && turn.id === currentTurn(session).id;
      const isLast = turn === session.turns[session.turns.length - 1];
      const live = turn.live ? '<span class="turn-live"><span class="status-dot live" aria-hidden="true"></span>live</span>' : '';
      const tail = isLast && !turn.live ? '<span class="turn-latest">latest</span>' : '';
      return [
        `<button class="turn-row${isActive ? ' active' : ''}" type="button" data-action="select-turn" data-turn="${turn.id}" aria-pressed="${isActive}">`,
        `<span class="turn-label">Turn ${turn.id}</span>`,
        live,
        tail,
        `<span class="turn-metrics">${escapeHtml(metricLine(turn))}</span>`,
        '</button>',
      ].join('');
    }).join('');

    turnShelfState = { session, activeQuery, matchCount, matchingGroups };
    applyTurnShelfState();
  }

  function applyTurnShelfState() {
    const collapsed = state.turnsCollapsed;
    dom.turnShelf.classList.toggle('collapsed', collapsed);
    dom.turnList.hidden = collapsed;
    dom.turnShelfToggle.setAttribute('aria-expanded', String(!collapsed));
    dom.turnShelfToggle.title = collapsed ? 'Expand turns' : 'Collapse turns';
    if (!turnShelfState) return;

    const { session, activeQuery, matchCount, matchingGroups } = turnShelfState;
    if (activeQuery) {
      dom.turnSummary.textContent = `${plural(matchCount, 'match', 'matches')} across ${plural(matchingGroups, 'turn')}`;
    } else if (collapsed) {
      const turn = currentTurn(session) || latestTurn(session);
      dom.turnSummary.textContent = `Turn ${turn.id} · ${metricLine(turn)}`;
    } else {
      dom.turnSummary.textContent = `${plural(session.turns.length, 'turn')} · newest at the bottom`;
    }
  }

  function renderEntry(entry, turn, session, forceOpen) {
    if (entry.kind === 'user') {
      return [
        '<article class="entry entry-user" data-entry-id="' + escapeHtml(entry.id) + '">',
        '<div class="user-head"><span class="user-name">You</span>',
        '<span class="entry-time">' + escapeHtml(entry.time) + '</span></div>',
        '<p class="user-text">' + escapeHtml(entry.text) + '</p>',
        '</article>',
      ].join('');
    }

    const key = entryKey(turn.id, entry.id);
    const isOpen = Boolean(forceOpen || state.expandedEntries.has(key));
    const controlId = `entry-${state.sessionId.replace(/[^a-z0-9]/gi, '')}-${turn.id}-${entry.id}`;
    let iconName, title, metaHtml, preview, bodyHtml, extraClass;

    if (entry.kind === 'think') {
      iconName = 'i-spark'; title = 'Think'; metaHtml = escapeHtml(entry.meta || 'thinking'); preview = entry.preview;
      bodyHtml = `<div class="think-body">${escapeHtml(entry.bodyText)}</div>`;
      extraClass = 'entry-think';
    } else if (entry.kind === 'assistant') {
      iconName = 'i-doc'; title = 'Assistant'; metaHtml = escapeHtml(entry.meta || 'reply'); preview = entry.preview;
      bodyHtml = `<div class="prose">${entry.body}</div>`;
      extraClass = 'entry-assistant';
    } else if (entry.kind === 'tool') {
      iconName = 'i-terminal'; title = 'Tool call';
      metaHtml = `<span class="tool-tag">${escapeHtml(entry.name)}</span><span class="status-inline">${escapeHtml(entry.status)}</span>`;
      preview = entry.preview;
      const panes = [];
      if (entry.args) panes.push(`<div class="tool-pane"><div class="tool-pane-head">Arguments</div><pre>${escapeHtml(entry.args)}</pre></div>`);
      if (entry.result) panes.push(`<div class="tool-pane"><div class="tool-pane-head">Result</div><pre>${escapeHtml(entry.result)}</pre></div>`);
      bodyHtml = panes.length
        ? `<div class="tool-detail">${panes.join('')}</div>`
        : `<div class="prose"><p>${escapeHtml(entry.preview)}</p></div>`;
      extraClass = 'entry-tool';
    } else if (entry.kind === 'delegation') {
      const agents = entry.agentIds.map((id) => findAgent(session, id)).filter(Boolean);
      iconName = 'i-users'; title = 'Delegation';
      metaHtml = escapeHtml(plural(agents.length, 'agent'));
      preview = agents.map((agent) => agent.name).join(', ');
      bodyHtml = `<div class="delegation-copy">Opened as child sessions. Select one to open its ledger entry.</div><div class="agent-chips">${agents.map((agent) => (
        `<button class="agent-chip" type="button" data-action="agent-link" data-agent="${escapeHtml(agent.id)}" aria-label="Open ${escapeHtml(agent.name)} in Agents">` +
        `<span class="status-dot ${agent.state}" aria-hidden="true"></span><span>${escapeHtml(agent.name)}</span>` +
        `<span class="chip-state ${agent.state}">${escapeHtml(stateText(agent.state))}</span></button>`
      )).join('')}</div>`;
      extraClass = 'entry-delegation';
    } else if (entry.kind === 'notice') {
      iconName = entry.level === 'warn' ? 'i-alert' : 'i-info';
      title = entry.title || 'Notice'; metaHtml = escapeHtml(entry.level || 'note'); preview = entry.preview || '';
      bodyHtml = `<div class="notice-body">${escapeHtml(entry.bodyText)}</div>`;
      extraClass = `entry-notice ${entry.level || ''}`;
    } else {
      return '';
    }

    return [
      `<article class="entry entry-disclosure ${extraClass}${isOpen ? ' open' : ''}" data-entry-id="${escapeHtml(entry.id)}">`,
      `<button class="entry-toggle" type="button" data-action="toggle-entry" data-entry="${escapeHtml(entry.id)}" data-turn="${turn.id}" aria-expanded="${isOpen}" aria-controls="${controlId}">`,
      '<span class="chevron"><svg class="icon"><use href="#i-chevron"></use></svg></span>',
      `<span class="entry-icon"><svg class="icon"><use href="#${iconName}"></use></svg></span>`,
      `<span class="entry-title">${escapeHtml(title)}</span>`,
      `<span class="entry-meta">${metaHtml}</span>`,
      `<span class="entry-preview">${escapeHtml(preview)}</span>`,
      `<span class="entry-time">${escapeHtml(entry.time)}</span>`,
      '</button>',
      `<div class="entry-body" id="${controlId}"${isOpen ? '' : ' hidden'}>${bodyHtml}</div>`,
      '</article>',
    ].join('');
  }

  function renderTranscript() {
    const session = currentSession();
    const turn = currentTurn(session) || latestTurn(session);
    const query = state.query.trim().toLowerCase();
    const activeQuery = Boolean(query);
    const forceOpen = activeQuery;

    // Make sure an older turn being opened for the first time has its default disclosures.
    if (!activeQuery) ensureTurnDefaults(session, turn);

    const filterButtons = document.querySelectorAll('[data-action="transcript-filter"]');
    filterButtons.forEach((button) => {
      const isActive = button.dataset.filter === state.filter;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });

    if (dom.transcriptSearch.value !== state.query) dom.transcriptSearch.value = state.query;

    const groups = activeQuery
      ? session.turns
        .map((candidate) => ({ turn: candidate, entries: candidate.entries.filter((entry) => entryMatches(entry, state.filter, query, session)) }))
        .filter((group) => group.entries.length > 0)
      : [{
        turn,
        entries: turn.entries.filter((entry) => entryMatches(entry, state.filter, query, session)),
      }];
    const matchCount = groups.reduce((count, group) => count + group.entries.length, 0);

    renderTurnShelf(session, activeQuery, matchCount, groups.length);

    const parts = [];
    for (const group of groups) {
      if (activeQuery) {
        parts.push(`<div class="search-turn-label">Turn ${group.turn.id}<span>${plural(group.entries.length, 'entry', 'entries')}</span></div>`);
      }
      for (const entry of group.entries) parts.push(renderEntry(entry, group.turn, session, forceOpen));
    }

    if (matchCount === 0) {
      const title = activeQuery ? 'No matching entries' : state.filter === 'issues' ? 'No issues in this turn' : 'Nothing to show';
      const detail = activeQuery
        ? `Nothing in this session matches “${escapeHtml(state.query.trim())}”${state.filter === 'all' ? '' : ' with this filter'}. Try a shorter query or clear the filter.`
        : state.filter === 'issues'
          ? 'This turn recorded no warnings, errors or approval notices. Switch to All to continue reading.'
          : 'No transcript entries match this filter.';
      dom.transcriptScroll.innerHTML = `<div class="transcript-empty"><span class="empty-icon"><svg class="icon"><use href="#${activeQuery ? 'i-search' : 'i-info'}"></use></svg></span><strong>${title}</strong><p>${detail}</p><button class="text-btn" type="button" data-action="clear-transcript-filters">Clear filters</button></div>`;
    } else {
      if (!activeQuery && state.filter === 'all' && turn.live) {
        const workingAgents = (session.agents || []).filter((agent) => agent.state === 'running');
        if (workingAgents.length) {
          parts.push(
            `<div class="transcript-live"><span class="status-dot running" aria-hidden="true"></span>` +
            `<span><strong>Turn in progress</strong> · ${plural(workingAgents.length, 'agent')} still working: ` +
            `${workingAgents.map((agent) => escapeHtml(agent.name)).join(', ')}.</span></div>`,
          );
        }
      }
      dom.transcriptScroll.innerHTML = parts.join('');
    }
    dom.transcriptScroll.scrollTop = 0;
  }

  /* ── Agents ──────────────────────────────────────────────────────────── */

  function agentGroupMeta(agentList) {
    const running = agentList.filter((agent) => agent.state === 'running').length;
    const done = agentList.filter((agent) => agent.state === 'done').length;
    const failed = agentList.length - running - done;
    const parts = [];
    if (running) parts.push(`${running} working`);
    if (done) parts.push(`${done} finished`);
    if (failed) parts.push(`${failed} failed`);
    return parts.join(' · ') || 'No runs';
  }

  function renderActivity(agent) {
    return `<ol class="activity-list">${(agent.activity || []).map((event) => (
      `<li class="activity-row"><time class="activity-time">${escapeHtml(event.time)}</time>` +
      `<span class="activity-text"><span class="activity-kind">${escapeHtml(event.kind)}</span>${md(event.text)}</span></li>`
    )).join('')}</ol>`;
  }

  function renderAgentDetail(agent) {
    const isRunning = agent.state === 'running';
    const narrativeLabel = isRunning ? 'Now' : agent.state === 'error' ? 'Failure' : 'Outcome';
    const narrative = agent.outcome || agent.progress || 'No outcome was recorded for this agent.';
    const end = agent.ended || 'now';
    return `<div class="agent-detail" id="agent-detail-${escapeHtml(agent.id)}"${state.expandedAgents.has(agent.id) ? '' : ' hidden'}><div class="agent-detail-in">` +
      `<div><div class="micro-label">${narrativeLabel}</div><p class="agent-outcome">${md(narrative)}</p></div>` +
      `<div class="agent-facts"><span>${escapeHtml(agent.started)} → ${escapeHtml(end)}</span><span>${plural(agent.tools, 'tool call')}</span><span>${plural(agent.replies, 'reply', 'replies')}</span></div>` +
      `<div><div class="activity-head"><span class="micro-label">Recent activity</span><span class="activity-count">${plural((agent.activity || []).length, 'event')}</span></div>${renderActivity(agent)}</div>` +
      `<details class="agent-prompt"><summary>Task prompt</summary><p>${escapeHtml(agent.prompt)}</p></details>` +
      '</div></div>';
  }

  function renderAgentRow(agent) {
    const expanded = state.expandedAgents.has(agent.id);
    return `<article class="agent-row${expanded ? ' expanded' : ''}" data-agent-row="${escapeHtml(agent.id)}" data-state="${escapeHtml(agent.state)}">` +
      `<button class="agent-toggle" type="button" data-action="toggle-agent" data-agent="${escapeHtml(agent.id)}" aria-expanded="${expanded}" aria-controls="agent-detail-${escapeHtml(agent.id)}">` +
      '<span class="chevron"><svg class="icon"><use href="#i-chevron"></use></svg></span>' +
      `<span class="agent-glyph"><svg class="icon"><use href="#i-agent"></use></svg></span>` +
      `<span class="agent-copy"><span class="agent-name-line"><span class="agent-name">${escapeHtml(agent.name)}</span><span class="agent-mode">${escapeHtml(agent.mode)}</span></span>` +
      `<span class="agent-label">${escapeHtml(agent.label)}</span></span>` +
      `<span class="agent-side"><span class="agent-state ${escapeHtml(agent.state)}"><i aria-hidden="true"></i>${escapeHtml(stateText(agent.state))}</span><span class="agent-duration">${escapeHtml(agent.elapsed)}</span></span>` +
      '</button>' +
      renderAgentDetail(agent) +
      '</article>';
  }

  function renderAgents() {
    const session = currentSession();
    const agentsExpanded = state.panelMode === 'agents';
    const allAgents = session.agents || [];
    const running = allAgents.filter((agent) => agent.state === 'running').length;
    const done = allAgents.filter((agent) => agent.state === 'done').length;
    const failed = allAgents.length - running - done;
    const filteredAgents = state.agentFilter === 'active' ? allAgents.filter((agent) => agent.state === 'running') : allAgents;
    const expandedInSession = filteredAgents.some((agent) => state.expandedAgents.has(agent.id));
    const rootState = session.state === 'live' ? 'Live' : stateText(session.state);
    const subtitle = allAgents.length === 0
      ? 'Subagents created in this session'
      : [
        running ? `<span class="working">${running} working</span>` : '',
        done ? `<span class="finished">${done} finished</span>` : '',
        failed ? `<span class="working">${failed} failed</span>` : '',
      ].filter(Boolean).join(' · ');

    let scrollHtml = '';
    scrollHtml += `<div class="agent-root"><span class="root-glyph"><svg class="icon"><use href="#i-spark"></use></svg></span>` +
      '<span class="root-copy"><span class="root-name">lead</span><span class="root-label">This session · root agent</span></span>' +
      `<span class="root-state"><span class="status-dot ${session.state === 'live' ? 'live' : 'done'}" aria-hidden="true"></span>${escapeHtml(rootState)}</span></div>`;

    if (allAgents.length === 0) {
      scrollHtml += '<div class="agent-empty"><span class="empty-glyph"><svg class="icon"><use href="#i-users"></use></svg></span><strong>No subagents here yet</strong><p>When this session delegates work, each child agent appears here with what it did and when.</p></div>';
    } else if (filteredAgents.length === 0) {
      scrollHtml += `<div class="agent-empty"><span class="empty-glyph"><svg class="icon"><use href="#i-check"></use></svg></span><strong>No active subagents</strong><p>All ${plural(done, 'agent')} finished. Switch back to All to read their outcomes.</p><button class="text-btn" type="button" data-action="agent-filter" data-filter="all">Show all</button></div>`;
    } else {
      const waves = session.agentWaves || [];
      const covered = new Set();
      const renderWave = (label, ids) => {
        const visible = ids.map((id) => findAgent(session, id)).filter((agent) => agent && filteredAgents.includes(agent));
        if (!visible.length) return '';
        covered.add(visible[0].wave);
        return `<div class="agent-wave-head"><span>${escapeHtml(label)}</span><span class="agent-wave-meta">${escapeHtml(agentGroupMeta(visible))}</span></div>` +
          visible.map(renderAgentRow).join('');
      };
      for (const wave of waves) scrollHtml += renderWave(wave.label, wave.agentIds);
      const leftover = filteredAgents.filter((agent) => !covered.has(agent.wave));
      if (leftover.length) scrollHtml += `<div class="agent-wave-head"><span>Other runs</span><span class="agent-wave-meta">${escapeHtml(agentGroupMeta(leftover))}</span></div>` + leftover.map(renderAgentRow).join('');
      if (!expandedInSession) {
        scrollHtml += '<p class="agent-hint"><svg class="icon"><use href="#i-info"></use></svg><span>Select an agent to see its outcome, timeline and task prompt.</span></p>';
      }
    }

    dom.agentPane.innerHTML =
      '<div class="agent-pane-head">' +
        '<div class="agent-heading-row"><div><div class="agent-heading"><h2>Agents</h2><span class="agent-count">' + allAgents.length + '</span></div><p class="agent-subtitle">' + subtitle + '</p></div>' +
        `<button class="panel-toggle" type="button" data-action="toggle-agents-expand" aria-label="${agentsExpanded ? 'Restore split view' : 'Expand agents to full width'}" title="${agentsExpanded ? 'Restore split view' : 'Expand agents to full width'}" aria-pressed="${agentsExpanded}"><svg class="icon"><use href="#${agentsExpanded ? 'i-chevrons-right' : 'i-chevrons-left'}"></use></svg></button></div>` +
        (allAgents.length > 0
          ? '<div class="agent-tools"><div class="seg" role="group" aria-label="Filter agents">' +
            `<button class="seg-btn" type="button" data-action="agent-filter" data-filter="all" aria-pressed="${state.agentFilter === 'all'}">All ${allAgents.length}</button>` +
            `<button class="seg-btn" type="button" data-action="agent-filter" data-filter="active" aria-pressed="${state.agentFilter === 'active'}">Active ${running}</button>` +
            '</div>' +
            `<button class="text-btn" type="button" data-action="collapse-all-agents"${expandedInSession ? '' : ' hidden'}>Collapse all</button></div>`
          : '') +
      '</div>' +
      `<div class="agent-scroll" id="agentScroll" tabindex="0" aria-label="Agent runs">${scrollHtml}</div>`;
    syncPanelControls();
  }

  function focusAgent(agentId) {
    const session = currentSession();
    const agent = findAgent(session, agentId);
    if (!agent) return;
    state.agentFilter = 'all';
    if (state.panelMode === 'transcript') state.panelMode = 'split';
    state.expandedAgents.add(agentId);
    renderHeader();
    renderAgents();
    window.requestAnimationFrame(() => {
      const toggle = [...dom.agentPane.querySelectorAll('[data-action="toggle-agent"]')].find((button) => button.dataset.agent === agentId);
      if (toggle) {
        toggle.scrollIntoView({ block: 'nearest' });
        toggle.focus({ preventScroll: true });
      }
    });
  }

  /* ── Source picker dialog ────────────────────────────────────────────── */

  function renderDialog() {
    const query = state.dialogQuery.trim().toLowerCase();
    const wsMatchesQuery = (workspace) => !query
      || workspace.name.toLowerCase().includes(query)
      || workspace.path.toLowerCase().includes(query);
    const sessionMatchesQuery = (session) => !query
      || session.title.toLowerCase().includes(query)
      || session.id.toLowerCase().includes(query)
      || (session.branch || '').toLowerCase().includes(query);

    const visibleWorkspaces = workspaces.filter((workspace) => wsMatchesQuery(workspace) || workspace.sessions.some(sessionMatchesQuery));
    if (!visibleWorkspaces.some((workspace) => workspace.id === state.dialogWorkspaceId)) {
      state.dialogWorkspaceId = visibleWorkspaces[0] ? visibleWorkspaces[0].id : null;
    }
    const previewWorkspace = workspaceById(state.dialogWorkspaceId);
    const workspaceMatched = previewWorkspace ? wsMatchesQuery(previewWorkspace) : false;
    const visibleSessions = previewWorkspace
      ? previewWorkspace.sessions.filter((session) => !query || workspaceMatched || sessionMatchesQuery(session))
      : [];

    dom.workspaceCount.textContent = String(visibleWorkspaces.length);
    dom.sessionListLabel.textContent = previewWorkspace ? `Sessions in ${previewWorkspace.name}` : 'Sessions';
    dom.sessionListCount.textContent = String(visibleSessions.length);

    if (dom.sourceSearch.value !== state.dialogQuery) dom.sourceSearch.value = state.dialogQuery;

    dom.workspaceList.innerHTML = visibleWorkspaces.length
      ? visibleWorkspaces.map((workspace) => {
        const isActive = workspace.id === state.dialogWorkspaceId;
        const hasLive = workspace.sessions.some((session) => session.state === 'live');
        return `<button class="ws-row${isActive ? ' active' : ''}" type="button" data-action="select-dialog-workspace" data-ws="${escapeHtml(workspace.id)}" aria-current="${isActive ? 'true' : 'false'}" title="${escapeHtml(workspace.path)}">` +
          `<span class="ws-glyph"><svg class="icon"><use href="#i-folder"></use></svg></span>` +
          `<span class="ws-copy"><span class="ws-name">${escapeHtml(workspace.name)}</span><span class="ws-path">${escapeHtml(workspace.path)}</span></span>` +
          `<span class="ws-side">${hasLive ? '<span class="ws-live-dot" title="Live session"></span>' : ''}<span class="ws-count">${workspace.sessions.length}</span></span>` +
          '</button>';
      }).join('')
      : '<div class="dialog-empty"><strong>No workspaces match</strong><span>Try a folder name, workspace, or session title.</span></div>';

    dom.sessionList.innerHTML = visibleSessions.length
      ? visibleSessions.map((session) => {
        const isCurrent = session.id === state.sessionId;
        const meta = [
          shortSessionId(session.id),
          plural(session.turns.length, 'turn'),
          session.agents.length ? plural(session.agents.length, 'subagent') : null,
        ].filter(Boolean).join(' · ');
        return `<button class="sess-row${isCurrent ? ' current' : ''}" type="button" data-action="select-dialog-session" data-ws="${escapeHtml(previewWorkspace.id)}" data-session="${escapeHtml(session.id)}" data-state="${escapeHtml(session.state)}" aria-current="${isCurrent ? 'true' : 'false'}" title="${escapeHtml(session.branch || '')}">` +
          '<span class="sess-bullet" aria-hidden="true"></span>' +
          '<span class="sess-copy"><span class="sess-title-line"><span class="sess-title">' + escapeHtml(session.title) + '</span>' +
          `<span class="state-pill ${escapeHtml(session.state)}"><span class="status-dot"></span><span>${escapeHtml(stateText(session.state))}</span></span>` +
          (isCurrent ? '<span class="sess-check" aria-label="Currently shown"><svg class="icon"><use href="#i-check"></use></svg></span>' : '') +
          '</span><span class="sess-meta">' + escapeHtml(meta) + '</span></span>' +
          `<span class="sess-time">${escapeHtml(session.updated)}</span></button>`;
      }).join('')
      : `<div class="dialog-empty"><strong>No sessions here</strong><span>${query ? 'Nothing in this workspace matches that search.' : 'No conversations have been recorded for this workspace yet.'}</span></div>`;

    if (!previewWorkspace) {
      dom.dialogFollowSlot.innerHTML = '';
    } else if (state.autoFollow && state.workspaceId === previewWorkspace.id) {
      dom.dialogFollowSlot.innerHTML = `<span class="dialog-follow-status"><span class="status-dot live" aria-hidden="true"></span>Following newest in ${escapeHtml(previewWorkspace.name)}</span>`;
    } else {
      dom.dialogFollowSlot.innerHTML = `<button class="dialog-follow" type="button" data-action="follow-workspace" data-ws="${escapeHtml(previewWorkspace.id)}"><svg class="icon"><use href="#i-refresh"></use></svg>Follow newest in ${escapeHtml(previewWorkspace.name)}</button>`;
    }
  }

  function openPicker() {
    state.dialogWorkspaceId = state.workspaceId;
    state.dialogQuery = '';
    dom.sourceDialog.showModal();
    renderDialog();
    window.requestAnimationFrame(() => dom.sourceSearch.focus());
  }

  /* ── Selection and follow behaviour ──────────────────────────────────── */

  function selectSession(workspaceId, sessionId, options = {}) {
    const workspace = workspaceById(workspaceId);
    const session = workspace ? sessionById(workspace, sessionId) : null;
    if (!workspace || !session) return;
    const same = state.workspaceId === workspaceId && state.sessionId === sessionId;
    state.workspaceId = workspaceId;
    state.sessionId = sessionId;
    state.autoFollow = Boolean(options.follow);
    if (!same) resetSessionView(session);
    if (dom.sourceDialog.open) dom.sourceDialog.close();
    renderFocusBar();
    renderHeader();
    renderTranscript();
    renderAgents();
    if (options.toast) showToast(options.toast);
  }

  function followWorkspace(workspaceId) {
    const workspace = workspaceById(workspaceId);
    if (!workspace || !workspace.sessions.length) return;
    const newest = workspace.sessions[0];
    const same = state.workspaceId === workspace.id && state.sessionId === newest.id;
    if (same) {
      state.autoFollow = true;
      if (dom.sourceDialog.open) dom.sourceDialog.close();
      renderFocusBar();
      showToast(`Following newest activity in ${workspace.name}.`);
    } else {
      selectSession(workspace.id, newest.id, {
        follow: true,
        toast: `Following newest activity in ${workspace.name}.`,
      });
    }
  }

  function buildCopyText(session) {
    const workspace = workspaceOfSession(session);
    const lines = [
      `# ${session.title}`,
      `Workspace: ${workspace.path}`,
      `Session: ${session.id}`,
      `State: ${stateText(session.state)}`,
      '',
    ];
    for (const turn of session.turns) {
      lines.push(`## Turn ${turn.id}`);
      for (const entry of turn.entries) {
        if (entry.kind === 'user') lines.push(`You: ${entry.text}`);
        if (entry.kind === 'assistant') lines.push(`Assistant: ${htmlToText(entry.body)}`);
        if (entry.kind === 'think') lines.push(`Think: ${entry.bodyText}`);
        if (entry.kind === 'tool') {
          lines.push(`Tool call — ${entry.name} (${entry.status}): ${entry.preview}`);
          if (entry.args) lines.push(`Arguments:\n${entry.args}`);
          if (entry.result) lines.push(`Result:\n${entry.result}`);
        }
        if (entry.kind === 'delegation') {
          const names = entry.agentIds.map((id) => findAgent(session, id)?.name || id).join(', ');
          lines.push(`Delegation: ${names}`);
        }
        if (entry.kind === 'notice') lines.push(`Notice — ${entry.title}: ${entry.bodyText}`);
        lines.push('');
      }
    }
    return lines.join('\n');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      helper.remove();
      return copied;
    }
  }

  /* ── Event handling ──────────────────────────────────────────────────── */

  document.addEventListener('click', (event) => {
    const target = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.dataset.action;

    switch (action) {
      case 'open-picker':
        openPicker();
        break;

      case 'close-dialog':
        dom.sourceDialog.close();
        break;

      case 'nav-mock':
        showToast(`${target.dataset.section} is outside this Comms prototype.`);
        break;

      case 'toggle-agents-visibility':
        setPanelMode(state.panelMode === 'split' ? 'transcript' : 'split');
        break;

      case 'toggle-agents-expand':
        setPanelMode(state.panelMode === 'agents' ? 'split' : 'agents');
        break;

      case 'toggle-transcript-expand':
        setPanelMode(state.panelMode === 'transcript' ? 'split' : 'transcript');
        break;

      case 'toggle-follow':
        if (state.autoFollow) {
          state.autoFollow = false;
          renderFocusBar();
          showToast(`Pinned to “${currentSession().title}”. Auto-follow is off.`);
        } else {
          followWorkspace(state.workspaceId);
        }
        break;

      case 'follow-workspace':
        followWorkspace(target.dataset.ws);
        break;

      case 'refresh': {
        const icon = target.querySelector('.icon');
        if (icon) {
          icon.classList.add('spin');
          window.setTimeout(() => icon.classList.remove('spin'), 600);
        }
        showToast('Refreshed · this mockup uses sample data.');
        break;
      }

      case 'copy-all':
        copyText(buildCopyText(currentSession())).then((copied) => {
          showToast(copied ? 'Copied the whole session to the clipboard.' : 'Clipboard access was blocked by this browser.');
        });
        break;

      case 'transcript-filter':
        state.filter = target.dataset.filter;
        renderTranscript();
        break;

      case 'toggle-turn-shelf':
        state.turnsCollapsed = !state.turnsCollapsed;
        applyTurnShelfState();
        break;

      case 'clear-transcript-filters':
        state.filter = 'all';
        state.query = '';
        renderTranscript();
        dom.transcriptSearch.focus();
        break;

      case 'select-turn': {
        const session = currentSession();
        const turn = session.turns.find((candidate) => candidate.id === Number(target.dataset.turn));
        if (!turn) break;
        state.turnId = turn.id;
        state.filter = 'all';
        state.query = '';
        ensureTurnDefaults(session, turn);
        renderTranscript();
        const active = dom.turnList.querySelector('.turn-row.active');
        if (active) active.focus({ preventScroll: true });
        break;
      }

      case 'toggle-entry': {
        const turnId = Number(target.dataset.turn);
        const entryId = target.dataset.entry;
        const key = entryKey(turnId, entryId);
        const isOpen = target.getAttribute('aria-expanded') === 'true';
        const article = target.closest('.entry');
        const body = article ? article.querySelector('.entry-body') : null;
        if (isOpen) state.expandedEntries.delete(key); else state.expandedEntries.add(key);
        target.setAttribute('aria-expanded', String(!isOpen));
        if (article) article.classList.toggle('open', !isOpen);
        if (body) body.hidden = isOpen;
        break;
      }

      case 'agent-link':
        focusAgent(target.dataset.agent);
        break;

      case 'agent-filter':
        state.agentFilter = target.dataset.filter;
        renderAgents();
        window.requestAnimationFrame(() => {
          const next = dom.agentPane.querySelector(`[data-action="agent-filter"][data-filter="${target.dataset.filter}"]`);
          if (next) next.focus({ preventScroll: true });
        });
        break;

      case 'collapse-all-agents':
        state.expandedAgents.clear();
        renderAgents();
        window.requestAnimationFrame(() => {
          const first = dom.agentPane.querySelector('[data-action="toggle-agent"]');
          if (first) first.focus({ preventScroll: true });
        });
        break;

      case 'toggle-agent': {
        const agentId = target.dataset.agent;
        const isOpen = target.getAttribute('aria-expanded') === 'true';
        const row = target.closest('.agent-row');
        const detail = row ? row.querySelector('.agent-detail') : null;
        const collapseAll = dom.agentPane.querySelector('[data-action="collapse-all-agents"]');
        if (isOpen) state.expandedAgents.delete(agentId); else state.expandedAgents.add(agentId);
        target.setAttribute('aria-expanded', String(!isOpen));
        if (row) row.classList.toggle('expanded', !isOpen);
        if (detail) detail.hidden = isOpen;
        if (collapseAll) collapseAll.hidden = ![...dom.agentPane.querySelectorAll('[data-action="toggle-agent"]')].some((button) => button.getAttribute('aria-expanded') === 'true');
        break;
      }

      case 'select-dialog-workspace':
        state.dialogWorkspaceId = target.dataset.ws;
        state.dialogQuery = '';
        renderDialog();
        window.requestAnimationFrame(() => {
          const first = dom.sessionList.querySelector('.sess-row');
          if (first) first.focus({ preventScroll: true });
        });
        break;

      case 'select-dialog-session': {
        const workspace = workspaceById(target.dataset.ws);
        const session = workspace ? sessionById(workspace, target.dataset.session) : null;
        if (!session) break;
        selectSession(workspace.id, session.id, {
          toast: `Pinned to “${session.title}”. Auto-follow is off.`,
        });
        break;
      }

      default:
        break;
    }
  });

  dom.transcriptSearch.addEventListener('input', () => {
    state.query = dom.transcriptSearch.value;
    renderTranscript();
  });

  dom.sourceSearch.addEventListener('input', () => {
    state.dialogQuery = dom.sourceSearch.value;
    renderDialog();
  });

  dom.sourceDialog.addEventListener('click', (event) => {
    if (event.target === dom.sourceDialog) dom.sourceDialog.close();
  });

  dom.sourceDialog.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
    const buttons = [...dom.sessionList.querySelectorAll('.sess-row')];
    const currentIndex = buttons.indexOf(document.activeElement);
    const inSearch = document.activeElement === dom.sourceSearch;

    if (event.key === 'Enter' && inSearch && buttons.length) {
      event.preventDefault();
      buttons[0].click();
      return;
    }
    if (event.key === 'Enter' && currentIndex >= 0) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (inSearch && buttons.length) {
        event.preventDefault();
        const index = event.key === 'ArrowDown' ? 0 : buttons.length - 1;
        buttons[index].focus();
        buttons[index].scrollIntoView({ block: 'nearest' });
      } else if (currentIndex >= 0) {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        const next = (currentIndex + offset + buttons.length) % buttons.length;
        buttons[next].focus();
        buttons[next].scrollIntoView({ block: 'nearest' });
      }
    }
  });

  /* ── Boot ────────────────────────────────────────────────────────────── */

  resetSessionView(currentSession());

  // Review links for the static mockup: ?agent=<id>, ?session=<id>, ?picker=1, ?panel=agents|transcript|split, ?turns=collapsed.
  const reviewParams = new URLSearchParams(window.location.search);
  const reviewSessionId = reviewParams.get('session');
  if (reviewSessionId) {
    for (const workspace of workspaces) {
      const session = sessionById(workspace, reviewSessionId);
      if (!session) continue;
      state.workspaceId = workspace.id;
      state.sessionId = session.id;
      state.autoFollow = false;
      resetSessionView(session);
      break;
    }
  }
  const reviewAgentId = reviewParams.get('agent');
  if (reviewAgentId && findAgent(currentSession(), reviewAgentId)) {
    state.expandedAgents.clear();
    state.expandedAgents.add(reviewAgentId);
  }
  const reviewPanel = reviewParams.get('panel');
  if (['split', 'transcript', 'agents'].includes(reviewPanel)) {
    state.panelMode = reviewPanel;
  } else if (reviewParams.get('inspector') === '0') {
    state.panelMode = 'transcript';
  }
  if (reviewParams.get('turns') === 'collapsed') state.turnsCollapsed = true;

  renderFocusBar();
  renderHeader();
  renderTranscript();
  renderAgents();
  if (reviewParams.get('picker') === '1') openPicker();
})();
