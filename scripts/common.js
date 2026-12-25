'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SKILL_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(SKILL_DIR, 'config.json');

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      out[k] = v;
    }
  }
  return out;
}

function stateDir(teacherNo) {
  return path.join(SKILL_DIR, 'state', String(teacherNo));
}

function detectChromePath() {
  const env = process.env;
  const cands = [];
  if (process.platform === 'win32') {
    const bases = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].filter(Boolean);
    for (const base of bases) {
      cands.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      cands.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    cands.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    cands.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    cands.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  throw new Error('未找到 Chrome/Edge。请在 config.json 的 browser.chromePath 填写浏览器可执行文件路径');
}

function resolveBrowserConfig(cfg) {
  const b = (cfg && cfg.browser) || {};
  const port = Number(b.cdpPort) || 9333;
  const chromePath = b.chromePath || detectChromePath();
  let userDataDir = b.userDataDir || path.join(os.homedir(), '.shixunshi-form', 'browser-profile');
  userDataDir = String(userDataDir).replace(/^~(?=$|[\\/])/, os.homedir());
  return { port, chromePath, userDataDir, playwrightPath: b.playwrightPath || '' };
}

function loadPlaywright(cfg) {
  const tries = [
    path.join(SKILL_DIR, 'node_modules', 'playwright-core'),
    'playwright-core'
  ];
  if (cfg && cfg.browser && cfg.browser.playwrightPath) tries.push(cfg.browser.playwrightPath);
  for (const t of tries) {
    try { return require(t); } catch (e) { /* try next */ }
  }
  throw new Error('找不到 playwright-core：请在 skill 目录运行 `npm install`（或设置 config.json 的 browser.playwrightPath）');
}

async function tryConnect(chromium, port) {
  try { return await chromium.connectOverCDP('http://127.0.0.1:' + port); } catch (e) { return null; }
}

async function ensureBrowser(cfg) {
  const { chromium } = loadPlaywright(cfg);
  const b = resolveBrowserConfig(cfg);
  let browser = await tryConnect(chromium, b.port);
  if (browser) return browser;
  const args = [
    '--remote-debugging-port=' + b.port,
    '--remote-allow-origins=*',
    '--user-data-dir=' + b.userDataDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--start-maximized'
  ];
  const child = spawn(b.chromePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 500));
    browser = await tryConnect(chromium, b.port);
    if (browser) return browser;
  }
  throw new Error('无法连接受控浏览器（端口 ' + b.port + '）。若同一用户数据目录的 Chrome 已在运行且没开调试端口，请先关闭那个 Chrome 窗口（' + b.userDataDir + '）后重试。');
}

function termLabel(schoolYear, semester) {
  const s = String(schoolYear == null ? '' : schoolYear).trim();
  const y = parseInt(s, 10);
  const span = /-/.test(s) ? s : y + '-' + (y + 1);
  return span + '学年第' + semester + '学期';
}

module.exports = {
  SKILL_DIR,
  CONFIG_PATH,
  loadConfig,
  log,
  parseArgs,
  stateDir,
  resolveBrowserConfig,
  detectChromePath,
  loadPlaywright,
  ensureBrowser,
  termLabel
};
