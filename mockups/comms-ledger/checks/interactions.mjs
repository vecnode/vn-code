// Headless interaction check for the static Comms ledger mockup.
// Requires Node 24+ and a Chrome/Edge install (set CHROME_PATH to override).

import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let checks = 0;
function assert(condition, message) {
  if (!condition) throw new Error(`FAIL  ${message}`);
  checks += 1;
  console.log(`ok    ${message}`);
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { await fs.access(candidate); return candidate; } catch { /* keep looking */ }
  }
  throw new Error('Chrome/Edge was not found. Set CHROME_PATH to an installed browser executable.');
}

async function serveStatic() {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const target = path.resolve(ROOT, `.${relative}`);
      if (!target.startsWith(ROOT + path.sep)) {
        response.writeHead(403).end('forbidden');
        return;
      }
      const body = await fs.readFile(target);
      response.writeHead(200, {
        'content-type': TYPES[path.extname(target)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, origin: `http://127.0.0.1:${port}` };
}

function connectCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  let sequence = 0;
  const pending = new Map();
  const pageErrors = [];

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params.exceptionDetails;
      pageErrors.push(detail.exception?.description || detail.text || 'Uncaught exception');
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      pageErrors.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
    }
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) waiter.reject(new Error('CDP socket closed'));
    pending.clear();
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluation failed');
    }
    return result.result.value;
  };

  const waitFor = async (expression, timeoutMs = 10000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try { if (await evaluate(expression)) return; } catch { /* the page is still loading */ }
      await sleep(90);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  };

  return { socket, send, evaluate, waitFor, pageErrors };
}

async function main() {
  const { server, origin } = await serveStatic();
  const chromePath = await findChrome();
  const debugPort = await freePort();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'vncode-comms-ledger-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    '--window-size=1582,1044',
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    let page;
    for (let attempt = 0; attempt < 80 && !page; attempt += 1) {
      await sleep(150);
      try {
        const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        page = pages.find((candidate) => candidate.type === 'page');
      } catch { /* browser is still starting */ }
    }
    if (!page) throw new Error('Chrome did not expose a DevTools page target.');

    cdp = connectCdp(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      cdp.socket.addEventListener('open', resolve, { once: true });
      cdp.socket.addEventListener('error', () => reject(new Error('CDP socket failed to open')), { once: true });
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `${origin}/index.html` });
    await cdp.waitFor("document.readyState === 'complete' && !!document.querySelector('.agent-row')");

    const evaluate = cdp.evaluate;
    const click = async (selector) => {
      const result = await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true; })()`);
      if (!result) throw new Error(`Control not found: ${selector}`);
      await sleep(80);
    };
    const typeInto = async (selector, value) => {
      await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(80);
    };

    const initial = await evaluate(`(() => ({
      workspace: document.querySelector('#workspaceTriggerValue').textContent,
      session: document.querySelector('#sessionTriggerTitle').textContent,
      following: document.querySelector('#followSwitch').getAttribute('aria-checked'),
      agents: document.querySelectorAll('.agent-row').length,
      expanded: document.querySelectorAll('.agent-row.expanded').length,
      dialogOpen: document.querySelector('#sourceDialog').open
    }))()`);
    assert(initial.workspace === 'vn-code', 'starts in the vn-code workspace');
    assert(initial.session === 'Comms control desk', 'starts on the newest session');
    assert(initial.following === 'true', 'auto-follow is explicit and on by default');
    assert(initial.agents === 5, 'all five subagents are visible in the ledger');
    assert(initial.expanded === 0, 'the ledger starts as a scannable, collapsed roster');
    assert(initial.dialogOpen === false, 'the source picker is closed on first load');
    assert(await evaluate(`document.querySelector('#turnShelfToggle').getAttribute('aria-expanded') === 'true' && !document.querySelector('#turnList').hidden`), 'the turn rows start expanded under the Turns caret');

    const openShelfHeight = await evaluate(`document.querySelector('#turnShelf').getBoundingClientRect().height`);
    await click('#turnShelfToggle');
    const collapsedShelf = await evaluate(`(() => ({
      expanded: document.querySelector('#turnShelfToggle').getAttribute('aria-expanded'),
      listHidden: document.querySelector('#turnList').hidden,
      summary: document.querySelector('#turnSummary').textContent,
      className: document.querySelector('#turnShelf').className,
      height: document.querySelector('#turnShelf').getBoundingClientRect().height
    }))()`);
    assert(collapsedShelf.expanded === 'false' && collapsedShelf.listHidden && collapsedShelf.className.includes('collapsed'), 'the Turns caret collapses every turn row');
    assert(collapsedShelf.summary.startsWith('Turn 5 · ') && collapsedShelf.height < openShelfHeight - 50, 'the collapsed shelf keeps the active-turn summary and returns height to the transcript');
    await click('#turnShelfToggle');
    assert(await evaluate(`document.querySelector('#turnShelfToggle').getAttribute('aria-expanded') === 'true' && !document.querySelector('#turnList').hidden && document.querySelector('#turnSummary').textContent.includes('3 turns')`), 'pressing the caret again restores the turn rows');

    await click('[data-action="open-picker"]');
    assert(await evaluate(`document.querySelector('#sourceDialog').open`), 'the source bar opens the picker dialog');
    await typeInto('#sourceSearch', 'marketing');
    const searchResult = await evaluate(`(() => ({
      workspaces: [...document.querySelectorAll('.ws-row .ws-name')].map((element) => element.textContent),
      sessions: [...document.querySelectorAll('.sess-row .sess-title')].map((element) => element.textContent),
      label: document.querySelector('#sessionListLabel').textContent
    }))()`);
    assert(searchResult.workspaces.length === 1 && searchResult.workspaces[0] === 'Marketing.pt', 'workspace search narrows the workspace column');
    assert(searchResult.label === 'Sessions in Marketing.pt', 'selecting a search result previews its sessions');

    await click('.sess-row[data-session="session-9c20c5b7-53e7-4a61-9ecd-0a59aa0f4ec4"]');
    const marketing = await evaluate(`(() => ({
      workspace: document.querySelector('#workspaceTriggerValue').textContent,
      session: document.querySelector('#sessionTriggerTitle').textContent,
      following: document.querySelector('#followSwitch').getAttribute('aria-checked'),
      label: document.querySelector('#followLabel').textContent,
      agents: document.querySelectorAll('.agent-row').length,
      dialogOpen: document.querySelector('#sourceDialog').open
    }))()`);
    assert(marketing.workspace === 'Marketing.pt', 'choosing a session also switches its workspace');
    assert(marketing.session === 'Reference layer & authority', 'the transcript header changes to the chosen session');
    assert(marketing.following === 'false' && marketing.label === 'Pinned view', 'choosing a session pins the view and switches auto-follow off');
    assert(marketing.agents === 3, 'the ledger follows the new session and shows its three agents');
    assert(marketing.dialogOpen === false, 'choosing a session closes the picker');

    await click('#followSwitch');
    assert(await evaluate(`document.querySelector('#followSwitch').getAttribute('aria-checked') === 'true'`), 'the follow switch arms auto-follow again');

    await click('[data-action="open-picker"]');
    await typeInto('#sourceSearch', '0.2.1');
    assert(await evaluate(`document.querySelectorAll('.ws-row').length === 1 && document.querySelector('.ws-row .ws-name').textContent === 'vn-code'`), 'search finds a session by title and keeps its workspace');
    await click('.sess-row[data-session="session-1a8db4f0-742c-4e1a-90fd-51ca51d49a21"]');
    const release = await evaluate(`(() => ({
      workspace: document.querySelector('#workspaceTriggerValue').textContent,
      session: document.querySelector('#sessionTriggerTitle').textContent,
      agents: document.querySelectorAll('.agent-row').length,
      empty: document.querySelector('.agent-empty')?.textContent || ''
    }))()`);
    assert(release.workspace === 'vn-code' && release.session === 'Release 0.2.1 verification', 'the second vn-code session is selectable from the same picker');
    assert(release.agents === 0 && release.empty.includes('No subagents here yet'), 'a session with no children gets a teaching empty state');

    await click('[data-action="open-picker"]');
    await typeInto('#sourceSearch', 'control desk');
    await click('.sess-row[data-session="session-7f0c3a92-6b2d-4f19-8b62-d04a3e135a77"]');
    assert(await evaluate(`document.querySelectorAll('.agent-row').length === 5`), 'the original session returns with its five-agent roster');

    await click('.turn-row[data-turn="3"]');
    const turnThree = await evaluate(`(() => ({
      active: document.querySelector('.turn-row.active .turn-label').textContent,
      chips: [...document.querySelectorAll('.agent-chip')].map((element) => element.dataset.agent),
      firstUser: document.querySelector('.entry-user .user-text').textContent
    }))()`);
    assert(turnThree.active === 'Turn 3', 'the turn shelf switches the visible turn');
    assert(turnThree.chips.length === 3 && turnThree.chips.includes('sdk-capability'), 'Turn 3 carries the delegation that started the first three agents');
    assert(turnThree.firstUser.startsWith('Audit what the attach API'), 'the transcript content changes with the turn');

    await click('.agent-chip[data-agent="sdk-capability"]');
    const linked = await evaluate(`(() => {
      const row = document.querySelector('.agent-row[data-agent-row="sdk-capability"]');
      return {
        expanded: row.classList.contains('expanded'),
        hidden: row.querySelector('.agent-detail').hidden,
        focused: document.activeElement?.dataset?.agent || null,
        filter: document.querySelector('[data-action="agent-filter"][aria-pressed="true"]')?.dataset.filter || null
      };
    })()`);
    assert(linked.expanded && !linked.hidden, 'an agent chip in the transcript opens that agent’s ledger entry');
    assert(linked.focused === 'sdk-capability' && linked.filter === 'all', 'the linked agent receives focus and any active filter is cleared');

    await typeInto('#transcriptSearch', 'cancellation');
    const searched = await evaluate(`(() => ({
      labels: [...document.querySelectorAll('.search-turn-label')].map((element) => element.textContent),
      openMatches: [...document.querySelectorAll('.entry.open .prose')].map((element) => element.textContent),
      visibleEntries: document.querySelectorAll('.entry').length
    }))()`);
    assert(searched.labels.length === 1 && searched.labels[0].startsWith('Turn 5'), 'transcript search looks across turns and labels its match group');
    assert(searched.openMatches.some((text) => text.includes('cancellation')), 'search expands the matching entry so the hit is readable');

    await typeInto('#transcriptSearch', '');
    await click('[data-action="transcript-filter"][data-filter="think"]');
    const thoughtOnly = await evaluate(`(() => ({
      entries: document.querySelectorAll('.entry').length,
      classes: [...document.querySelectorAll('.entry')].map((element) => element.className)
    }))()`);
    assert(thoughtOnly.entries === 1 && thoughtOnly.classes[0].includes('entry-think'), 'the Think filter narrows the transcript to its reasoning rows');
    await click('[data-action="transcript-filter"][data-filter="issues"]');
    assert(await evaluate(`document.querySelector('.transcript-empty')?.textContent.includes('No issues in this turn')`), 'the Issues filter explains an empty result instead of showing a blank pane');
    await click('[data-action="transcript-filter"][data-filter="all"]');

    const panelGeometry = `(() => {
      const stage = document.querySelector('#stage');
      const transcript = document.querySelector('#transcriptPane');
      const agents = document.querySelector('#agentPane');
      return {
        mode: stage.dataset.panel,
        transcriptHidden: transcript.hidden,
        agentsHidden: agents.hidden,
        transcriptWidth: transcript.getBoundingClientRect().width,
        agentsWidth: agents.getBoundingClientRect().width,
        stageWidth: stage.getBoundingClientRect().width
      };
    })()`;
    const split = await evaluate(panelGeometry);
    assert(split.mode === 'split' && !split.transcriptHidden && !split.agentsHidden, 'the split view shows both panes side by side');

    await click('#transcriptExpand');
    let panel = await evaluate(panelGeometry);
    assert(panel.mode === 'transcript' && panel.agentsHidden && panel.transcriptWidth > panel.stageWidth * 0.95, 'the >> toggle expands the transcript across the full stage');
    await click('#transcriptExpand');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'split' && !panel.transcriptHidden && !panel.agentsHidden, 'the same transcript toggle restores the split view');

    await click('#agentPane [data-action="toggle-agents-expand"]');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'agents' && panel.transcriptHidden && panel.agentsWidth > panel.stageWidth * 0.95, 'the << toggle expands the Agents pane across the full stage');
    assert(await evaluate(`document.querySelector('#agentPane [data-action="toggle-agents-expand"]').getAttribute('aria-pressed') === 'true'`), 'the expanded Agents toggle exposes its pressed state');

    await click('#agentsToggle');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'split' && !panel.transcriptHidden && !panel.agentsHidden, 'the top Agents control returns an expanded ledger to split view');
    await click('#agentPane [data-action="toggle-agents-expand"]');
    assert(await evaluate(`document.querySelector('#stage').dataset.panel === 'agents'`), 'the ledger can be expanded again from split view');
    await click('#agentPane [data-action="toggle-agents-expand"]');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'split' && !panel.transcriptHidden && !panel.agentsHidden, 'pressing << again restores both panes');

    await click('#agentsToggle');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'transcript' && panel.agentsHidden && panel.transcriptWidth > panel.stageWidth * 0.95, 'the top Agents control hides the ledger by expanding the transcript');
    await click('#agentsToggle');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'split' && !panel.transcriptHidden && !panel.agentsHidden, 'the top Agents control restores the ledger to split view');
    await click('#transcriptExpand');
    await click('.agent-chip[data-agent="sdk-capability"]');
    panel = await evaluate(panelGeometry);
    assert(panel.mode === 'split' && !panel.transcriptHidden && !panel.agentsHidden, 'an agent chip in a full-width transcript restores split view');
    assert(await evaluate(`document.activeElement?.dataset?.agent === 'sdk-capability'`), 'that agent chip still puts focus on its ledger row after restoring split view');
    await click('[data-action="agent-filter"][data-filter="active"]');
    const activeOnly = await evaluate(`(() => ({ names: [...document.querySelectorAll('.agent-name')].map((element) => element.textContent), count: document.querySelectorAll('.agent-row').length }))()`);
    assert(activeOnly.count === 1 && activeOnly.names[0] === 'worker-boundary', 'the Active filter keeps only the working agent');
    await click('[data-action="agent-filter"][data-filter="all"]');

    await click('[data-action="open-picker"]');
    await typeInto('#sourceSearch', '');
    await click('.ws-row[data-ws="marketing-pt"]');
    assert(await evaluate(`document.querySelector('#sessionListLabel').textContent === 'Sessions in Marketing.pt'`), 'clicking a workspace previews its sessions without committing yet');
    await click('.dialog-follow[data-ws="marketing-pt"]');
    const followed = await evaluate(`(() => ({
      workspace: document.querySelector('#workspaceTriggerValue').textContent,
      session: document.querySelector('#sessionTriggerTitle').textContent,
      following: document.querySelector('#followSwitch').getAttribute('aria-checked'),
      dialogOpen: document.querySelector('#sourceDialog').open
    }))()`);
    assert(followed.workspace === 'Marketing.pt' && followed.session === 'Reference layer & authority', 'Follow newest in … commits the previewed workspace and its newest session');
    assert(followed.following === 'true' && followed.dialogOpen === false, 'the workspace-level follow action closes the picker and arms auto-follow');

    assert(cdp.pageErrors.length === 0, 'the browser reported no uncaught exceptions or console errors');
    console.log(`\nPASS  ${new URL('/index.html', origin).href} · ${checks} interaction checks`);
  } finally {
    try { cdp?.socket.close(); } catch { /* already closed */ }
    chrome.kill();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
});
