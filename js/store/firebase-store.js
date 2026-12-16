// Firebase store: Firebase Auth (email/password) + Cloud Firestore.
// Access control is enforced server-side by firestore.rules; the checks here only shape queries
// so that every query is one the rules allow.

const V = '10.14.1';
const SDK = `https://www.gstatic.com/firebasejs/${V}`;

export async function createFirebaseStore(config) {
  const [{ initializeApp }, authMod, fs] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`),
  ]);
  const {
    getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
    signOut, sendPasswordResetEmail, updateProfile,
  } = authMod;
  const {
    getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, writeBatch,
  } = fs;

  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);

  let profile = null; // users/{uid} document of the signed-in user
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(profile));

  async function loadProfile(fbUser) {
    if (!fbUser) { profile = null; return; }
    const ref = doc(db, 'users', fbUser.uid);
    let snap = await getDoc(ref);
    if (!snap.exists()) {
      // Account exists in Auth but has no profile yet (e.g. sign-up interrupted). Create it as pending.
      await setDoc(ref, {
        email: (fbUser.email || '').toLowerCase(),
        displayName: fbUser.displayName || fbUser.email || '',
        status: 'pending', role: 'user', createdAt: Date.now(),
      });
      snap = await getDoc(ref);
    }
    profile = { uid: fbUser.uid, ...snap.data() };
  }

  let ready = false;
  let signingUp = false; // signUp() writes the profile itself; don't race it
  onAuthStateChanged(auth, async (fbUser) => {
    if (signingUp) return;
    try { await loadProfile(fbUser); } catch (err) { console.error('Profile load failed', err); profile = null; }
    ready = true;
    emit();
  });

  const uid = () => auth.currentUser?.uid || null;
  const isAdmin = () => profile?.role === 'admin' && profile?.status === 'approved';
  const isApproved = () => profile?.status === 'approved';
  const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const mergeById = (...lists) => {
    const map = new Map();
    lists.flat().forEach((item) => map.set(item.id, item));
    return [...map.values()];
  };

  function friendly(err) {
    const code = err?.code || '';
    const map = {
      'auth/email-already-in-use': 'An account with that email already exists.',
      'auth/invalid-email': 'That email address is not valid.',
      'auth/weak-password': 'Password must be at least 6 characters.',
      'auth/invalid-credential': 'Email or password is incorrect.',
      'auth/wrong-password': 'Email or password is incorrect.',
      'auth/user-not-found': 'Email or password is incorrect.',
      'auth/too-many-requests': 'Too many attempts. Please wait a minute and try again.',
      'permission-denied': 'You do not have permission to do that.',
    };
    return new Error(map[code] || err?.message || 'Something went wrong.');
  }
  const wrap = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { throw friendly(e); } };

  return {
    mode: 'firebase',

    onAuth(fn) {
      listeners.add(fn);
      if (ready) setTimeout(() => fn(profile), 0);
      return () => listeners.delete(fn);
    },

    refreshUser: wrap(async () => { await loadProfile(auth.currentUser); emit(); return profile; }),

    signUp: wrap(async ({ email, password, displayName }) => {
      signingUp = true;
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
        await setDoc(doc(db, 'users', cred.user.uid), {
          email: email.trim().toLowerCase(), displayName: displayName.trim(),
          status: 'pending', role: 'user', createdAt: Date.now(),
        });
        await loadProfile(cred.user);
      } finally {
        signingUp = false;
        ready = true;
        emit();
      }
    }),

    signIn: wrap(async ({ email, password }) => { await signInWithEmailAndPassword(auth, email.trim(), password); }),
    signOut: wrap(async () => { await signOut(auth); }),
    resetPassword: wrap(async (email) => { await sendPasswordResetEmail(auth, email.trim()); }),

    // patch: { displayName?, region? }. Also refreshes the owner name/region shown on the user's venues.
    updateProfile: wrap(async (patch) => {
      const upd = {};
      if (patch.displayName !== undefined) upd.displayName = patch.displayName.trim();
      if (patch.region !== undefined) upd.region = patch.region ?? null;
      await updateDoc(doc(db, 'users', uid()), upd);
      if (upd.displayName) await updateProfile(auth.currentUser, { displayName: upd.displayName });
      await loadProfile(auth.currentUser);
      if (isApproved()) {
        const mine = await getDocs(query(collection(db, 'venues'), where('ownerId', '==', uid())));
        if (mine.size) {
          const batch = writeBatch(db);
          mine.docs.forEach((d) => batch.update(d.ref, { ownerName: profile.displayName || profile.email, ownerRegion: profile.region ?? null }));
          await batch.commit();
        }
      }
      emit();
    }),

    // ----- Admin: accounts -----
    listUsers: wrap(async () => {
      const snap = await getDocs(collection(db, 'users'));
      return snap.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }),
    setUserStatus: wrap(async (id, status) => { await updateDoc(doc(db, 'users', id), { status }); if (id === uid()) { await loadProfile(auth.currentUser); emit(); } }),
    setUserRole: wrap(async (id, role) => { await updateDoc(doc(db, 'users', id), { role }); if (id === uid()) { await loadProfile(auth.currentUser); emit(); } }),

    // ----- Venues -----
    listVenues: wrap(async () => {
      const col = collection(db, 'venues');
      if (isAdmin()) return docs(await getDocs(col)).sort((a, b) => a.name.localeCompare(b.name));
      const lists = [docs(await getDocs(query(col, where('published', '==', true))))];
      if (isApproved()) lists.push(docs(await getDocs(query(col, where('ownerId', '==', uid())))));
      return mergeById(...lists).sort((a, b) => a.name.localeCompare(b.name));
    }),

    getVenue: wrap(async (id) => {
      try {
        const snap = await getDoc(doc(db, 'venues', id));
        return snap.exists() ? { id: snap.id, ...snap.data() } : null;
      } catch (e) {
        if (e?.code === 'permission-denied') return null;
        throw e;
      }
    }),

    createVenue: wrap(async (data) => {
      const ref = doc(collection(db, 'venues'));
      const venue = {
        ...data, ownerId: uid(), ownerName: profile.displayName || profile.email, ownerRegion: profile.region ?? null,
        published: !!data.published, createdAt: Date.now(), updatedAt: Date.now(),
      };
      delete venue.id;
      await setDoc(ref, venue);
      return { id: ref.id, ...venue };
    }),

    updateVenue: wrap(async (id, patch) => {
      const { id: _i, ownerId: _o, createdAt: _c, ...safe } = patch;
      safe.updatedAt = Date.now();
      await updateDoc(doc(db, 'venues', id), safe);
      const snap = await getDoc(doc(db, 'venues', id));
      return { id: snap.id, ...snap.data() };
    }),

    deleteVenue: wrap(async (id) => {
      const venueSnap = await getDoc(doc(db, 'venues', id));
      if (!venueSnap.exists()) return;
      const col = collection(db, 'courses');
      const q = isAdmin()
        ? query(col, where('venueId', '==', id))
        : null;
      // Non-admins can only see published courses plus their own, so delete those.
      const refs = new Map();
      const snaps = q ? [await getDocs(q)] : [
        await getDocs(query(col, where('venueId', '==', id), where('ownerId', '==', uid()))),
        await getDocs(query(col, where('venueId', '==', id), where('published', '==', true))),
      ];
      snaps.forEach((s) => s.docs.forEach((d) => refs.set(d.id, d.ref)));
      const batch = writeBatch(db);
      refs.forEach((ref) => batch.delete(ref));
      batch.delete(doc(db, 'venues', id));
      await batch.commit();
    }),

    // ----- Courses -----
    listCourses: wrap(async (venueId) => {
      const col = collection(db, 'courses');
      if (isAdmin()) return docs(await getDocs(query(col, where('venueId', '==', venueId)))).sort((a, b) => a.createdAt - b.createdAt);
      const lists = [docs(await getDocs(query(col, where('venueId', '==', venueId), where('published', '==', true))))];
      if (isApproved()) lists.push(docs(await getDocs(query(col, where('venueId', '==', venueId), where('ownerId', '==', uid())))));
      return mergeById(...lists).sort((a, b) => a.createdAt - b.createdAt);
    }),

    createCourse: wrap(async (venueId, data) => {
      const venueSnap = await getDoc(doc(db, 'venues', venueId));
      if (!venueSnap.exists()) throw new Error('Venue not found.');
      const ref = doc(collection(db, 'courses'));
      const course = {
        elements: [], ...data, venueId, ownerId: uid(), ownerName: profile.displayName || profile.email,
        published: !!data.published, createdAt: Date.now(), updatedAt: Date.now(),
      };
      delete course.id;
      await setDoc(ref, course);
      return { id: ref.id, ...course };
    }),

    updateCourse: wrap(async (id, patch) => {
      const { id: _i, ownerId: _o, venueId: _v, createdAt: _c, ...safe } = patch;
      safe.updatedAt = Date.now();
      await updateDoc(doc(db, 'courses', id), safe);
      const snap = await getDoc(doc(db, 'courses', id));
      return { id: snap.id, ...snap.data() };
    }),

    deleteCourse: wrap(async (id) => { await deleteDoc(doc(db, 'courses', id)); }),
  };
}
