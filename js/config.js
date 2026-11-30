// RX Mapper configuration.
//
// Paste the firebaseConfig object from the Firebase console here
// (Project settings -> Your apps -> Web app). These values are not secret:
// they identify the project, and Firestore security rules protect the data.
//
// While FIREBASE_CONFIG is null, the app runs in local test mode and keeps
// everything in this browser only.
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCpU0xjEjsG9zrRDprjKrolKh-o2FC-KXA',
  authDomain: 'rx-mapper-d2975.firebaseapp.com',
  projectId: 'rx-mapper-d2975',
  storageBucket: 'rx-mapper-d2975.firebasestorage.app',
  messagingSenderId: '57217985868',
  appId: '1:57217985868:web:1a33b6f79cdf27b5dbb3e9',
};

// Where the map opens when no venue is selected.
// Opening view: the Topeka, Lawrence, and Kansas City area.
export const DEFAULT_VIEW = { lat: 39.03, lng: -95.15, zoom: 10, bounds: { south: 38.88, west: -95.78, north: 39.22, east: -94.48 } };
