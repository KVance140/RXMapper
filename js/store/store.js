// Picks the storage backend: Firebase when configured, otherwise local test mode.
import { FIREBASE_CONFIG } from '../config.js';
import { createLocalStore } from './local-store.js';

export async function createStore() {
  if (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey) {
    const { createFirebaseStore } = await import('./firebase-store.js');
    return createFirebaseStore(FIREBASE_CONFIG);
  }
  return createLocalStore();
}
