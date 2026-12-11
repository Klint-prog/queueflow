/* QueueFlow — temas no aparelho.
   A lista de aliases precisa bater com o script #qf-theme-boot de cada HTML
   (aquele roda antes do CSS, este monta o seletor). */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;
  root.QFTheme = api;
  var query = '';
  try { query = new URLSearchParams(location.search).get('tema') || ''; } catch (e) {}
  var stored = '';
  try { stored = localStorage.getItem(api.STORAGE_KEY) || ''; } catch (e) {}
  api.apply(api.resolveTheme(query, stored));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.mountAll);
  else api.mountAll();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  var STORAGE_KEY = 'qf_theme';
  var THEMES = [
    { id: 'padrao', label: 'Padrão' },
    { id: 'claro', label: 'Claro' },
    { id: 'escuro', label: 'Escuro' },
    { id: 'contraste', label: 'Alto contraste' }
  ];
  var ALIASES = {
    padrao: 'padrao',
    'padrão': 'padrao',
    claro: 'claro',
    escuro: 'escuro',
    contraste: 'contraste',
    'alto-contraste': 'contraste',
    alto_contraste: 'contraste'
  };
  var THEME_COLOR = {
    padrao: '#06070f',
    claro: '#f4f6fb',
    escuro: '#10141c',
    contraste: '#000000'
  };
  /* Fundo atrás do texto de senha (cartão), para escurecer/clarear a cor do serviço. */
  var TEXT_SURFACE = {
    padrao: '#14182a',
    claro: '#ffffff',
    escuro: '#1b2230',
    contraste: '#000000'
  };

  function normalizeTheme(value) {
    if (value == null) return null;
    var key = String(value).trim().toLowerCase();
    if (!key) return null;
    return ALIASES[key] || null;
  }

  function resolveTheme(queryValue, storedValue) {
    return normalizeTheme(queryValue) || normalizeTheme(storedValue) || 'padrao';
  }

  function currentTheme() {
    if (typeof document === 'undefined') return 'padrao';
    return normalizeTheme(document.documentElement.getAttribute('data-theme')) || 'padrao';
  }

  function channel(hex, i) {
    return parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  }

  function parseHex(input) {
    if (typeof input !== 'string') return null;
    var hex = input.trim();
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) return null;
    if (hex.length === 4) hex = '#' + hex.slice(1).split('').map(function (c) { return c + c; }).join('');
    return hex.toLowerCase();
  }

  function lin(c) {
    c = c / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function relLum(hex) {
    return 0.2126 * lin(channel(hex, 0)) + 0.7152 * lin(channel(hex, 1)) + 0.0722 * lin(channel(hex, 2));
  }

  function contrastRatio(a, b) {
    var L1 = relLum(parseHex(a) || '#000000');
    var L2 = relLum(parseHex(b) || '#000000');
    var hi = Math.max(L1, L2);
    var lo = Math.min(L1, L2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function mixHex(from, to, amountOfFrom) {
    var parts = [];
    for (var i = 0; i < 3; i++) {
      var v = Math.round(channel(from, i) * amountOfFrom + channel(to, i) * (1 - amountOfFrom));
      parts.push(Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0'));
    }
    return '#' + parts.join('');
  }

  /* Garante texto AA sobre o fundo do tema. Mantém a cor quando ela já passa. */
  function readableColor(input, theme) {
    var id = normalizeTheme(theme) || currentTheme();
    var bg = TEXT_SURFACE[id] || TEXT_SURFACE.padrao;
    var parsed = parseHex(input);
    if (!parsed) {
      if (typeof input === 'string' && input.trim()) return input.trim();
      return 'var(--white)';
    }
    if (contrastRatio(parsed, bg) >= 4.5) return parsed;
    var toward = relLum(bg) > 0.4 ? '#000000' : '#ffffff';
    var lo = 0;
    var hi = 1;
    var best = toward;
    for (var i = 0; i < 20; i++) {
      var mid = (lo + hi) / 2;
      var mixed = mixHex(parsed, toward, mid);
      if (contrastRatio(mixed, bg) >= 4.5) { best = mixed; lo = mid; }
      else hi = mid;
    }
    return contrastRatio(best, bg) >= 4.5 ? best : toward;
  }

  function syncControls(id) {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-theme-picker] select').forEach(function (sel) { sel.value = id; });
    document.querySelectorAll('[data-theme-picker] [role="radio"]').forEach(function (btn) {
      var on = btn.getAttribute('data-theme-id') === id;
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
  }

  function apply(id) {
    var theme = normalizeTheme(id) || 'padrao';
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta && THEME_COLOR[theme]) meta.setAttribute('content', THEME_COLOR[theme]);
      syncControls(theme);
      document.dispatchEvent(new CustomEvent('qf-themechange', { detail: { id: theme } }));
    }
    try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) {}
    return theme;
  }

  function radios(group) {
    THEMES.forEach(function (theme) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'qf-theme-btn';
      button.setAttribute('role', 'radio');
      button.setAttribute('data-theme-id', theme.id);
      button.textContent = theme.label;
      button.addEventListener('click', function () { apply(theme.id); });
      group.appendChild(button);
    });
    group.addEventListener('keydown', function (ev) {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowLeft' && ev.key !== 'ArrowUp') return;
      var buttons = Array.prototype.slice.call(group.querySelectorAll('[role="radio"]'));
      if (!buttons.length) return;
      var index = buttons.findIndex(function (b) { return b.getAttribute('aria-checked') === 'true'; });
      var dir = (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') ? 1 : -1;
      var next = buttons[(index + dir + buttons.length) % buttons.length];
      ev.preventDefault();
      next.click();
      next.focus();
    });
  }

  function mountBar(host) {
    host.classList.add('qf-theme-bar');
    var group = document.createElement('div');
    group.className = 'qf-theme-group';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Tema visual');
    var label = document.createElement('span');
    label.className = 'qf-theme-label';
    label.id = 'qf-theme-label-' + Math.random().toString(36).slice(2, 7);
    label.textContent = 'Tema';
    group.setAttribute('aria-labelledby', label.id);
    group.appendChild(label);
    radios(group);
    host.replaceChildren(group);
  }

  function mountSelect(host) {
    host.classList.add('qf-theme-select');
    var label = document.createElement('label');
    var span = document.createElement('span');
    span.className = 'qf-theme-label';
    span.textContent = 'Tema';
    var select = document.createElement('select');
    select.setAttribute('aria-label', 'Tema visual');
    THEMES.forEach(function (theme) {
      var opt = document.createElement('option');
      opt.value = theme.id;
      opt.textContent = theme.label;
      select.appendChild(opt);
    });
    select.addEventListener('change', function () { apply(select.value); });
    label.append(span, select);
    host.replaceChildren(label);
  }

  var menuDocBound = false;
  function closeMenus(restoreFocus) {
    document.querySelectorAll('.qf-theme-menu').forEach(function (host) {
      var pop = host.querySelector('.qf-theme-pop');
      var toggle = host.querySelector('.qf-theme-toggle');
      if (!pop || pop.hidden) return;
      pop.hidden = true;
      host.classList.remove('open');
      if (toggle) {
        toggle.setAttribute('aria-expanded', 'false');
        if (restoreFocus) toggle.focus();
      }
    });
  }

  function mountMenu(host) {
    host.classList.add('qf-theme-menu');
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'qf-theme-toggle';
    toggle.textContent = 'Tema';
    toggle.setAttribute('aria-haspopup', 'true');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Escolher tema visual');
    var pop = document.createElement('div');
    pop.className = 'qf-theme-pop glass';
    pop.hidden = true;
    pop.setAttribute('role', 'radiogroup');
    pop.setAttribute('aria-label', 'Tema visual');
    pop.id = 'qf-theme-pop-' + Math.random().toString(36).slice(2, 7);
    toggle.setAttribute('aria-controls', pop.id);
    radios(pop);
    toggle.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var willOpen = pop.hidden;
      closeMenus(false);
      if (!willOpen) return;
      pop.hidden = false;
      host.classList.add('open');
      toggle.setAttribute('aria-expanded', 'true');
      var current = pop.querySelector('[aria-checked="true"]');
      if (current) current.focus();
    });
    host.replaceChildren(toggle, pop);
    if (!menuDocBound) {
      menuDocBound = true;
      document.addEventListener('click', function () { closeMenus(false); });
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') closeMenus(true);
      });
    }
  }

  function mountAll() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('[data-theme-picker]').forEach(function (host) {
      if (host.dataset.qfMounted === '1') return;
      host.dataset.qfMounted = '1';
      var variant = host.getAttribute('data-theme-picker') || 'bar';
      if (variant === 'select') mountSelect(host);
      else if (variant === 'menu') mountMenu(host);
      else mountBar(host);
    });
    syncControls(currentTheme());
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    THEMES: THEMES,
    ALIASES: ALIASES,
    THEME_COLOR: THEME_COLOR,
    TEXT_SURFACE: TEXT_SURFACE,
    normalizeTheme: normalizeTheme,
    resolveTheme: resolveTheme,
    readableColor: readableColor,
    contrastRatio: contrastRatio,
    apply: apply,
    mountAll: mountAll
  };
});
