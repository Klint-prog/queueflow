'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const theme = require('../public/theme.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const PAGES = ['index.html', 'admin.html', 'tv.html'];

function contrast(a, b) {
  return theme.contrastRatio(a, b);
}

function bootOf(html) {
  const m = html.match(/<script id="qf-theme-boot">([\s\S]*?)<\/script>/);
  assert.ok(m, 'script de tema antes da pintura');
  return m[1];
}

function cssBlocks(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [];
  let i = 0;
  while (i < clean.length) {
    const open = clean.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    while (j < clean.length && depth) {
      if (clean[j] === '{') depth++;
      else if (clean[j] === '}') depth--;
      j++;
    }
    blocks.push({ selector: clean.slice(i, open).trim(), body: clean.slice(open + 1, j - 1) });
    i = j;
  }
  return blocks;
}

function varsIn(body) {
  const out = {};
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(body))) out[m[1]] = m[2].trim();
  return out;
}

function resolveVars(vars, name, depth) {
  const raw = vars[name];
  if (!raw || depth > 6) return raw || '';
  return raw.replace(/var\(\s*(--[a-z0-9-]+)\s*\)/gi, (_, ref) => resolveVars(vars, ref, (depth || 0) + 1));
}

function hexes(value) {
  return (value || '').match(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g) || [];
}

function palettes() {
  const css = fs.readFileSync(path.join(PUBLIC, 'theme.css'), 'utf8');
  const blocks = cssBlocks(css);
  const base = {};
  const themed = { padrao: {}, claro: {}, escuro: {}, contraste: {} };
  for (const block of blocks) {
    const found = varsIn(block.body);
    if (!found['--bg'] && !block.selector.includes('data-theme')) continue;
    if (block.selector.includes(':root') || block.selector.includes('data-theme="padrao"')) {
      Object.assign(base, found);
      Object.assign(themed.padrao, found);
    }
    const m = block.selector.match(/data-theme="(padrao|claro|escuro|contraste)"/);
    if (m) Object.assign(themed[m[1]], found);
  }
  const out = {};
  for (const name of Object.keys(themed)) {
    out[name] = Object.assign({}, base, themed[name]);
  }
  return out;
}

function assertMin(themeName, label, fg, bg, min) {
  const ratio = contrast(fg, bg);
  assert.ok(ratio + 1e-9 >= min, `${themeName} ${label}: ${fg} sobre ${bg} = ${ratio.toFixed(2)} (mínimo ${min})`);
}

test('resolve o tema da URL antes do valor salvo e cai no Padrão', () => {
  assert.equal(theme.resolveTheme('escuro', 'claro'), 'escuro');
  assert.equal(theme.resolveTheme('alto-contraste', null), 'contraste');
  assert.equal(theme.resolveTheme('alto_contraste', 'claro'), 'contraste');
  assert.equal(theme.resolveTheme('Padrão', 'escuro'), 'padrao');
  assert.equal(theme.resolveTheme('nope', 'claro'), 'claro');
  assert.equal(theme.resolveTheme('  ', ''), 'padrao');
  assert.equal(theme.resolveTheme(null, null), 'padrao');
  assert.equal(theme.normalizeTheme('  Escuro '), 'escuro');
  assert.equal(theme.normalizeTheme('padrão'), 'padrao');
  assert.equal(theme.THEMES.map(t => t.id).join(','), 'padrao,claro,escuro,contraste');
  assert.deepEqual(theme.THEMES.map(t => t.label), ['Padrão', 'Claro', 'Escuro', 'Alto contraste']);
});

test('cor de serviço continua legível e o Padrão não altera as cores vivas', () => {
  for (const hex of ['#00C6FF', '#FFB300', '#00E676', '#FF7043']) {
    assert.equal(theme.readableColor(hex, 'padrao'), hex.toLowerCase());
    assert.equal(theme.readableColor(hex, 'contraste'), hex.toLowerCase());
    const onLight = theme.readableColor(hex, 'claro');
    assertMin('claro', hex, onLight, theme.TEXT_SURFACE.claro, 4.5);
    const onSlate = theme.readableColor(hex, 'escuro');
    assertMin('escuro', hex, onSlate, theme.TEXT_SURFACE.escuro, 4.5);
  }
  const lifted = theme.readableColor('#222222', 'padrao');
  assertMin('padrao', 'escura', lifted, theme.TEXT_SURFACE.padrao, 4.5);
  const lit = theme.readableColor('#111111', 'contraste');
  assertMin('contraste', 'escura', lit, '#000000', 4.5);
  assert.equal(theme.readableColor('var(--white)', 'claro'), 'var(--white)');
  assert.equal(theme.readableColor('', 'claro'), 'var(--white)');
  assert.equal(theme.readableColor(null, 'escuro'), 'var(--white)');
});

test('cada tema passa AA no texto, nos botões e nos campos', () => {
  const textTokens = ['--white', '--gray', '--cyan', '--violet', '--magenta', '--green', '--amber', '--red'];
  const all = palettes();
  for (const name of Object.keys(all)) {
    const vars = all[name];
    const bg = hexes(vars['--bg'])[0];
    const card = hexes(vars['--card'])[0];
    assert.ok(bg, name + ' define --bg');
    for (const token of textTokens) {
      const stops = hexes(resolveVars(vars, token, 0));
      assert.ok(stops.length, name + ' ' + token);
      for (const hex of stops) {
        assertMin(name, token + ' fundo', hex, bg, 4.5);
        if (card) assertMin(name, token + ' cartão', hex, card, 4.5);
      }
    }
    const ink = hexes(vars['--on-accent'])[0];
    for (const hex of hexes(resolveVars(vars, '--grad', 0))) {
      assertMin(name, 'botão', ink, hex, 4.5);
    }
    for (const hex of hexes(resolveVars(vars, '--grad-text', 0))) {
      assertMin(name, 'título', hex, bg, 4.5);
      if (card) assertMin(name, 'título cartão', hex, card, 4.5);
    }
    for (const hex of hexes(resolveVars(vars, '--ticket-fill', 0))) {
      assertMin(name, 'senha', hex, bg, 4.5);
      if (card) assertMin(name, 'senha cartão', hex, card, 4.5);
    }
    assertMin(name, 'alerta', hexes(vars['--on-danger'])[0], hexes(vars['--danger-solid'])[0], 4.5);
    const field = hexes(vars['--input-bg'])[0];
    assertMin(name, 'campo', hexes(resolveVars(vars, '--white', 0))[0], field, 4.5);
    assertMin(name, 'placeholder', hexes(resolveVars(vars, '--placeholder', 0))[0], field, 4.5);
    assertMin(name, 'opção', hexes(resolveVars(vars, '--option-fg', 0))[0], hexes(vars['--option-bg'])[0], 4.5);
    assert.equal(theme.THEME_COLOR[name], vars['--theme-color']);
  }
});

test('as três páginas aplicam o tema antes do CSS e oferecem o seletor', () => {
  const boots = PAGES.map(file => bootOf(fs.readFileSync(path.join(PUBLIC, file), 'utf8')));
  assert.equal(boots[0], boots[1]);
  assert.equal(boots[0], boots[2]);
  for (const key of Object.keys(theme.ALIASES)) {
    assert.ok(boots[0].includes(key), 'alias ausente no boot: ' + key);
  }
  assert.match(boots[0], /qf_theme/);
  assert.match(boots[0], /data-theme/);
  assert.match(boots[0], /localStorage/);
  assert.match(boots[0], /tema/);
  for (const [name, color] of Object.entries(theme.THEME_COLOR)) {
    assert.ok(boots[0].includes(color), name + ' ' + color);
  }

  const expectPicker = {
    'index.html': ['data-theme-picker="bar"'],
    'admin.html': ['data-theme-picker="select"', 'id="login-form"'],
    'tv.html': ['data-theme-picker="menu"']
  };
  for (const file of PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
    const bootAt = html.indexOf('id="qf-theme-boot"');
    const cssAt = html.indexOf('href="/theme.css"');
    assert.ok(bootAt > 0 && cssAt > bootAt, file + ' aplica o tema antes do CSS');
    assert.match(html, /data-theme="padrao"/);
    assert.match(html, /src="\/theme\.js"/);
    assert.match(html, /favicon\.svg/);
    for (const snippet of expectPicker[file]) assert.ok(html.includes(snippet), file + ' ' + snippet);
  }
  const admin = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  assert.equal((admin.match(/data-theme-picker="select"/g) || []).length, 2);
});
