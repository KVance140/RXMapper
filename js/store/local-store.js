// Local test store: same interface as the Firebase store, saved in this browser's localStorage.
// Used when js/config.js has no Firebase config. The first account created here becomes
// an approved admin so the whole app can be tried without a backend.

const K = { users: 'rxm.local.users', venues: 'rxm.local.venues', courses: 'rxm.local.courses', session: 'rxm.local.session' };

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
async function hash(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function publicUser(u) {
  if (!u) return null;
  const { passwordHash, ...rest } = u;
  return rest;
}

export function createLocalStore() {
  const authListeners = new Set();
  let currentUid = null;
  try { currentUid = localStorage.getItem(K.session) || null; } catch { currentUid = null; }

  const me = () => (currentUid ? load(K.users)[currentUid] || null : null);
  const isAdmin = () => me()?.role === 'admin' && me()?.status === 'approved';
  const isApproved = () => me()?.status === 'approved';
  const emit = () => { const u = publicUser(me()); authListeners.forEach((fn) => fn(u)); };

  const canReadVenue = (v) => v.published || isAdmin() || (isApproved() && v.ownerId === currentUid);
  const canWrite = (doc) => isAdmin() || (isApproved() && doc.ownerId === currentUid);

  function setSession(uid) {
    currentUid = uid;
    if (uid) localStorage.setItem(K.session, uid); else localStorage.removeItem(K.session);
    emit();
  }

  return {
    mode: 'local',

    onAuth(fn) {
      authListeners.add(fn);
      setTimeout(() => fn(publicUser(me())), 0);
      return () => authListeners.delete(fn);
    },

    async refreshUser() { emit(); return publicUser(me()); },

    async signUp({ email, password, displayName }) {
      const users = load(K.users);
      const lower = email.trim().toLowerCase();
      if (Object.values(users).some((u) => u.email === lower)) throw new Error('An account with that email already exists.');
      if (password.length < 6) throw new Error('Password must be at least 6 characters.');
      const first = Object.keys(users).length === 0;
      const uid = newId();
      users[uid] = {
        uid, email: lower, displayName: displayName.trim(),
        status: first ? 'approved' : 'pending', role: first ? 'admin' : 'user',
        createdAt: Date.now(), passwordHash: await hash(password),
      };
      save(K.users, users);
      setSession(uid);
    },

    async signIn({ email, password }) {
      const users = load(K.users);
      const lower = email.trim().toLowerCase();
      const user = Object.values(users).find((u) => u.email === lower);
      if (!user || user.passwordHash !== (await hash(password))) throw new Error('Email or password is incorrect.');
      setSession(user.uid);
    },

    async signOut() { setSession(null); },

    async resetPassword() {
      throw new Error('Password reset email is only available once Firebase is connected.');
    },

    async updateProfile(patch) {
      const users = load(K.users);
      const u = users[currentUid];
      if (!u) throw new Error('Not signed in.');
      if (patch.displayName !== undefined) u.displayName = patch.displayName.trim();
      if (patch.region !== undefined) u.region = patch.region ?? null;
      save(K.users, users);
      const venues = load(K.venues);
      for (const v of Object.values(venues)) if (v.ownerId === currentUid) { v.ownerName = u.displayName || u.email; v.ownerRegion = u.region ?? null; }
      save(K.venues, venues);
      emit();
    },

    // ----- Admin: accounts -----
    async listUsers() {
      if (!isAdmin()) throw new Error('Admins only.');
      return Object.values(load(K.users)).map(publicUser).sort((a, b) => b.createdAt - a.createdAt);
    },

    async setUserStatus(uid, status) {
      if (!isAdmin()) throw new Error('Admins only.');
      const users = load(K.users);
      if (!users[uid]) throw new Error('User not found.');
      users[uid].status = status;
      save(K.users, users);
      if (uid === currentUid) emit();
    },

    async setUserRole(uid, role) {
      if (!isAdmin()) throw new Error('Admins only.');
      const users = load(K.users);
      if (!users[uid]) throw new Error('User not found.');
      users[uid].role = role;
      save(K.users, users);
      if (uid === currentUid) emit();
    },

    // ----- Venues -----
    async listVenues() {
      return Object.values(load(K.venues)).filter(canReadVenue).sort((a, b) => a.name.localeCompare(b.name));
    },

    async getVenue(id) {
      const v = load(K.venues)[id];
      return v && canReadVenue(v) ? v : null;
    },

    async createVenue(data) {
      if (!isApproved()) throw new Error('Your account must be approved before you can create venues.');
      const venues = load(K.venues);
      const id = newId();
      const user = me();
      venues[id] = { ...data, id, ownerId: currentUid, ownerName: user.displayName || user.email, ownerRegion: user.region ?? null, published: !!data.published, createdAt: Date.now(), updatedAt: Date.now() };
      save(K.venues, venues);
      return venues[id];
    },

    async updateVenue(id, patch) {
      const venues = load(K.venues);
      const v = venues[id];
      if (!v || !canWrite(v)) throw new Error('You do not have permission to edit this venue.');
      const { id: _i, ownerId: _o, createdAt: _c, ...safe } = patch;
      venues[id] = { ...v, ...safe, updatedAt: Date.now() };
      save(K.venues, venues);
      return venues[id];
    },

    async deleteVenue(id) {
      const venues = load(K.venues);
      const v = venues[id];
      if (!v || !canWrite(v)) throw new Error('You do not have permission to delete this venue.');
      delete venues[id];
      save(K.venues, venues);
      const courses = load(K.courses);
      for (const [cid, c] of Object.entries(courses)) if (c.venueId === id) delete courses[cid];
      save(K.courses, courses);
    },

    // ----- Courses -----
    async listCourses(venueId) {
      return Object.values(load(K.courses))
        .filter((c) => c.venueId === venueId && canReadVenue(c))
        .sort((a, b) => a.createdAt - b.createdAt);
    },

    async createCourse(venueId, data) {
      const venue = load(K.venues)[venueId];
      if (!venue || !isApproved() || !(isAdmin() || venue.published || venue.ownerId === currentUid)) throw new Error('You do not have permission to add courses to this venue.');
      const courses = load(K.courses);
      const id = newId();
      const user = me();
      courses[id] = { elements: [], ...data, id, venueId, ownerId: currentUid, ownerName: user.displayName || user.email, published: !!data.published, createdAt: Date.now(), updatedAt: Date.now() };
      save(K.courses, courses);
      return courses[id];
    },

    async updateCourse(id, patch) {
      const courses = load(K.courses);
      const c = courses[id];
      if (!c || !canWrite(c)) throw new Error('You do not have permission to edit this course.');
      const { id: _i, ownerId: _o, venueId: _v, createdAt: _c, ...safe } = patch;
      courses[id] = { ...c, ...safe, updatedAt: Date.now() };
      save(K.courses, courses);
      return courses[id];
    },

    async deleteCourse(id) {
      const courses = load(K.courses);
      const c = courses[id];
      const venue = c ? load(K.venues)[c.venueId] : null;
      if (!c || !(canWrite(c) || (venue && canWrite(venue)))) throw new Error('You do not have permission to delete this course.');
      delete courses[id];
      save(K.courses, courses);
    },
  };
}
