#!/usr/bin/env node
'use strict';
/**
 * 提交（有副作用！只在用户明确确认后运行）：
 *   node scripts/submit.js --teacher <工号>
 * 读取 state/<工号>/prepare.json，把“待提交”（records 去掉 WPS 已有 + 已提交进度）逐条填进表单并提交。
 * 进度记在 state/<工号>/submit_progress.json，中断后重跑会从断点继续。
 * 注意：绝不调用 browser.close()，浏览器窗口与登录状态留给用户。
 */
const fs = require('fs');
const path = require('path');
const { loadConfig, ensureBrowser, log, parseArgs, stateDir } = require('./common');

const cfg = loadConfig();
const args = parseArgs(process.argv.slice(2));
const teacherNo = String(args.teacher || '').trim();
if (!/^\d{4,}$/.test(teacherNo)) {
  console.error('用法: node scripts/submit.js --teacher <教师工号>');
  process.exit(1);
}
const S = stateDir(teacherNo);
const STATE_PATH = path.join(S, 'prepare.json');
const PROGRESS_PATH = path.join(S, 'submit_progress.json');
if (!fs.existsSync(STATE_PATH)) {
  console.error('缺少 ' + STATE_PATH + '，请先运行 prepare.js');
  process.exit(1);
}
const state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
if (String(state.teacherNo) !== teacherNo) {
  console.error('prepare.json 的工号与参数不一致，请重新运行 prepare.js');
  process.exit(1);
}
if (String(state.term || '') !== String(cfg.term || '')) {
  console.error('prepare.json 的学期与 config.json 不一致，请重新运行 prepare.js');
  process.exit(1);
}
let progress = fs.existsSync(PROGRESS_PATH) ? JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8')) : [];
const doneKeys = new Set(progress.map(p => p.key));
const existingKeys = new Set(state.existingKeys || []);

function recordKey(r) {
  return [r['周次'], r['星期'], r['节次'], r['班级'], r['实训项目']].join('|');
}

const pending = state.records.filter(r => !existingKeys.has(recordKey(r)) && !doneKeys.has(recordKey(r)));

(async () => {
  const browser = await ensureBrowser(cfg);
  const ctx = browser.contexts()[0];
  let page = ctx.pages().find(p => p.url().includes('/ksform/w/write/'));
  if (!page) page = await ctx.newPage();
  await page.bringToFront();
  log('START teacher=', teacherNo, 'pending=', pending.length, 'records=', state.records.length, 'existing=', existingKeys.size, 'done=', doneKeys.size);

  async function clickButtonByText(text) {
    const btns = page.locator('button');
    const n = await btns.count();
    for (let i = 0; i < n; i++) {
      const b = btns.nth(i);
      const vis = await b.isVisible().catch(() => false);
      if (!vis) continue;
      const t = (await b.innerText().catch(() => '')).replace(/\s+/g, '').trim();
      if (t === text) { await b.click(); return true; }
    }
    return false;
  }

  async function gotoFormIfNeeded() {
    await page.bringToFront();
    if (!page.url().includes('/ksform/w/write/')) {
      let clicked = false;
      for (let k = 0; k < 3 && !clicked; k++) {
        clicked = await clickButtonByText('再填一份');
        if (!clicked) await page.waitForTimeout(500);
      }
      if (!clicked) {
        await page.goto(cfg.form.formUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      }
      await page.waitForFunction((n) => document.querySelectorAll('.ksapc-questions-write-container').length >= n, cfg.form.fields.length, { timeout: 30000 });
      await page.waitForTimeout(500);
    }
  }

  async function pickSelect(idx, value) {
    const c = page.locator('.ksapc-questions-write-container').nth(idx);
    await page.keyboard.press('Escape').catch(() => {});
    await c.locator('.ant-select-selector').click();
    await page.waitForTimeout(450);
    const opts = page.locator('.ksapc-select-write-pull-select-val');
    const n = await opts.count();
    let target = null;
    let fallback = null;
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    for (let k = 0; k < n; k++) {
      const o = opts.nth(k);
      if (!(await o.isVisible().catch(() => false))) continue;
      const t = norm(await o.innerText().catch(() => ''));
      if (t === norm(value)) { target = o; break; }
      if (!fallback && t.includes(norm(value))) fallback = o;
    }
    if (!target) target = fallback;
    if (!target) {
      await page.keyboard.press('Escape').catch(() => {});
      throw new Error('下拉选项不存在或下拉未打开: ' + value);
    }
    await target.click();
    await page.waitForTimeout(200);
  }

  async function fillRecord(rec) {
    await page.keyboard.press('Escape').catch(() => {});
    for (let i = 0; i < cfg.form.fields.length; i++) {
      const f = cfg.form.fields[i];
      const v = String(rec[f.name]);
      const c = page.locator('.ksapc-questions-write-container').nth(i);
      if (f.kind === 'select') {
        await pickSelect(i, v);
      } else if (f.kind === 'input') {
        await c.locator('input[type=text]').first().fill(v);
      } else {
        await c.locator('textarea').first().fill(v);
      }
    }
  }

  async function readState() {
    return await page.evaluate(() => [...document.querySelectorAll('.ksapc-questions-write-container')].map(c => {
      const sel = c.querySelector('.ant-select-selection-item');
      if (sel && sel.innerText.trim()) return sel.innerText.trim();
      const ta = c.querySelector('textarea');
      if (ta && ta.value != null) return ta.value;
      const inp = c.querySelector('input[type=text]');
      if (inp && inp.value != null) return inp.value;
      return '';
    }));
  }

  async function verify(rec) {
    const got = await readState();
    for (let i = 0; i < cfg.form.fields.length; i++) {
      const f = cfg.form.fields[i];
      const want = String(rec[f.name]);
      if (String(got[i]) !== want) {
        throw new Error('填写校验失败 [' + f.name + ']: got ' + JSON.stringify(got[i]) + ' want ' + JSON.stringify(want));
      }
    }
  }

  async function submitAndConfirm() {
    await page.locator('button[class*=submitBtn]').first().click();
    let ok = false;
    for (let k = 0; k < 40; k++) {
      if (await clickButtonByText('确认')) { ok = true; break; }
      await page.waitForTimeout(200);
    }
    if (!ok) throw new Error('提交确认按钮未出现');
    await page.waitForFunction(() => location.href.includes('/write-success/'), null, { timeout: 60000 });
    await page.waitForTimeout(500);
  }

  if (!pending.length) {
    console.log('NOTHING_TO_SUBMIT 待提交 0 条');
    process.exit(0);
  }

  const dryRun = args['dry-run'] === true || args.dryRun === true;
  let submitted = 0;
  for (let idx = 0; idx < pending.length; idx++) {
    const rec = pending[idx];
    const key = recordKey(rec);
    // 只对“填写+校验”重试；提交动作不盲目重试，避免重复提交
    let filled = false;
    let lastErr = null;
    for (let attempt = 1; attempt <= 2 && !filled; attempt++) {
      try {
        await gotoFormIfNeeded();
        await fillRecord(rec);
        await verify(rec);
        filled = true;
      } catch (e) {
        lastErr = e;
        log('FILL_FAIL', idx + 1, '/' + pending.length, 'attempt', attempt, e.message);
        await page.screenshot({ path: path.join(S, 'err_' + idx + '.png') }).catch(() => {});
        await page.waitForTimeout(1500);
      }
    }
    if (!filled) {
      log('FATAL fill at', idx + 1, lastErr && lastErr.stack || lastErr);
      process.exit(1);
    }
    if (dryRun) {
      log('DRY_RUN_OK filled+verified only:', rec['周次'], rec['星期'], rec['节次']);
      console.log('DRY_RUN_DONE 未提交');
      process.exit(0);
    }
    try {
      await submitAndConfirm();
    } catch (e) {
      const url = page.url();
      if (!url.includes('/write-success/')) {
        log('FATAL submit at', idx + 1, e.message, 'url=', url);
        await page.screenshot({ path: path.join(S, 'err_submit_' + idx + '.png') }).catch(() => {});
        process.exit(1);
      }
    }
    progress.push({ key, at: new Date().toISOString(), title: [rec['周次'], rec['星期'], rec['节次'], rec['实训室名称'], rec['班级'], rec['实训项目']].join(' ') });
    fs.writeFileSync(PROGRESS_PATH, JSON.stringify(progress, null, 2));
    submitted++;
    log('[' + (doneKeys.size + submitted) + '/' + state.records.length + '] OK', rec['周次'], rec['星期'], rec['节次'], rec['实训项目'], rec['班级'], '@', rec['实训室名称']);
    await page.waitForTimeout(400);
  }
  console.log('=== 提交完成 === 本次提交 ' + submitted + ' 条，累计已提交 ' + progress.length + ' 条（记录总数 ' + state.records.length + '）');
  console.log('ALL_DONE ' + JSON.stringify({ teacherNo, submitted, totalSubmitted: progress.length, records: state.records.length, progressPath: PROGRESS_PATH }));
  process.exit(0);
})().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(1); });
