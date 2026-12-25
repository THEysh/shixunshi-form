#!/usr/bin/env node
'use strict';
/**
 * 准备（只读，不提交任何表单）：
 *   node scripts/prepare.js --teacher <工号>
 * 做四件事：
 *   1. 打开/连接受控 Chrome，打开超星课表；未登录时预填工号并把焦点放到密码框，退出码 3。
 *   2. 拉取 config.weeks.from..to 各周的课表，核对教师工号、学期。
 *   3. 把线下课程展开成表单记录（教室/班级人数/节次必须在 config 里有映射，否则退出码 7）。
 *   4. 读取 WPS 表单“填写记录”，算出待提交记录，写入 state/<工号>/prepare.json（退出码 0）。
 */
const fs = require('fs');
const path = require('path');
const { loadConfig, ensureBrowser, parseArgs, stateDir, termLabel } = require('./common');

const cfg = loadConfig();
const args = parseArgs(process.argv.slice(2));
const teacherNo = String(args.teacher || '').trim();
if (!/^\d{4,}$/.test(teacherNo)) {
  console.error('用法: node scripts/prepare.js --teacher <教师工号> [--weeks 1-16]');
  process.exit(1);
}
const S = stateDir(teacherNo);
fs.mkdirSync(S, { recursive: true });
const STATE_PATH = path.join(S, 'prepare.json');
// 仅用于自动化测试：--fixture <dir> 读取本地 w1.json..wN.json 代替超星接口（不登录超星）
const fixtureDir = args.fixture ? String(args.fixture) : '';
const weeksSpec = args.weeks ? String(args.weeks) : '';

function parseWeekSpec(spec) {
  const s = String(spec).replace(/[第周\s]/g, '').replace(/，/g, ',');
  const set = new Set();
  for (const part of s.split(',')) {
    if (!part) continue;
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error('无法解析周次（示例：1-16 或 1,2,3 或 1-8,10-16）: ' + spec);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) throw new Error('周次范围不合法: ' + spec);
    for (let w = a; w <= b; w++) set.add(w);
  }
  return [...set].sort((x, y) => x - y);
}

function buildWeeks() {
  let weeks;
  if (weeksSpec) {
    weeks = parseWeekSpec(weeksSpec);
  } else {
    weeks = [];
    for (let w = Number(cfg.weeks.from); w <= Number(cfg.weeks.to); w++) weeks.push(w);
  }
  if (!weeks.length) throw new Error('周次为空');
  const allowed = new Set(cfg.form.options['周次'].map(x => Number(String(x).replace(/\D/g, ''))));
  const bad = weeks.filter(w => !allowed.has(w));
  if (bad.length) {
    throw new Error('表单没有这些周次的选项：第' + bad.join('、第') + '周。可选周次：' + [...allowed].sort((a, b) => a - b).join(','));
  }
  return weeks;
}

function weeksLabel(weeks) {
  const parts = [];
  let start = weeks[0];
  let prev = weeks[0];
  for (let i = 1; i <= weeks.length; i++) {
    const cur = weeks[i];
    if (cur !== prev + 1) {
      parts.push(start === prev ? '第' + start + '周' : '第' + start + '-' + prev + '周');
      start = cur;
    }
    prev = cur;
  }
  return parts.join('、');
}

let weeks;
try {
  weeks = buildWeeks();
} catch (e) {
  console.log('BAD_WEEKS ' + e.message);
  process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function recordKey(r) {
  return [r['周次'], r['星期'], r['节次'], r['班级'], r['实训项目']].join('|');
}

function isLoginPage(page) {
  const u = page.url();
  return u.includes('passport2.chaoxing.com') || /\/login\b/i.test(u);
}

function needsLogin() {
  console.log('NEEDS_CHAOXING_LOGIN');
  console.log(JSON.stringify({
    teacherNo,
    hint: '登录页已打开并预填工号（学号/工号）。请用户在浏览器里自己输入学习通密码并点击“登录”；登录完成后重新运行 prepare。不要在聊天里向用户索要密码。'
  }));
  process.exit(3);
}

async function prefillLogin(page) {
  await page.bringToFront();
  await sleep(1000);
  const unameVisible = async () => {
    try {
      return (await page.locator('#uname').count()) > 0 && await page.locator('#uname').first().isVisible();
    } catch (e) { return false; }
  };
  if (!(await unameVisible())) {
    const alt = page.getByText('其他登录方式', { exact: true }).first();
    if (await alt.count()) {
      await alt.click({ timeout: 4000 }).catch(() => {});
      await sleep(1500);
    }
  }
  if (await unameVisible()) {
    await page.locator('#uname').first().fill(teacherNo).catch(() => {});
    const pwd = page.locator('#password').first();
    if (await pwd.count()) await pwd.focus().catch(() => {});
    return true;
  }
  // 兜底：无论页面是手机号/超星号还是统一认证，都把焦点交给密码框，让用户自己完成
  const pwd2 = page.locator('#pwd, #password, input[type=password]').first();
  if (await pwd2.count()) await pwd2.focus().catch(() => {});
  return false;
}

async function openCurriculum(ctx) {
  let page = ctx.pages().find(p => {
    try { return new URL(p.url()).host === 'kb.chaoxing.com'; } catch (e) { return false; }
  });
  if (!page) page = await ctx.newPage();
  await page.bringToFront();
  await page.goto(cfg.chaoxing.curriculumUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(3000);
  return page;
}

async function fetchWeeks(page, weeks) {
  return await page.evaluate(async (weeks) => {
    const out = {};
    for (const w of weeks) {
      try {
        const r = await fetch('/pc/curriculum/getMyLessons?curTime=' + Date.now() + '&week=' + w, {
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          credentials: 'include'
        });
        out[w] = { status: r.status, text: await r.text() };
      } catch (e) {
        out[w] = { status: 0, text: '', err: String(e) };
      }
    }
    return out;
  }, weeks);
}

function parseFetched(raw, weeks) {
  const byWeek = {};
  for (const w of weeks) {
    const r = raw[w];
    const t = (r && r.text) || '';
    if (!r || r.status !== 200 || !t.trim().startsWith('{')) return { loginLost: true };
    let j;
    try { j = JSON.parse(t.replace(/^\uFEFF/, '')); } catch (e) { return { loginLost: true }; }
    if ((j.result === 1 || j.result === '1') && j.data) byWeek[w] = j;
    else return { loginLost: true };
  }
  return { byWeek };
}

async function readListSnapshot(page) {
  return await page.evaluate(() => {
    const counterEl = document.querySelector('.ksapc-answer-result-list-pages');
    const counter = counterEl ? counterEl.innerText.trim() : '';
    const m = counter.match(/(\d+)\s*\/\s*(\d+)/);
    const containers = [...document.querySelectorAll('.ksapc-questions-write-container')];
    const fields = containers.map(c => {
      const sel = c.querySelector('.ant-select-selection-item');
      if (sel && sel.innerText.trim()) return sel.innerText.trim();
      const ta = c.querySelector('textarea');
      if (ta && (ta.value || '').trim()) return ta.value.trim();
      const inp = c.querySelector('input');
      if (inp && (inp.value || '').trim()) return inp.value.trim();
      return '';
    });
    const vals = [...document.querySelectorAll('textarea, input')].map(e => (e.value || '').trim()).filter(Boolean);
    return { counter, cur: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null, fields, vals };
  });
}

function snapKey(snap) {
  const f = snap.fields || [];
  let week, day, period, cls, course;
  if (f.length >= 11 && /^第\d+周$/.test(f[1] || '')) {
    week = f[1]; day = f[2]; period = f[3]; cls = f[4]; course = f[6];
  } else {
    const v = snap.vals || [];
    week = v.find(x => /^第\d+周$/.test(x));
    day = v.find(x => /^星期[一二三四五六日天]$/.test(x));
    period = v.find(x => /^\d+-\d+节$/.test(x));
    cls = v.find(x => /班$/.test(x));
    if (cls) {
      const i = v.indexOf(cls);
      const known = new Set([week, day, period, cls, '良好', '正常', '一般', '较差']);
      for (let k = i + 1; k < v.length; k++) {
        if (!known.has(v[k])) { course = v[k]; break; }
      }
    }
  }
  if (!week || !day || !period || !cls || !course) return null;
  return [week, day, period, cls, course].join('|');
}

async function readWpsExisting(ctx) {
  let page = ctx.pages().find(p => p.url().includes('/ksform/w/write-list/'));
  if (!page) page = await ctx.newPage();
  await page.bringToFront();
  await page.goto(cfg.form.listUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForSelector('.ksapc-answer-result-list-pages', { timeout: 10000 }).catch(() => {});
  await sleep(800);
  let snap = await readListSnapshot(page);
  if (snap.total === 0) return { keys: new Set(), total: 0 };
  if (!snap.cur || !snap.total) {
    const body = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400));
    if (/还没|暂无|未填写|没有填写/.test(body)) return { keys: new Set(), total: 0 };
    return { unavailable: true, body };
  }
  const keys = new Set();
  const add = () => { const k = snapKey(snap); if (k) keys.add(k); };
  add();
  const total = snap.total;
  let guard = 0;
  while (snap.cur > 1 && guard++ < total + 20) {
    const prev = snap.cur;
    const icon = page.locator('.ksapc-answer-result-list-change-page .ksapc-answer-result-list-change-page-icon').first();
    if (!(await icon.count())) break;
    await icon.click({ timeout: 3000 }).catch(() => {});
    const changed = await page.waitForFunction((prevCur) => {
      const el = document.querySelector('.ksapc-answer-result-list-pages');
      const m = (el ? el.innerText : '').match(/(\d+)\s*\/\s*(\d+)/);
      return m && +m[1] !== prevCur;
    }, prev, { timeout: 3000 }).then(() => true).catch(() => false);
    if (!changed) break;
    await sleep(120);
    snap = await readListSnapshot(page);
    add();
  }
  return { keys, total };
}

(async () => {
  const browser = await ensureBrowser(cfg);
  const ctx = browser.contexts()[0];

  let page = null;
  let parsed;
  if (fixtureDir) {
    const byWeek = {};
    for (const w of weeks) byWeek[w] = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'w' + w + '.json'), 'utf8'));
    parsed = { byWeek };
  } else {
    page = await openCurriculum(ctx);
    if (isLoginPage(page)) {
      await prefillLogin(page);
      needsLogin();
    }
    const raw = await fetchWeeks(page, weeks);
    parsed = parseFetched(raw, weeks);
    if (parsed.loginLost) {
      await page.goto(cfg.chaoxing.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(2500);
      if (isLoginPage(page)) { await prefillLogin(page); }
      needsLogin();
    }
  }

  // ---- 汇总课程 ----
  const cur = (parsed.byWeek[weeks[0]].data.curriculum) || {};
  const termGot = termLabel(cur.schoolYear, cur.semester);
  if (String(cfg.term || '').replace(/\s+/g, '') !== termGot.replace(/\s+/g, '')) {
    console.log('TERM_MISMATCH');
    console.log(JSON.stringify({
      teacherNo, termGot, termConfig: cfg.term,
      hint: '超星当前学期与 config.json 的 term 不一致。请让用户确认本学期表单链接，更新 config.json 的 term 与 form.formUrl/form.listUrl 后重跑 prepare。'
    }));
    process.exit(5);
  }
  let teacherName = cur.userName || '';
  const sessions = new Map();
  const teacherNos = new Set();
  for (const w of weeks) {
    for (const l of (parsed.byWeek[w].data.lessonArray || [])) {
      const lw = String(l.weeks == null ? '' : l.weeks).trim();
      const lwNums = lw.split(/[^0-9]+/).filter(Boolean).map(Number);
      if (lwNums.length && !lwNums.includes(w)) continue;
      if (l.teacherNo) teacherNos.add(String(l.teacherNo));
      if (!teacherName && l.teacherName) teacherName = l.teacherName;
      const sKey = [l.name, l.className, l.dayOfWeek, l.beginNumber, l.length, l.location, l.roomId, l.teacherNo].join('|');
      let s = sessions.get(sKey);
      if (!s) {
        s = {
          name: l.name, className: l.className, dayOfWeek: l.dayOfWeek,
          beginNumber: l.beginNumber, length: l.length,
          location: l.location || '', roomId: l.roomId || '',
          teacherNo: l.teacherNo || '', weeks: new Set()
        };
        sessions.set(sKey, s);
      }
      s.weeks.add(w);
    }
  }

  // ---- 教师身份核对 ----
  if (!fixtureDir && teacherNos.size && !teacherNos.has(teacherNo)) {
    await page.goto(cfg.chaoxing.logoutUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await sleep(2000);
    await page.goto(cfg.chaoxing.loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(2500);
    if (isLoginPage(page)) { await prefillLogin(page); needsLogin(); }
    console.log('ACCOUNT_SWITCH_REQUIRED');
    console.log(JSON.stringify({
      teacherNo, currentTeacherNos: [...teacherNos],
      hint: '浏览器当前登录的是其他教师账号，自动切换失败。请在浏览器里退出登录并登录目标工号后重跑 prepare。'
    }));
    process.exit(4);
  }
  if (sessions.size === 0) {
    console.log('NO_LESSONS');
    console.log(JSON.stringify({ teacherNo, teacherName, term: termGot, weeks, hint: '超星' + weeksLabel(weeks) + '没有课程记录，无需填报。' }));
    process.exit(9);
  }

  // ---- 生成表单记录 + 映射校验 ----
  const issues = { unknownRooms: new Set(), unknownClasses: new Set(), badPeriods: new Set() };
  const records = [];
  for (const s of sessions.values()) {
    const rawRoom = s.location || '';
    const mapped = Object.prototype.hasOwnProperty.call(cfg.roomMapping, rawRoom) ? cfg.roomMapping[rawRoom] : undefined;
    if (!rawRoom || mapped === undefined) { issues.unknownRooms.add(rawRoom || '(空教室)'); continue; }
    if (mapped === null) continue; // 线上/无需填报的教室
    if (!cfg.form.options['实训室名称'].includes(mapped)) { issues.unknownRooms.add(rawRoom + ' → ' + mapped + '（不在表单选项中）'); continue; }
    const size = cfg.classSizes[s.className];
    if (!size) { issues.unknownClasses.add(s.className); continue; }
    const period = s.beginNumber + '-' + (s.beginNumber + s.length - 1) + '节';
    if (!cfg.form.options['节次'].includes(period)) { issues.badPeriods.add(period + '（' + s.name + '）'); continue; }
    const dayName = cfg.weekNames[s.dayOfWeek];
    if (!cfg.form.options['星期'].includes(dayName)) { issues.badPeriods.add('星期' + dayName); continue; }
    for (const w of s.weeks) {
      records.push({
        '实训室名称': mapped,
        '周次': '第' + w + '周',
        '星期': dayName,
        '节次': period,
        '班级': s.className,
        '人数': size,
        '实训项目': s.name,
        '实训室安全状况': cfg.defaults['实训室安全状况'],
        '实训室卫生状况': cfg.defaults['实训室卫生状况'],
        '指导教师': teacherName || s.teacherNo,
        '实训室设备情况': cfg.defaults['实训室设备情况'],
        _week: w, _day: s.dayOfWeek, _begin: s.beginNumber
      });
    }
  }
  const issuesOut = {
    unknownRooms: [...issues.unknownRooms],
    unknownClasses: [...issues.unknownClasses],
    badPeriods: [...issues.badPeriods]
  };
  if (issuesOut.unknownRooms.length || issuesOut.unknownClasses.length || issuesOut.badPeriods.length) {
    fs.writeFileSync(STATE_PATH, JSON.stringify({ teacherNo, teacherName, term: termGot, generatedAt: new Date().toISOString(), issues: issuesOut }, null, 2));
    console.log('MAPPING_ISSUES');
    console.log(JSON.stringify({
      teacherNo, teacherName, issues: issuesOut,
      hint: '请把这些教室/班级人数/节次补进 config.json 的 roomMapping、classSizes、form.options 后重跑 prepare（找不到的项请先向用户确认）。'
    }));
    process.exit(7);
  }
  records.sort((a, b) => a._week - b._week || a._day - b._day || a._begin - b._begin ||
    String(a['班级']).localeCompare(String(b['班级'])) || String(a['实训室名称']).localeCompare(String(b['实训室名称'])));

  // 同一 key 只保留一条
  const seenRec = new Set();
  const uniq = [];
  for (const r of records) {
    const k = recordKey(r);
    if (seenRec.has(k)) continue;
    seenRec.add(k);
    uniq.push(r);
  }
  records.length = 0;
  records.push(...uniq);

  // ---- WPS 查重 ----
  const dedupe = await readWpsExisting(ctx);
  if (dedupe.unavailable) {
    console.log('DEDUPE_UNAVAILABLE');
    console.log(JSON.stringify({
      teacherNo,
      body: dedupe.body || '',
      hint: '无法读取 WPS 填写记录（可能未登录 WPS 或页面改版）。请在浏览器打开 ' + cfg.form.listUrl + ' 并登录 WPS 后重跑 prepare；若确认是本学期首次填写（0 条已填），请告诉用户查重不可用并取得其确认后再继续。'
    }));
    process.exit(6);
  }
  const existing = dedupe.keys;
  const toSubmit = records.filter(r => !existing.has(recordKey(r)));

  const weekCounts = {};
  for (const r of records) weekCounts[r['周次']] = (weekCounts[r['周次']] || 0) + 1;
  const toSubmitWeekCounts = {};
  for (const r of toSubmit) toSubmitWeekCounts[r['周次']] = (toSubmitWeekCounts[r['周次']] || 0) + 1;

  const state = {
    teacherNo, teacherName, term: termGot, generatedAt: new Date().toISOString(),
    weeks,
    formUrl: cfg.form.formUrl, listUrl: cfg.form.listUrl,
    records,
    existingKeys: [...existing],
    wpsAnswersTotal: dedupe.total
  };
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));

  console.log('=== 准备完成（尚未提交任何表单）===');
  console.log('教师: ' + teacherName + '（' + teacherNo + '）');
  console.log('学期: ' + termGot);
  console.log('周次: ' + weeksLabel(weeks));
  console.log(weeksLabel(weeks) + ' 线下记录: ' + records.length + ' 条；WPS 已有 ' + (records.length - toSubmit.length) + ' 条；待提交 ' + toSubmit.length + ' 条');
  console.log('按周分布: ' + Object.keys(weekCounts).sort((a, b) => parseInt(a.replace(/\D/g, '')) - parseInt(b.replace(/\D/g, ''))).map(k => k + ' ' + weekCounts[k]).join('，'));
  if (toSubmit.length) {
    console.log('待提交按周: ' + Object.keys(toSubmitWeekCounts).sort((a, b) => parseInt(a.replace(/\D/g, '')) - parseInt(b.replace(/\D/g, ''))).map(k => k + ' ' + toSubmitWeekCounts[k]).join('，'));
    console.log('示例: ' + JSON.stringify({ ...toSubmit[0], _week: undefined, _day: undefined, _begin: undefined }));
  }
  console.log('PREPARED ' + JSON.stringify({
    teacherNo, teacherName, term: termGot,
    weeks,
    records: records.length, existing: records.length - toSubmit.length, toSubmit: toSubmit.length,
    wpsAnswersTotal: dedupe.total, weekCounts, toSubmitWeekCounts, statePath: STATE_PATH
  }));
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(1); });
