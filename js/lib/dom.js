// Small DOM helpers: element builder, modals, toasts.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'html') node.innerHTML = value;
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function toast(message, { error = false, ms = 3200 } = {}) {
  const root = document.getElementById('toast-root');
  const t = el('div', { class: 'toast' + (error ? ' error' : '') }, message);
  root.append(t);
  setTimeout(() => t.remove(), ms);
}

/**
 * Open a modal. `build(close)` returns the modal's inner content.
 * Resolves with whatever value is passed to close().
 */
export function openModal(build, { wide = false, dismissible = true } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(undefined); };
    const modal = el('div', { class: 'modal' + (wide ? ' modal-wide' : ''), role: 'dialog', 'aria-modal': 'true' });
    const backdrop = el('div', { class: 'modal-backdrop' }, modal);
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop && dismissible) close(undefined); });
    modal.append(build(close));
    root.append(backdrop);
    document.addEventListener('keydown', onKey);
    const focusable = modal.querySelector('input, textarea, select, button.btn-primary');
    if (focusable) setTimeout(() => focusable.focus(), 0);
  });
}

export function confirmDialog({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', danger = false }) {
  return openModal((close) => el('div', {},
    el('div', { class: 'modal-head' }, el('h2', {}, title)),
    el('div', { class: 'modal-body' }, typeof message === 'string' ? el('p', { class: 'muted', style: 'margin:0' }, message) : message),
    el('div', { class: 'modal-foot' },
      el('button', { class: 'btn', onclick: () => close(false) }, cancelText),
      el('button', { class: danger ? 'btn btn-danger' : 'btn btn-primary', onclick: () => close(true) }, confirmText),
    ),
  )).then((v) => v === true);
}

export function promptDialog({ title, label, value = '', confirmText = 'Save', placeholder = '' }) {
  return openModal((close) => {
    const input = el('input', { type: 'text', value, placeholder });
    const form = el('form', { onsubmit: (e) => { e.preventDefault(); const v = input.value.trim(); if (v) close(v); } },
      el('div', { class: 'modal-head' }, el('h2', {}, title)),
      el('div', { class: 'modal-body' }, el('label', { class: 'field' }, el('span', {}, label), input)),
      el('div', { class: 'modal-foot' },
        el('button', { type: 'button', class: 'btn', onclick: () => close(null) }, 'Cancel'),
        el('button', { type: 'submit', class: 'btn btn-primary' }, confirmText),
      ),
    );
    return form;
  }).then((v) => v || null);
}

export function initials(name = '') {
  const parts = name.trim().split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export function formatDate(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
