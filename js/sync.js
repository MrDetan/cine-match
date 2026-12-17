import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  writeBatch,
  query,
  where,
  getDocs,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { firebaseConfig } from './config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let pendingAuthPromise = null;

export function normalizeNameKey(rawName) {
  return String(rawName || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 30);
}

export function slugifyMovieId(title) {
  const base = String(title || 'pelicula')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const rand = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 6) || '123456';
  return `custom-${base || 'peli'}-${rand}`.slice(0, 80);
}

/**
 * Memoized anonymous sign-in so concurrent callers never trigger duplicate signInAnonymously requests.
 */
export function ensureAuth() {
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  if (pendingAuthPromise) {
    return pendingAuthPromise;
  }

  pendingAuthPromise = new Promise((resolve, reject) => {
    const unsub = onAuthStateChanged(
      auth,
      async (user) => {
        if (user) {
          unsub();
          resolve(user);
          return;
        }
        try {
          const cred = await signInAnonymously(auth);
          unsub();
          resolve(cred.user);
        } catch (err) {
          unsub();
          pendingAuthPromise = null;
          reject(err);
        }
      },
      (err) => {
        unsub();
        pendingAuthPromise = null;
        reject(err);
      }
    );
  });

  return pendingAuthPromise;
}

export function getCurrentUid() {
  return auth.currentUser?.uid || null;
}

export async function saveUserProfile(name) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  const cleanName = String(name || '').trim().slice(0, 30);
  const nameKey = normalizeNameKey(cleanName);
  if (!cleanName || !nameKey) throw new Error('Escribe un nombre válido.');

  await setDoc(doc(db, 'profiles', uid), {
    uid,
    name: cleanName,
    nameKey,
    updatedAt: serverTimestamp(),
  });
  return { uid, name: cleanName, nameKey };
}

export async function recordVote({ movieId, choice, userName, nameKey }) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  const voteId = `${uid}__${movieId}`;
  await setDoc(doc(db, 'votes', voteId), {
    uid,
    userName: String(userName).trim().slice(0, 30),
    nameKey: String(nameKey).trim().slice(0, 30),
    movieId,
    choice,
    updatedAt: serverTimestamp(),
  });
}

export async function removeVote(movieId) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  const voteId = `${uid}__${movieId}`;
  await deleteDoc(doc(db, 'votes', voteId));
}

export async function clearMyVotes() {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  const snap = await getDocs(query(collection(db, 'votes'), where('uid', '==', uid)));
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db);
    docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return docs.length;
}

export async function setMovieWatched({ movieId, watched, userName }) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  await setDoc(doc(db, 'watched', movieId), {
    movieId,
    watched: Boolean(watched),
    markedBy: String(userName || 'Alguien').trim().slice(0, 30),
    markedByUid: uid,
    updatedAt: serverTimestamp(),
  });
}

export async function createCustomMovie(input, userName) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');

  const title = String(input.title || '').trim().slice(0, 120);
  if (!title) throw new Error('Escribe el título de la película.');

  const id = slugifyMovieId(title);
  const parsedYear = Number.parseInt(input.year, 10);
  const year = Number.isFinite(parsedYear) ? Math.min(2035, Math.max(1900, parsedYear)) : new Date().getFullYear();

  const parsedDuration = Number.parseInt(input.duration, 10);
  const duration = Number.isFinite(parsedDuration) ? Math.min(600, Math.max(1, parsedDuration)) : 105;

  const parsedRating = Number.parseFloat(input.rating);
  const rating = Number.isFinite(parsedRating) ? Math.min(10, Math.max(0, Math.round(parsedRating * 10) / 10)) : 0;

  const genres = Array.isArray(input.genres) && input.genres.length > 0
    ? input.genres.map((g) => String(g).trim()).filter(Boolean).slice(0, 3)
    : ['Drama'];

  const director = String(input.director || '').trim().slice(0, 100);
  const synopsis = String(input.synopsis || '').trim().slice(0, 500);

  const poster = String(input.poster || '').trim().slice(0, 500);
  if (poster && !/^https:\/\/[^\s]+\.[^\s]+$/i.test(poster)) {
    throw new Error('Ingresa una URL válida que empiece con https://');
  }

  const payload = {
    id,
    title,
    year,
    duration,
    rating,
    genres,
    director,
    synopsis,
    poster,
    addedBy: String(userName || 'Anónimo').trim().slice(0, 30),
    addedByUid: uid,
    createdAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'customMovies', id), payload);
  return payload;
}

export async function deleteCustomMovie(movieId) {
  const uid = getCurrentUid();
  if (!uid) throw new Error('Sesión no inicializada.');
  await deleteDoc(doc(db, 'customMovies', movieId));
}

export function subscribeRoomData({ onProfiles, onVotes, onWatched, onCustomMovies, onError }) {
  const unsubs = [];

  const handleErr = (source) => (err) => {
    console.error(`[CineMatch sync:${source}]`, err);
    onError?.(err, source);
  };

  unsubs.push(
    onSnapshot(
      collection(db, 'profiles'),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
          updatedAtMs: d.data().updatedAt?.toMillis?.() || 0,
        }));
        onProfiles(list);
      },
      handleErr('profiles')
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'votes'),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
          updatedAtMs: d.data().updatedAt?.toMillis?.() || Date.now(),
        }));
        onVotes(list);
      },
      handleErr('votes')
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'watched'),
      (snap) => {
        const map = new Map();
        snap.docs.forEach((d) => {
          map.set(d.id, {
            ...d.data(),
            updatedAtMs: d.data().updatedAt?.toMillis?.() || 0,
          });
        });
        onWatched(map);
      },
      handleErr('watched')
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'customMovies'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            ...d.data(),
            id: d.id,
            isCustom: true,
            createdAtMs: d.data().createdAt?.toMillis?.() || Date.now(),
          }))
          .sort((a, b) => b.createdAtMs - a.createdAtMs);
        onCustomMovies(list);
      },
      handleErr('customMovies')
    )
  );

  return () => unsubs.forEach((fn) => fn());
}
