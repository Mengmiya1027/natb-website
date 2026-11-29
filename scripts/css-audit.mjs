#!/usr/bin/env node
/**
 * CSS 性能纪律静态检查 —— 判据见 docs/css-discipline.md
 *
 * 检查项：
 *   W1 常驻 will-change（无状态门控）
 *   W2 will-change 里写了不可合成属性
 *   B1 backdrop-filter 半径超预算
 *   B2 底色够实却还挂 backdrop-filter
 *   B6 标准属性与 -webkit- 前缀值不一致 / 缺前缀
 *   B7 静态底图 filter: blur() 半径超预算
 *
 * 用法：node scripts/css-audit.mjs [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')

/* 例外登记簿：加一条必须写清理由与实例上限，白名单只减不增。 */
const ALLOWED = [
  { file: 'src/pages/Features.vue', selector: ':deep(.card-swap-slot)', reason: '弹窗内固定 <=8 个实例，随弹窗销毁' },
  { file: 'src/components/DraggableGlass.vue', selector: '.draggable-glass', reason: '单实例，持续可拖拽' },
  { file: 'src/components/vue-bits/PillNav.vue', selector: '.pill-nav__dot', reason: '单实例，4x4px' },
];

const NON_COMPOSITABLE = new Set([
  'width', 'height', 'inline-size', 'block-size', 'top', 'left', 'right', 'bottom',
  'background-position', 'background-size', 'background-color', 'color',
  'box-shadow', 'margin', 'padding', 'font-size', 'border-radius',
]);

const STATE = /\.is-|\[data-|:hover|:focus|:active|:checked|:target|:disabled|\.has-|\.in-|\.can-/;

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/'); }

function walk(dir, acc) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, acc);
    else if (/[.]vue$/.test(e.name)) acc.push(f);
    else if (/[.]css$/.test(e.name)) acc.push(f);
  }
  return acc;
}

/* 注释替换成等长空白，行号不变 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/* 从 .vue / .css 里取出所有 <style> 片段（带起始行号） */
function styleSegments(file, raw) {
  if (file.endsWith('.css')) return [{ text: raw, line: 1 }];
  const out = [];
  const re = /<style[^>]*>([\s\S]*?)<\/style>/g;
  let m;
  while ((m = re.exec(raw))) {
    const before = raw.slice(0, m.index + m[0].indexOf(m[1]));
    out.push({ text: m[1], line: (before.match(/\n/g) || []).length + 1 });
  }
  return out;
}

function parseRules(text, baseLine) {
  const rules = [];
  const atRules = [];
  let buf = '';
  let line = baseLine;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') { line++; i++; continue; }
    if (ch === '{') {
      const sel = buf.trim().replace(/\s+/g, ' ');
      buf = '';
      if (sel.startsWith('@')) { atRules.push(sel); i++; continue; }
      let depth = 1;
      let j = i + 1;
      let inner = line;
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') { depth--; if (depth === 0) break; }
        if (text[j] === '\n') inner++;
        j++;
      }
      rules.push({ selector: sel, body: text.slice(i + 1, j), line: line, atRules: atRules.slice() });
      line = inner;
      i = j + 1;
      continue;
    }
    if (ch === '}') { atRules.pop(); buf = ''; i++; continue; }
    buf += ch;
    i++;
  }
  return rules;
}

function splitDecls(body) {
  const out = [];
  let buf = '';
  let depth = 0;
  for (const ch of body) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ';' && depth === 0) { out.push(buf); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf);
  const map = {};
  for (const d of out) {
    const ix = d.indexOf(':');
    if (ix < 0) continue;
    const k = d.slice(0, ix).trim().toLowerCase();
    const v = d.slice(ix + 1).trim().replace(/\s+/g, ' ');
    if (k && !k.startsWith('--')) map[k] = v;
  }
  return map;
}

function blurRadius(value) {
  const m = /blur\(\s*([\d.]+)px/.exec(value || '');
  return m ? Number(m[1]) : 0;
}

function alphaOf(value) {
  if (!value) return null;
  const v = value.trim();
  let m = /^rgba\(([^)]+)\)/.exec(v);
  if (m) { const parts = m[1].split(/[,/]/).map((x) => x.trim()); return parts.length >= 4 ? parseFloat(parts[3]) : 1; }
  m = /^rgb\(/.exec(v);
  if (m) return 1;
  m = /^oklch\([^)]*\/\s*([\d.]+)%?/.exec(v);
  if (m) return parseFloat(m[1]) > 1 ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
  m = /^hsla?\(([^)]+)\)/.exec(v);
  if (m) { const parts = m[1].split(/[,/]/).map((x) => x.trim()); return parts.length >= 4 ? parseFloat(parts[3]) : 1; }
  return null;
}

const problems = [];
function report(level, file, line, rule, message) {
  problems.push({ level, file, line, rule, message });
}

const files = walk(SRC, []);
for (const file of files) {
  const name = rel(file);
  const raw = fs.readFileSync(file, 'utf8');
  for (const seg of styleSegments(file, raw)) {
    const css = stripComments(seg.text);
    for (const rule of parseRules(css, seg.line)) {
      const decls = splitDecls(rule.body);
      const stateful = STATE.test(rule.selector) || rule.atRules.some((a) => /@media/.test(a));
      const allow = ALLOWED.find((a) => a.file === name && rule.selector.includes(a.selector));
      const where = name + ':' + rule.line + '  @' + rule.selector;

      /* W1 / W2 —— will-change */
      const wc = decls['will-change'];
      if (wc && !/^auto\b/.test(wc) && !allow) {
        if (!stateful) report('error', name, rule.line, 'W1', where + '\n      will-change: ' + wc + '\n      常驻 will-change：元素会永久占一张合成层纹理。改成状态类门控，或加进 ALLOWED 并写明实例上限。');
        const bad = wc.split(',').map((x) => x.trim()).filter((x) => NON_COMPOSITABLE.has(x));
        if (bad.length) report('error', name, rule.line, 'W2', where + '\n      will-change: ' + wc + '\n      [' + bad.join(', ') + '] 不可合成，这条提示不会加速任何东西，只会强制建层。');
      }

      /* B1 / B2 / B6 —— backdrop-filter */
      const hasBd = (v) => !!v && !/^none\b/i.test(v);
      const bd = hasBd(decls['backdrop-filter']) ? decls['backdrop-filter'] : undefined;
      const bdw = hasBd(decls['-webkit-backdrop-filter']) ? decls['-webkit-backdrop-filter'] : undefined;
      if (bd && bdw && bd !== bdw) report('error', name, rule.line, 'B6', where + '\n      backdrop-filter: ' + bd + '\n      -webkit-backdrop-filter: ' + bdw + '\n      两者值不一致：走标准属性的浏览器会拿到另一套视觉。');
      if ((bd || bdw) && !(bd && bdw)) report('warn', name, rule.line, 'B6', where + '\n      只写了一个前缀。');
      if (bd || bdw) {
        const radius = Math.max(blurRadius(bd), blurRadius(bdw));
        const limit = stateful ? 24 : 16;
        if (radius > limit) report('error', name, rule.line, 'B1', where + '\n      backdrop-filter blur ' + radius + 'px > 预算 ' + limit + 'px（' + (stateful ? '状态门控' : '常驻') + '）。');
        const bg = decls['background'] || decls['background-color'];
        const alpha = alphaOf(bg);
        if (alpha !== null && alpha >= 0.7) report('error', name, rule.line, 'B2', where + '\n      底色 alpha ' + alpha + ' 已经盖住背后内容，backdrop-filter 看不见但照算。给实色，删掉模糊。');
      }

      /* B7 —— 静态底图 filter: blur() */
      const f = decls['filter'];
      if (f && !stateful) {
        const radius = blurRadius(f);
        if (radius > 12) report('warn', name, rule.line, 'B7', where + '\n      filter: ' + f + ' —— 常驻 blur ' + radius + 'px 超过静态底图预算 12px。');
      }
    }
  }
}

const order = { error: 0, warn: 1 };
problems.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file) || a.line - b.line);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ total: problems.length, problems }, null, 2));
} else {
  for (const item of problems) console.log('[' + item.level.toUpperCase() + '] ' + item.rule + '\n  ' + item.message + '\n');
  const errors = problems.filter((x) => x.level === 'error').length;
  const warns = problems.length - errors;
  console.log('css-audit: ' + errors + ' error / ' + warns + ' warn（' + files.length + ' 个文件）');
}
process.exit(problems.some((x) => x.level === 'error') ? 1 : 0);
