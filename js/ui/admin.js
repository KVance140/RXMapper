// Admin: approve, deny, and manage accounts.
import { el, clear, openModal, toast, confirmDialog, formatDate } from '../lib/dom.js?v=202611300116';
import { regionTag } from './tags.js?v=202611300116';

export function openAdminModal(store, currentUser) {
  return openModal((close) => {
    const wrap = el('div');
    const body = el('div', { class: 'modal-body' }, el('p', { class: 'muted' }, 'Loading accounts…'));
    let filter = 'pending';
    const tabs = el('div', { class: 'tabs', style: 'margin-top:12px' });

    async function load() {
      let users;
      try { users = await store.listUsers(); } catch (e) { clear(body).append(el('p', { class: 'error-text' }, e.message)); return; }
      clear(tabs);
      const counts = { pending: 0, approved: 0, denied: 0 };
      users.forEach((u) => { counts[u.status] = (counts[u.status] || 0) + 1; });
      for (const key of ['pending', 'approved', 'denied']) {
        tabs.append(el('button', { class: filter === key ? 'active' : '', onclick: () => { filter = key; load(); } },
          `${key[0].toUpperCase()}${key.slice(1)} (${counts[key] || 0})`));
      }
      const shown = users.filter((u) => u.status === filter);
      clear(body);
      if (!shown.length) { body.append(el('p', { class: 'empty' }, `No ${filter} accounts.`)); return; }

      const act = async (fn, msg) => { try { await fn(); toast(msg); load(); } catch (e) { toast(e.message, { error: true }); } };
      const rows = shown.map((u) => {
        const self = u.uid === currentUser.uid;
        const actions = el('td', { class: 'actions' });
        if (u.status !== 'approved') actions.append(el('button', { class: 'btn btn-primary btn-small', onclick: () => act(() => store.setUserStatus(u.uid, 'approved'), `Approved ${u.displayName || u.email}.`) }, 'Approve'), ' ');
        if (u.status !== 'denied' && !self) {
          actions.append(el('button', {
            class: 'btn btn-danger btn-small',
            onclick: async () => {
              const label = u.status === 'approved' ? 'Revoke' : 'Deny';
              const ok = await confirmDialog({ title: `${label} ${u.displayName || u.email}?`, message: 'They will no longer be able to create or edit venues. Their existing venues are kept.', confirmText: label, danger: true });
              if (ok) act(() => store.setUserStatus(u.uid, 'denied'), `${label === 'Revoke' ? 'Revoked' : 'Denied'} ${u.displayName || u.email}.`);
            },
          }, u.status === 'approved' ? 'Revoke' : 'Deny'), ' ');
        }
        if (u.status === 'approved' && !self) {
          const makeAdmin = u.role !== 'admin';
          actions.append(el('button', {
            class: 'btn btn-small',
            onclick: async () => {
              const ok = await confirmDialog({
                title: makeAdmin ? `Make ${u.displayName || u.email} an admin?` : `Remove admin from ${u.displayName || u.email}?`,
                message: makeAdmin ? 'Admins can view, edit, and delete every venue and course, and approve accounts.' : 'They will keep their own venues.',
                confirmText: makeAdmin ? 'Make admin' : 'Remove admin',
              });
              if (ok) act(() => store.setUserRole(u.uid, makeAdmin ? 'admin' : 'user'), 'Role updated.');
            },
          }, makeAdmin ? 'Make admin' : 'Remove admin'));
        }
        return el('tr', {},
          el('td', {}, el('div', { style: 'font-weight:600' }, u.displayName || '(no name)', u.role === 'admin' ? ' ' : '', u.role === 'admin' ? el('span', { class: 'badge badge-accent' }, 'Admin') : null, u.region != null ? ' ' : '', regionTag(u.region)),
            el('div', { class: 'faint' }, u.email)),
          el('td', { class: 'muted' }, formatDate(u.createdAt)),
          actions);
      });
      body.append(el('table', { class: 'users' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Account'), el('th', {}, 'Signed up'), el('th', {}))),
        el('tbody', {}, rows)));
    }

    wrap.append(
      el('div', { class: 'modal-head' }, el('h2', {}, 'Manage accounts'), tabs),
      body,
      el('div', { class: 'modal-foot' }, el('button', { class: 'btn', onclick: () => close() }, 'Close')),
    );
    load();
    return wrap;
  }, { wide: true });
}
