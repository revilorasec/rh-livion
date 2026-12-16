// Only the display preference crosses frames. Do not share user or session data.
(() => {
  'use strict';
  const root = document.documentElement;
  const name = document.currentScript.dataset.app;
  root.dataset.livionApp = name;
  const key = 'livion.appearance.v1';
  const source = 'https://portal.livionsolutions.com.br';
  const hosts = new Set([location.origin, source, 'https://revilorasec.github.io']);
  const portal = name === 'portal';
  // Chart.js draws labels and grid lines onto a bitmap, outside the CSS cascade.
  if (name === 'performance' && window.Chart?.register) {
    Chart.register({
      id: 'livionContrast',
      beforeUpdate(chart) {
        const dark = root.dataset.livionTheme === 'dark';
        const ink = dark ? '#d8e4f4' : '#43566b';
        const line = dark ? '#374a62' : '#edf1f7';
        const labels = chart.legend?.options.labels;
        if (labels) labels.color = ink;
        for (const scale of Object.values(chart.options.scales || {})) {
          if (scale.ticks) scale.ticks.color = ink;
          if (scale.title) scale.title.color = ink;
          if (scale.grid) scale.grid.color = line;
          if (scale.border) scale.border.color = line;
        }
      }
    });
    new MutationObserver(() => {
      for (const chart of Object.values(Chart.instances)) chart.update('none');
    }).observe(root, {attributes:true, attributeFilter:['data-livion-theme']});
  }
  const controls = [];
  const icons = {
    light: '<path d="M20.6 14a9 9 0 0 1-10.7-10.7A9 9 0 1 0 20.6 14Z"/>',
    dark: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
  };
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const originalColor = themeColor?.content;
  const valid = value => value === 'light' || value === 'dark';
  function updateControl(button) {
    const theme = root.dataset.livionTheme;
    const label = theme === 'dark' ? 'Modo claro' : 'Modo escuro';
    button.setAttribute('aria-label', 'Ativar ' + label.toLowerCase());
    button.title = label;
    button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[theme] + '</svg><span>' + label + '</span>';
  }
  function sendTheme() {
    const frame = document.getElementById(portal ? 'workspaceFrame' : 'dashboard');
    if (!frame?.contentWindow) return;
    // The verified financial report has an opaque sandbox origin.
    if (name === 'finance' && frame.hasAttribute('srcdoc')) {
      frame.contentWindow.postMessage({type:'LIVION_APPEARANCE',theme:root.dataset.livionTheme}, '*');
    } else if (portal && frame.src) {
      const origin = new URL(frame.src, location.href).origin;
      if (hosts.has(origin)) frame.contentWindow.postMessage({type:'LIVION_APPEARANCE',theme:root.dataset.livionTheme}, origin);
    }
  }
  function apply(theme, save = false) {
    if (!valid(theme)) return;
    root.dataset.livionTheme = theme;
    if (themeColor) themeColor.content = theme === 'dark' ? '#03030a' : originalColor;
    if (save) {
      try { localStorage.setItem(key, theme); } catch { /* Session-only mode. */ }
    }
    controls.forEach(updateControl);
    if (portal || name === 'finance') sendTheme();
  }
  let initial;
  try { initial = localStorage.getItem(key); } catch {}
  apply(valid(initial) ? initial : 'light');
  addEventListener('storage', event => {
    if (event.key === key) apply(event.newValue || 'light');
  });
  if (!portal && parent !== window) {
    addEventListener('message', event => {
      if (event.source !== parent || !hosts.has(event.origin) || event.data?.type !== 'LIVION_APPEARANCE') return;
      apply(event.data.theme);
    });
  }
  // Collapse secondary controls only on narrow screens. Inputs stay in their original forms.
  function compactFilters() {
    const config = {
      claro: ['.app > .filters:not(.weekly-filters)', '.date-filter', '#clearBtn'],
      performance: ['.filters', 'select', '#clearFilters'],
      inventory: ['#movements .filter-grid', '.field:not(.full)', '#movClear'],
      expenses: ['.person-filters', 'label', '#clearPersonFilters'],
      vtal: ['.filters', 'label:not(:first-child)', '#resetRequirements']
    }[name];
    if (!config) return;
    const group = document.querySelector(config[0]);
    if (!group) return;
    const fields = [...group.children].filter(el => el.matches(config[1]));
    if (!fields.length) return;
    const inputs = fields.map(el => el.matches('select') ? el : el.querySelector('input,select')).filter(Boolean);
    fields.forEach(el => el.classList.add('livion-filter-field'));
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'livion-filter-toggle';
    toggle.setAttribute('aria-controls', fields.map((el,i) => el.id ||= 'livion-filter-'+i).join(' '));
    group.classList.add('livion-filters');
    group.prepend(toggle);
    const sync = () => {
      const count = inputs.filter(input => input.type === 'checkbox' ? input.checked :
        input.value && !(input.id === 'personKind' && input.value === 'all')).length;
      const expanded = group.classList.contains('show-filters');
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = (expanded ? 'Ocultar filtros' : 'Filtros') + (count ? ' (' + count + ')' : '');
    };
    toggle.addEventListener('click', () => { group.classList.toggle('show-filters'); sync(); });
    group.addEventListener('keydown', e => {
      if (e.key === 'Escape' && group.classList.contains('show-filters')) {
        group.classList.remove('show-filters'); sync(); toggle.focus();
      }
    });
    group.addEventListener('change', sync);
    document.querySelector(config[2])?.addEventListener('click', () => queueMicrotask(sync));
    // Shortcuts on charts and metrics can change the same fields programmatically.
    document.addEventListener('click', e => {
      if (e.target.closest('[data-metric],[data-stage],[data-health-filter],[data-kpi-action],[data-family],[data-geo-value],[data-dashboard-action]')) requestAnimationFrame(sync);
    });
    const optionsChanged = new MutationObserver(sync);
    for (const input of inputs) if (input.tagName === 'SELECT') optionsChanged.observe(input,{childList:true});
    sync();
  }
  document.addEventListener('DOMContentLoaded', () => {
    compactFilters();
    if (portal || name === 'finance') {
      const frame = document.getElementById(portal ? 'workspaceFrame' : 'dashboard');
      frame?.addEventListener('load', sendTheme);
      sendTheme();
    }
    if (window !== parent && !portal) return;
    document.querySelectorAll('[data-livion-toggle]').forEach(button => {
      controls.push(button);
      updateControl(button);
      button.addEventListener('click', () => apply(root.dataset.livionTheme === 'dark' ? 'light' : 'dark', true));
      button.hidden = false;
    });
  }, {once:true});
})();