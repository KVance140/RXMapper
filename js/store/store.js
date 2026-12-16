// Picks the storage backend: Firebase when configured, otherwise local test mode.
import { FIREBASE_CONFIG } from '../config.js?v=202612161641';
import { createLocalStore } from './local-store.js?v=202612161641';

export async function createStore() {
  if (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey) {
    const { createFirebaseStore } = await import('./firebase-store.js?v=202612161641');
    return createFirebaseStore(FIREBASE_CONFIG);
  }
  return createLocalStore();
}
