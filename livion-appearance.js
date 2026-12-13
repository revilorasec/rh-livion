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
  document.addEventListener('DOMContentLoaded', () => {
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
