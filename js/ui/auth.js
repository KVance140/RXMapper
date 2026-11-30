// Sign in / sign up / reset modals and the user menu in the top bar.
import { el, clear, openModal, toast, initials, promptDialog } from '../lib/dom.js?v=202611300116';
import { regionPicker, regionTag } from './tags.js?v=202611300116';

export function openAuthModal(store, startMode = 'signin') {
  return openModal((close) => {
    const wrap = el('div');
    let mode = startMode;

    const render = () => {
      clear(wrap);
      const err = el('div', { class: 'error-text' });
      const email = el('input', { type: 'email', required: true, autocomplete: 'email' });
      const password = el('input', { type: 'password', required: true, minlength: 6, autocomplete: mode === 'signup' ? 'new-password' : 'current-password' });
      const name = el('input', { type: 'text', required: true, maxlength: 80, autocomplete: 'name' });
      const submit = el('button', { type: 'submit', class: 'btn btn-primary' },
        mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset email' : 'Sign in');

      const titles = { signin: 'Sign in', signup: 'Create an account', reset: 'Reset password' };
      const body = el('div', { class: 'modal-body' });
      if (mode === 'signup') {
        body.append(
          el('p', { class: 'muted', style: 'margin-top:0' }, 'New accounts are reviewed by an admin before you can create venues. You can view published venues right away.'),
          el('label', { class: 'field' }, el('span', {}, 'Your name'), name),
        );
      }
      body.append(el('label', { class: 'field' }, el('span', {}, 'Email'), email));
      if (mode !== 'reset') body.append(el('label', { class: 'field' }, el('span', {}, 'Password'), password));
      body.append(err);

      const switcher = el('div', { class: 'auth-switch' });
      if (mode === 'signin') {
        switcher.append('No account? ', el('button', { type: 'button', class: 'link-btn', onclick: () => { mode = 'signup'; render(); } }, 'Create one'),
          ' · ', el('button', { type: 'button', class: 'link-btn', onclick: () => { mode = 'reset'; render(); } }, 'Forgot password'));
      } else {
        switcher.append(el('button', { type: 'button', class: 'link-btn', onclick: () => { mode = 'signin'; render(); } }, 'Back to sign in'));
      }

      const form = el('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = '';
          submit.disabled = true;
          try {
            if (mode === 'signup') {
              await store.signUp({ email: email.value, password: password.value, displayName: name.value });
              close(true);
            } else if (mode === 'reset') {
              await store.resetPassword(email.value);
              toast('Password reset email sent.');
              mode = 'signin';
              render();
            } else {
              await store.signIn({ email: email.value, password: password.value });
              close(true);
            }
          } catch (ex) {
            err.textContent = ex.message;
          } finally {
            submit.disabled = false;
          }
        },
      },
      el('div', { class: 'modal-head' }, el('h2', {}, titles[mode])),
      body,
      el('div', { class: 'modal-foot' }, el('button', { type: 'button', class: 'btn', onclick: () => close(false) }, 'Cancel'), submit),
      el('div', { style: 'padding:0 20px 18px' }, switcher),
      );
      wrap.append(form);
      setTimeout(() => (mode === 'signup' ? name : email).focus(), 0);
    };
    render();
    return wrap;
  });
}

let openChip = null;
document.addEventListener('click', (e) => {
  if (openChip && !openChip.contains(e.target)) { const m = openChip.querySelector('.menu'); if (m) m.hidden = true; }
});

export function renderUserArea(container, { store, user, onAdmin }) {
  clear(container);
  if (!user) {
    container.append(el('button', { class: 'btn btn-primary btn-small', onclick: () => openAuthModal(store) }, 'Sign in'));
    return;
  }
  const label = user.displayName || user.email;
  const menu = el('div', { class: 'menu', hidden: true });
  const statusBadge = user.status === 'approved'
    ? (user.role === 'admin' ? el('span', { class: 'badge badge-accent' }, 'Admin') : el('span', { class: 'badge badge-ok' }, 'Approved'))
    : user.status === 'denied' ? el('span', { class: 'badge badge-danger' }, 'Denied') : el('span', { class: 'badge' }, 'Pending approval');

  menu.append(el('div', { class: 'menu-head' },
    el('div', { style: 'font-weight:600' }, label),
    el('div', { class: 'faint' }, user.email),
    user.region != null ? el('div', { style: 'margin-top:6px' }, regionTag(user.region)) : null,
    el('div', { style: 'margin-top:6px' }, statusBadge)));
  if (user.role === 'admin' && user.status === 'approved') {
    menu.append(el('button', { onclick: () => { menu.hidden = true; onAdmin(); } }, 'Manage accounts'));
  }
  menu.append(
    el('button', {
      onclick: async () => {
        menu.hidden = true;
        const v = await promptDialog({ title: 'Your name', label: 'Shown as the owner of your venues', value: user.displayName || '' });
        if (v) { try { await store.updateProfile({ displayName: v }); toast('Name updated.'); } catch (e) { toast(e.message, { error: true }); } }
      },
    }, 'Change name'),
    el('button', { onclick: () => { menu.hidden = true; openRegionModal(store, user); } }, user.region != null ? 'Change SCCA region' : 'Set SCCA region'),
    el('button', { onclick: async () => { menu.hidden = true; await store.signOut(); } }, 'Sign out'),
  );

  const btn = el('button', { 'aria-haspopup': 'true', onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } },
    el('span', { class: 'avatar' }, initials(label)), el('span', { class: 'uname' }, label));
  const chip = el('div', { class: 'user-chip' }, btn, menu);
  openChip = chip;
  container.append(chip);
}

/** Pick the SCCA region the member belongs to. It is shown next to their name on venues. */
export function openRegionModal(store, user) {
  let region = user.region ?? null;
  return openModal((close) => el('div', {},
    el('div', { class: 'modal-head' }, el('h2', {}, 'Your SCCA region')),
    el('div', { class: 'modal-body' },
      el('p', { class: 'muted', style: 'margin:0 0 12px' }, 'Pick your state, then the region you belong to. It shows next to your name on your venues.'),
      regionPicker({ value: region, onChange: (r) => { region = r; } })),
    el('div', { class: 'modal-foot' },
      el('button', { class: 'btn', onclick: () => close() }, 'Cancel'),
      el('button', { class: 'btn btn-primary', onclick: async (e) => {
        e.target.disabled = true;
        try { await store.updateProfile({ region }); toast(region != null ? 'Region saved.' : 'Region cleared.'); close(); }
        catch (err) { toast(err.message, { error: true }); e.target.disabled = false; }
      } }, 'Save'))));
}
